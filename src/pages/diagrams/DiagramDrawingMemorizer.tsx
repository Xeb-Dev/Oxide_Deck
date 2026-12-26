import React, { useState, useRef, useEffect, useMemo } from "react";
import {
  ArrowLeft,
  Pencil,
  Camera,
  Sparkles,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  SkipForward,
  CheckCircle2,
  AlertCircle,
  Play,
  Plus,
  Check,
  X,
} from "lucide-react";
import { parseDiagramData, type Flashcard, type DiagramLabel } from "../../services/db";
import {
  evaluateDrawnDiagramWithAI,
  type DiagramEvaluationResult,
} from "../../services/llm";
import { convertToWebP } from "../../utils/image";
import DiagramDrawingCanvas, {
  type DiagramDrawingCanvasHandle,
  type DraggableBoardLabel,
} from "../../components/DiagramDrawingCanvas";
import FlashcardImage from "../../components/FlashcardImage";
import MaskedDiagramViewer from "../../components/MaskedDiagramViewer";
import ReportAIContentButton from "../../components/ReportAIContentButton";
import type { DiagramSessionOutcome } from "./DiagramWordsMemorizer";
import { sounds } from "../../utils/soundEffects";

interface DiagramDrawingMemorizerProps {
  title: string;
  cards: Flashcard[];
  onComplete: (outcome: DiagramSessionOutcome) => void;
  onExit: () => void;
}

interface SavedCardDrawingState {
  inputMode: "draw" | "camera";
  canvasSnapshot: ImageData | null;
  hasCanvasStrokes: boolean;
  boardLabels: DraggableBoardLabel[];
  capturedPhotoUrl: string | null;
  submittedDrawingUrl: string | null;
  evaluation: DiagramEvaluationResult | null;
}

