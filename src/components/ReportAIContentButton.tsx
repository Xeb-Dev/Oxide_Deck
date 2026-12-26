import { Flag } from "lucide-react";
import { openAIContentReportModal } from "../services/aiSafety";

interface ReportAIContentButtonProps {
  feature: string;
  contentPreview?: string;
  onDismissContent?: () => void;
  compact?: boolean;
  label?: string;
  style?: React.CSSProperties;
}

export default function ReportAIContentButton({
  feature,
  contentPreview,
  onDismissContent,
  compact = false,
  label = "Report AI Output",
  style,
}: ReportAIContentButtonProps) {
  return (
    <button
      type="button"
      className="notion-btn ghost"
      title={`Report inaccurate, offensive, or inappropriate AI output (${feature})`}
      onClick={(e) => {
        e.stopPropagation();
        openAIContentReportModal({ feature, contentPreview, onDismissContent });
      }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "5px",
        fontSize: compact ? "0.72rem" : "0.78rem",
        padding: compact ? "3px 7px" : "4px 10px",
        color: "var(--text-muted)",
        border: "1px solid transparent",
        borderRadius: "6px",
        ...style,
      }}
    >
      <Flag size={compact ? 11 : 13} />
      <span>{label}</span>
    </button>
  );
}
