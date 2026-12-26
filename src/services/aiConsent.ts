export type CloudAIProvider = "gemini" | "groq";

export const PRIVACY_POLICY_URL =
  "https://github.com/Xeb-Dev/oxide_deck/blob/main/PRIVACY_POLICY.md";
export const SOURCE_REPO_URL = "https://github.com/Xeb-Dev/oxide_deck";
export const CLOUD_AI_CONSENT_KEY = "oxide_deck_cloud_ai_consent_v1";

export interface CloudAIConsentState {
  granted: boolean;
  updatedAt: string;
}

export interface PrivacyPolicySection {
  title: string;
  body: string;
}

export const PRIVACY_POLICY_SUMMARY_SECTIONS: PrivacyPolicySection[] = [
  {
    title: "1. Local-First Storage",
    body: "All decks, flashcards, images, review history, and logs are stored locally on your device in SQLite. API keys and WebDAV passwords are encrypted in OS-protected storage (Windows DPAPI / AES-256-GCM / AndroidKeyStore).",
  },
  {
    title: "2. Optional Cloud AI (Bring-Your-Own-Key)",
    body: "Only when you configure your own Gemini or Groq API key, grant consent, and run an AI feature are the submitted notes, images, PDFs, or prompts sent directly to Google Gemini (generativelanguage.googleapis.com) or Groq (api.groq.com). Local LLMs stay on your device or LAN.",
  },
  {
    title: "3. Optional WebDAV Sync & Offline QR Sharing",
    body: "WebDAV sync connects only to the server you configure. QR sharing works 100% offline using the oxidedeck://share URI format.",
  },
  {
    title: "4. Permissions",
    body: "Camera is used on-device for QR scanning and capturing notes/diagrams. Notifications are used solely for local study reminders.",
  },
  {
    title: "5. Zero Telemetry & Full Deletion",
    body: "Oxide Deck includes no analytics, ads, or developer-operated tracking servers. You can wipe all local data and stored credentials anytime via Settings → Data & Maintenance → Reset Entire Database or by uninstalling.",
  },
];

export function hasCloudAIConsent(): boolean {
  try {
    const raw = localStorage.getItem(CLOUD_AI_CONSENT_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<CloudAIConsentState>;
    return parsed?.granted === true;
  } catch {
    return false;
  }
}

export function getCloudAIConsentDetails(): CloudAIConsentState | null {
  try {
    const raw = localStorage.getItem(CLOUD_AI_CONSENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CloudAIConsentState>;
    if (typeof parsed.granted !== "boolean") return null;
    return {
      granted: parsed.granted,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return null;
  }
}

export function setCloudAIConsent(granted: boolean): void {
  const payload: CloudAIConsentState = {
    granted,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(CLOUD_AI_CONSENT_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn("Failed to persist cloud AI consent:", err);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("oxide-cloud-ai-consent-changed", { detail: payload })
    );
  }
}

export interface CloudAIConsentRequestDetail {
  provider: CloudAIProvider;
  resolve: (granted: boolean) => void;
}

/**
 * Ensures the user has explicitly consented before any study data is sent
 * to an external cloud AI provider (Google Gemini or Groq).
 */
export function ensureCloudAIConsent(provider: CloudAIProvider): Promise<boolean> {
  if (hasCloudAIConsent()) {
    return Promise.resolve(true);
  }
  if (typeof window === "undefined") {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    window.dispatchEvent(
      new CustomEvent<CloudAIConsentRequestDetail>("oxide-request-cloud-ai-consent", {
        detail: { provider, resolve },
      })
    );
  });
}

export async function openExternalComplianceUrl(url: string): Promise<void> {
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