export default function DiagramDrawingMemorizer({
  title,
  cards,
  onComplete,
  onExit,
}: DiagramDrawingMemorizerProps) {
  const [cardIndex, setCardIndex] = useState(0);
  const activeCard = cards[cardIndex];

  const [inputMode, setInputMode] = useState<"draw" | "camera">("draw");
  const canvasRef = useRef<DiagramDrawingCanvasHandle>(null);
  const [hasCanvasStrokes, setHasCanvasStrokes] = useState(false);

  // Camera / Photo states
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [capturedPhotoUrl, setCapturedPhotoUrl] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const snapCanvasRef = useRef<HTMLCanvasElement>(null);

  // Interactive board labels for on-screen canvas (starts empty so total label count is never revealed!)
  const [boardLabels, setBoardLabels] = useState<DraggableBoardLabel[]>([]);

  // AI Checking & Result states
  const [checkingAI, setCheckingAI] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [submittedDrawingUrl, setSubmittedDrawingUrl] = useState<string | null>(null);
  const [evaluation, setEvaluation] = useState<DiagramEvaluationResult | null>(null);

  // Session metrics & per-card saved work so Previous / Skip never loses drawings or results
  const startTimeRef = useRef<number>(Date.now());
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const [cardScores, setCardScores] = useState<Record<string, number>>({});
  const [weakCardSet, setWeakCardSet] = useState<Set<string>>(new Set());
  const savedCardStatesRef = useRef<Record<string, SavedCardDrawingState>>({});

  const expectedLabels: DiagramLabel[] = useMemo(() => {
    if (!activeCard) return [];
    return parseDiagramData(activeCard.diagram_data).labels;
  }, [activeCard]);

  const referenceImgUrl =
    activeCard?.back_image_url || activeCard?.front_image_url || activeCard?.image_url || null;

  const stopCamera = () => {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      setCameraStream(null);
    }
  };

  const persistCurrentCardState = (overrideEval?: DiagramEvaluationResult | null) => {
    if (!activeCard) return;
    const prevSaved = savedCardStatesRef.current[activeCard.id];
    const liveSnap = canvasRef.current?.getSnapshot() ?? null;
    savedCardStatesRef.current[activeCard.id] = {
      inputMode,
      canvasSnapshot: liveSnap || prevSaved?.canvasSnapshot || null,
      hasCanvasStrokes,
      boardLabels,
      capturedPhotoUrl,
      submittedDrawingUrl,
      evaluation: overrideEval !== undefined ? overrideEval : evaluation,
    };
  };

  useEffect(() => {
    stopCamera();
    setAiError(null);
    const saved = activeCard ? savedCardStatesRef.current[activeCard.id] : undefined;
    if (saved) {
      setInputMode(saved.inputMode);
      setCapturedPhotoUrl(saved.capturedPhotoUrl);
      setHasCanvasStrokes(saved.hasCanvasStrokes);
      setBoardLabels(saved.boardLabels);
      setSubmittedDrawingUrl(saved.submittedDrawingUrl);
      setEvaluation(saved.evaluation);
      if (!saved.evaluation && saved.inputMode === "draw") {
        requestAnimationFrame(() => {
          canvasRef.current?.restoreSnapshot(saved.canvasSnapshot, saved.hasCanvasStrokes);
        });
      }
    } else {
      setInputMode("draw");
      setCapturedPhotoUrl(null);
      setHasCanvasStrokes(false);
      setBoardLabels([]);
      setSubmittedDrawingUrl(null);
      setEvaluation(null);
      requestAnimationFrame(() => {
        canvasRef.current?.clear();
      });
    }
    return () => {
      stopCamera();
    };
  }, [cardIndex, activeCard?.id]);

  if (!activeCard) return null;

  const startCamera = async () => {
    try {
      setAiError(null);
      setCapturedPhotoUrl(null);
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
      console.error("Camera error:", err);
      setAiError("Could not access camera. You can upload an image file of your drawing instead.");
    }
  };

  const capturePhoto = async () => {
    if (!videoRef.current || !snapCanvasRef.current) return;
    const video = videoRef.current;
    const canvas = snapCanvasRef.current;
    canvas.width = video.videoWidth || 960;
    canvas.height = video.videoHeight || 600;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const raw = canvas.toDataURL("image/jpeg", 0.92);
    const webp = await convertToWebP(raw, 0.88);
    setCapturedPhotoUrl(webp);
    stopCamera();
  };

  const handlePhotoFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const webp = await convertToWebP(file, 0.88);
      setCapturedPhotoUrl(webp);
      setAiError(null);
    } catch {
      setAiError("Failed to read uploaded image file.");
    } finally {
      e.target.value = "";
    }
  };

  const handleCheckWithAI = async () => {
    if (!referenceImgUrl) {
      setAiError("This card does not have a reference diagram image attached.");
      return;
    }

    let userImgUrl: string | null = null;
    if (inputMode === "draw") {
      userImgUrl = canvasRef.current?.exportWebP() || null;
      if (!userImgUrl) {
        setAiError("Please draw the diagram on the canvas before checking with AI.");
        return;
      }
    } else {
      userImgUrl = capturedPhotoUrl;
      if (!userImgUrl) {
        setAiError("Please take a picture or upload a photo of your drawn diagram first.");
        return;
      }
    }

    const snapBeforeCheck =
      inputMode === "draw"
        ? canvasRef.current?.getSnapshot() ??
          savedCardStatesRef.current[activeCard.id]?.canvasSnapshot ??
          null
        : null;

    try {
      setCheckingAI(true);
      setAiError(null);
      setSubmittedDrawingUrl(userImgUrl);

      const res = await evaluateDrawnDiagramWithAI({
        diagramTitle: activeCard.front,
        referenceImageUrl: referenceImgUrl,
        userDrawingDataUrl: userImgUrl,
        expectedLabels,
      });

      setEvaluation(res);
      setCardScores((prev) => ({ ...prev, [activeCard.id]: res.overallScore }));
      savedCardStatesRef.current[activeCard.id] = {
        inputMode,
        canvasSnapshot: snapBeforeCheck,
        hasCanvasStrokes,
        boardLabels,
        capturedPhotoUrl,
        submittedDrawingUrl: userImgUrl,
        evaluation: res,
      };

      if (res.isCorrect) {
        sounds.playTileSnap();
        const ns = streak + 1;
        setStreak(ns);
        if (ns > maxStreak) setMaxStreak(ns);
      } else {
        setStreak(0);
        setWeakCardSet((prev) => new Set(prev).add(activeCard.id));
      }
    } catch (err: any) {
      console.error("AI diagram check error:", err);
      setAiError(
        err?.message ||
          "AI check failed. Make sure a vision-capable model (e.g. Gemini Flash/Pro) is configured in Settings."
      );
    } finally {
      setCheckingAI(false);
    }
  };

  const handleRetryCurrent = () => {
    const prevSnap = savedCardStatesRef.current[activeCard.id]?.canvasSnapshot ?? null;
    const hadStrokes = Boolean(prevSnap);
    setEvaluation(null);
    setSubmittedDrawingUrl(null);
    setHasCanvasStrokes(hadStrokes);
    setAiError(null);
    if (savedCardStatesRef.current[activeCard.id]) {
      savedCardStatesRef.current[activeCard.id].evaluation = null;
      savedCardStatesRef.current[activeCard.id].submittedDrawingUrl = null;
    }
    if (inputMode === "draw" && prevSnap) {
      requestAnimationFrame(() => {
        canvasRef.current?.restoreSnapshot(prevSnap, true);
      });
    }
  };

  const finishSession = (scoresMap: Record<string, number>, weakSet: Set<string>) => {
    const scoresArr = cards.map((c) => scoresMap[c.id] ?? 0);
    const avgAccuracy =
      scoresArr.length > 0
        ? Math.round(scoresArr.reduce((a, b) => a + b, 0) / scoresArr.length)
        : 0;
    const masteredIds = cards
      .filter((c) => (scoresMap[c.id] ?? 0) >= 75 && !weakSet.has(c.id))
      .map((c) => c.id);
    const weakIds = cards
      .filter((c) => !masteredIds.includes(c.id))
      .map((c) => c.id);

    onComplete({
      accuracyPct: avgAccuracy,
      maxStreak,
      timeSpentSeconds: Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000)),
      itemsMastered: masteredIds.length,
      totalItems: cards.length,
      masteredCardIds: masteredIds,
      weakCardIds: weakIds,
    });
  };

  const handlePreviousDiagram = () => {
    if (cardIndex <= 0 || checkingAI) return;
    persistCurrentCardState();
    setCardIndex((i) => i - 1);
  };

  const handleSkipDiagram = () => {
    if (checkingAI) return;
    persistCurrentCardState();
    const nextWeak = new Set(weakCardSet);
    if (!evaluation) {
      nextWeak.add(activeCard.id);
      setWeakCardSet(nextWeak);
    }
    if (cardIndex + 1 < cards.length) {
      setCardIndex((i) => i + 1);
    } else {
      finishSession(cardScores, nextWeak);
    }
  };

  const handleNextDiagram = () => {
    if (checkingAI) return;
    persistCurrentCardState();
    const score = evaluation ? evaluation.overallScore : (cardScores[activeCard.id] ?? 0);
    const updatedScores = { ...cardScores, [activeCard.id]: score };
    setCardScores(updatedScores);

    const nextWeak = new Set(weakCardSet);
    if (score < 75) {
      nextWeak.add(activeCard.id);
    }

    if (cardIndex + 1 < cards.length) {
      setWeakCardSet(nextWeak);
      setCardIndex((i) => i + 1);
    } else {
      finishSession(updatedScores, nextWeak);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {/* Top Bar */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <button
          type="button"
          className="notion-btn secondary"
          onClick={() => {
            stopCamera();
            onExit();
          }}
        >
          <ArrowLeft size={15} /> Exit Session
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="notion-btn secondary"
            style={{ padding: "5px 10px", fontSize: "0.8rem" }}
            onClick={handlePreviousDiagram}
            disabled={cardIndex === 0 || checkingAI}
            title="Go back to previous diagram"
          >
            <ChevronLeft size={15} /> Back
          </button>

          <span
            style={{
              fontSize: "0.82rem",
              fontWeight: 700,
              padding: "4px 10px",
              borderRadius: "999px",
              backgroundColor: "rgba(139, 92, 246, 0.14)",
              color: "#8b5cf6",
            }}
          >
            ✏️ Diagram {cardIndex + 1} / {cards.length}
          </span>

          <button
            type="button"
            className="notion-btn secondary"
            style={{ padding: "5px 10px", fontSize: "0.8rem" }}
            onClick={evaluation ? handleNextDiagram : handleSkipDiagram}
            disabled={checkingAI}
            title={
              evaluation
                ? cardIndex + 1 < cards.length
                  ? "Continue to next diagram"
                  : "Finish session"
                : cardIndex + 1 < cards.length
                  ? "Skip this diagram for now (you can come back with Back)"
                  : "Skip and finish session"
            }
          >
            {evaluation ? (
              cardIndex + 1 < cards.length ? (
                <>
                  Next <ChevronRight size={15} />
                </>
              ) : (
                <>
                  Finish <CheckCircle2 size={14} />
                </>
              )
            ) : cardIndex + 1 < cards.length ? (
              <>
                Skip <SkipForward size={14} />
              </>
            ) : (
              <>
                Skip & Finish <SkipForward size={14} />
              </>
            )}
          </button>
        </div>
      </div>

      {/* Prompt Card */}
      <div
        style={{
          padding: "16px 20px",
          borderRadius: "10px",
          border: "1px solid var(--border-color)",
          backgroundColor: "var(--bg-secondary)",
        }}
      >
        <div style={{ fontSize: "0.75rem", fontWeight: 700, textTransform: "uppercase", color: "var(--text-muted)" }}>
          {title} · Draw from Memory
        </div>
        <h2 style={{ margin: "4px 0 6px 0", fontSize: "1.35rem", fontWeight: 700 }}>
          {activeCard.front}
        </h2>
        <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--text-secondary)" }}>
          {inputMode === "draw"
            ? "Draw this diagram from memory and drag labels onto your sketch to point to each part, then click "
            : "Draw and label this diagram on paper from memory, take or upload a clear photo, then click "}
          <strong>Check Diagram with AI</strong>.
        </p>
      </div>

      {!evaluation ? (
        <>
          {/* Switcher: Draw on Screen vs Take a Picture */}
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className={`notion-btn ${inputMode === "draw" ? "" : "secondary"}`}
              onClick={() => {
                stopCamera();
                setInputMode("draw");
              }}
            >
              <Pencil size={15} /> Draw on Screen
            </button>
            <button
              type="button"
              className={`notion-btn ${inputMode === "camera" ? "" : "secondary"}`}
              onClick={() => {
                setInputMode("camera");
              }}
            >
              <Camera size={15} /> Take Picture / Upload Photo
            </button>
          </div>

          {/* Drawing Surface OR Camera View */}
          {inputMode === "draw" ? (
            <DiagramDrawingCanvas
              ref={canvasRef}
              height={390}
              onChangeHasContent={setHasCanvasStrokes}
              boardLabels={boardLabels}
              onChangeBoardLabels={setBoardLabels}
            />
          ) : (
            <div
              style={{
                border: "1px solid var(--border-color)",
                borderRadius: "10px",
                padding: "24px",
                backgroundColor: "var(--bg-secondary)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "14px",
              }}
            >
              {!cameraStream && !capturedPhotoUrl ? (
                <>
                  <Camera size={36} color="var(--text-muted)" />
                  <div style={{ textAlign: "center" }}>
                    <div style={{ fontWeight: 600 }}>Photograph your hand-drawn diagram</div>
                    <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", marginTop: "4px" }}>
                      Draw and label the diagram on paper, then snap a picture with your camera or select an image file.
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                    <button type="button" className="notion-btn" onClick={startCamera}>
                      <Play size={14} /> Open Camera
                    </button>
                    <label className="notion-btn secondary" style={{ cursor: "pointer" }}>
                      <Plus size={14} /> Upload Photo
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handlePhotoFileUpload}
                        style={{ display: "none" }}
                      />
                    </label>
                  </div>
                </>
              ) : cameraStream ? (
                <div className="camera-preview-container" style={{ width: "100%" }}>
                  <video ref={videoRef} autoPlay playsInline className="camera-video" />
                  <div className="camera-controls">
                    <button type="button" className="notion-btn" onClick={capturePhoto}>
                      <Camera size={15} /> Capture Photo
                    </button>
                    <button type="button" className="notion-btn secondary" onClick={stopCamera}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "10px" }}>
                  <img
                    src={capturedPhotoUrl!}
                    alt="Your hand-drawn diagram"
                    style={{
                      maxWidth: "100%",
                      maxHeight: "340px",
                      borderRadius: "8px",
                      border: "1px solid var(--border-strong)",
                      backgroundColor: "#fff",
                    }}
                  />
                  <button
                    type="button"
                    className="notion-btn secondary"
                    onClick={() => setCapturedPhotoUrl(null)}
                  >
                    <RotateCcw size={14} /> Retake / Choose Another Photo
                  </button>
                </div>
              )}
              <canvas ref={snapCanvasRef} style={{ display: "none" }} />
            </div>
          )}

          {aiError && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "12px 14px",
                borderRadius: "8px",
                backgroundColor: "var(--danger-light)",
                border: "1px solid var(--danger-color)",
                color: "var(--danger-color)",
                fontSize: "0.86rem",
              }}
            >
              <AlertCircle size={16} style={{ flexShrink: 0 }} />
              <span>{aiError}</span>
            </div>
          )}

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={handlePreviousDiagram}
                disabled={cardIndex === 0 || checkingAI}
              >
                <ChevronLeft size={15} /> Previous
              </button>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={handleSkipDiagram}
                disabled={checkingAI}
              >
                {cardIndex + 1 < cards.length ? (
                  <>
                    Skip Diagram <SkipForward size={14} />
                  </>
                ) : (
                  <>
                    Skip & Finish <SkipForward size={14} />
                  </>
                )}
              </button>
            </div>

            <button
              type="button"
              className="notion-btn"
              onClick={handleCheckWithAI}
              disabled={
                checkingAI ||
                (inputMode === "draw"
                  ? !hasCanvasStrokes && !boardLabels.some((l) => l.placed)
                  : !capturedPhotoUrl)
              }
              style={{
                background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
                color: "#fff",
                padding: "10px 20px",
                fontSize: "0.95rem",
              }}
            >
              <Sparkles size={16} />{" "}
              {checkingAI ? "Vision AI is Checking Your Diagram..." : "Check Diagram with AI"}
            </button>
          </div>
        </>
      ) : (
        /* AI Evaluation & Side-by-Side Comparison View */
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "16px",
            border: "1px solid var(--border-color)",
            borderRadius: "12px",
            padding: "20px",
            backgroundColor: "var(--bg-secondary)",
          }}
        >
          {/* Score Banner */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "12px",
              padding: "14px 18px",
              borderRadius: "10px",
              backgroundColor: evaluation.isCorrect ? "var(--success-light)" : "var(--warning-light)",
              border: `1.5px solid ${evaluation.isCorrect ? "var(--success-color)" : "var(--warning-color)"}`,
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              <span
                style={{
                  fontWeight: 800,
                  fontSize: "1.15rem",
                  color: evaluation.isCorrect ? "var(--success-color)" : "var(--warning-color)",
                }}
              >
                {evaluation.isCorrect ? "✓ Diagram Verified!" : "Almost There — Review Differences"}
              </span>
              <span style={{ fontSize: "0.88rem", color: "var(--text-primary)" }}>
                {evaluation.feedback}
              </span>
            </div>

            <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
              <div style={{ textAlign: "center", padding: "6px 12px", borderRadius: "8px", backgroundColor: "var(--bg-primary)" }}>
                <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", fontWeight: 700 }}>OVERALL</div>
                <div style={{ fontSize: "1.2rem", fontWeight: 800 }}>{evaluation.overallScore}%</div>
              </div>
              <div style={{ textAlign: "center", padding: "6px 12px", borderRadius: "8px", backgroundColor: "var(--bg-primary)" }}>
                <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", fontWeight: 700 }}>DRAWING</div>
                <div style={{ fontSize: "1.2rem", fontWeight: 800 }}>{evaluation.drawingScore}%</div>
              </div>
              {(evaluation.labelResults.length > 0 || expectedLabels.length > 0) && (
                <div style={{ textAlign: "center", padding: "6px 12px", borderRadius: "8px", backgroundColor: "var(--bg-primary)" }}>
                  <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", fontWeight: 700 }}>LABELS</div>
                  <div style={{ fontSize: "1.2rem", fontWeight: 800 }}>{evaluation.labelsScore}%</div>
                </div>
              )}
            </div>
          </div>

          {/* Side-by-Side Comparison */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "14px" }}>
            <div
              style={{
                border: "1px solid var(--border-color)",
                borderRadius: "8px",
                padding: "12px",
                backgroundColor: "#ffffff",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <span style={{ fontSize: "0.76rem", fontWeight: 700, textTransform: "uppercase", color: "#475569" }}>
                Reference Diagram {expectedLabels.some((l) => l.auto_filled) ? "(AI Auto-Filled Labels)" : ""}
              </span>
              {expectedLabels.some((l) => l.auto_filled && l.box_2d) ? (
                <MaskedDiagramViewer
                  src={referenceImgUrl}
                  alt="Reference Diagram"
                  labels={expectedLabels}
                  mode="preview"
                  maxHeight={260}
                />
              ) : (
                <FlashcardImage
                  src={referenceImgUrl}
                  alt="Reference Diagram"
                  style={{ maxWidth: "100%", maxHeight: "260px", objectFit: "contain" }}
                />
              )}
            </div>

            <div
              style={{
                border: "1px solid var(--border-color)",
                borderRadius: "8px",
                padding: "12px",
                backgroundColor: "#ffffff",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <span style={{ fontSize: "0.76rem", fontWeight: 700, textTransform: "uppercase", color: "#475569" }}>
                Your Drawn Diagram
              </span>
              {submittedDrawingUrl && (
                <img
                  src={submittedDrawingUrl}
                  alt="Your Drawing"
                  style={{ maxWidth: "100%", maxHeight: "260px", objectFit: "contain" }}
                />
              )}
            </div>
          </div>

          {/* Strengths & Missing Details */}
          {(evaluation.strengths.length > 0 || evaluation.missingOrIncorrect.length > 0) && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "12px" }}>
              {evaluation.strengths.length > 0 && (
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "8px",
                    backgroundColor: "var(--bg-primary)",
                    border: "1px solid var(--border-color)",
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: "0.84rem", color: "var(--success-color)", marginBottom: "6px" }}>
                    ✓ What You Got Right
                  </div>
                  <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "0.83rem", display: "flex", flexDirection: "column", gap: "4px" }}>
                    {evaluation.strengths.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}

              {evaluation.missingOrIncorrect.length > 0 && (
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "8px",
                    backgroundColor: "var(--bg-primary)",
                    border: "1px solid var(--border-color)",
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: "0.84rem", color: "var(--danger-color)", marginBottom: "6px" }}>
                    ✗ To Improve / Missing Details
                  </div>
                  <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "0.83rem", display: "flex", flexDirection: "column", gap: "4px" }}>
                    {evaluation.missingOrIncorrect.map((m, idx) => (
                      <li key={idx}>{m}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Label-by-Label Verification */}
          {evaluation.labelResults.length > 0 && (
            <div
              style={{
                padding: "12px",
                borderRadius: "8px",
                backgroundColor: "var(--bg-primary)",
                border: "1px solid var(--border-color)",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <span style={{ fontWeight: 700, fontSize: "0.85rem" }}>Label Check</span>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: "8px" }}>
                {evaluation.labelResults.map((lr) => (
                  <div
                    key={lr.number}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      padding: "6px 8px",
                      borderRadius: "6px",
                      border: `1px solid ${lr.isMatch ? "var(--success-color)" : "var(--danger-color)"}`,
                      backgroundColor: lr.isMatch ? "var(--success-light)" : "var(--danger-light)",
                      fontSize: "0.82rem",
                    }}
                  >
                    {lr.isMatch ? (
                      <Check size={14} color="var(--success-color)" style={{ flexShrink: 0 }} />
                    ) : (
                      <X size={14} color="var(--danger-color)" style={{ flexShrink: 0 }} />
                    )}
                    <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                      <span>
                        <strong>#{lr.number} {lr.expected}</strong>
                      </span>
                      {!lr.isMatch && (
                        <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                          You entered: {lr.userTyped || "(blank)"}
                        </span>
                      )}
                      {lr.comment && (
                        <span style={{ fontSize: "0.74rem", color: "var(--text-secondary)", fontStyle: "italic" }}>
                          {lr.comment}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Footer Buttons */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={handlePreviousDiagram}
                disabled={cardIndex === 0}
              >
                <ChevronLeft size={15} /> Previous
              </button>
              <button type="button" className="notion-btn secondary" onClick={handleRetryCurrent}>
                <RotateCcw size={15} /> Redraw / Try Again
              </button>
              <ReportAIContentButton
                compact
                feature="Diagram AI Evaluation"
                contentPreview={evaluation.missingOrIncorrect.join("; ") || evaluation.strengths.join("; ")}
              />
            </div>
            <button type="button" className="notion-btn" onClick={handleNextDiagram}>
              {cardIndex + 1 < cards.length ? (
                <>
                  Next Diagram <ChevronRight size={16} />
                </>
              ) : (
                <>
                  Finish Session <CheckCircle2 size={16} />
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
