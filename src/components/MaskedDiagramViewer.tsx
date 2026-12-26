import React, { useRef, useState } from "react";
import { useResolvedMediaUrl } from "../services/mediaService";
import type { DiagramLabel } from "../services/db";
import { X, Check } from "lucide-react";

interface MaskedDiagramViewerProps {
  src?: string | null;
  alt?: string;
  labels: DiagramLabel[];
  mode: "study" | "edit" | "preview";
  /** 1-based label number currently focused/selected */
  activeLabelNumber?: number | null;
  /** Set of 1-based label numbers that the user answered correctly */
  solvedLabelNumbers?: Set<number>;
  /** Set of 1-based label numbers revealed via hint/show-answer */
  revealedLabelNumbers?: Set<number>;
  onSelectLabel?: (labelNumber: number) => void;
  /** Called in 'edit' mode when user finishes drawing a new [ymin, xmin, ymax, xmax] box */
  onAddBox?: (box_2d: [number, number, number, number]) => void;
  /** Called in 'edit' mode when user moves an existing box */
  onUpdateBox?: (labelId: string, box_2d: [number, number, number, number]) => void;
  /** Called in 'edit' mode when user removes a box/label */
  onDeleteLabel?: (labelId: string) => void;
  maxHeight?: number | string;
}

