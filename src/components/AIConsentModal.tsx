import { useEffect, useRef, useState } from "react";
import { ShieldCheck, ExternalLink, ChevronDown, ChevronUp, X } from "lucide-react";
import {
  CloudAIProvider,
  CloudAIConsentRequestDetail,
  PRIVACY_POLICY_URL,
  PRIVACY_POLICY_SUMMARY_SECTIONS,
  setCloudAIConsent,
  openExternalComplianceUrl,
} from "../services/aiConsent";

const PROVIDER_LABELS: Record<CloudAIProvider, { name: string; host: string }> = {
  gemini: {
    name: "Google Gemini API",
    host: "generativelanguage.googleapis.com",
  },
  groq: {
    name: "Groq API",
    host: "api.groq.com",
  },
};

export default function AIConsentModal() {
  const [activeProvider, setActiveProvider] = useState<CloudAIProvider | null>(null);
  const [showPolicyDetails, setShowPolicyDetails] = useState(false);
  const resolversRef = useRef<Array<(granted: boolean) => void>>([]);

  useEffect(() => {
    const handleRequest = (event: Event) => {
      const custom = event as CustomEvent<CloudAIConsentRequestDetail>;
      const detail = custom?.detail;
      if (!detail || typeof detail.resolve !== "function") return;
      resolversRef.current.push(detail.resolve);
      setActiveProvider(detail.provider);
    };

    window.addEventListener("oxide-request-cloud-ai-consent", handleRequest);
    return () => {
      window.removeEventListener("oxide-request-cloud-ai-consent", handleRequest);
      if (resolversRef.current.length > 0) {
        const pending = resolversRef.current.splice(0);
        pending.forEach((fn) => fn(false));
      }
    };
  }, []);

  if (!activeProvider) return null;

  const providerMeta = PROVIDER_LABELS[activeProvider];

  const finish = (granted: boolean) => {
    if (granted) {
      setCloudAIConsent(true);
    }
    const pending = resolversRef.current.splice(0);
    setActiveProvider(null);
    setShowPolicyDetails(false);
    pending.forEach((fn) => fn(granted));
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0, 0, 0, 0.65)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1200,
        padding: "20px",
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-consent-title"
    >
      <div
        style={{
          width: "100%",
          maxWidth: "520px",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          borderRadius: "14px",
          backgroundColor: "var(--bg-primary)",
          border: "1px solid var(--border-color)",
          boxShadow: "0 20px 48px rgba(0, 0, 0, 0.35)",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 20px",
            borderBottom: "1px solid var(--border-color)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <ShieldCheck size={22} style={{ color: "var(--accent-color)" }} />
            <h3 id="ai-consent-title" style={{ margin: 0, fontSize: "1.05rem", fontWeight: 700 }}>
              Cloud AI Data-Sharing Permission
            </h3>
          </div>
          <button
            type="button"
            className="theme-toggle-btn"
            onClick={() => finish(false)}
            aria-label="Cancel Cloud AI request"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: "18px 20px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "12px", fontSize: "0.9rem", lineHeight: 1.55, color: "var(--text-secondary)" }}>
          <p style={{ margin: 0, color: "var(--text-primary)" }}>
            Before sending anything off your device, please confirm that you allow Oxide Deck to send
            the study material you submit (text notes, prompts, PDF excerpts, or captured images) to{" "}
            <strong>{providerMeta.name}</strong> (<code>{providerMeta.host}</code>) using your own API key.
          </p>

          <ul style={{ margin: 0, paddingLeft: "20px", display: "flex", flexDirection: "column", gap: "6px" }}>
            <li>Only the content needed for the AI action you trigger is transmitted.</li>
            <li>Oxide Deck does <strong>not</strong> send your data to developer servers, trackers, or ads.</li>
            <li>If you prefer zero cloud AI transmission, choose a <strong>Local LLM</strong> (Ollama / LM Studio) in Settings.</li>
            <li>You can revoke this permission anytime in <strong>Settings → Privacy &amp; Legal</strong>.</li>
          </ul>

          <div
            style={{
              border: "1px solid var(--border-color)",
              borderRadius: "10px",
              backgroundColor: "var(--bg-secondary)",
              overflow: "hidden",
            }}
          >
            <button
              type="button"
              onClick={() => setShowPolicyDetails((v) => !v)}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "10px 12px",
                background: "transparent",
                border: "none",
                color: "var(--text-primary)",
                fontWeight: 600,
                fontSize: "0.85rem",
                cursor: "pointer",
              }}
            >
              <span>View Offline Privacy Policy Summary</span>
              {showPolicyDetails ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
            {showPolicyDetails && (
              <div style={{ padding: "0 12px 12px", display: "flex", flexDirection: "column", gap: "8px", fontSize: "0.82rem" }}>
                {PRIVACY_POLICY_SUMMARY_SECTIONS.map((sec) => (
                  <div key={sec.title}>
                    <strong style={{ color: "var(--text-primary)" }}>{sec.title}:</strong>{" "}
                    <span>{sec.body}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => openExternalComplianceUrl(PRIVACY_POLICY_URL)}
            style={{
              alignSelf: "flex-start",
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              background: "transparent",
              border: "none",
              padding: 0,
              color: "var(--accent-color)",
              fontSize: "0.84rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            <ExternalLink size={13} />
            Read Full Privacy Policy
          </button>
        </div>

        {/* Footer */}
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: "10px",
            padding: "14px 20px",
            borderTop: "1px solid var(--border-color)",
            backgroundColor: "var(--bg-secondary)",
          }}
        >
          <button
            type="button"
            className="notion-btn secondary"
            onClick={() => finish(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="notion-btn primary"
            onClick={() => finish(true)}
          >
            Allow Cloud AI
          </button>
        </div>
      </div>
    </div>
  );
}
