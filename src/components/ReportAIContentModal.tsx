import { useEffect, useState } from "react";
import { Flag, ExternalLink, CheckCircle2, X } from "lucide-react";
import {
  AIReportCategory,
  AI_REPORT_CATEGORY_LABELS,
  OpenAIReportModalDetail,
  saveAIContentReport,
  buildGitHubReportUrl,
} from "../services/aiSafety";
import { openExternalComplianceUrl } from "../services/aiConsent";

const CATEGORIES: AIReportCategory[] = [
  "offensive_harmful",
  "inaccurate_hallucinated",
  "inappropriate_study",
  "other",
];

export default function ReportAIContentModal() {
  const [request, setRequest] = useState<OpenAIReportModalDetail | null>(null);
  const [category, setCategory] = useState<AIReportCategory>("inaccurate_hallucinated");
  const [details, setDetails] = useState("");
  const [dismissOutput, setDismissOutput] = useState(false);
  const [savedReportUrl, setSavedReportUrl] = useState<string | null>(null);

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const custom = event as CustomEvent<OpenAIReportModalDetail>;
      if (!custom?.detail) return;
      setRequest(custom.detail);
      setCategory("inaccurate_hallucinated");
      setDetails("");
      setDismissOutput(Boolean(custom.detail.onDismissContent));
      setSavedReportUrl(null);
    };

    window.addEventListener("oxide-open-ai-report-modal", handleOpen);
    return () => window.removeEventListener("oxide-open-ai-report-modal", handleOpen);
  }, []);

  if (!request) return null;

  const closeModal = () => {
    setRequest(null);
    setSavedReportUrl(null);
  };

  const handleSubmit = () => {
    const report = saveAIContentReport({
      feature: request.feature,
      category,
      details,
      contentPreview: request.contentPreview,
    });
    if (dismissOutput && request.onDismissContent) {
      try {
        request.onDismissContent();
      } catch (err) {
        console.warn("Failed to dismiss reported AI output:", err);
      }
    }
    setSavedReportUrl(buildGitHubReportUrl(report));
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
        zIndex: 1210,
        padding: "20px",
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-ai-title"
      onClick={closeModal}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "490px",
          borderRadius: "14px",
          backgroundColor: "var(--bg-primary)",
          border: "1px solid var(--border-color)",
          boxShadow: "0 20px 48px rgba(0, 0, 0, 0.35)",
          overflow: "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 20px",
            borderBottom: "1px solid var(--border-color)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Flag size={18} style={{ color: "var(--danger-color)" }} />
            <h3 id="report-ai-title" style={{ margin: 0, fontSize: "1.02rem", fontWeight: 700 }}>
              Report AI Output
            </h3>
          </div>
          <button type="button" className="theme-toggle-btn" onClick={closeModal} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: "18px 20px", display: "flex", flexDirection: "column", gap: "12px", fontSize: "0.88rem" }}>
          {savedReportUrl ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--success-color)", fontWeight: 700 }}>
                <CheckCircle2 size={18} />
                <span>Report saved locally on your device.</span>
              </div>
              <p style={{ margin: 0, color: "var(--text-secondary)", lineHeight: 1.5 }}>
                You can review or clear saved reports under <strong>Settings → Privacy &amp; Legal</strong>.
                If you would also like to notify the developer, open a pre-filled issue on GitHub below
                (you can review and edit it before submitting).
              </p>
              <button
                type="button"
                className="notion-btn secondary"
                style={{ alignSelf: "flex-start", gap: "6px" }}
                onClick={() => openExternalComplianceUrl(savedReportUrl)}
              >
                <ExternalLink size={14} /> Send Report on GitHub
              </button>
            </div>
          ) : (
            <>
              <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)" }}>
                Feature: <strong style={{ color: "var(--text-primary)" }}>{request.feature}</strong>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label htmlFor="ai-report-category" style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                  Reason
                </label>
                <select
                  id="ai-report-category"
                  className="notion-input"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as AIReportCategory)}
                >
                  {CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {AI_REPORT_CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label htmlFor="ai-report-details" style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                  Optional details
                </label>
                <textarea
                  id="ai-report-details"
                  className="notion-input"
                  rows={3}
                  placeholder="Describe what was wrong or harmful (do not include API keys or passwords)..."
                  value={details}
                  onChange={(e) => setDetails(e.target.value)}
                  style={{ resize: "vertical", fontFamily: "inherit" }}
                />
              </div>

              {request.onDismissContent && (
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    fontSize: "0.84rem",
                    color: "var(--text-primary)",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={dismissOutput}
                    onChange={(e) => setDismissOutput(e.target.checked)}
                  />
                  <span>Hide / discard this AI output now</span>
                </label>
              )}
            </>
          )}
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: "8px",
            padding: "14px 20px",
            borderTop: "1px solid var(--border-color)",
            backgroundColor: "var(--bg-secondary)",
          }}
        >
          {savedReportUrl ? (
            <button type="button" className="notion-btn primary" onClick={closeModal}>
              Done
            </button>
          ) : (
            <>
              <button type="button" className="notion-btn secondary" onClick={closeModal}>
                Cancel
              </button>
              <button type="button" className="notion-btn danger" onClick={handleSubmit} style={{ gap: "6px" }}>
                <Flag size={14} /> Save Report
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
