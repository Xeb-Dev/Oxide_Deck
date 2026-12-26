import { invoke } from "@tauri-apps/api/core";

export interface SecureSecrets {
  geminiKey: string;
  groqKey: string;
  webdavPassword: string;
}

interface RawVaultSecrets {
  gemini_key: string;
  groq_key: string;
  webdav_password: string;
}

const memoryCache: SecureSecrets = {
  geminiKey: "",
  groqKey: "",
  webdavPassword: "",
};

let initialized = false;
let initPromise: Promise<void> | null = null;
let pendingWriteChain: Promise<void> = Promise.resolve();

function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__)
  );
}

function toRawSecrets(secrets: SecureSecrets): RawVaultSecrets {
  return {
    gemini_key: secrets.geminiKey || "",
    groq_key: secrets.groqKey || "",
    webdav_password: secrets.webdavPassword || "",
  };
}

function persistVault(snapshot: SecureSecrets): Promise<void> {
  if (!isTauriRuntime()) {
    return Promise.resolve();
  }
  const payload = toRawSecrets(snapshot);
  pendingWriteChain = pendingWriteChain
    .catch(() => {})
    .then(async () => {
      await invoke("vault_set_secrets", { secrets: payload });
    })
    .catch((err) => {
      console.error("Failed to save encrypted vault secrets:", err);
    });
  return pendingWriteChain;
}

function scrubLegacyLocalStorageSecrets(): {
  legacyGemini: string;
  legacyGroq: string;
  legacyWebdavPassword: string;
  hadAnyKey: boolean;
} {
  let legacyGemini = "";
  let legacyGroq = "";
  let legacyWebdavPassword = "";
  let hadAnyKey = false;

  try {
    const g = localStorage.getItem("oxide_deck_gemini_key");
    if (g !== null) {
      legacyGemini = g;
      localStorage.removeItem("oxide_deck_gemini_key");
      hadAnyKey = true;
    }

    const q = localStorage.getItem("oxide_deck_groq_key");
    const qOld = localStorage.getItem("oxide_deck_grok_key");
    if (q !== null) {
      legacyGroq = q;
      localStorage.removeItem("oxide_deck_groq_key");
      hadAnyKey = true;
    }
    if (qOld !== null) {
      if (!legacyGroq) legacyGroq = qOld;
      localStorage.removeItem("oxide_deck_grok_key");
      hadAnyKey = true;
    }

    const wdRaw = localStorage.getItem("oxide_deck_webdav_config");
    if (wdRaw) {
      const parsed = JSON.parse(wdRaw);
      if (parsed && typeof parsed === "object" && "password" in parsed && parsed.password) {
        legacyWebdavPassword = String(parsed.password || "");
        parsed.password = "";
        localStorage.setItem("oxide_deck_webdav_config", JSON.stringify(parsed));
        hadAnyKey = true;
      }
    }
  } catch (err) {
    console.warn("Failed during legacy secret cleanup:", err);
  }

  return { legacyGemini, legacyGroq, legacyWebdavPassword, hadAnyKey };
}

/**
 * Hydrates the in-memory credential cache from the native encrypted vault and
 * performs a one-time migration removing legacy plaintext secrets from localStorage.
 */
export async function initSecureStorage(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (isTauriRuntime()) {
      try {
        const stored = await invoke<RawVaultSecrets>("vault_get_secrets");
        memoryCache.geminiKey = stored?.gemini_key || "";
        memoryCache.groqKey = stored?.groq_key || "";
        memoryCache.webdavPassword = stored?.webdav_password || "";
      } catch (err) {
        console.warn("Failed to load encrypted vault secrets:", err);
      }
    }

    const legacy = scrubLegacyLocalStorageSecrets();
    let migrated = false;

    if (!memoryCache.geminiKey && legacy.legacyGemini) {
      memoryCache.geminiKey = legacy.legacyGemini;
      migrated = true;
    }
    if (!memoryCache.groqKey && legacy.legacyGroq) {
      memoryCache.groqKey = legacy.legacyGroq;
      migrated = true;
    }
    if (!memoryCache.webdavPassword && legacy.legacyWebdavPassword) {
      memoryCache.webdavPassword = legacy.legacyWebdavPassword;
      migrated = true;
    }

    if (migrated) {
      await persistVault({ ...memoryCache });
    }

    initialized = true;
  })();

  return initPromise;
}

export function getSecureSecrets(): SecureSecrets {
  return {
    geminiKey: memoryCache.geminiKey,
    groqKey: memoryCache.groqKey,
    webdavPassword: memoryCache.webdavPassword,
  };
}

export function setSecureSecret<K extends keyof SecureSecrets>(
  key: K,
  value: SecureSecrets[K]
): Promise<void> {
  const normalized = value || "";
  if (memoryCache[key] === normalized && initialized) {
    return Promise.resolve();
  }
  memoryCache[key] = normalized;
  return persistVault({ ...memoryCache });
}

export function clearAllSecureSecrets(): Promise<void> {
  memoryCache.geminiKey = "";
  memoryCache.groqKey = "";
  memoryCache.webdavPassword = "";
  scrubLegacyLocalStorageSecrets();
  return persistVault({ ...memoryCache });
}
