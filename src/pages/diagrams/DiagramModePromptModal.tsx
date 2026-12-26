import { useState } from "react";
import { X, Tag, Pencil, Sparkles, Shuffle, Play } from "lucide-react";

export type DiagramMemorizeMode = "words" | "drawing";

export interface DiagramSessionConfig {
  mode: DiagramMemorizeMode;
  shuffle: boolean;
  updateFsrs: boolean;
}

interface DiagramModePromptModalProps {
  isOpen: boolean;
  deckName: string;
  diagramCount: number;
  onClose: () => void;
  onStart: (config: DiagramSessionConfig) => void;
}

export default function DiagramModePromptModal({
  isOpen,
  deckName,
  diagramCount,
  onClose,
  onStart,
}: DiagramModePromptModalProps) {
  const [selectedMode, setSelectedMode] = useState<DiagramMemorizeMode>("words");
  const [shuffle, setShuffle] = useState(true);
  const [updateFsrs, setUpdateFsrs] = useState(true);

  if (!isOpen) return null;

  return (
    <div className="notion-modal-overlay" onClick={onClose}>
      <div
        className="notion-modal"
        style={{ maxWidth: "600px", width: "94vw" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="notion-modal-header">
          <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
            <span
              style={{
                fontSize: "0.72rem",
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
                color: "var(--accent-color)",
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
              }}
            >
              <Sparkles size={12} /> Memorise Diagrams
            </span>
            <span className="notion-modal-title">
              How would you like to memorise "{deckName}"?
            </span>
          </div>
          <button type="button" className="theme-toggle-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="notion-modal-content" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--text-secondary)" }}>
            Choose whether you want to recall <strong>purely the words (labels)</strong> on the diagram or recreate <strong>the drawing itself</strong> ({diagramCount} diagram{diagramCount === 1 ? "" : "s"} in deck):
          </p>

          {/* Choice Cards */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: "12px" }}>
            {/* Option 1: Purely the Words */}
            <button
              type="button"
              onClick={() => setSelectedMode("words")}
              style={{
                textAlign: "left",
                padding: "16px",
                borderRadius: "10px",
                border:
                  selectedMode === "words"
                    ? "2px solid var(--accent-color)"
                    : "1px solid var(--border-color)",
                backgroundColor:
                  selectedMode === "words" ? "var(--accent-light)" : "var(--bg-secondary)",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                transition: "all 0.15s ease",
                color: "var(--text-primary)",
              }}
            >
              <div
                style={{
                  width: "40px",
                  height: "40px",
                  borderRadius: "8px",
                  backgroundColor: "rgba(35, 131, 226, 0.14)",
                  color: "var(--accent-color)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Tag size={20} />
              </div>
              <div style={{ fontWeight: 700, fontSize: "1rem" }}>🏷️ Purely the Words</div>
              <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", lineHeight: 1.45 }}>
                View the diagram with all labels masked behind numbered boxes (<strong>#1, #2, ...</strong>) and re-enter the exact name of every label.
              </div>
            </button>

            {/* Option 2: The Drawing */}
            <button
              type="button"
              onClick={() => setSelectedMode("drawing")}
              style={{
                textAlign: "left",
                padding: "16px",
                borderRadius: "10px",
                border:
                  selectedMode === "drawing"
                    ? "2px solid var(--accent-color)"
                    : "1px solid var(--border-color)",
                backgroundColor:
                  selectedMode === "drawing" ? "var(--accent-light)" : "var(--bg-secondary)",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                transition: "all 0.15s ease",
                color: "var(--text-primary)",
              }}
            >
              <div
                style={{
                  width: "40px",
                  height: "40px",
                  borderRadius: "8px",
                  backgroundColor: "rgba(139, 92, 246, 0.14)",
                  color: "#8b5cf6",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Pencil size={20} />
              </div>
              <div style={{ fontWeight: 700, fontSize: "1rem" }}>✏️ The Drawing (+ Labels)</div>
              <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", lineHeight: 1.45 }}>
                Draw the diagram on-screen (and drag labels onto your sketch) or snap a photo of your paper drawing, and have Vision AI compare it against your notes!
              </div>
            </button>
          </div>

          {/* Session Options */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "16px",
              padding: "12px 14px",
              borderRadius: "8px",
              backgroundColor: "var(--bg-secondary)",
              border: "1px solid var(--border-color)",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.84rem", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={shuffle}
                onChange={(e) => setShuffle(e.target.checked)}
              />
              <Shuffle size={14} color="var(--text-secondary)" />
              <span>Shuffle diagram order</span>
            </label>

            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.84rem", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={updateFsrs}
                onChange={(e) => setUpdateFsrs(e.target.checked)}
              />
              <span>Update FSRS spaced repetition schedule</span>
            </label>
          </div>
        </div>

        <div className="notion-modal-footer">
          <button type="button" className="notion-btn secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="notion-btn"
            onClick={() => onStart({ mode: selectedMode, shuffle, updateFsrs })}
          >
            <Play size={15} /> Start{" "}
            {selectedMode === "words" ? "Words (Labels) Mode" : "Drawing + AI Check Mode"}
          </button>
        </div>
      </div>
    </div>
  );
}
