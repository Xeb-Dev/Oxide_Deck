export type AIReportCategory =
  | "offensive_harmful"
  | "inaccurate_hallucinated"
  | "inappropriate_study"
  | "other";

export interface AIContentReport {
  id: string;
  timestamp: string;
  feature: string;
  category: AIReportCategory;
  details: string;
  excerpt: string;
}

export interface OpenAIReportModalDetail {
  feature: string;
  contentPreview?: string;
  onDismissContent?: () => void;
}

export const AI_REPORT_STORAGE_KEY = "oxide_deck_ai_safety_reports_v1";
const MAX_STORED_REPORTS = 50;

export const AI_REPORT_CATEGORY_LABELS: Record<AIReportCategory, string> = {
  offensive_harmful: "Offensive or harmful content",
  inaccurate_hallucinated: "Inaccurate or hallucinated information",
  inappropriate_study: "Inappropriate for study",
  other: "Other",
};

function sanitizeExcerpt(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]")
    .replace(/gsk_[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);
}

export function getAIContentReports(): AIContentReport[] {
  try {
    const raw = localStorage.getItem(AI_REPORT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveAIContentReport(input: {
  feature: string;
  category: AIReportCategory;
  details: string;
  contentPreview?: string;
}): AIContentReport {
  const report: AIContentReport = {
    id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `rpt-${Date.now()}`,
    timestamp: new Date().toISOString(),
    feature: input.feature || "AI Output",
    category: input.category,
    details: sanitizeExcerpt(input.details),
    excerpt: sanitizeExcerpt(input.contentPreview),
  };

  const existing = getAIContentReports();
  const updated = [report, ...existing].slice(0, MAX_STORED_REPORTS);
  try {
    localStorage.setItem(AI_REPORT_STORAGE_KEY, JSON.stringify(updated));
  } catch (err) {
    console.warn("Failed to persist AI content report:", err);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("oxide-ai-reports-changed", { detail: updated.length }));
  }
  return report;
}

export function clearAIContentReports(): void {
  try {
    localStorage.removeItem(AI_REPORT_STORAGE_KEY);
  } catch (err) {
    console.warn("Failed to clear AI content reports:", err);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("oxide-ai-reports-changed", { detail: 0 }));
  }
}

export function openAIContentReportModal(detail: OpenAIReportModalDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OpenAIReportModalDetail>("oxide-open-ai-report-modal", {
      detail,
    })
  );
}

export function buildGitHubReportUrl(report: AIContentReport): string {
  const categoryLabel = AI_REPORT_CATEGORY_LABELS[report.category];
  const title = `[AI Safety Report] ${report.feature} - ${categoryLabel}`;
  const bodyLines = [
    "### AI Content Safety Report",
    `- **Feature:** ${report.feature}`,
    `- **Category:** ${categoryLabel}`,
    `- **Timestamp:** ${report.timestamp}`,
    "",
    "### Details",
    report.details || "_(No additional details provided)_",
    "",
    "### Sanitized Excerpt",
    report.excerpt ? `> ${report.excerpt}` : "_(None attached)_",
  ];
  const params = new URLSearchParams({
    title,
    body: bodyLines.join("\n"),
    labels: "ai-safety",
  });
  return `https://github.com/Xeb-Dev/oxide_deck/issues/new?${params.toString()}`;
}
