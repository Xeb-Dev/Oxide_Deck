import React, { useRef, useState, useEffect, useImperativeHandle, forwardRef } from "react";
import {
  Pencil,
  Eraser,
  MoveUpRight,
  Undo2,
  Redo2,
  Trash2,
  GripVertical,
  Crosshair,
  Tag,
  Plus,
  X,
} from "lucide-react";

export interface DraggableBoardLabel {
  id: string;
  number: number;
  text: string;
  placed: boolean;
  /** Normalized 0..1000 center position of the pill on the canvas */
  x: number;
  y: number;
  /** Optional normalized 0..1000 target point that the callout line/dot points to */
  pointerTarget?: { x: number; y: number } | null;
}

export interface DiagramDrawingCanvasHandle {
  exportWebP: () => string | null;
  clear: () => void;
  hasContent: () => boolean;
  getSnapshot: () => ImageData | null;
  restoreSnapshot: (snapshot: ImageData | null, hasStrokes: boolean) => void;
}

interface DiagramDrawingCanvasProps {
  height?: number;
  onChangeHasContent?: (hasContent: boolean) => void;
  /** Optional interactive draggable labels for On-Screen Drawing Memorisation mode */
  boardLabels?: DraggableBoardLabel[];
  onChangeBoardLabels?: (labels: DraggableBoardLabel[]) => void;
}

type DrawTool = "pen" | "arrow" | "eraser" | "label";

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

