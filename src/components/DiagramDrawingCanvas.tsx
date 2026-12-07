import React, { useRef, useState, useEffect, useImperativeHandle, forwardRef } from "react";
import { Pencil, Eraser, MoveUpRight, Undo2, Redo2, Trash2 } from "lucide-react";

export interface DiagramDrawingCanvasHandle {
  exportWebP: () => string | null;
  clear: () => void;
  hasContent: () => boolean;
}

interface DiagramDrawingCanvasProps {
  height?: number;
  onChangeHasContent?: (hasContent: boolean) => void;
}

type DrawTool = "pen" | "arrow" | "eraser";

const COLORS = [
  { label: "Ink Black", value: "#1e293b" },
  { label: "Cobalt Blue", value: "#2563eb" },
  { label: "Crimson Red", value: "#dc2626" },
  { label: "Emerald Green", value: "#059669" },
  { label: "Amber Orange", value: "#d97706" },
  { label: "Royal Purple", value: "#7c3aed" },
];

const SIZES = [
  { label: "Fine", value: 2.5 },
  { label: "Medium", value: 4.5 },
  { label: "Bold", value: 8 },
];

const DiagramDrawingCanvas = forwardRef<DiagramDrawingCanvasHandle, DiagramDrawingCanvasProps>(
  ({ height = 360, onChangeHasContent }, ref) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [tool, setTool] = useState<DrawTool>("pen");
    const [color, setColor] = useState<string>("#1e293b");
    const [strokeWidth, setStrokeWidth] = useState<number>(4.5);

    const [history, setHistory] = useState<ImageData[]>([]);
    const [redoStack, setRedoStack] = useState<ImageData[]>([]);
    const [hasDrawn, setHasDrawn] = useState(false);

    const drawingRef = useRef<{
      active: boolean;
      pointerId: number;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      snapshotBeforeShape?: ImageData;
    }>({
      active: false,
      pointerId: -1,
      startX: 0,
      startY: 0,
      lastX: 0,
      lastY: 0,
    });

    // Initialize white canvas at internal resolution 960 x 600
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = 960;
      canvas.height = 600;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const initial = ctx.getImageData(0, 0, canvas.width, canvas.height);
      setHistory([initial]);
      setRedoStack([]);
      setHasDrawn(false);
      onChangeHasContent?.(false);
    }, []);

    const updateHasContent = (val: boolean) => {
      setHasDrawn(val);
      onChangeHasContent?.(val);
    };

    useImperativeHandle(ref, () => ({
      exportWebP: () => {
        const canvas = canvasRef.current;
        if (!canvas || !hasDrawn) return null;
        return canvas.toDataURL("image/webp", 0.9);
      },
      clear: () => handleClear(),
      hasContent: () => hasDrawn,
    }));

    const getCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current!;
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY,
      };
    };

    const drawArrow = (
      ctx: CanvasRenderingContext2D,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      strokeColor: string,
      width: number
    ) => {
      const headLen = Math.max(12, width * 3.2);
      const angle = Math.atan2(y2 - y1, x2 - x1);

      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.fillStyle = strokeColor;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // Arrowhead
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(
        x2 - headLen * Math.cos(angle - Math.PI / 6),
        y2 - headLen * Math.sin(angle - Math.PI / 6)
      );
      ctx.lineTo(
        x2 - headLen * Math.cos(angle + Math.PI / 6),
        y2 - headLen * Math.sin(angle + Math.PI / 6)
      );
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);

      const { x, y } = getCanvasCoords(e);
      drawingRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: x,
        startY: y,
        lastX: x,
        lastY: y,
        snapshotBeforeShape:
          tool === "arrow" ? ctx.getImageData(0, 0, canvas.width, canvas.height) : undefined,
      };

      if (tool !== "arrow") {
        ctx.save();
        ctx.strokeStyle = tool === "eraser" ? "#ffffff" : color;
        ctx.fillStyle = tool === "eraser" ? "#ffffff" : color;
        const effectiveWidth = tool === "eraser" ? strokeWidth * 4 : strokeWidth;
        ctx.beginPath();
        ctx.arc(x, y, effectiveWidth / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!drawingRef.current.active || e.pointerId !== drawingRef.current.pointerId) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      const { x, y } = getCanvasCoords(e);

      if (tool === "arrow") {
        if (drawingRef.current.snapshotBeforeShape) {
          ctx.putImageData(drawingRef.current.snapshotBeforeShape, 0, 0);
        }
        drawArrow(ctx, drawingRef.current.startX, drawingRef.current.startY, x, y, color, strokeWidth);
      } else {
        ctx.save();
        ctx.strokeStyle = tool === "eraser" ? "#ffffff" : color;
        ctx.lineWidth = tool === "eraser" ? strokeWidth * 4 : strokeWidth;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(drawingRef.current.lastX, drawingRef.current.lastY);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.restore();
      }

      drawingRef.current.lastX = x;
      drawingRef.current.lastY = y;
    };

    const commitStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!drawingRef.current.active || e.pointerId !== drawingRef.current.pointerId) return;
      drawingRef.current.active = false;

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
      setHistory((prev) => [...prev.slice(-24), snap]);
      setRedoStack([]);
      updateHasContent(true);
    };

    const handleUndo = () => {
      if (history.length <= 1) return;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d", { willReadFrequently: true });
      if (!canvas || !ctx) return;

      const current = history[history.length - 1];
      const nextHistory = history.slice(0, -1);
      const previous = nextHistory[nextHistory.length - 1];
      ctx.putImageData(previous, 0, 0);
      setHistory(nextHistory);
      setRedoStack((r) => [current, ...r]);
      updateHasContent(nextHistory.length > 1);
    };

    const handleRedo = () => {
      if (redoStack.length === 0) return;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d", { willReadFrequently: true });
      if (!canvas || !ctx) return;

      const [nextSnap, ...restRedo] = redoStack;
      ctx.putImageData(nextSnap, 0, 0);
      setHistory((h) => [...h, nextSnap]);
      setRedoStack(restRedo);
      updateHasContent(true);
    };

    const handleClear = () => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d", { willReadFrequently: true });
      if (!canvas || !ctx) return;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const blank = ctx.getImageData(0, 0, canvas.width, canvas.height);
      setHistory([blank]);
      setRedoStack([]);
      updateHasContent(false);
    };

    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "10px",
          border: "1px solid var(--border-color)",
          borderRadius: "10px",
          padding: "12px",
          backgroundColor: "var(--bg-secondary)",
        }}
      >
        {/* Toolbar */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
          }}
        >
          {/* Tool Buttons */}
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <button
              type="button"
              className={`notion-btn ${tool === "pen" ? "" : "secondary"}`}
              style={{ padding: "5px 10px", fontSize: "0.78rem" }}
              onClick={() => setTool("pen")}
              title="Freehand Pen"
            >
              <Pencil size={14} /> Pen
            </button>
            <button
              type="button"
              className={`notion-btn ${tool === "arrow" ? "" : "secondary"}`}
              style={{ padding: "5px 10px", fontSize: "0.78rem" }}
              onClick={() => setTool("arrow")}
              title="Draw Straight Arrow / Connector"
            >
              <MoveUpRight size={14} /> Arrow
            </button>
            <button
              type="button"
              className={`notion-btn ${tool === "eraser" ? "" : "secondary"}`}
              style={{ padding: "5px 10px", fontSize: "0.78rem" }}
              onClick={() => setTool("eraser")}
              title="Eraser"
            >
              <Eraser size={14} /> Eraser
            </button>
          </div>

          {/* Colors & Stroke Width */}
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "5px" }}>
              {COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  aria-label={c.label}
                  title={c.label}
                  onClick={() => {
                    setColor(c.value);
                    if (tool === "eraser") setTool("pen");
                  }}
                  style={{
                    width: "22px",
                    height: "22px",
                    borderRadius: "50%",
                    backgroundColor: c.value,
                    border:
                      color === c.value && tool !== "eraser"
                        ? "2.5px solid var(--accent-color)"
                        : "1.5px solid rgba(0,0,0,0.2)",
                    boxShadow:
                      color === c.value && tool !== "eraser"
                        ? "0 0 0 2px var(--bg-primary)"
                        : "none",
                    cursor: "pointer",
                  }}
                />
              ))}
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "4px",
                paddingLeft: "6px",
                borderLeft: "1px solid var(--border-color)",
              }}
            >
              {SIZES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  className={`notion-btn ${strokeWidth === s.value ? "" : "secondary"}`}
                  style={{ padding: "3px 8px", fontSize: "0.72rem" }}
                  onClick={() => setStrokeWidth(s.value)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* Undo / Redo / Clear */}
          <div style={{ display: "flex", alignItems: "center", gap: "5px" }}>
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={handleUndo}
              disabled={history.length <= 1}
              title="Undo"
              aria-label="Undo stroke"
            >
              <Undo2 size={15} />
            </button>
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={handleRedo}
              disabled={redoStack.length === 0}
              title="Redo"
              aria-label="Redo stroke"
            >
              <Redo2 size={15} />
            </button>
            <button
              type="button"
              className="theme-toggle-btn"
              style={{ color: "var(--danger-color)" }}
              onClick={handleClear}
              disabled={!hasDrawn}
              title="Clear Canvas"
              aria-label="Clear canvas"
            >
              <Trash2 size={15} />
            </button>
          </div>
        </div>

        {/* Drawing Surface */}
        <div
          style={{
            position: "relative",
            width: "100%",
            borderRadius: "8px",
            border: "1.5px solid var(--border-strong)",
            backgroundColor: "#ffffff",
            overflow: "hidden",
          }}
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={commitStroke}
            onLostPointerCapture={commitStroke}
            style={{
              display: "block",
              width: "100%",
              height: `${height}px`,
              cursor: "crosshair",
              touchAction: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
            }}
          />
          {!hasDrawn && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                pointerEvents: "none",
                color: "#94a3b8",
                fontSize: "0.9rem",
                fontWeight: 500,
              }}
            >
              Sketch your diagram here using mouse, touch, or stylus...
            </div>
          )}
        </div>
      </div>
    );
  }
);

DiagramDrawingCanvas.displayName = "DiagramDrawingCanvas";

export default DiagramDrawingCanvas;
