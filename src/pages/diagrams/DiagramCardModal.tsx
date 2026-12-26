import React, { useState, useEffect, useRef } from "react";
import {
  X,
  ImagePlus,
  Camera,
  Pencil,
  Sparkles,
  Plus,
  Trash2,
  Play,
  Check,
  FileText,
  Search,
  Shapes,
} from "lucide-react";
import { convertToWebP } from "../../utils/image";
import {
  detectDiagramLabelsWithAI,
  extractAllDiagramsFromPdfWithAI,
  definitionSearchInPdfWithAI,
  type PdfGeneratedFlashcard,
} from "../../services/llm";
import { extractStructuredTextFromPDF, type PdfExtractionResult } from "../../services/pdf";
import {
  parseDiagramData,
  serializeDiagramData,
  type Flashcard,
  type DiagramLabel,
} from "../../services/db";
import MaskedDiagramViewer from "../../components/MaskedDiagramViewer";
import DiagramDrawingCanvas, {
  type DiagramDrawingCanvasHandle,
} from "../../components/DiagramDrawingCanvas";
import type { StatusVariant } from "../../components/StatusBanner";

export interface DiagramCardDraft {
  front: string;
  back: string;
  tags?: string | null;
  back_image_url?: string | null;
  front_image_url?: string | null;
  image_url?: string | null;
  diagram_data?: string | null;
}

export interface BulkDiagramSaveItem {
  front: string;
  back: string;
  tags: string;
  backImg: string | null;
  diagramData: string | null;
}

export type DiagramSourceMode = "pdf" | "upload" | "camera" | "draw";

interface DiagramCardModalProps {
  editingCard: Flashcard | DiagramCardDraft | null;
  initialSourceMode?: DiagramSourceMode;
  isOpen: boolean;
  onClose: () => void;
  onSave: (
    front: string,
    back: string,
    tags: string,
    frontImg: string | null,
    backImg: string | null,
    diagramData: string | null
  ) => Promise<void> | void;
  onBulkSave?: (items: BulkDiagramSaveItem[]) => Promise<void> | void;
  onShowBanner?: (message: string, variant: StatusVariant) => void;
}

