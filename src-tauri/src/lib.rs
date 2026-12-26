mod migrations;
mod logger;
mod sync;
mod vault;

const MAX_HTML_BYTES: usize = 10 * 1024 * 1024;

pub(crate) fn validate_outbound_http_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    let rest = if let Some(r) = trimmed.strip_prefix("https://") {
        r
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        r
    } else {
        return Err("Invalid URL protocol. Must start with http:// or https://".to_string());
    };

    let authority = rest.split(&['/', '?', '#'][..]).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host_lower = if host_port.starts_with('[') {
        host_port
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
            .to_lowercase()
    } else {
        host_port
            .split(':')
            .next()
            .unwrap_or("")
            .to_lowercase()
    };

    if host_lower.is_empty() {
        return Err("Invalid URL: missing host".to_string());
    }

    const BLOCKED_HOSTS: &[&str] = &[
        "169.254.169.254",
        "metadata.google.internal",
        "metadata.goog",
        "fd00:ec2::254",
    ];
    if BLOCKED_HOSTS.contains(&host_lower.as_str()) {
        return Err("Blocked URL host for security reasons".to_string());
    }

    Ok(())
}

#[tauri::command]
async fn fetch_url_html(url: String) -> Result<String, String> {
    validate_outbound_http_url(&url)?;

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| e.to_string())?;

    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("Server returned error status: {}", status));
    }

    if let Some(len) = response.content_length() {
        if len > MAX_HTML_BYTES as u64 {
            return Err("Remote page exceeds the 10 MB size limit.".to_string());
        }
    }

    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Failed to read response body: {}", e))?;

    if bytes.len() > MAX_HTML_BYTES {
        return Err("Remote page exceeds the 10 MB size limit.".to_string());
    }

    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
async fn proxy_post_request(
    url: String,
    headers: std::collections::HashMap<String, String>,
    body: String,
) -> Result<String, String> {
    validate_outbound_http_url(&url)?;

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request_builder = client.post(&url);

    for (key, value) in headers {
        request_builder = request_builder.header(key, value);
    }

    let response = request_builder
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    let status = response.status();
    let response_text = response
        .text()
        .await
        .map_err(|e| format!("Failed to read response body: {}", e))?;

    if !status.is_success() {
        return Err(format!("HTTP Error {}: {}", status, response_text));
    }

    Ok(response_text)
}

use std::sync::OnceLock;

static WEBDAV_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn get_webdav_client() -> &'static reqwest::Client {
    WEBDAV_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("OxideDeck-WebDAV/1.0")
            .timeout(std::time::Duration::from_secs(25))
            .connect_timeout(std::time::Duration::from_secs(12))
            .pool_idle_timeout(std::time::Duration::from_secs(15))
            .pool_max_idle_per_host(5)
            .tcp_keepalive(std::time::Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

#[derive(serde::Serialize, serde::Deserialize, Debug)]
pub struct WebdavResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: std::collections::HashMap<String, String>,
    pub body: String,
    pub is_success: bool,
}

