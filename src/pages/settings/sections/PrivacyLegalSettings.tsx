import { useState, useEffect } from "react";
import { ShieldCheck, FileText, Flag, Scale, ExternalLink, Trash2 } from "lucide-react";
import SettingCard from "../components/SettingCard";
import SettingRow from "../components/SettingRow";
import {
  PRIVACY_POLICY_URL,
  SOURCE_REPO_URL,
  PRIVACY_POLICY_SUMMARY_SECTIONS,
  hasCloudAIConsent,
  setCloudAIConsent,
  openExternalComplianceUrl,
} from "../../../services/aiConsent";
import {
  getAIContentReports,
  clearAIContentReports,
  openAIContentReportModal,
} from "../../../services/aiSafety";
import { useModal } from "../../../context/ModalContext";

interface PrivacyLegalSettingsProps {
  onNotify?: (message: string, variant: "success" | "error") => void;
}

export default function PrivacyLegalSettings({ onNotify }: PrivacyLegalSettingsProps) {
  const { confirm } = useModal();
  const [consentGranted, setConsentGranted] = useState<boolean>(hasCloudAIConsent());
  const [reportCount, setReportCount] = useState<number>(() => getAIContentReports().length);

  useEffect(() => {
    const onConsentChanged = () => setConsentGranted(hasCloudAIConsent());
    const onReportsChanged = () => setReportCount(getAIContentReports().length);

    window.addEventListener("oxide-cloud-ai-consent-changed", onConsentChanged);
    window.addEventListener("oxide-ai-reports-changed", onReportsChanged);
    return () => {
      window.removeEventListener("oxide-cloud-ai-consent-changed", onConsentChanged);
      window.removeEventListener("oxide-ai-reports-changed", onReportsChanged);
    };
  }, []);

  const handleToggleConsent = (next: boolean) => {
    setCloudAIConsent(next);
    setConsentGranted(next);
    onNotify?.(
      next
        ? "Cloud AI data-sharing permission enabled."
        : "Cloud AI data-sharing permission revoked. You will be asked before any cloud AI call.",
      "success"
    );
  };

  const handleClearReports = async () => {
    const ok = await confirm({
      title: "Clear AI Safety Reports?",
      message: "Delete all locally saved AI output safety reports from this device?",
      confirmLabel: "Clear Reports",
      variant: "warning",
    });
    if (ok) {
      clearAIContentReports();
      setReportCount(0);
      onNotify?.("Local AI safety reports cleared.", "success");
    }
  };

  return (
    <div className="settings-section-container">
      <SettingCard
        title="Cloud AI Data-Sharing Consent"
        description="Control whether Oxide Deck may transmit submitted study text, PDFs, or images to Google Gemini or Groq using your own API key."
        icon={<ShieldCheck size={20} />}
      >
        <SettingRow
          label="Allow Cloud AI Requests"
          description="When off, you will be asked for explicit permission before any request leaves your device. Local LLMs (Ollama / LM Studio) never require this toggle."
        >
          <label className="config-switch" aria-label="Allow Cloud AI Requests">
            <input
              type="checkbox"
              checked={consentGranted}
              onChange={(e) => handleToggleConsent(e.target.checked)}
            />
            <span className="config-slider"></span>
          </label>
        </SettingRow>
      </SettingCard>

      <SettingCard
        title="Privacy Policy"
        description="Offline summary of how Oxide Deck handles local data, optional cloud AI, WebDAV sync, and device permissions."
        icon={<FileText size={20} />}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "4px 0 12px" }}>
          {PRIVACY_POLICY_SUMMARY_SECTIONS.map((sec) => (
            <div
              key={sec.title}
              style={{
                padding: "10px 12px",
                borderRadius: "8px",
                backgroundColor: "var(--bg-secondary)",
                border: "1px solid var(--border-color)",
                fontSize: "0.84rem",
                lineHeight: 1.5,
              }}
            >
              <strong style={{ color: "var(--text-primary)", display: "block", marginBottom: "2px" }}>
                {sec.title}
              </strong>
              <span style={{ color: "var(--text-secondary)" }}>{sec.body}</span>
            </div>
          ))}
        </div>

        <SettingRow label="Online Privacy Policy">
          <button
            type="button"
            className="notion-btn secondary"
            style={{ gap: "6px" }}
            onClick={() => openExternalComplianceUrl(PRIVACY_POLICY_URL)}
          >
            <ExternalLink size={14} /> Open Hosted Privacy Policy
          </button>
        </SettingRow>
      </SettingCard>

      <SettingCard
        title="AI Content Safety & Reporting"
        description="AI-generated flashcards, quizzes, feedback, and exam evaluations may contain inaccuracies. Report offensive or incorrect outputs below."
        icon={<Flag size={20} />}
      >
        <SettingRow
          label="Saved Local Reports"
          description="Reports are stored locally on your device. You may optionally submit a pre-filled report on GitHub."
        >
          <span className="settings-status-chip">
            {reportCount} {reportCount === 1 ? "report" : "reports"}
          </span>
        </SettingRow>

        <SettingRow label="Report Actions">
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="notion-btn secondary"
              style={{ gap: "6px" }}
              onClick={() => openAIContentReportModal({ feature: "General AI Output" })}
            >
              <Flag size={14} /> Report an AI Output
            </button>
            <button
              type="button"
              className="notion-btn ghost"
              style={{ gap: "6px", color: "var(--danger-color)" }}
              disabled={reportCount === 0}
              onClick={handleClearReports}
            >
              <Trash2 size={14} /> Clear Reports
            </button>
          </div>
        </SettingRow>
      </SettingCard>

      <SettingCard
        title="Open-Source License (GNU GPLv3)"
        description="Oxide Deck is free and open-source software licensed under the GNU General Public License v3.0."
        icon={<Scale size={20} />}
      >
        <SettingRow
          label="Warranty & Source Code"
          description="Provided AS IS without warranty of any kind. Corresponding source code is publicly available on GitHub under GPL-3.0."
        >
          <button
            type="button"
            className="notion-btn secondary"
            style={{ gap: "6px" }}
            onClick={() => openExternalComplianceUrl(SOURCE_REPO_URL)}
          >
            <ExternalLink size={14} /> View Source on GitHub
          </button>
        </SettingRow>
      </SettingCard>
    </div>
  );
}