export default function MaskedDiagramViewer({
  src,
  alt = "Diagram",
  labels,
  mode,
  activeLabelNumber = null,
  solvedLabelNumbers,
  revealedLabelNumbers,
  onSelectLabel,
  onAddBox,
  onUpdateBox,
  onDeleteLabel,
  maxHeight = 460,
}: MaskedDiagramViewerProps) {
  const resolvedSrc = useResolvedMediaUrl(src);
  const surfaceRef = useRef<HTMLDivElement>(null);

  // Drawing a brand new mask box in 'edit' mode
  const [draftBox, setDraftBox] = useState<[number, number, number, number] | null>(null);
  const drawStartRef = useRef<{ xNorm: number; yNorm: number; pointerId: number } | null>(null);

  // Dragging an existing mask box in 'edit' mode
  const moveRef = useRef<{
    labelId: string;
    pointerId: number;
    startXNorm: number;
    startYNorm: number;
    origBox: [number, number, number, number];
  } | null>(null);

  if (!resolvedSrc) {
    return null;
  }

  const clientToNorm = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const el = surfaceRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1000, Math.round(((clientX - rect.left) / rect.width) * 1000)));
    const y = Math.max(0, Math.min(1000, Math.round(((clientY - rect.top) / rect.height) * 1000)));
    return { x, y };
  };

  const handleSurfacePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== "edit" || !onAddBox || e.button !== 0) return;
    // Ignore if user clicked on an existing box or button
    if ((e.target as HTMLElement).closest("[data-diagram-box]")) return;

    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawStartRef.current = { xNorm: pt.x, yNorm: pt.y, pointerId: e.pointerId };
    setDraftBox([pt.y, pt.x, pt.y, pt.x]);
  };

  const handleSurfacePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== "edit") return;

    if (drawStartRef.current && e.pointerId === drawStartRef.current.pointerId) {
      const pt = clientToNorm(e.clientX, e.clientY);
      if (!pt) return;
      const { xNorm, yNorm } = drawStartRef.current;
      const ymin = Math.min(yNorm, pt.y);
      const xmin = Math.min(xNorm, pt.x);
      const ymax = Math.max(yNorm, pt.y);
      const xmax = Math.max(xNorm, pt.x);
      setDraftBox([ymin, xmin, ymax, xmax]);
    }
  };

  const finishSurfaceDraw = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawStartRef.current || e.pointerId !== drawStartRef.current.pointerId) return;
    drawStartRef.current = null;
    if (draftBox && onAddBox) {
      const [ymin, xmin, ymax, xmax] = draftBox;
      // Require a minimum drag size (~1.5% width & height); if user just clicked, create a sensible default box around click
      if (ymax - ymin >= 14 && xmax - xmin >= 20) {
        onAddBox([ymin, xmin, ymax, xmax]);
      } else if (ymax - ymin < 6 && xmax - xmin < 6) {
        const halfH = 22;
        const halfW = 65;
        const cy = ymin;
        const cx = xmin;
        onAddBox([
          Math.max(0, cy - halfH),
          Math.max(0, cx - halfW),
          Math.min(1000, cy + halfH),
          Math.min(1000, cx + halfW),
        ]);
      }
    }
    setDraftBox(null);
  };

  const handleBoxPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    lbl: DiagramLabel
  ) => {
    e.stopPropagation();
    onSelectLabel?.(lbl.number);

    if (mode !== "edit" || !onUpdateBox || !lbl.box_2d || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;

    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    moveRef.current = {
      labelId: lbl.id,
      pointerId: e.pointerId,
      startXNorm: pt.x,
      startYNorm: pt.y,
      origBox: [...lbl.box_2d] as [number, number, number, number],
    };
  };

  const handleBoxPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== "edit" || !moveRef.current || !onUpdateBox) return;
    if (e.pointerId !== moveRef.current.pointerId) return;

    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;

    const dx = pt.x - moveRef.current.startXNorm;
    const dy = pt.y - moveRef.current.startYNorm;
    const [oy1, ox1, oy2, ox2] = moveRef.current.origBox;
    const h = oy2 - oy1;
    const w = ox2 - ox1;

    const ny1 = Math.max(0, Math.min(1000 - h, oy1 + dy));
    const nx1 = Math.max(0, Math.min(1000 - w, ox1 + dx));
    onUpdateBox(moveRef.current.labelId, [ny1, nx1, ny1 + h, nx1 + w]);
  };

  const handleBoxPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (moveRef.current && e.pointerId === moveRef.current.pointerId) {
      moveRef.current = null;
    }
  };

  const positionedLabels = labels.filter(
    (l): l is DiagramLabel & { box_2d: [number, number, number, number] } =>
      Array.isArray(l.box_2d) && l.box_2d.length === 4
  );

  return (
    <div
      style={{
        width: "100%",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        backgroundColor: "#ffffff",
        border: "1px solid var(--border-color)",
        borderRadius: "10px",
        padding: "12px",
        overflow: "hidden",
      }}
    >
      <div
        ref={surfaceRef}
        onPointerDown={handleSurfacePointerDown}
        onPointerMove={handleSurfacePointerMove}
        onPointerUp={finishSurfaceDraw}
        onLostPointerCapture={() => {
          drawStartRef.current = null;
          setDraftBox(null);
        }}
        style={{
          position: "relative",
          display: "inline-block",
          maxWidth: "100%",
          lineHeight: 0,
          cursor: mode === "edit" ? "crosshair" : "default",
          touchAction: mode === "edit" ? "none" : "auto",
          WebkitUserSelect: "none",
          userSelect: "none",
        }}
      >
        <img
          src={resolvedSrc}
          alt={alt}
          draggable={false}
          style={{
            display: "block",
            maxWidth: "100%",
            maxHeight: typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight,
            width: "auto",
            height: "auto",
            borderRadius: "6px",
            pointerEvents: "none",
          }}
        />

        {/* Render each label bounding box */}
        {positionedLabels.map((lbl) => {
          const [ymin, xmin, ymax, xmax] = lbl.box_2d;
          const isActive = activeLabelNumber === lbl.number;
          const isSolved = Boolean(solvedLabelNumbers?.has(lbl.number));
          const isRevealed = Boolean(revealedLabelNumbers?.has(lbl.number));
          const isUnmaskedInStudy = mode === "study" && (isSolved || isRevealed);
          const showFilledTextOverlay =
            Boolean(lbl.auto_filled && lbl.text) &&
            (isUnmaskedInStudy || mode === "edit" || mode === "preview");

          let bg = "#1e293b";
          let border = "2px solid #475569";
          let badgeBg = "#334155";

          if (mode === "edit" || mode === "preview") {
            bg = showFilledTextOverlay
              ? "rgba(255, 255, 255, 0.93)"
              : isActive
              ? "rgba(35, 131, 226, 0.28)"
              : "rgba(15, 23, 42, 0.62)";
            border = isActive ? "2px solid var(--accent-color)" : "1.5px solid #2383e2";
            badgeBg = "var(--accent-color)";
          } else if (isSolved) {
            bg = showFilledTextOverlay ? "rgba(236, 253, 245, 0.95)" : "rgba(16, 185, 129, 0.16)";
            border = "2px solid #10b981";
            badgeBg = "#10b981";
          } else if (isRevealed) {
            bg = showFilledTextOverlay ? "rgba(255, 251, 235, 0.95)" : "rgba(245, 158, 11, 0.18)";
            border = "2px solid #f59e0b";
            badgeBg = "#f59e0b";
          } else if (isActive) {
            bg = "#1e3a8a";
            border = "2.5px solid #3b82f6";
            badgeBg = "#2563eb";
          }

          return (
            <div
              key={lbl.id}
              data-diagram-box="true"
              onPointerDown={(e) => handleBoxPointerDown(e, lbl)}
              onPointerMove={handleBoxPointerMove}
              onPointerUp={handleBoxPointerUp}
              onLostPointerCapture={handleBoxPointerUp}
              title={
                mode === "edit" || mode === "preview"
                  ? `#${lbl.number}: ${lbl.text}${lbl.auto_filled ? " (AI Auto-Filled)" : ""}`
                  : isUnmaskedInStudy
                  ? `#${lbl.number}: ${lbl.text}`
                  : `Label #${lbl.number} — Click to type answer`
              }
              style={{
                position: "absolute",
                top: `${ymin / 10}%`,
                left: `${xmin / 10}%`,
                minHeight: `${Math.max(2.4, (ymax - ymin) / 10)}%`,
                minWidth: `${Math.max(3.6, (xmax - xmin) / 10)}%`,
                height: showFilledTextOverlay ? "auto" : `${Math.max(2.4, (ymax - ymin) / 10)}%`,
                width: showFilledTextOverlay ? "auto" : `${Math.max(3.6, (xmax - xmin) / 10)}%`,
                padding: showFilledTextOverlay ? "3px 7px" : undefined,
                backgroundColor: bg,
                border,
                borderRadius: "5px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: mode === "edit" ? "grab" : "pointer",
                boxShadow: isActive ? "0 0 0 3px rgba(59, 130, 246, 0.35)" : "0 1px 4px rgba(0,0,0,0.22)",
                transition: mode === "edit" ? "none" : "all 0.16s ease",
                zIndex: isActive ? 6 : 3,
                touchAction: mode === "edit" ? "none" : "manipulation",
              }}
            >
              {/* Rendered auto-filled label text when underlying diagram was blank */}
              {showFilledTextOverlay && (
                <span
                  style={{
                    color: "#0f172a",
                    fontSize: "0.72rem",
                    fontWeight: 700,
                    lineHeight: 1.15,
                    whiteSpace: "nowrap",
                    pointerEvents: "none",
                  }}
                >
                  {lbl.text}
                </span>
              )}

              {/* Number Badge */}
              <span
                style={{
                  position: isUnmaskedInStudy || mode === "edit" || mode === "preview" ? "absolute" : "static",
                  top: isUnmaskedInStudy || mode === "edit" || mode === "preview" ? "-10px" : undefined,
                  left: isUnmaskedInStudy || mode === "edit" || mode === "preview" ? "-8px" : undefined,
                  backgroundColor: badgeBg,
                  color: "#ffffff",
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  lineHeight: 1,
                  padding: "3px 6px",
                  borderRadius: "999px",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "3px",
                  boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                  pointerEvents: "none",
                  whiteSpace: "nowrap",
                }}
              >
                #{lbl.number}
                {isSolved && <Check size={10} />}
              </span>

              {/* Delete handle in edit mode */}
              {mode === "edit" && onDeleteLabel && (
                <button
                  type="button"
                  aria-label={`Remove label #${lbl.number}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteLabel(lbl.id);
                  }}
                  style={{
                    position: "absolute",
                    top: "-9px",
                    right: "-9px",
                    width: "18px",
                    height: "18px",
                    borderRadius: "50%",
                    border: "none",
                    backgroundColor: "#ef4444",
                    color: "#fff",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    padding: 0,
                    boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                  }}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}

        {/* Active Draft Box being drawn */}
        {draftBox && (
          <div
            style={{
              position: "absolute",
              top: `${draftBox[0] / 10}%`,
              left: `${draftBox[1] / 10}%`,
              height: `${(draftBox[2] - draftBox[0]) / 10}%`,
              width: `${(draftBox[3] - draftBox[1]) / 10}%`,
              backgroundColor: "rgba(35, 131, 226, 0.28)",
              border: "2px dashed var(--accent-color)",
              borderRadius: "4px",
              pointerEvents: "none",
              zIndex: 10,
            }}
          />
        )}
      </div>
    </div>
  );
}