export default function DiagramCardModal({
  editingCard,
  initialSourceMode = "pdf",
  isOpen,
  onClose,
  onSave,
  onBulkSave,
  onShowBanner,
}: DiagramCardModalProps) {
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState("diagram");
  const [diagramImageUrl, setDiagramImageUrl] = useState<string | null>(null);
  const [labels, setLabels] = useState<DiagramLabel[]>([]);
  const [activeLabelNumber, setActiveLabelNumber] = useState<number | null>(null);

  const [sourceMode, setSourceMode] = useState<DiagramSourceMode>(initialSourceMode);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [detectingAI, setDetectingAI] = useState(false);
  const [saving, setSaving] = useState(false);

  // PDF AI Extraction states
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfFileName, setPdfFileName] = useState("");
  const [pdfExtraction, setPdfExtraction] = useState<PdfExtractionResult | null>(null);
  const [pdfStartPage, setPdfStartPage] = useState<number>(1);
  const [pdfEndPage, setPdfEndPage] = useState<number>(1);
  const [pdfSearchQuery, setPdfSearchQuery] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfProgressMsg, setPdfProgressMsg] = useState<string | null>(null);
  const [pdfErrorMsg, setPdfErrorMsg] = useState<string | null>(null);
  const [pdfExtractedDiagrams, setPdfExtractedDiagrams] = useState<PdfGeneratedFlashcard[]>([]);
  const [pdfSelectedMap, setPdfSelectedMap] = useState<Record<number, boolean>>({});
  const pdfAbortRef = useRef<AbortController | null>(null);

  // Camera states
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const snapCanvasRef = useRef<HTMLCanvasElement>(null);

  // Draw canvas ref
  const drawCanvasRef = useRef<DiagramDrawingCanvasHandle>(null);
  const [hasCanvasStrokes, setHasCanvasStrokes] = useState(false);

  const labelInputRefs = useRef<Record<number, HTMLInputElement | null>>({});

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      pdfAbortRef.current?.abort();
      return;
    }

    setPdfBytes(null);
    setPdfFileName("");
    setPdfExtraction(null);
    setPdfSearchQuery("");
    setPdfBusy(false);
    setPdfProgressMsg(null);
    setPdfErrorMsg(null);
    setPdfExtractedDiagrams([]);
    setPdfSelectedMap({});

    if (editingCard) {
      setTitle(editingCard.front === "(Image)" ? "" : editingCard.front || "");
      setNotes(editingCard.back === "(Image)" ? "" : editingCard.back || "");
      setTags(editingCard.tags || "diagram");
      const img =
        editingCard.back_image_url ||
        editingCard.front_image_url ||
        editingCard.image_url ||
        null;
      setDiagramImageUrl(img);
      const parsed = parseDiagramData(editingCard.diagram_data);
      setLabels(parsed.labels);
      setActiveLabelNumber(parsed.labels[0]?.number || null);
      setSourceMode("upload");
    } else {
      setTitle("");
      setNotes("");
      setTags("diagram");
      setDiagramImageUrl(null);
      setLabels([]);
      setActiveLabelNumber(null);
      setSourceMode(initialSourceMode);
      setHasCanvasStrokes(false);
    }

    return () => {
      stopCamera();
      pdfAbortRef.current?.abort();
    };
  }, [editingCard, initialSourceMode, isOpen]);

  const stopCamera = () => {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      setCameraStream(null);
    }
  };

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      setCameraStream(stream);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      });
    } catch (err) {
      console.error("Failed to open camera:", err);
      onShowBanner?.("Unable to access camera. Try uploading a PDF or image file instead.", "error");
    }
  };

  const captureCameraSnapshot = async () => {
    if (!videoRef.current || !snapCanvasRef.current) return;
    const video = videoRef.current;
    const canvas = snapCanvasRef.current;
    canvas.width = video.videoWidth || 960;
    canvas.height = video.videoHeight || 600;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const rawUrl = canvas.toDataURL("image/jpeg", 0.92);
    const webp = await convertToWebP(rawUrl, 0.88);
    setDiagramImageUrl(webp);
    stopCamera();
    onShowBanner?.("Captured diagram photo!", "success");
  };

  const applyCanvasAsDiagram = () => {
    const exported = drawCanvasRef.current?.exportWebP();
    if (!exported) {
      onShowBanner?.("Please sketch something on the canvas first.", "warning");
      return;
    }
    setDiagramImageUrl(exported);
    onShowBanner?.("Saved sketch as diagram image! You can now mark or detect labels.", "success");
  };

  const processFile = async (file: File) => {
    if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
      setSourceMode("pdf");
      await loadPdfFile(file);
      return;
    }
    try {
      const webp = await convertToWebP(file, 0.88, 1400);
      setDiagramImageUrl(webp);
      onShowBanner?.("Diagram image attached!", "success");
    } catch (err) {
      console.error(err);
      onShowBanner?.("Failed to process image file.", "error");
    }
  };

  const loadPdfFile = async (file: File) => {
    try {
      setPdfBusy(true);
      setPdfErrorMsg(null);
      setPdfProgressMsg(`Loading "${file.name}"...`);
      const buffer = await file.arrayBuffer();
      const copyBytes = new Uint8Array(buffer.slice(0));
      const extracted = await extractStructuredTextFromPDF(buffer.slice(0));
      setPdfBytes(copyBytes);
      setPdfFileName(file.name);
      setPdfExtraction(extracted);
      setPdfStartPage(1);
      setPdfEndPage(extracted.pageCount);
      setPdfExtractedDiagrams([]);
      setPdfSelectedMap({});
      setPdfProgressMsg(null);
    } catch (err: any) {
      console.error("Failed to load PDF:", err);
      setPdfErrorMsg("Failed to read PDF file: " + (err?.message || String(err)));
      setPdfProgressMsg(null);
    } finally {
      setPdfBusy(false);
    }
  };

  const handleLoadExtractedCardIntoEditor = (card: PdfGeneratedFlashcard) => {
    if (card.front) setTitle(card.front);
    if (card.back) setNotes(card.back);
    if (card.tags) setTags(card.tags);
    const img = card.back_image_url || card.front_image_url || card.image_url || null;
    setDiagramImageUrl(img);
    const parsed = parseDiagramData(card.diagram_data);
    setLabels(parsed.labels);
    setActiveLabelNumber(parsed.labels[0]?.number || null);
  };

  const handlePdfExtractSingleByPrompt = async () => {
    const q = (pdfSearchQuery.trim() || title.trim());
    if (!pdfBytes || !pdfExtraction || !q || pdfBusy) return;

    try {
      setPdfBusy(true);
      setPdfErrorMsg(null);
      setPdfProgressMsg(`AI is searching PDF for "${q}", cropping the diagram & detecting labels...`);

      const card = await definitionSearchInPdfWithAI(pdfBytes, q, pdfExtraction);
      if (!card.back_image_url) {
        setPdfErrorMsg(
          `Found text for "${q}" on page ${card.sourcePage}, but no visual diagram was detected there. Try specifying a page (e.g. "page 4") or click "Extract All Diagrams in PDF".`
        );
        setPdfProgressMsg(null);
        return;
      }

      handleLoadExtractedCardIntoEditor(card);
      setPdfProgressMsg(null);
      onShowBanner?.(`Extracted diagram "${card.front}" from page ${card.sourcePage}!`, "success");
    } catch (err: any) {
      console.error(err);
      setPdfErrorMsg(err?.message || "Failed to extract diagram from PDF.");
      setPdfProgressMsg(null);
    } finally {
      setPdfBusy(false);
    }
  };

  const handlePdfExtractAllDiagrams = async () => {
    if (!pdfBytes || !pdfExtraction || pdfBusy) return;
    const controller = new AbortController();
    pdfAbortRef.current = controller;

    try {
      setPdfBusy(true);
      setPdfErrorMsg(null);
      setPdfExtractedDiagrams([]);
      setPdfProgressMsg("Vision AI is scanning PDF pages to extract all diagrams and labels...");

      const found = await extractAllDiagramsFromPdfWithAI(pdfBytes, pdfExtraction, {
        startPage: pdfStartPage,
        endPage: pdfEndPage,
        customInstructions: pdfSearchQuery.trim() || undefined,
        signal: controller.signal,
        onProgress: (_cur, _tot, _count, msg) => {
          setPdfProgressMsg(msg);
        },
      });

      setPdfProgressMsg(null);
      if (found.length === 0) {
        setPdfErrorMsg(
          controller.signal.aborted
            ? "Scan stopped before any diagrams were extracted."
            : "No diagrams or visual figures were detected in the selected PDF pages."
        );
        return;
      }

      // If only 1 diagram found and no bulk handler, open it straight in the editor!
      if (found.length === 1 && !onBulkSave) {
        handleLoadExtractedCardIntoEditor(found[0]);
        onShowBanner?.(`Extracted diagram "${found[0].front}"!`, "success");
        return;
      }

      setPdfExtractedDiagrams(found);
      const sel: Record<number, boolean> = {};
      found.forEach((_, idx) => {
        sel[idx] = true;
      });
      setPdfSelectedMap(sel);
    } catch (err: any) {
      console.error(err);
      setPdfErrorMsg(
        err?.message ||
          "AI PDF diagram scan failed. Ensure a vision-capable model (e.g. Gemini Flash/Pro) is configured in Settings."
      );
      setPdfProgressMsg(null);
    } finally {
      pdfAbortRef.current = null;
      setPdfBusy(false);
    }
  };

  const handleSaveBulkPdfDiagrams = async () => {
    if (!onBulkSave || saving) return;
    const chosen = pdfExtractedDiagrams.filter((_, idx) => pdfSelectedMap[idx]);
    if (chosen.length === 0) {
      setPdfErrorMsg("Select at least one extracted diagram to save.");
      return;
    }

    try {
      setSaving(true);
      await onBulkSave(
        chosen.map((c) => ({
          front: c.front || "Diagram",
          back: c.back || "Extracted PDF diagram",
          tags: c.tags || "diagram, pdf",
          backImg: c.back_image_url || c.front_image_url || c.image_url || null,
          diagramData: c.diagram_data || null,
        }))
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const renumber = (items: DiagramLabel[]): DiagramLabel[] =>
    items.map((item, idx) => ({ ...item, number: idx + 1 }));

  const handleAddBoxOnImage = (box_2d: [number, number, number, number]) => {
    const nextNum = labels.length + 1;
    const newLabel: DiagramLabel = {
      id: `lbl-${Date.now()}-${nextNum}`,
      number: nextNum,
      text: "",
      box_2d,
    };
    setLabels((prev) => [...prev, newLabel]);
    setActiveLabelNumber(nextNum);
    requestAnimationFrame(() => {
      labelInputRefs.current[nextNum]?.focus();
    });
  };

  const handleUpdateBoxOnImage = (labelId: string, box_2d: [number, number, number, number]) => {
    setLabels((prev) =>
      prev.map((l) => (l.id === labelId ? { ...l, box_2d } : l))
    );
  };

  const handleDeleteLabel = (labelId: string) => {
    setLabels((prev) => renumber(prev.filter((l) => l.id !== labelId)));
  };

  const handleAddTextOnlyLabel = () => {
    const nextNum = labels.length + 1;
    const newLabel: DiagramLabel = {
      id: `lbl-${Date.now()}-${nextNum}`,
      number: nextNum,
      text: "",
      box_2d: null,
    };
    setLabels((prev) => [...prev, newLabel]);
    setActiveLabelNumber(nextNum);
    requestAnimationFrame(() => {
      labelInputRefs.current[nextNum]?.focus();
    });
  };

  const handleAutoDetectLabels = async () => {
    if (!diagramImageUrl || detectingAI) return;
    try {
      setDetectingAI(true);
      const existingBoxes = labels
        .filter((l): l is DiagramLabel & { box_2d: [number, number, number, number] } =>
          Array.isArray(l.box_2d) && l.box_2d.length === 4
        )
        .map((l) => ({
          id: l.id,
          number: l.number,
          text: l.text,
          box_2d: l.box_2d,
        }));

      onShowBanner?.(
        "Vision AI is detecting diagram labels and auto-filling any empty/blank label boxes...",
        "info"
      );
      const detected = await detectDiagramLabelsWithAI(diagramImageUrl, undefined, undefined, {
        title: title.trim() || undefined,
        notes: notes.trim() || undefined,
        existingBoxes: existingBoxes.some((b) => !b.text.trim()) ? existingBoxes : undefined,
      });
      if (detected.labels.length > 0) {
        setLabels(detected.labels);
        setActiveLabelNumber(detected.labels[0]?.number || null);
      }
      if (!title.trim() && detected.title && detected.title !== "Diagram") {
        setTitle(detected.title);
      }
      if (!notes.trim() && detected.description) {
        setNotes(detected.description);
      }
      const autoFilledCount = detected.labels.filter((l) => l.auto_filled).length;
      onShowBanner?.(
        detected.labels.length > 0
          ? autoFilledCount > 0
            ? `Detected ${detected.labels.length} label(s) (AI auto-filled ${autoFilledCount} missing/blank label${autoFilledCount === 1 ? "" : "s"})!`
            : `Detected ${detected.labels.length} label(s) on the diagram!`
          : "No labels could be identified — drag across the diagram to add mask boxes manually.",
        detected.labels.length > 0 ? "success" : "warning"
      );
    } catch (err: any) {
      console.error(err);
      onShowBanner?.(
        err?.message || "Failed to auto-detect/fill labels. Check your Vision AI model settings.",
        "error"
      );
    } finally {
      setDetectingAI(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    let finalImg = diagramImageUrl;
    if (!finalImg && sourceMode === "draw" && drawCanvasRef.current?.hasContent()) {
      finalImg = drawCanvasRef.current.exportWebP();
    }

    if (!finalImg) {
      onShowBanner?.("Please extract a diagram from a PDF, upload/paste an image, take a photo, or draw one first.", "warning");
      return;
    }

    if (!title.trim()) {
      onShowBanner?.("Please enter a title/name for this diagram.", "warning");
      return;
    }

    const cleanedLabels = renumber(
      labels
        .map((l) => ({ ...l, text: l.text.trim() }))
        .filter((l) => l.text.length > 0)
    );
    const diagramDataStr = serializeDiagramData({ labels: cleanedLabels });
    const fallbackBack =
      notes.trim() ||
      (cleanedLabels.length > 0
        ? `Labels: ${cleanedLabels.map((l) => `${l.number}. ${l.text}`).join(", ")}`
        : "Diagram visual card");

    try {
      setSaving(true);
      await onSave(
        title.trim(),
        fallbackBack,
        tags.trim() || "diagram",
        null,
        finalImg,
        diagramDataStr
      );
      stopCamera();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  const selectedPdfCount = Object.values(pdfSelectedMap).filter(Boolean).length;

  return (
    <div
      className="notion-modal-overlay"
      onPaste={async (e) => {
        const items = Array.from(e.clipboardData.items);
        const imgItem = items.find((i) => i.type.startsWith("image/"));
        const file = imgItem?.getAsFile();
        if (file) {
          e.preventDefault();
          await processFile(file);
        }
      }}
    >
      <div
        className="notion-modal"
        style={{ maxWidth: "850px", width: "95vw", maxHeight: "90vh", display: "flex", flexDirection: "column" }}
      >
        <div className="notion-modal-header">
          <span className="notion-modal-title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            📐 {editingCard ? "Edit Recorded Diagram" : "Record / Extract Diagrams"}
          </span>
          <button
            type="button"
            className="theme-toggle-btn"
            onClick={() => {
              stopCamera();
              pdfAbortRef.current?.abort();
              onClose();
            }}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", overflow: "hidden", flex: 1 }}>
          <div
            className="notion-modal-content"
            style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: "16px" }}
          >
            {/* Show Title/Notes top fields whenever an image is loaded OR in manual upload/camera/draw modes */}
            {(diagramImageUrl || sourceMode !== "pdf") && (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "12px" }}>
                  <div className="notion-input-group">
                    <label>Diagram Title (Prompt)</label>
                    <input
                      className="notion-input"
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. Human Heart Cross-Section"
                    />
                  </div>
                  <div className="notion-input-group">
                    <label>Tags (Comma separated)</label>
                    <input
                      className="notion-input"
                      type="text"
                      value={tags}
                      onChange={(e) => setTags(e.target.value)}
                      placeholder="anatomy, heart, diagram"
                    />
                  </div>
                </div>

                <div className="notion-input-group">
                  <label>Summary / Notes (Optional)</label>
                  <textarea
                    className="notion-input"
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Key structural relationships or notes for AI evaluation..."
                  />
                </div>
              </>
            )}

            {/* Diagram Image Acquisition OR Interactive Mask Editor */}
            {!diagramImageUrl ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {/* Source Mode Tabs */}
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={`notion-btn ${sourceMode === "pdf" ? "" : "secondary"}`}
                    style={{ fontSize: "0.82rem", padding: "6px 12px" }}
                    onClick={() => {
                      stopCamera();
                      setSourceMode("pdf");
                    }}
                  >
                    <FileText size={14} /> Extract from PDF (AI)
                  </button>
                  <button
                    type="button"
                    className={`notion-btn ${sourceMode === "upload" ? "" : "secondary"}`}
                    style={{ fontSize: "0.82rem", padding: "6px 12px" }}
                    onClick={() => {
                      stopCamera();
                      setSourceMode("upload");
                    }}
                  >
                    <ImagePlus size={14} /> Upload / Paste Image
                  </button>
                  <button
                    type="button"
                    className={`notion-btn ${sourceMode === "camera" ? "" : "secondary"}`}
                    style={{ fontSize: "0.82rem", padding: "6px 12px" }}
                    onClick={() => {
                      setSourceMode("camera");
                      startCamera();
                    }}
                  >
                    <Camera size={14} /> Take Photo
                  </button>
                  <button
                    type="button"
                    className={`notion-btn ${sourceMode === "draw" ? "" : "secondary"}`}
                    style={{ fontSize: "0.82rem", padding: "6px 12px" }}
                    onClick={() => {
                      stopCamera();
                      setSourceMode("draw");
                    }}
                  >
                    <Pencil size={14} /> Draw Diagram
                  </button>
                </div>

                {/* MODE 1: EXTRACT FROM PDF WITH VISION AI */}
                {sourceMode === "pdf" && (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingOver(true);
                    }}
                    onDragLeave={() => setIsDraggingOver(false)}
                    onDrop={async (e) => {
                      e.preventDefault();
                      setIsDraggingOver(false);
                      const f = Array.from(e.dataTransfer.files).find(
                        (x) => x.type === "application/pdf" || x.name.toLowerCase().endsWith(".pdf")
                      );
                      if (f) await loadPdfFile(f);
                    }}
                    style={{
                      border: isDraggingOver
                        ? "2px dashed var(--accent-color)"
                        : "1px solid var(--border-color)",
                      borderRadius: "10px",
                      padding: "18px",
                      backgroundColor: isDraggingOver ? "var(--accent-light)" : "var(--bg-secondary)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "14px",
                    }}
                  >
                    {!pdfBytes ? (
                      <div
                        style={{
                          padding: "24px 16px",
                          textAlign: "center",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: "12px",
                        }}
                      >
                        <FileText size={34} color="var(--accent-color)" />
                        <div>
                          <div style={{ fontWeight: 700, fontSize: "0.98rem" }}>
                            Extract Diagrams Automatically from a PDF Document
                          </div>
                          <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", marginTop: "4px", maxWidth: "520px" }}>
                            Upload any textbook, lecture slides, or notes PDF. Vision AI will automatically find, crop, and detect the labels for every diagram—no screenshots needed!
                          </div>
                        </div>
                        <label className="notion-btn" style={{ cursor: "pointer" }}>
                          <Plus size={15} /> Choose PDF Document
                          <input
                            type="file"
                            accept=".pdf,application/pdf"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) loadPdfFile(f);
                              e.target.value = "";
                            }}
                            style={{ display: "none" }}
                          />
                        </label>
                      </div>
                    ) : (
                      <>
                        {/* Loaded PDF Info Bar */}
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: "10px",
                            padding: "10px 12px",
                            borderRadius: "8px",
                            backgroundColor: "var(--bg-primary)",
                            border: "1px solid var(--border-color)",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                            <FileText size={18} color="var(--accent-color)" />
                            <div>
                              <div style={{ fontWeight: 700, fontSize: "0.88rem" }}>{pdfFileName}</div>
                              <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                                {pdfExtraction?.pageCount || 1} page(s) ready for Vision AI diagram extraction
                              </div>
                            </div>
                          </div>

                          <label className="notion-btn secondary" style={{ cursor: "pointer", padding: "5px 10px", fontSize: "0.78rem" }}>
                            Change PDF
                            <input
                              type="file"
                              accept=".pdf,application/pdf"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) loadPdfFile(f);
                                e.target.value = "";
                              }}
                              style={{ display: "none" }}
                            />
                          </label>
                        </div>

                        {/* Option A: Extract ALL Diagrams in Page Range */}
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "10px",
                            padding: "12px",
                            borderRadius: "8px",
                            backgroundColor: "var(--bg-primary)",
                            border: "1px solid var(--border-color)",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                            <span style={{ fontSize: "0.82rem", fontWeight: 600 }}>Pages:</span>
                            <input
                              type="number"
                              min={1}
                              max={pdfExtraction?.pageCount || 1}
                              className="notion-input"
                              style={{ width: "68px", padding: "4px 8px", fontSize: "0.82rem" }}
                              value={pdfStartPage}
                              onChange={(e) => setPdfStartPage(Math.max(1, parseInt(e.target.value, 10) || 1))}
                            />
                            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>to</span>
                            <input
                              type="number"
                              min={pdfStartPage}
                              max={pdfExtraction?.pageCount || 1}
                              className="notion-input"
                              style={{ width: "68px", padding: "4px 8px", fontSize: "0.82rem" }}
                              value={pdfEndPage}
                              onChange={(e) =>
                                setPdfEndPage(
                                  Math.min(
                                    pdfExtraction?.pageCount || 1,
                                    Math.max(pdfStartPage, parseInt(e.target.value, 10) || 1)
                                  )
                                )
                              }
                            />
                          </div>

                          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="notion-btn"
                              disabled={pdfBusy}
                              onClick={handlePdfExtractAllDiagrams}
                              style={{
                                background: "linear-gradient(135deg, #0ea5e9, #2563eb)",
                                color: "#fff",
                              }}
                            >
                              <Shapes size={15} /> Extract All Diagrams in PDF
                            </button>

                            {pdfBusy && pdfAbortRef.current && (
                              <button
                                type="button"
                                className="notion-btn secondary"
                                style={{ color: "var(--danger-color)", borderColor: "var(--danger-color)" }}
                                onClick={() => pdfAbortRef.current?.abort()}
                              >
                                <X size={14} /> Stop Scan
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Option B: Search a Specific Diagram by Name/Page */}
                        <div
                          style={{
                            display: "flex",
                            gap: "8px",
                            alignItems: "center",
                            flexWrap: "wrap",
                          }}
                        >
                          <div style={{ position: "relative", flex: 1, minWidth: "220px" }}>
                            <input
                              type="text"
                              className="notion-input"
                              style={{ width: "100%", fontSize: "0.84rem" }}
                              value={pdfSearchQuery}
                              onChange={(e) => setPdfSearchQuery(e.target.value)}
                              placeholder="Or type a specific diagram to find (e.g. 'Nephron diagram' or 'page 4 circuit')..."
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && pdfSearchQuery.trim() && !pdfBusy) {
                                  e.preventDefault();
                                  handlePdfExtractSingleByPrompt();
                                }
                              }}
                            />
                          </div>
                          <button
                            type="button"
                            className="notion-btn secondary"
                            disabled={pdfBusy || !pdfSearchQuery.trim()}
                            onClick={handlePdfExtractSingleByPrompt}
                          >
                            <Search size={14} /> Find Specific Diagram
                          </button>
                        </div>

                        {pdfProgressMsg && (
                          <div
                            style={{
                              padding: "10px 12px",
                              borderRadius: "8px",
                              backgroundColor: "var(--accent-light)",
                              color: "var(--accent-color)",
                              fontSize: "0.84rem",
                              fontWeight: 600,
                            }}
                          >
                            ⏳ {pdfProgressMsg}
                          </div>
                        )}

                        {pdfErrorMsg && (
                          <div
                            style={{
                              padding: "10px 12px",
                              borderRadius: "8px",
                              backgroundColor: "var(--danger-light)",
                              color: "var(--danger-color)",
                              fontSize: "0.83rem",
                            }}
                          >
                            {pdfErrorMsg}
                          </div>
                        )}

                        {/* Extracted PDF Diagrams Results Grid */}
                        {pdfExtractedDiagrams.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                              <span style={{ fontWeight: 700, fontSize: "0.9rem" }}>
                                Extracted {pdfExtractedDiagrams.length} Diagram(s) from PDF
                              </span>
                              {onBulkSave && (
                                <button
                                  type="button"
                                  className="notion-btn"
                                  disabled={saving || selectedPdfCount === 0}
                                  onClick={handleSaveBulkPdfDiagrams}
                                >
                                  <Check size={15} /> Save All Selected to Deck ({selectedPdfCount})
                                </button>
                              )}
                            </div>

                            <div
                              style={{
                                display: "grid",
                                gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))",
                                gap: "10px",
                              }}
                            >
                              {pdfExtractedDiagrams.map((dCard, idx) => {
                                const lblCount = parseDiagramData(dCard.diagram_data).labels.length;
                                const checked = Boolean(pdfSelectedMap[idx]);
                                return (
                                  <div
                                    key={idx}
                                    style={{
                                      border: checked
                                        ? "1.5px solid var(--accent-color)"
                                        : "1px solid var(--border-color)",
                                      borderRadius: "8px",
                                      padding: "10px",
                                      backgroundColor: "var(--bg-primary)",
                                      display: "flex",
                                      flexDirection: "column",
                                      gap: "8px",
                                    }}
                                  >
                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                      {onBulkSave ? (
                                        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.76rem", fontWeight: 700, cursor: "pointer" }}>
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={() =>
                                              setPdfSelectedMap((prev) => ({
                                                ...prev,
                                                [idx]: !prev[idx],
                                              }))
                                            }
                                          />
                                          Page {dCard.sourcePage}
                                        </label>
                                      ) : (
                                        <span style={{ fontSize: "0.75rem", fontWeight: 700, color: "var(--text-muted)" }}>
                                          Page {dCard.sourcePage}
                                        </span>
                                      )}
                                      <span style={{ fontSize: "0.72rem", color: "var(--accent-color)", fontWeight: 700 }}>
                                        🏷️ {lblCount} labels
                                      </span>
                                    </div>

                                    {dCard.back_image_url && (
                                      <div
                                        style={{
                                          height: "120px",
                                          backgroundColor: "#fff",
                                          borderRadius: "6px",
                                          border: "1px solid var(--border-color)",
                                          display: "flex",
                                          alignItems: "center",
                                          justifyContent: "center",
                                          padding: "4px",
                                        }}
                                      >
                                        <img
                                          src={dCard.back_image_url}
                                          alt={dCard.front}
                                          style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
                                        />
                                      </div>
                                    )}

                                    <div style={{ fontWeight: 700, fontSize: "0.84rem" }}>{dCard.front}</div>

                                    <button
                                      type="button"
                                      className="notion-btn secondary"
                                      style={{ padding: "5px 8px", fontSize: "0.76rem", justifyContent: "center" }}
                                      onClick={() => handleLoadExtractedCardIntoEditor(dCard)}
                                    >
                                      Edit Masks & Use Single
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* MODE 2: UPLOAD / PASTE IMAGE */}
                {sourceMode === "upload" && (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingOver(true);
                    }}
                    onDragLeave={() => setIsDraggingOver(false)}
                    onDrop={async (e) => {
                      e.preventDefault();
                      setIsDraggingOver(false);
                      const files = Array.from(e.dataTransfer.files);
                      const f = files.find(
                        (x) =>
                          x.type.startsWith("image/") ||
                          x.type === "application/pdf" ||
                          x.name.toLowerCase().endsWith(".pdf")
                      );
                      if (f) await processFile(f);
                    }}
                    style={{
                      border: isDraggingOver ? "2px dashed var(--accent-color)" : "2px dashed var(--border-color)",
                      borderRadius: "10px",
                      padding: "32px 20px",
                      textAlign: "center",
                      backgroundColor: isDraggingOver ? "var(--accent-light)" : "var(--bg-secondary)",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: "12px",
                    }}
                  >
                    <ImagePlus size={32} color="var(--accent-color)" />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: "0.95rem" }}>
                        Drop a diagram image (or PDF) here, paste (Ctrl+V), or choose a file
                      </div>
                      <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginTop: "4px" }}>
                        Once attached, AI can auto-detect every label or you can drag boxes over labels to mask them.
                      </div>
                    </div>
                    <label className="notion-btn" style={{ cursor: "pointer" }}>
                      <Plus size={15} /> Choose Image File
                      <input
                        type="file"
                        accept="image/*,.pdf,application/pdf"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) processFile(f);
                          e.target.value = "";
                        }}
                        style={{ display: "none" }}
                      />
                    </label>
                  </div>
                )}

                {/* MODE 3: CAMERA */}
                {sourceMode === "camera" && (
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "12px" }}>
                    {cameraStream ? (
                      <div className="camera-preview-container" style={{ width: "100%" }}>
                        <video ref={videoRef} autoPlay playsInline className="camera-video" />
                        <div className="camera-controls">
                          <button type="button" className="notion-btn" onClick={captureCameraSnapshot}>
                            <Camera size={15} /> Capture Diagram
                          </button>
                          <button type="button" className="notion-btn secondary" onClick={stopCamera}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button type="button" className="notion-btn" onClick={startCamera}>
                        <Play size={15} /> Open Camera
                      </button>
                    )}
                    <canvas ref={snapCanvasRef} style={{ display: "none" }} />
                  </div>
                )}

                {/* MODE 4: DRAW */}
                {sourceMode === "draw" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                    <DiagramDrawingCanvas
                      ref={drawCanvasRef}
                      height={300}
                      onChangeHasContent={setHasCanvasStrokes}
                    />
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <button
                        type="button"
                        className="notion-btn"
                        disabled={!hasCanvasStrokes}
                        onClick={applyCanvasAsDiagram}
                      >
                        <Check size={15} /> Use Sketch & Configure Labels
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* Interactive Diagram & Label Mask Editor */
              <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    <span style={{ fontWeight: 700, fontSize: "0.9rem" }}>
                      Diagram Label Masks ({labels.length})
                    </span>
                    <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                      Drag over any part/word on the diagram to add a box, or let AI detect & auto-fill missing/blank labels.
                    </span>
                  </div>

                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="notion-btn"
                      onClick={handleAutoDetectLabels}
                      disabled={detectingAI}
                      style={{
                        background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
                        color: "#fff",
                        padding: "6px 12px",
                        fontSize: "0.8rem",
                      }}
                    >
                      <Sparkles size={14} />{" "}
                      {detectingAI ? "Detecting & Filling..." : "AI Auto-Detect & Fill Labels"}
                    </button>
                    <button
                      type="button"
                      className="notion-btn secondary"
                      style={{ padding: "6px 10px", fontSize: "0.8rem", color: "var(--danger-color)" }}
                      onClick={() => {
                        setDiagramImageUrl(null);
                        setLabels([]);
                      }}
                    >
                      Change Source / PDF
                    </button>
                  </div>
                </div>

                <MaskedDiagramViewer
                  src={diagramImageUrl}
                  alt={title || "Diagram"}
                  labels={labels}
                  mode="edit"
                  activeLabelNumber={activeLabelNumber}
                  onSelectLabel={(num) => {
                    setActiveLabelNumber(num);
                    labelInputRefs.current[num]?.focus();
                  }}
                  onAddBox={handleAddBoxOnImage}
                  onUpdateBox={handleUpdateBoxOnImage}
                  onDeleteLabel={handleDeleteLabel}
                  maxHeight={360}
                />

                {/* Editable Label List */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    border: "1px solid var(--border-color)",
                    borderRadius: "8px",
                    padding: "12px",
                    backgroundColor: "var(--bg-secondary)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--text-secondary)" }}>
                      Recorded Label Names
                    </span>
                    <button
                      type="button"
                      className="notion-btn secondary"
                      style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                      onClick={handleAddTextOnlyLabel}
                    >
                      <Plus size={13} /> Add Unpinned Label
                    </button>
                  </div>

                  {labels.length === 0 ? (
                    <div style={{ fontSize: "0.82rem", color: "var(--text-muted)", fontStyle: "italic", padding: "8px 0" }}>
                      No labels recorded yet. Drag across labels on the image above, click{" "}
                      <strong>AI Auto-Detect Labels</strong>, or click <strong>Add Unpinned Label</strong>.
                    </div>
                  ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: "8px" }}>
                      {labels.map((lbl) => (
                        <div
                          key={lbl.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                            padding: "4px 6px",
                            borderRadius: "6px",
                            border:
                              activeLabelNumber === lbl.number
                                ? "1.5px solid var(--accent-color)"
                                : "1px solid var(--border-color)",
                            backgroundColor: "var(--bg-primary)",
                          }}
                        >
                          <span
                            style={{
                              backgroundColor: lbl.box_2d ? "var(--accent-color)" : "var(--text-muted)",
                              color: "#fff",
                              fontSize: "0.72rem",
                              fontWeight: 700,
                              padding: "2px 6px",
                              borderRadius: "999px",
                              flexShrink: 0,
                            }}
                            title={lbl.box_2d ? "Masked on diagram image" : "Text-only label"}
                          >
                            #{lbl.number}
                          </span>
                          <input
                            ref={(el) => {
                              labelInputRefs.current[lbl.number] = el;
                            }}
                            type="text"
                            className="notion-input"
                            style={{ padding: "4px 8px", fontSize: "0.84rem", border: "none", flex: 1 }}
                            placeholder={`Label #${lbl.number} name...`}
                            value={lbl.text}
                            onFocus={() => setActiveLabelNumber(lbl.number)}
                            onChange={(e) => {
                              const val = e.target.value;
                              setLabels((prev) =>
                                prev.map((item) =>
                                  item.id === lbl.id ? { ...item, text: val } : item
                                )
                              );
                            }}
                          />
                          {lbl.auto_filled && (
                            <span
                              title="AI inferred and auto-filled this missing label on a blank diagram"
                              style={{
                                fontSize: "0.65rem",
                                fontWeight: 700,
                                padding: "2px 5px",
                                borderRadius: "4px",
                                backgroundColor: "rgba(139, 92, 246, 0.14)",
                                color: "#8b5cf6",
                                whiteSpace: "nowrap",
                                flexShrink: 0,
                              }}
                            >
                              ✨ AI
                            </span>
                          )}
                          <button
                            type="button"
                            className="theme-toggle-btn"
                            style={{ color: "var(--danger-color)", padding: "3px" }}
                            onClick={() => handleDeleteLabel(lbl.id)}
                            title="Delete label"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="notion-modal-footer">
            <button
              type="button"
              className="notion-btn secondary"
              onClick={() => {
                stopCamera();
                pdfAbortRef.current?.abort();
                onClose();
              }}
              disabled={saving}
            >
              Cancel
            </button>
            {diagramImageUrl && (
              <button type="submit" className="notion-btn" disabled={saving || detectingAI || pdfBusy}>
                {editingCard ? "Save Diagram Changes" : "Save Diagram"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