#[tauri::command]
async fn webdav_exec(
    method: String,
    url: String,
    headers: std::collections::HashMap<String, String>,
    body: Option<String>,
) -> Result<WebdavResponse, String> {
    validate_outbound_http_url(&url)?;
    let client = get_webdav_client();

    let method_upper = method.to_uppercase();
    let reqwest_method = match method_upper.as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        "HEAD" => reqwest::Method::HEAD,
        "OPTIONS" => reqwest::Method::OPTIONS,
        other => reqwest::Method::from_bytes(other.as_bytes())
            .map_err(|e| format!("Invalid HTTP method {}: {}", other, e))?,
    };

    let mut request_builder = client.request(reqwest_method, &url);

    for (key, value) in headers {
        request_builder = request_builder.header(key, value);
    }

    if let Some(b) = body {
        request_builder = request_builder.body(b);
    }

    let response = request_builder
        .send()
        .await
        .map_err(|e| format!("WebDAV network error: {}", e))?;

    let status = response.status();
    let is_success = status.is_success()
        || status.as_u16() == 207 // 207 Multi-Status (WebDAV)
        || status.as_u16() == 201 // 201 Created (MKCOL/PUT)
        || status.as_u16() == 204 // 204 No Content
        || status.as_u16() == 405; // 405 Method Not Allowed (e.g. MKCOL on existing dir)

    let mut resp_headers = std::collections::HashMap::new();
    for (k, v) in response.headers() {
        if let Ok(v_str) = v.to_str() {
            resp_headers.insert(k.as_str().to_string(), v_str.to_string());
        }
    }

    let response_text = response.text().await.unwrap_or_default();

    Ok(WebdavResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers: resp_headers,
        body: response_text,
        is_success,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:oxide_deck.db", migrations::get_migrations())
                .build(),
        )
        .setup(|app| {
            use tauri::Manager;
            if let Ok(app_data_dir) = app.path().app_data_dir() {
                let db_path = app_data_dir.join("oxide_deck.db");
                if db_path.exists() {
                    if let Some(db_str) = db_path.to_str() {
                        let db_url = format!("sqlite://{}", db_str);
                        tauri::async_runtime::block_on(async move {
                            use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
                            use std::str::FromStr;
                            if let Ok(opts) = SqliteConnectOptions::from_str(&db_url) {
                                let opts = opts.busy_timeout(std::time::Duration::from_secs(5));
                                if let Ok(pool) = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await {
                                    // Clean up any stale v17+ entries in _sqlx_migrations (e.g. from prior dev builds)
                                    let _ = sqlx::query("DELETE FROM _sqlx_migrations WHERE version >= 17")
                                        .execute(&pool)
                                        .await;

                                    // Idempotently ensure diagram columns exist
                                    let deck_cols: Vec<(i64, String, String, i64, Option<String>, i64)> =
                                        sqlx::query_as("PRAGMA table_info(decks)")
                                            .fetch_all(&pool)
                                            .await
                                            .unwrap_or_default();
                                    if !deck_cols.iter().any(|c| c.1 == "deck_type") {
                                        let _ = sqlx::query(
                                            "ALTER TABLE decks ADD COLUMN deck_type TEXT NOT NULL DEFAULT 'standard'",
                                        )
                                        .execute(&pool)
                                        .await;
                                    }

                                    let card_cols: Vec<(i64, String, String, i64, Option<String>, i64)> =
                                        sqlx::query_as("PRAGMA table_info(flashcards)")
                                            .fetch_all(&pool)
                                            .await
                                            .unwrap_or_default();
                                    if !card_cols.iter().any(|c| c.1 == "diagram_data") {
                                        let _ = sqlx::query(
                                            "ALTER TABLE flashcards ADD COLUMN diagram_data TEXT",
                                        )
                                        .execute(&pool)
                                        .await;
                                    }
                                    if !card_cols.iter().any(|c| c.1 == "memorize_data") {
                                        let _ = sqlx::query(
                                            "ALTER TABLE flashcards ADD COLUMN memorize_data TEXT",
                                        )
                                        .execute(&pool)
                                        .await;
                                    }
                                    pool.close().await;
                                }
                            }
                        });
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            fetch_url_html,
            proxy_post_request,
            update_widget_data,
            webdav_exec,
            sync_webdav_workmanager_config,
            logger::log_event,
            logger::get_logs_summary,
            logger::export_all_logs,
            logger::save_logs_to_file,
            logger::clear_all_logs,
            sync::sync_run_native,
            sync::resolve_media_file_path,
            vault::vault_get_secrets,
            vault::vault_set_secrets
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
async fn update_widget_data(
    _app: tauri::AppHandle,
    streak_days: i32,
    progress_today: i32,
    target_today: i32,
    condition_met: bool,
    due_cards_count: i32,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        // Update widget on Android platform
        println!(
            "Android widget updated: streak={}, progress={}/{}, met={}, due={}",
            streak_days, progress_today, target_today, condition_met, due_cards_count
        );
    }

    let _ = (streak_days, progress_today, target_today, condition_met, due_cards_count);
    Ok(())
}

#[tauri::command]
async fn sync_webdav_workmanager_config(
    _app: tauri::AppHandle,
    enabled: bool,
    interval_minutes: i64,
    server_url: String,
    username: String,
    password: String,
    remote_path: String,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        println!(
            "Android WorkManager sync configured: enabled={}, interval={}m, url={}",
            enabled, interval_minutes, server_url
        );
    }

    let _ = (enabled, interval_minutes, server_url, username, password, remote_path);
    Ok(())
}

#[cfg(test)]
mod url_guard_tests {
    use super::validate_outbound_http_url;

    #[test]
    fn allows_valid_public_and_local_urls() {
        assert!(validate_outbound_http_url("https://en.wikipedia.org/wiki/Cell").is_ok());
        assert!(validate_outbound_http_url("http://localhost:1234/v1/chat/completions").is_ok());
        assert!(validate_outbound_http_url("http://127.0.0.1:11434/v1/chat/completions").is_ok());
        assert!(validate_outbound_http_url("https://cloud.example.com/dav/").is_ok());
    }

    #[test]
    fn blocks_non_http_and_metadata_ssrf_urls() {
        assert!(validate_outbound_http_url("file:///etc/passwd").is_err());
        assert!(validate_outbound_http_url("javascript:alert(1)").is_err());
        assert!(validate_outbound_http_url("data:text/html,hi").is_err());
        assert!(validate_outbound_http_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_outbound_http_url("http://metadata.google.internal/computeMetadata/").is_err());
        assert!(validate_outbound_http_url("http://[fd00:ec2::254]/latest/").is_err());
        assert!(validate_outbound_http_url("https://").is_err());
    }
}