function clampNorm(v: number, min = 30, max = 970): number {
  return Math.max(min, Math.min(max, Math.round(v)));
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

const DiagramDrawingCanvas = forwardRef<DiagramDrawingCanvasHandle, DiagramDrawingCanvasProps>(
  ({ height = 380, onChangeHasContent, boardLabels, onChangeBoardLabels }, ref) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const boardContainerRef = useRef<HTMLDivElement>(null);

    const enableLabels = Boolean(boardLabels && onChangeBoardLabels);

    const [tool, setTool] = useState<DrawTool>("pen");
    const [color, setColor] = useState<string>("#1e293b");
    const [strokeWidth, setStrokeWidth] = useState<number>(4.5);

    const [history, setHistory] = useState<ImageData[]>([]);
    const [redoStack, setRedoStack] = useState<ImageData[]>([]);
    const [hasDrawn, setHasDrawn] = useState(false);

    // Quick-type text in the top Dispenser Bar before dragging/dropping onto the board
    const [dispenserText, setDispenserText] = useState("");

    // Floating ghost state when dragging the "Drag Label onto Board" pill onto the canvas
    const [dispenserGhost, setDispenserGhost] = useState<{
      text: string;
      clientX: number;
      clientY: number;
      overBoard: boolean;
    } | null>(null);

    const dispenserDragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      moved: boolean;
    } | null>(null);

    // Live preview when using the "Place Label" canvas tool (click or click+drag pointer arrow)
    const [canvasLabelPlacementPreview, setCanvasLabelPlacementPreview] = useState<{
      pointerId: number;
      startXNorm: number;
      startYNorm: number;
      curXNorm: number;
      curYNorm: number;
    } | null>(null);

    // Dragging a placed pill or its pointer target dot inside the board
    const boardDragRef = useRef<{
      kind: "pill" | "pointer";
      labelId: string;
      pointerId: number;
      startClientX: number;
      startClientY: number;
      moved: boolean;
      focusInputOnTap: boolean;
      offsetXNorm: number;
      offsetYNorm: number;
    } | null>(null);

    const pillInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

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

    const placedLabels = (boardLabels || []).filter((l) => l.placed);
    const hasPlacedLabels = placedLabels.length > 0;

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

    useEffect(() => {
      onChangeHasContent?.(hasDrawn || hasPlacedLabels);
    }, [hasDrawn, hasPlacedLabels]);

    const updateHasContent = (val: boolean) => {
      setHasDrawn(val);
      onChangeHasContent?.(val || hasPlacedLabels);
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

    /**
     * Exports a single composite WebP containing the student's sketch + all placed
     * label callout boxes + blue pointer arrows so Vision AI compares strictly 2 pictures!
     */
    const exportCompositeWebP = (): string | null => {
      const canvas = canvasRef.current;
      if (!canvas || (!hasDrawn && !hasPlacedLabels)) return null;

      if (placedLabels.length === 0) {
        return canvas.toDataURL("image/webp", 0.92);
      }

      const outCanvas = document.createElement("canvas");
      outCanvas.width = canvas.width;
      outCanvas.height = canvas.height;
      const ctx = outCanvas.getContext("2d");
      if (!ctx) return canvas.toDataURL("image/webp", 0.92);

      // 1. Copy underlying sketch
      ctx.drawImage(canvas, 0, 0);

      // 2. Draw callout pointer arrows & target dots first (underneath label boxes)
      for (const lbl of placedLabels) {
        if (!lbl.pointerTarget) continue;
        const px = (lbl.x / 1000) * outCanvas.width;
        const py = (lbl.y / 1000) * outCanvas.height;
        const tx = (lbl.pointerTarget.x / 1000) * outCanvas.width;
        const ty = (lbl.pointerTarget.y / 1000) * outCanvas.height;

        ctx.save();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 6;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        ctx.restore();

        drawArrow(ctx, px, py, tx, ty, "#2563eb", 3);

        ctx.save();
        ctx.fillStyle = "#2563eb";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(tx, ty, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // 3. Draw each placed label callout pill
      ctx.save();
      ctx.font = "bold 16px Inter, system-ui, sans-serif";
      ctx.textBaseline = "middle";

      for (const lbl of placedLabels) {
        const px = (lbl.x / 1000) * outCanvas.width;
        const py = (lbl.y / 1000) * outCanvas.height;
        const labelText = lbl.text.trim() || "(unlabeled)";

        const textWidth = ctx.measureText(labelText).width;
        const totalW = Math.max(46, textWidth + 24);
        const totalH = 32;
        const left = Math.max(4, Math.min(outCanvas.width - totalW - 4, px - totalW / 2));
        const top = Math.max(4, Math.min(outCanvas.height - totalH - 4, py - totalH / 2));

        ctx.save();
        ctx.shadowColor = "rgba(15, 23, 42, 0.18)";
        ctx.shadowBlur = 6;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = "#ffffff";
        drawRoundedRect(ctx, left, top, totalW, totalH, 8);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2.2;
        drawRoundedRect(ctx, left, top, totalW, totalH, 8);
        ctx.stroke();

        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 15px Inter, system-ui, sans-serif";
        ctx.fillText(labelText, left + 12, top + totalH / 2);
      }
      ctx.restore();

      return outCanvas.toDataURL("image/webp", 0.92);
    };

    useImperativeHandle(ref, () => ({
      exportWebP: exportCompositeWebP,
      clear: () => handleClear(),
      hasContent: () => hasDrawn || hasPlacedLabels,
      getSnapshot: () => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d", { willReadFrequently: true });
        if (!canvas || !ctx || !hasDrawn) return null;
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
      },
      restoreSnapshot: (snapshot: ImageData | null, hasStrokes: boolean) => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d", { willReadFrequently: true });
        if (!canvas || !ctx) return;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const blank = ctx.getImageData(0, 0, canvas.width, canvas.height);
        if (snapshot && hasStrokes) {
          ctx.putImageData(snapshot, 0, 0);
          setHistory([blank, snapshot]);
          setRedoStack([]);
          updateHasContent(true);
        } else {
          setHistory([blank]);
          setRedoStack([]);
          updateHasContent(false);
        }
      },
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

    const clientToBoardNorm = (
      clientX: number,
      clientY: number
    ): { x: number; y: number; inside: boolean } | null => {
      const board = boardContainerRef.current;
      if (!board) return null;
      const rect = board.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const inside =
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom;
      const x = ((clientX - rect.left) / rect.width) * 1000;
      const y = ((clientY - rect.top) / rect.height) * 1000;
      return { x, y, inside };
    };

    const spawnLabelOnBoard = (params: {
      x: number;
      y: number;
      text?: string;
      pointerTarget?: { x: number; y: number } | null;
      focusInput?: boolean;
    }) => {
      if (!boardLabels || !onChangeBoardLabels) return;
      const nextNum =
        boardLabels.reduce((maxN, l) => Math.max(maxN, l.number), 0) + 1;
      const newId = `board-lbl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const trimmedText = (params.text ?? "").trim();

      const newLabel: DraggableBoardLabel = {
        id: newId,
        number: nextNum,
        text: trimmedText,
        placed: true,
        x: clampNorm(params.x, 55, 945),
        y: clampNorm(params.y, 40, 960),
        pointerTarget: params.pointerTarget ?? null,
      };

      onChangeBoardLabels([...boardLabels, newLabel]);

      if (params.focusInput || !trimmedText) {
        requestAnimationFrame(() => {
          pillInputRefs.current[newId]?.focus();
        });
      }
    };

    const spawnLabelAtDefaultOffset = (initialText?: string) => {
      const count = placedLabels.length;
      const defaultX = clampNorm(200 + (count % 3) * 260, 80, 920);
      const defaultY = clampNorm(130 + Math.floor(count / 3) * 115, 65, 935);
      const textToUse = (initialText ?? dispenserText).trim();
      spawnLabelOnBoard({
        x: defaultX,
        y: defaultY,
        text: textToUse,
        pointerTarget: {
          x: clampNorm(defaultX + 40, 20, 980),
          y: clampNorm(defaultY + 90, 20, 980),
        },
        focusInput: !textToUse,
      });
      setDispenserText("");
    };

    // =========================================================================
    // CANVAS POINTER EVENTS (Pen / Arrow / Eraser / "Place Label" Tool)
    // =========================================================================

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const canvas = canvasRef.current;
      if (!canvas) return;

      // "Place Label" canvas tool: click to drop label, or click-on-part & drag outward to auto-create pointer arrow!
      if (tool === "label" && enableLabels) {
        const pt = clientToBoardNorm(e.clientX, e.clientY);
        if (!pt) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setCanvasLabelPlacementPreview({
          pointerId: e.pointerId,
          startXNorm: clampNorm(pt.x, 15, 985),
          startYNorm: clampNorm(pt.y, 15, 985),
          curXNorm: clampNorm(pt.x, 45, 955),
          curYNorm: clampNorm(pt.y, 35, 965),
        });
        return;
      }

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
      if (
        canvasLabelPlacementPreview &&
        canvasLabelPlacementPreview.pointerId === e.pointerId
      ) {
        const pt = clientToBoardNorm(e.clientX, e.clientY);
        if (!pt) return;
        setCanvasLabelPlacementPreview((prev) =>
          prev
            ? {
                ...prev,
                curXNorm: clampNorm(pt.x, 50, 950),
                curYNorm: clampNorm(pt.y, 38, 962),
              }
            : null
        );
        return;
      }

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
      if (
        canvasLabelPlacementPreview &&
        canvasLabelPlacementPreview.pointerId === e.pointerId
      ) {
        const preview = canvasLabelPlacementPreview;
        setCanvasLabelPlacementPreview(null);
        const dist = Math.hypot(
          preview.curXNorm - preview.startXNorm,
          preview.curYNorm - preview.startYNorm
        );
        const textToUse = dispenserText.trim();
        spawnLabelOnBoard({
          x: preview.curXNorm,
          y: preview.curYNorm,
          text: textToUse,
          pointerTarget:
            dist > 35
              ? { x: preview.startXNorm, y: preview.startYNorm }
              : null,
          focusInput: true,
        });
        if (textToUse) setDispenserText("");
        return;
      }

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

    // =========================================================================
    // DRAGGABLE LABELS LOGIC (Dispenser -> Board, Whole-Pill Drag, Pointer Dot)
    // =========================================================================

    const updateLabelItem = (
      labelId: string,
      updater: (item: DraggableBoardLabel) => DraggableBoardLabel
    ) => {
      if (!boardLabels || !onChangeBoardLabels) return;
      onChangeBoardLabels(
        boardLabels.map((item) => (item.id === labelId ? updater(item) : item))
      );
    };

    const removeLabelItem = (labelId: string) => {
      if (!boardLabels || !onChangeBoardLabels) return;
      onChangeBoardLabels(boardLabels.filter((item) => item.id !== labelId));
    };

    // Dispenser Pill: Grab & Drag directly onto the canvas (OR click to drop on board!)
    const handleDispenserPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dispenserDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };
      const check = clientToBoardNorm(e.clientX, e.clientY);
      setDispenserGhost({
        text: dispenserText.trim(),
        clientX: e.clientX,
        clientY: e.clientY,
        overBoard: Boolean(check?.inside),
      });
    };

    const handleDispenserPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
      const drag = dispenserDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 5) {
        drag.moved = true;
      }
      const check = clientToBoardNorm(e.clientX, e.clientY);
      setDispenserGhost({
        text: dispenserText.trim(),
        clientX: e.clientX,
        clientY: e.clientY,
        overBoard: Boolean(check?.inside),
      });
    };

    const handleDispenserPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
      const drag = dispenserDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dispenserDragRef.current = null;
      setDispenserGhost(null);

      const pos = clientToBoardNorm(e.clientX, e.clientY);
      if (pos && pos.inside) {
        const textToUse = dispenserText.trim();
        spawnLabelOnBoard({
          x: pos.x,
          y: pos.y,
          text: textToUse,
          pointerTarget: null,
          focusInput: !textToUse,
        });
        setDispenserText("");
      } else if (!drag.moved) {
        // User tapped/clicked the "Drag Label onto Board" pill without dragging — drop it onto the board right away!
        spawnLabelAtDefaultOffset();
      }
    };

    // Start dragging a placed Pill OR its Pointer Dot inside the Board
    const startBoardElementDrag = (
      e: React.PointerEvent<HTMLElement>,
      lbl: DraggableBoardLabel,
      kind: "pill" | "pointer",
      focusInputOnTap = false
    ) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const pt = clientToBoardNorm(e.clientX, e.clientY);
      if (!pt) return;

      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);

      const anchorX = kind === "pill" ? lbl.x : (lbl.pointerTarget?.x ?? lbl.x);
      const anchorY = kind === "pill" ? lbl.y : (lbl.pointerTarget?.y ?? lbl.y);

      if (kind === "pointer" && !lbl.pointerTarget) {
        updateLabelItem(lbl.id, (item) => ({
          ...item,
          pointerTarget: {
            x: clampNorm(item.x + 25, 15, 985),
            y: clampNorm(item.y + 85, 15, 985),
          },
        }));
      }

      boardDragRef.current = {
        kind,
        labelId: lbl.id,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false,
        focusInputOnTap,
        offsetXNorm: kind === "pill" ? pt.x - anchorX : 0,
        offsetYNorm: kind === "pill" ? pt.y - anchorY : 0,
      };
    };

    const moveBoardElementDrag = (e: React.PointerEvent<HTMLElement>) => {
      const drag = boardDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;

      if (
        !drag.moved &&
        Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) > 4
      ) {
        drag.moved = true;
      }
      if (drag.kind === "pill" && drag.focusInputOnTap && !drag.moved) {
        return;
      }

      const pt = clientToBoardNorm(e.clientX, e.clientY);
      if (!pt) return;

      if (drag.kind === "pill") {
        const nx = clampNorm(pt.x - drag.offsetXNorm, 50, 950);
        const ny = clampNorm(pt.y - drag.offsetYNorm, 38, 962);
        updateLabelItem(drag.labelId, (item) => ({ ...item, x: nx, y: ny }));
      } else {
        const tx = clampNorm(pt.x, 12, 988);
        const ty = clampNorm(pt.y, 12, 988);
        updateLabelItem(drag.labelId, (item) => ({
          ...item,
          pointerTarget: { x: tx, y: ty },
        }));
      }
    };

    const endBoardElementDrag = (e: React.PointerEvent<HTMLElement>) => {
      const drag = boardDragRef.current;
      if (drag && drag.pointerId === e.pointerId) {
        boardDragRef.current = null;
        if (drag.focusInputOnTap && !drag.moved) {
          pillInputRefs.current[drag.labelId]?.focus();
        }
      }
    };

    const handlePillKeyDown = (
      e: React.KeyboardEvent<HTMLButtonElement>,
      lbl: DraggableBoardLabel
    ) => {
      const step = 20;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        updateLabelItem(lbl.id, (i) => ({ ...i, x: clampNorm(i.x - step, 50, 950) }));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        updateLabelItem(lbl.id, (i) => ({ ...i, x: clampNorm(i.x + step, 50, 950) }));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        updateLabelItem(lbl.id, (i) => ({ ...i, y: clampNorm(i.y - step, 38, 962) }));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        updateLabelItem(lbl.id, (i) => ({ ...i, y: clampNorm(i.y + step, 38, 962) }));
      }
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
            {enableLabels && (
              <button
                type="button"
                className={`notion-btn ${tool === "label" ? "" : "secondary"}`}
                style={{ padding: "5px 10px", fontSize: "0.78rem" }}
                onClick={() => setTool((prev) => (prev === "label" ? "pen" : "label"))}
                title="Click on the board (or click a part and drag outward) to place a draggable label"
              >
                <Tag size={14} /> Place Label
              </button>
            )}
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
                    if (tool === "eraser" || tool === "label") setTool("pen");
                  }}
                  style={{
                    width: "22px",
                    height: "22px",
                    borderRadius: "50%",
                    backgroundColor: c.value,
                    border:
                      color === c.value && tool !== "eraser" && tool !== "label"
                        ? "2.5px solid var(--accent-color)"
                        : "1.5px solid rgba(0,0,0,0.2)",
                    boxShadow:
                      color === c.value && tool !== "eraser" && tool !== "label"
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
                  onClick={() => {
                    setStrokeWidth(s.value);
                    if (tool === "label") setTool("pen");
                  }}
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
              title="Clear Canvas Strokes"
              aria-label="Clear canvas strokes"
            >
              <Trash2 size={15} />
            </button>
          </div>
        </div>

        {/* Always-Visible Drag & Drop Label Dispenser Bar (right above the canvas!) */}
        {enableLabels && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "8px",
              padding: "8px 10px",
              borderRadius: "8px",
              border: "1px dashed var(--accent-color)",
              backgroundColor: "var(--bg-primary)",
            }}
          >
            {/* Big Obvious Draggable Label Pill */}
            <button
              type="button"
              onPointerDown={handleDispenserPointerDown}
              onPointerMove={handleDispenserPointerMove}
              onPointerUp={handleDispenserPointerUp}
              onLostPointerCapture={() => {
                dispenserDragRef.current = null;
                setDispenserGhost(null);
              }}
              title="Press & drag this blue pill directly onto your drawing below (or click it to drop a label)"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                padding: "6px 12px",
                borderRadius: "999px",
                border: "none",
                backgroundColor: "#2563eb",
                color: "#ffffff",
                fontWeight: 700,
                fontSize: "0.79rem",
                cursor: "grab",
                boxShadow: "0 2px 6px rgba(37, 99, 235, 0.3)",
                touchAction: "none",
                WebkitUserSelect: "none",
                userSelect: "none",
                flexShrink: 0,
              }}
            >
              <GripVertical size={14} />
              <Tag size={13} />
              <span>Drag Label onto Board</span>
            </button>

            {/* Optional Quick-Type Input before dragging or pressing Enter */}
            <input
              type="text"
              className="notion-input"
              value={dispenserText}
              onChange={(e) => setDispenserText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  spawnLabelAtDefaultOffset();
                }
              }}
              placeholder="Or type a label here & press Enter (or drag blue pill onto sketch)..."
              style={{
                flex: "1 1 220px",
                padding: "5px 10px",
                fontSize: "0.82rem",
                minWidth: "160px",
              }}
            />

            <button
              type="button"
              className="notion-btn secondary"
              style={{ padding: "5px 10px", fontSize: "0.78rem", flexShrink: 0 }}
              onClick={() => spawnLabelAtDefaultOffset()}
              title="Add label pill onto the drawing board so you can drag it into place"
            >
              <Plus size={14} /> Add to Board
            </button>

            {placedLabels.length > 0 && (
              <span
                style={{
                  fontSize: "0.75rem",
                  fontWeight: 700,
                  color: "var(--accent-color)",
                  padding: "2px 8px",
                  borderRadius: "999px",
                  backgroundColor: "var(--accent-light)",
                  whiteSpace: "nowrap",
                }}
              >
                {placedLabels.length} placed
              </span>
            )}
          </div>
        )}

        {/* Drawing Surface + Placed Draggable Labels Overlay */}
        <div
          ref={boardContainerRef}
          style={{
            position: "relative",
            width: "100%",
            borderRadius: "8px",
            border: dispenserGhost?.overBoard
              ? "2.5px dashed #10b981"
              : tool === "label"
                ? "2px dashed #2563eb"
                : "1.5px solid var(--border-strong)",
            backgroundColor: "#ffffff",
            overflow: "hidden",
            transition: "border-color 0.12s ease",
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
              cursor: tool === "label" ? "copy" : "crosshair",
              touchAction: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
            }}
          />

          {!hasDrawn && placedLabels.length === 0 && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                pointerEvents: "none",
                color: "#94a3b8",
                fontSize: "0.88rem",
                fontWeight: 500,
                padding: "0 20px",
                textAlign: "center",
              }}
            >
              {enableLabels
                ? tool === "label"
                  ? "Click anywhere to drop a label (or click a part & drag outward to point an arrow at it)!"
                  : "Sketch your diagram here, then grab 'Drag Label onto Board' above and drop labels onto each part!"
                : "Sketch your diagram here using mouse, touch, or stylus..."}
            </div>
          )}

          {/* SVG Callout Leader Lines (Placed Labels + Live "Place Label" Drag Preview) */}
          {(placedLabels.some((l) => Boolean(l.pointerTarget)) || canvasLabelPlacementPreview) && (
            <svg
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                pointerEvents: "none",
                zIndex: 4,
              }}
            >
              {placedLabels.map((lbl) => {
                if (!lbl.pointerTarget) return null;
                return (
                  <g key={`line-${lbl.id}`}>
                    <line
                      x1={lbl.x}
                      y1={lbl.y}
                      x2={lbl.pointerTarget.x}
                      y2={lbl.pointerTarget.y}
                      stroke="#ffffff"
                      strokeWidth={7}
                      strokeLinecap="round"
                    />
                    <line
                      x1={lbl.x}
                      y1={lbl.y}
                      x2={lbl.pointerTarget.x}
                      y2={lbl.pointerTarget.y}
                      stroke="#2563eb"
                      strokeWidth={3.5}
                      strokeDasharray="10 6"
                      strokeLinecap="round"
                    />
                  </g>
                );
              })}

              {canvasLabelPlacementPreview && (
                <g>
                  <line
                    x1={canvasLabelPlacementPreview.curXNorm}
                    y1={canvasLabelPlacementPreview.curYNorm}
                    x2={canvasLabelPlacementPreview.startXNorm}
                    y2={canvasLabelPlacementPreview.startYNorm}
                    stroke="#2563eb"
                    strokeWidth={3.5}
                    strokeDasharray="10 6"
                    strokeLinecap="round"
                  />
                  <circle
                    cx={canvasLabelPlacementPreview.startXNorm}
                    cy={canvasLabelPlacementPreview.startYNorm}
                    r={10}
                    fill="#2563eb"
                  />
                </g>
              )}
            </svg>
          )}

          {/* Draggable Target Dots at the end of Pointer Lines */}
          {placedLabels.map((lbl) => {
            if (!lbl.pointerTarget) return null;
            return (
              <button
                key={`target-${lbl.id}`}
                type="button"
                aria-label={`Pointer tip for ${lbl.text || "label"}. Drag to aim at exact part.`}
                title={`Drag this blue dot to point "${lbl.text || "label"}" at the exact structure`}
                onPointerDown={(e) => startBoardElementDrag(e, lbl, "pointer")}
                onPointerMove={moveBoardElementDrag}
                onPointerUp={endBoardElementDrag}
                onLostPointerCapture={endBoardElementDrag}
                style={{
                  position: "absolute",
                  left: `${lbl.pointerTarget.x / 10}%`,
                  top: `${lbl.pointerTarget.y / 10}%`,
                  transform: "translate(-50%, -50%)",
                  width: "18px",
                  height: "18px",
                  borderRadius: "50%",
                  backgroundColor: "#2563eb",
                  border: "2.5px solid #ffffff",
                  boxShadow: "0 0 0 2px rgba(37, 99, 235, 0.45), 0 2px 5px rgba(0,0,0,0.3)",
                  cursor: "grab",
                  padding: 0,
                  zIndex: 7,
                  touchAction: "none",
                  WebkitUserSelect: "none",
                  userSelect: "none",
                }}
              />
            );
          })}

          {/* Placed Floating Label Pills (Whole-pill draggable + inline text edit + pointer dot handle) */}
          {placedLabels.map((lbl) => {
            const hasPointer = Boolean(lbl.pointerTarget);
            return (
              <div
                key={`pill-${lbl.id}`}
                onPointerDown={(e) => {
                  const target = e.target as HTMLElement;
                  // Let dedicated action buttons handle their own events
                  if (target.closest("button")) return;
                  // If the user is already actively editing inside this focused input, allow normal text selection
                  const inputEl = pillInputRefs.current[lbl.id];
                  if (target === inputEl && document.activeElement === inputEl) return;
                  // Otherwise: dragging > 4px moves the whole pill; clicking < 4px focuses the input!
                  startBoardElementDrag(e, lbl, "pill", target === inputEl);
                }}
                onPointerMove={moveBoardElementDrag}
                onPointerUp={endBoardElementDrag}
                onLostPointerCapture={endBoardElementDrag}
                style={{
                  position: "absolute",
                  left: `${lbl.x / 10}%`,
                  top: `${lbl.y / 10}%`,
                  transform: "translate(-50%, -50%)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  padding: "3px 6px",
                  borderRadius: "8px",
                  backgroundColor: "rgba(255, 255, 255, 0.97)",
                  border: "2px solid #2563eb",
                  boxShadow: "0 3px 10px rgba(15, 23, 42, 0.2)",
                  cursor: "grab",
                  touchAction: "none",
                  zIndex: 6,
                }}
              >
                {/* Dedicated Keyboard-Accessible Drag Handle */}
                <button
                  type="button"
                  aria-label={`Drag label ${lbl.text || ""}. Use arrow keys to nudge position.`}
                  title="Drag to move label anywhere on board (or use Arrow keys)"
                  onPointerDown={(e) => startBoardElementDrag(e, lbl, "pill")}
                  onPointerMove={moveBoardElementDrag}
                  onPointerUp={endBoardElementDrag}
                  onLostPointerCapture={endBoardElementDrag}
                  onKeyDown={(e) => handlePillKeyDown(e, lbl)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "#2563eb",
                    color: "#ffffff",
                    border: "none",
                    borderRadius: "5px",
                    padding: "3px 4px",
                    cursor: "grab",
                    touchAction: "none",
                    WebkitUserSelect: "none",
                    userSelect: "none",
                  }}
                >
                  <GripVertical size={12} />
                </button>

                {/* Inline Label Text Input */}
                <input
                  ref={(el) => {
                    pillInputRefs.current[lbl.id] = el;
                  }}
                  type="text"
                  value={lbl.text}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateLabelItem(lbl.id, (item) => ({ ...item, text: val }));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === "Escape") {
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="Type label..."
                  style={{
                    border: "none",
                    outline: "none",
                    background: "transparent",
                    color: "#0f172a",
                    fontSize: "0.82rem",
                    fontWeight: 700,
                    width: `${Math.max(82, Math.min(200, (lbl.text.length + 3) * 8))}px`,
                    padding: "2px 3px",
                  }}
                />

                {/* Pointer Line Toggle / Drag Handle */}
                <button
                  type="button"
                  aria-label={
                    hasPointer
                      ? "Hide pointer line"
                      : "Drag out or click to add a pointer line to a specific part"
                  }
                  title={
                    hasPointer
                      ? "Click to hide pointer arrow (or drag the blue dot on the board to aim)"
                      : "Drag from here (or click) to point an arrow at a specific part of your drawing"
                  }
                  onPointerDown={(e) => {
                    if (!hasPointer) {
                      startBoardElementDrag(e, lbl, "pointer");
                    }
                  }}
                  onPointerMove={(e) => {
                    if (boardDragRef.current?.labelId === lbl.id) {
                      moveBoardElementDrag(e);
                    }
                  }}
                  onPointerUp={(e) => {
                    if (boardDragRef.current?.labelId === lbl.id) {
                      endBoardElementDrag(e);
                    }
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (hasPointer) {
                      updateLabelItem(lbl.id, (item) => ({ ...item, pointerTarget: null }));
                    }
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "22px",
                    height: "22px",
                    borderRadius: "5px",
                    border: "none",
                    backgroundColor: hasPointer ? "rgba(37, 99, 235, 0.16)" : "#f1f5f9",
                    color: hasPointer ? "#2563eb" : "#475569",
                    cursor: hasPointer ? "pointer" : "grab",
                    padding: 0,
                    touchAction: "none",
                  }}
                >
                  <Crosshair size={13} />
                </button>

                {/* Remove Pill */}
                <button
                  type="button"
                  aria-label="Delete label from board"
                  title="Delete label"
                  onClick={() => removeLabelItem(lbl.id)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "20px",
                    height: "20px",
                    borderRadius: "5px",
                    border: "none",
                    backgroundColor: "transparent",
                    color: "#64748b",
                    cursor: "pointer",
                    padding: 0,
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>

        {/* Concise How-To Helper Line */}
        {enableLabels && (
          <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)", display: "flex", flexWrap: "wrap", gap: "12px" }}>
            <span>
              <strong>How to label:</strong> Grab & drag the blue <strong>Drag Label onto Board</strong> pill above onto your sketch (or use the <strong>Place Label</strong> tool).
            </span>
            <span>
              <strong>Point to a spot:</strong> Drag the <strong>🎯</strong> icon on any label (or its blue dot) to aim a pointer arrow at a specific part.
            </span>
          </div>
        )}

        {/* Floating Ghost Preview while dragging the Dispenser Pill onto the Canvas */}
        {dispenserGhost && (
          <div
            style={{
              position: "fixed",
              left: `${dispenserGhost.clientX}px`,
              top: `${dispenserGhost.clientY}px`,
              transform: "translate(-50%, -50%)",
              pointerEvents: "none",
              zIndex: 9999,
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "6px 12px",
              borderRadius: "8px",
              backgroundColor: "#ffffff",
              border: `2.5px solid ${dispenserGhost.overBoard ? "#10b981" : "#2563eb"}`,
              boxShadow: "0 10px 24px rgba(0, 0, 0, 0.25)",
              color: "#0f172a",
              fontSize: "0.84rem",
              fontWeight: 700,
              whiteSpace: "nowrap",
            }}
          >
            <Tag size={13} color={dispenserGhost.overBoard ? "#10b981" : "#2563eb"} />
            <span>
              {dispenserGhost.text ||
                (dispenserGhost.overBoard ? "Release to drop label here!" : "Drag onto canvas below...")}
            </span>
          </div>
        )}
      </div>
    );
  }
);

DiagramDrawingCanvas.displayName = "DiagramDrawingCanvas";

export default DiagramDrawingCanvas;
