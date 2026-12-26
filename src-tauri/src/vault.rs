use std::fs;
use std::path::{Path, PathBuf};

use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use tauri::Manager;

#[cfg(any(test, not(target_os = "windows")))]
const AES_MAGIC: &[u8; 4] = b"OXV1";
#[cfg(target_os = "windows")]
const DPAPI_MAGIC: &[u8; 4] = b"OXDP";
const VAULT_FILE_NAME: &str = "secure_vault.bin";
#[cfg(not(target_os = "windows"))]
const VAULT_KEY_FILE_NAME: &str = "vault.key";

#[derive(Serialize, Deserialize, Default, Debug, Clone, PartialEq, Eq)]
pub struct VaultSecrets {
    #[serde(default)]
    pub gemini_key: String,
    #[serde(default)]
    pub groq_key: String,
    #[serde(default)]
    pub webdav_password: String,
}

#[cfg(any(test, not(target_os = "windows")))]
pub(crate) fn encrypt_aes_gcm(key_bytes: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes)
        .map_err(|_| "Failed to initialize AES-256-GCM key".to_string())?;
    let key = LessSafeKey::new(unbound);

    let rng = SystemRandom::new();
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rng.fill(&mut nonce_bytes)
        .map_err(|_| "Failed to generate random nonce".to_string())?;

    let mut in_out = plaintext.to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce_bytes),
        Aad::from(AES_MAGIC),
        &mut in_out,
    )
    .map_err(|_| "AES-256-GCM encryption failed".to_string())?;

    let mut out = Vec::with_capacity(AES_MAGIC.len() + NONCE_LEN + in_out.len());
    out.extend_from_slice(AES_MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&in_out);
    Ok(out)
}

#[cfg(any(test, not(target_os = "windows")))]
pub(crate) fn decrypt_aes_gcm(key_bytes: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>, String> {
    let header_len = AES_MAGIC.len() + NONCE_LEN;
    if blob.len() < header_len || &blob[..AES_MAGIC.len()] != AES_MAGIC {
        return Err("Invalid AES vault blob format".to_string());
    }

    let mut nonce_bytes = [0u8; NONCE_LEN];
    nonce_bytes.copy_from_slice(&blob[AES_MAGIC.len()..header_len]);
    let mut in_out = blob[header_len..].to_vec();

    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes)
        .map_err(|_| "Failed to initialize AES-256-GCM key".to_string())?;
    let key = LessSafeKey::new(unbound);

    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_bytes),
            Aad::from(AES_MAGIC),
            &mut in_out,
        )
        .map_err(|_| "AES-256-GCM decryption failed (invalid key or tampered vault)".to_string())?;

    Ok(plaintext.to_vec())
}

#[cfg(target_os = "windows")]
pub(crate) fn dpapi_encrypt(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input_len = u32::try_from(plaintext.len())
        .map_err(|_| "Vault payload exceeds DPAPI size limit".to_string())?;

    let mut input_bytes = plaintext.to_vec();
    let input_blob = CRYPT_INTEGER_BLOB {
        cbData: input_len,
        pbData: if input_bytes.is_empty() {
            ptr::null_mut()
        } else {
            input_bytes.as_mut_ptr()
        },
    };
    let mut output_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &input_blob,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output_blob,
        )
    };

    if ok == 0 {
        return Err("Windows DPAPI CryptProtectData failed".to_string());
    }

    let mut out = Vec::with_capacity(DPAPI_MAGIC.len() + output_blob.cbData as usize);
    out.extend_from_slice(DPAPI_MAGIC);
    unsafe {
        if !output_blob.pbData.is_null() && output_blob.cbData > 0 {
            let slice = std::slice::from_raw_parts(
                output_blob.pbData,
                output_blob.cbData as usize,
            );
            out.extend_from_slice(slice);
        }
        if !output_blob.pbData.is_null() {
            LocalFree(output_blob.pbData as *mut core::ffi::c_void);
        }
    }
    Ok(out)
}

#[cfg(target_os = "windows")]
pub(crate) fn dpapi_decrypt(blob: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    if blob.len() < DPAPI_MAGIC.len() || &blob[..DPAPI_MAGIC.len()] != DPAPI_MAGIC {
        return Err("Invalid DPAPI vault blob format".to_string());
    }

    let mut cipher_bytes = blob[DPAPI_MAGIC.len()..].to_vec();
    let cipher_len = u32::try_from(cipher_bytes.len())
        .map_err(|_| "Ciphertext exceeds DPAPI size limit".to_string())?;

    let input_blob = CRYPT_INTEGER_BLOB {
        cbData: cipher_len,
        pbData: cipher_bytes.as_mut_ptr(),
    };
    let mut output_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &input_blob,
            ptr::null_mut(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output_blob,
        )
    };

    if ok == 0 {
        return Err("Windows DPAPI CryptUnprotectData failed".to_string());
    }

    let mut plaintext = Vec::with_capacity(output_blob.cbData as usize);
    unsafe {
        if !output_blob.pbData.is_null() && output_blob.cbData > 0 {
            let slice = std::slice::from_raw_parts(
                output_blob.pbData,
                output_blob.cbData as usize,
            );
            plaintext.extend_from_slice(slice);
        }
        if !output_blob.pbData.is_null() {
            LocalFree(output_blob.pbData as *mut core::ffi::c_void);
        }
    }
    Ok(plaintext)
}

