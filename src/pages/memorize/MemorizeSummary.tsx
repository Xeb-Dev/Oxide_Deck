import { Award, Zap, Clock, RotateCcw, CheckCircle2, AlertTriangle } from "lucide-react";

export interface SessionStats {
  accuracyPct: number;
  maxStreak: number;
  timeSpentSeconds: number;
  itemsMastered: number;
  totalItems: number;
  weakItemIds?: string[];
  fsrsUpdatedCount?: number;
}

interface MemorizeSummaryProps {
  title: string;
  modeLabel: string;
  stats: SessionStats;
  onRetryAll: () => void;
  onDrillWeakSpots?: () => void;
  onExit: () => void;
}

export default function MemorizeSummary({
  title,
  modeLabel,
  stats,
  onRetryAll,
  onDrillWeakSpots,
  onExit,
}: MemorizeSummaryProps) {
  const formatTime = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const remainder = secs % 60;
    if (mins === 0) return `${remainder}s`;
    return `${mins}m ${remainder}s`;
  };

  const hasWeakSpots = Boolean(stats.weakItemIds && stats.weakItemIds.length > 0);

  return (
    <div className="memorize-summary-container">
      <div className="summary-card">
        {/* Celebration Header */}
        <div style={{ textAlign: "center", marginBottom: "20px" }}>
          <div className="summary-trophy-badge">
            <Award size={36} color="var(--accent-color)" />
          </div>
          <span style={{ fontSize: "0.85rem", textTransform: "uppercase", fontWeight: 700, color: "var(--accent-color)" }}>
            Session Completed!
          </span>
          <h2 style={{ margin: "6px 0 4px 0", fontSize: "1.6rem", fontWeight: 800 }}>
            {title}
          </h2>
          <span style={{ fontSize: "0.88rem", color: "var(--text-secondary)" }}>
            Method: {modeLabel}
          </span>
        </div>

        {/* Metrics Grid */}
        <div className="summary-metrics-grid">
          <div className="summary-metric-box">
            <span className="metric-label">Accuracy</span>
            <span className="metric-value" style={{ color: stats.accuracyPct >= 80 ? "var(--success-color)" : "var(--accent-color)" }}>
              {stats.accuracyPct}%
            </span>
          </div>

          <div className="summary-metric-box">
            <span className="metric-label">Max Streak</span>
            <span className="metric-value" style={{ color: "var(--warning-color)" }}>
              <Zap size={18} style={{ display: "inline", verticalAlign: "middle", marginRight: "2px" }} />
              {stats.maxStreak}x
            </span>
          </div>

          <div className="summary-metric-box">
            <span className="metric-label">Time Elapsed</span>
            <span className="metric-value">
              <Clock size={16} style={{ display: "inline", verticalAlign: "middle", marginRight: "4px" }} />
              {formatTime(stats.timeSpentSeconds)}
            </span>
          </div>

          <div className="summary-metric-box">
            <span className="metric-label">Mastered</span>
            <span className="metric-value">
              {stats.itemsMastered} / {stats.totalItems}
            </span>
          </div>
        </div>

        {/* Weak spots banner */}
        {hasWeakSpots && (
          <div style={{ margin: "20px 0", padding: "12px 16px", borderRadius: "8px", backgroundColor: "rgba(245, 158, 11, 0.1)", border: "1px solid rgba(245, 158, 11, 0.3)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <AlertTriangle size={18} color="var(--warning-color)" />
              <span style={{ fontSize: "0.88rem", color: "var(--text-primary)" }}>
                You have {stats.weakItemIds?.length} card(s) that need extra review.
              </span>
            </div>
            {onDrillWeakSpots && (
              <button
                className="notion-btn"
                style={{ fontSize: "0.82rem", padding: "6px 12px", whiteSpace: "nowrap" }}
                onClick={onDrillWeakSpots}
              >
                Drill Weak Spots
              </button>
            )}
          </div>
        )}

        {/* FSRS Schedule Update Confirmation */}
        {stats.fsrsUpdatedCount !== undefined && stats.fsrsUpdatedCount > 0 && (
          <div
            style={{
              margin: "16px 0 0 0",
              padding: "10px 14px",
              borderRadius: "8px",
              backgroundColor: "rgba(16, 185, 129, 0.1)",
              border: "1px solid rgba(16, 185, 129, 0.3)",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              fontSize: "0.85rem",
              color: "var(--text-primary)",
            }}
          >
            <CheckCircle2 size={16} color="var(--success-color)" />
            <span>
              Updated spaced repetition (FSRS) schedule for{" "}
              <strong>{stats.fsrsUpdatedCount}</strong>{" "}
              {stats.fsrsUpdatedCount === 1 ? "card" : "cards"}.
            </span>
          </div>
        )}

        {/* Action Controls */}
        <div style={{ display: "flex", gap: "12px", marginTop: "24px" }}>
          <button
            className="notion-btn secondary"
            style={{ flex: 1, padding: "10px", display: "flex", justifyContent: "center", alignItems: "center", gap: "6px" }}
            onClick={onRetryAll}
          >
            <RotateCcw size={15} /> Play Again
          </button>
          <button
            className="notion-btn"
            style={{ flex: 1, padding: "10px", display: "flex", justifyContent: "center", alignItems: "center", gap: "6px" }}
            onClick={onExit}
          >
            <CheckCircle2 size={16} /> Finish & Return
          </button>
        </div>
      </div>
    </div>
  );
}