fn vault_file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {}", e))?;
    if !dir.exists() {
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create app_data_dir: {}", e))?;
    }
    Ok(dir.join(VAULT_FILE_NAME))
}

#[cfg(not(target_os = "windows"))]
fn load_or_create_vault_key(app: &tauri::AppHandle) -> Result<[u8; 32], String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app_config_dir: {}", e))?;
    if !config_dir.exists() {
        fs::create_dir_all(&config_dir)
            .map_err(|e| format!("Failed to create app_config_dir: {}", e))?;
    }

    let key_path = config_dir.join(VAULT_KEY_FILE_NAME);
    if key_path.exists() {
        let bytes = fs::read(&key_path)
            .map_err(|e| format!("Failed to read vault key file: {}", e))?;
        if bytes.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Ok(key);
        }
    }

    let rng = SystemRandom::new();
    let mut key = [0u8; 32];
    rng.fill(&mut key)
        .map_err(|_| "Failed to generate vault master key".to_string())?;

    atomic_write(&key_path, &key)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
    }

    Ok(key)
}

fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp_path = path.with_extension("tmp");
    fs::write(&tmp_path, data)
        .map_err(|e| format!("Failed to write temporary vault file: {}", e))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }

    if path.exists() {
        #[cfg(target_os = "windows")]
        {
            let _ = fs::remove_file(path);
        }
    }

    fs::rename(&tmp_path, path)
        .map_err(|e| format!("Failed to finalize vault file: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn vault_get_secrets(app: tauri::AppHandle) -> Result<VaultSecrets, String> {
    let path = vault_file_path(&app)?;
    if !path.exists() {
        return Ok(VaultSecrets::default());
    }

    let blob = fs::read(&path).map_err(|e| format!("Failed to read vault file: {}", e))?;
    if blob.is_empty() {
        return Ok(VaultSecrets::default());
    }

    #[cfg(target_os = "windows")]
    let plaintext = dpapi_decrypt(&blob)?;

    #[cfg(not(target_os = "windows"))]
    let plaintext = {
        let key = load_or_create_vault_key(&app)?;
        decrypt_aes_gcm(&key, &blob)?
    };

    let secrets: VaultSecrets = serde_json::from_slice(&plaintext)
        .map_err(|e| format!("Failed to deserialize vault secrets: {}", e))?;
    Ok(secrets)
}

#[tauri::command]
pub async fn vault_set_secrets(
    app: tauri::AppHandle,
    secrets: VaultSecrets,
) -> Result<(), String> {
    let path = vault_file_path(&app)?;
    let plaintext = serde_json::to_vec(&secrets)
        .map_err(|e| format!("Failed to serialize vault secrets: {}", e))?;

    #[cfg(target_os = "windows")]
    let blob = dpapi_encrypt(&plaintext)?;

    #[cfg(not(target_os = "windows"))]
    let blob = {
        let key = load_or_create_vault_key(&app)?;
        encrypt_aes_gcm(&key, &plaintext)?
    };

    atomic_write(&path, &blob)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_gcm_round_trip_and_tamper_rejection() {
        let key = [42u8; 32];
        let payload = br#"{"gemini_key":"test-key","groq_key":"gsk-test","webdav_password":"secret"}"#;

        let encrypted = encrypt_aes_gcm(&key, payload).expect("encrypt should succeed");
        assert!(encrypted.starts_with(AES_MAGIC));
        assert_ne!(&encrypted[..], &payload[..]);

        let decrypted = decrypt_aes_gcm(&key, &encrypted).expect("decrypt should succeed");
        assert_eq!(decrypted, payload);

        // Wrong key rejected
        let wrong_key = [7u8; 32];
        assert!(decrypt_aes_gcm(&wrong_key, &encrypted).is_err());

        // Tampered ciphertext rejected
        let mut tampered = encrypted.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        assert!(decrypt_aes_gcm(&key, &tampered).is_err());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn dpapi_round_trip() {
        let payload = br#"{"gemini_key":"AIza-demo","groq_key":"gsk_demo","webdav_password":"pw!"}"#;
        let encrypted = dpapi_encrypt(payload).expect("DPAPI encrypt should succeed");
        assert!(encrypted.starts_with(DPAPI_MAGIC));
        let decrypted = dpapi_decrypt(&encrypted).expect("DPAPI decrypt should succeed");
        assert_eq!(decrypted, payload);
    }
}
