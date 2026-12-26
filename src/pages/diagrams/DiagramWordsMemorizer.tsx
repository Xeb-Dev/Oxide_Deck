import { useState, useEffect, useRef, useMemo } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  HelpCircle,
  Eye,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  SkipForward,
  Sparkles,
  Check,
  X,
} from "lucide-react";
import {
  parseDiagramData,
  serializeDiagramData,
  updateFlashcard,
  type Flashcard,
  type DiagramLabel,
} from "../../services/db";
import { detectDiagramLabelsWithAI } from "../../services/llm";
import MaskedDiagramViewer from "../../components/MaskedDiagramViewer";
import { sounds } from "../../utils/soundEffects";

export interface DiagramSessionOutcome {
  accuracyPct: number;
  maxStreak: number;
  timeSpentSeconds: number;
  itemsMastered: number;
  totalItems: number;
  masteredCardIds: string[];
  weakCardIds: string[];
}

interface DiagramWordsMemorizerProps {
  title: string;
  cards: Flashcard[];
  onComplete: (outcome: DiagramSessionOutcome) => void;
  onExit: () => void;
}

function normalizeLabel(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isLabelMatch(userRaw: string, targetRaw: string): boolean {
  const u = normalizeLabel(userRaw);
  const t = normalizeLabel(targetRaw);
  if (!u || !t) return false;
  if (u === t) return true;
  // Allow 1-character typo on words >= 6 chars (Levenshtein <= 1)
  if (t.length >= 6 && Math.abs(u.length - t.length) <= 1) {
    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < u.length && j < t.length) {
      if (u[i] === t[j]) {
        i++;
        j++;
      } else {
        edits++;
        if (edits > 1) return false;
        if (u.length > t.length) i++;
        else if (t.length > u.length) j++;
        else {
          i++;
          j++;
        }
      }
    }
    if (i < u.length || j < t.length) edits++;
    return edits <= 1;
  }
  return false;
}

interface SavedWordsCardState {
  typedValues: Record<number, string>;
  solvedNumbers: number[];
  revealedNumbers: number[];
  wrongNumbers: number[];
  checkedOnce: boolean;
}

export default function DiagramWordsMemorizer({
  title,
  cards,
  onComplete,
  onExit,
}: DiagramWordsMemorizerProps) {
  const [cardList, setCardList] = useState<Flashcard[]>(cards);
  const [cardIndex, setCardIndex] = useState(0);
  const activeCard = cardList[cardIndex];

  const [typedValues, setTypedValues] = useState<Record<number, string>>({});
  const [solvedNumbers, setSolvedNumbers] = useState<Set<number>>(new Set());
  const [revealedNumbers, setRevealedNumbers] = useState<Set<number>>(new Set());
  const [wrongNumbers, setWrongNumbers] = useState<Set<number>>(new Set());
  const [activeLabelNum, setActiveLabelNum] = useState<number | null>(1);
  const [checkedOnce, setCheckedOnce] = useState(false);
  const [detectingMissingLabels, setDetectingMissingLabels] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);

  // Session metrics & per-card saved progress for Back / Skip navigation
  const startTimeRef = useRef<number>(Date.now());
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const [cardScores, setCardScores] = useState<Record<string, number>>({});
  const [weakCardSet, setWeakCardSet] = useState<Set<string>>(new Set());
  const savedCardStatesRef = useRef<Record<string, SavedWordsCardState>>({});

  const inputRefs = useRef<Record<number, HTMLInputElement | null>>({});

  const labels: DiagramLabel[] = useMemo(() => {
    if (!activeCard) return [];
    const parsed = parseDiagramData(activeCard.diagram_data);
    if (parsed.labels.length > 0) return parsed.labels;
    return [];
  }, [activeCard]);

  const diagramSrc =
    activeCard?.back_image_url || activeCard?.front_image_url || activeCard?.image_url || null;

  const persistCurrentWordsState = () => {
    if (!activeCard) return;
    savedCardStatesRef.current[activeCard.id] = {
      typedValues,
      solvedNumbers: Array.from(solvedNumbers),
      revealedNumbers: Array.from(revealedNumbers),
      wrongNumbers: Array.from(wrongNumbers),
      checkedOnce,
    };
  };

  useEffect(() => {
    setDetectError(null);
    const saved = activeCard ? savedCardStatesRef.current[activeCard.id] : undefined;
    const parsed = activeCard ? parseDiagramData(activeCard.diagram_data) : { labels: [] };
    if (saved) {
      const restoredSolved = new Set(saved.solvedNumbers);
      const restoredRevealed = new Set(saved.revealedNumbers);
      setTypedValues(saved.typedValues);
      setSolvedNumbers(restoredSolved);
      setRevealedNumbers(restoredRevealed);
      setWrongNumbers(new Set(saved.wrongNumbers));
      setCheckedOnce(saved.checkedOnce);
      const firstUnsolved =
        parsed.labels.find(
          (l) => !restoredSolved.has(l.number) && !restoredRevealed.has(l.number)
        )?.number ??
        parsed.labels[0]?.number ??
        null;
      setActiveLabelNum(firstUnsolved);
      if (firstUnsolved && !restoredSolved.has(firstUnsolved) && !restoredRevealed.has(firstUnsolved)) {
        requestAnimationFrame(() => {
          inputRefs.current[firstUnsolved]?.focus();
        });
      }
    } else {
      setTypedValues({});
      setSolvedNumbers(new Set());
      setRevealedNumbers(new Set());
      setWrongNumbers(new Set());
      setCheckedOnce(false);
      const firstNum = parsed.labels[0]?.number ?? null;
      setActiveLabelNum(firstNum);
      if (firstNum) {
        requestAnimationFrame(() => {
          inputRefs.current[firstNum]?.focus();
        });
      }
    }
  }, [cardIndex, activeCard?.id]);

  if (!activeCard) return null;

  const handleInputChange = (num: number, val: string, targetText: string) => {
    setTypedValues((prev) => ({ ...prev, [num]: val }));
    if (wrongNumbers.has(num)) {
      setWrongNumbers((prev) => {
        const next = new Set(prev);
        next.delete(num);
        return next;
      });
    }

    // Instant auto-solve if exact normalized match
    if (normalizeLabel(val) === normalizeLabel(targetText) && normalizeLabel(targetText).length > 0) {
      if (!solvedNumbers.has(num) && !revealedNumbers.has(num)) {
        sounds.playTileSnap();
        const nextSolved = new Set(solvedNumbers);
        nextSolved.add(num);
        setSolvedNumbers(nextSolved);

        const nextStreak = streak + 1;
        setStreak(nextStreak);
        if (nextStreak > maxStreak) setMaxStreak(nextStreak);

        // Advance focus to next unsolved label
        const nextPending = labels.find(
          (l) => l.number > num && !nextSolved.has(l.number) && !revealedNumbers.has(l.number)
        ) || labels.find(
          (l) => !nextSolved.has(l.number) && !revealedNumbers.has(l.number)
        );
        if (nextPending) {
          setActiveLabelNum(nextPending.number);
          requestAnimationFrame(() => {
            inputRefs.current[nextPending.number]?.focus();
          });
        }
      }
    }
  };

  const handleCheckAll = () => {
    setCheckedOnce(true);
    const nextSolved = new Set(solvedNumbers);
    const nextWrong = new Set<number>();
    let newCorrectCount = 0;

    for (const lbl of labels) {
      if (nextSolved.has(lbl.number) || revealedNumbers.has(lbl.number)) continue;
      const typed = typedValues[lbl.number] || "";
      if (isLabelMatch(typed, lbl.text)) {
        nextSolved.add(lbl.number);
        newCorrectCount++;
      } else {
        nextWrong.add(lbl.number);
      }
    }

    setSolvedNumbers(nextSolved);
    setWrongNumbers(nextWrong);

    if (nextWrong.size > 0) {
      setStreak(0);
      setWeakCardSet((prev) => new Set(prev).add(activeCard.id));
    } else if (newCorrectCount > 0) {
      sounds.playTileSnap();
      const ns = streak + newCorrectCount;
      setStreak(ns);
      if (ns > maxStreak) setMaxStreak(ns);
    }
  };

  const handleHintForActive = () => {
    const targetNum =
      activeLabelNum ||
      labels.find((l) => !solvedNumbers.has(l.number) && !revealedNumbers.has(l.number))?.number;
    if (!targetNum) return;
    const lbl = labels.find((l) => l.number === targetNum);
    if (!lbl) return;

    const current = typedValues[targetNum] || "";
    const nextRevealLen = Math.min(lbl.text.length, current.length + 2);
    const hinted = lbl.text.slice(0, Math.max(1, nextRevealLen));
    setTypedValues((prev) => ({ ...prev, [targetNum]: hinted }));
    setWeakCardSet((prev) => new Set(prev).add(activeCard.id));
    inputRefs.current[targetNum]?.focus();
  };

  const handleRevealAll = () => {
    const allNums = new Set(labels.map((l) => l.number));
    const pending = labels.filter((l) => !solvedNumbers.has(l.number));
    if (pending.length > 0) {
      setWeakCardSet((prev) => new Set(prev).add(activeCard.id));
      setStreak(0);
    }
    const nextRevealed = new Set(revealedNumbers);
    pending.forEach((p) => nextRevealed.add(p.number));
    setRevealedNumbers(nextRevealed);
    setWrongNumbers(new Set());
    // Fill missing inputs so user can study them
    setTypedValues((prev) => {
      const copy = { ...prev };
      for (const l of labels) {
        if (!solvedNumbers.has(l.number)) {
          copy[l.number] = l.text;
        }
      }
      return copy;
    });
    void allNums;
  };

  const handleRetryMissed = () => {
    const toClear = [...wrongNumbers, ...revealedNumbers];
    setTypedValues((prev) => {
      const copy = { ...prev };
      for (const n of toClear) {
        delete copy[n];
      }
      return copy;
    });
    setRevealedNumbers(new Set());
    setWrongNumbers(new Set());
    setCheckedOnce(false);
    const firstMissed = labels.find((l) => !solvedNumbers.has(l.number));
    if (firstMissed) {
      setActiveLabelNum(firstMissed.number);
      requestAnimationFrame(() => inputRefs.current[firstMissed.number]?.focus());
    }
  };

  const handleDetectLabelsNow = async () => {
    if (!diagramSrc || detectingMissingLabels) return;
    try {
      setDetectingMissingLabels(true);
      setDetectError(null);
      const info = await detectDiagramLabelsWithAI(diagramSrc, undefined, undefined, {
        title: activeCard.front,
        notes: activeCard.back,
      });
      if (info.labels.length === 0) {
        setDetectError("AI could not identify parts on this image. You can add labels manually in Edit Diagram.");
        return;
      }
      const serialized = serializeDiagramData({ labels: info.labels });
      await updateFlashcard(
        activeCard.id,
        activeCard.front,
        activeCard.back,
        activeCard.tags,
        activeCard.image_url || null,
        activeCard.front_image_url || null,
        activeCard.back_image_url || null,
        serialized
      );
      setCardList((prev) =>
        prev.map((c) => (c.id === activeCard.id ? { ...c, diagram_data: serialized } : c))
      );
      setActiveLabelNum(1);
    } catch (err: any) {
      setDetectError(err?.message || "Failed to detect labels with Vision AI.");
    } finally {
      setDetectingMissingLabels(false);
    }
  };

  const finishWordsSession = (scoresMap: Record<string, number>, weakSet: Set<string>) => {
    const scoresArr = cardList.map((c) => scoresMap[c.id] ?? 0);
    const avgAccuracy =
      scoresArr.length > 0
        ? Math.round(scoresArr.reduce((a, b) => a + b, 0) / scoresArr.length)
        : 0;
    const masteredIds = cardList
      .filter((c) => (scoresMap[c.id] ?? 0) >= 80 && !weakSet.has(c.id))
      .map((c) => c.id);
    const weakIds = cardList
      .filter((c) => !masteredIds.includes(c.id))
      .map((c) => c.id);

    onComplete({
      accuracyPct: avgAccuracy,
      maxStreak,
      timeSpentSeconds: Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000)),
      itemsMastered: masteredIds.length,
      totalItems: cardList.length,
      masteredCardIds: masteredIds,
      weakCardIds: weakIds,
    });
  };

  const handlePreviousCard = () => {
    if (cardIndex <= 0) return;
    persistCurrentWordsState();
    const totalLbls = labels.length;
    if (totalLbls > 0 && (solvedNumbers.size > 0 || checkedOnce)) {
      const score = Math.round((solvedNumbers.size / totalLbls) * 100);
      setCardScores((prev) => ({ ...prev, [activeCard.id]: score }));
    }
    setCardIndex((idx) => idx - 1);
  };

  const handleSkipCard = () => {
    persistCurrentWordsState();
    const totalLbls = labels.length;
    const score =
      totalLbls > 0 ? Math.round((solvedNumbers.size / totalLbls) * 100) : 0;
    const updatedScores = { ...cardScores, [activeCard.id]: score };
    setCardScores(updatedScores);

    const nextWeak = new Set(weakCardSet);
    if (score < 80) {
      nextWeak.add(activeCard.id);
    }

    if (cardIndex + 1 < cardList.length) {
      setWeakCardSet(nextWeak);
      setCardIndex((idx) => idx + 1);
    } else {
      finishWordsSession(updatedScores, nextWeak);
    }
  };

  const handleAdvanceCard = () => {
    persistCurrentWordsState();
    const totalLbls = labels.length;
    const score =
      totalLbls > 0 ? Math.round((solvedNumbers.size / totalLbls) * 100) : 100;
    const updatedScores = { ...cardScores, [activeCard.id]: score };
    setCardScores(updatedScores);

    const nextWeak = new Set(weakCardSet);
    if (score < 80) {
      nextWeak.add(activeCard.id);
    }

    if (cardIndex + 1 < cardList.length) {
      setWeakCardSet(nextWeak);
      setCardIndex((idx) => idx + 1);
    } else {
      finishWordsSession(updatedScores, nextWeak);
    }
  };

  const allAccountedFor =
    labels.length > 0 &&
    labels.every((l) => solvedNumbers.has(l.number) || revealedNumbers.has(l.number));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {/* Top Session Bar */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <button type="button" className="notion-btn secondary" onClick={onExit}>
          <ArrowLeft size={15} /> Exit Session
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="notion-btn secondary"
            style={{ padding: "5px 10px", fontSize: "0.8rem" }}
            onClick={handlePreviousCard}
            disabled={cardIndex === 0}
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
              backgroundColor: "var(--accent-light)",
              color: "var(--accent-color)",
            }}
          >
            🏷️ Diagram {cardIndex + 1} / {cardList.length}
          </span>

          {labels.length > 0 && (
            <span style={{ fontSize: "0.84rem", fontWeight: 600, color: "var(--text-secondary)" }}>
              {solvedNumbers.size} / {labels.length} Solved
            </span>
          )}

          <button
            type="button"
            className="notion-btn secondary"
            style={{ padding: "5px 10px", fontSize: "0.8rem" }}
            onClick={allAccountedFor || checkedOnce ? handleAdvanceCard : handleSkipCard}
            title={
              allAccountedFor || checkedOnce
                ? cardIndex + 1 < cardList.length
                  ? "Continue to next diagram"
                  : "Finish session"
                : cardIndex + 1 < cardList.length
                  ? "Skip this diagram for now (you can come back with Back)"
                  : "Skip and finish session"
            }
          >
            {allAccountedFor || checkedOnce ? (
              cardIndex + 1 < cardList.length ? (
                <>
                  Next <ChevronRight size={15} />
                </>
              ) : (
                <>
                  Finish <CheckCircle2 size={14} />
                </>
              )
            ) : cardIndex + 1 < cardList.length ? (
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

      {/* Card Header */}
      <div
        style={{
          padding: "16px 20px",
          borderRadius: "10px",
          border: "1px solid var(--border-color)",
          backgroundColor: "var(--bg-secondary)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div>
          <div style={{ fontSize: "0.75rem", fontWeight: 700, textTransform: "uppercase", color: "var(--text-muted)" }}>
            {title}
          </div>
          <h2 style={{ margin: "2px 0 0 0", fontSize: "1.3rem", fontWeight: 700 }}>
            {activeCard.front}
          </h2>
        </div>

        {labels.length > 0 && (
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="notion-btn secondary"
              style={{ padding: "6px 10px", fontSize: "0.8rem" }}
              onClick={handleHintForActive}
              disabled={allAccountedFor}
              title="Reveal next letters for the active label"
            >
              <HelpCircle size={14} /> Hint
            </button>
            <button
              type="button"
              className="notion-btn secondary"
              style={{ padding: "6px 10px", fontSize: "0.8rem" }}
              onClick={handleRevealAll}
              disabled={allAccountedFor}
            >
              <Eye size={14} /> Reveal All
            </button>
          </div>
        )}
      </div>

      {/* Masked Diagram Image */}
      {diagramSrc && (
        <MaskedDiagramViewer
          src={diagramSrc}
          alt={activeCard.front}
          labels={labels}
          mode="study"
          activeLabelNumber={activeLabelNum}
          solvedLabelNumbers={solvedNumbers}
          revealedLabelNumbers={revealedNumbers}
          onSelectLabel={(num) => {
            setActiveLabelNum(num);
            inputRefs.current[num]?.focus();
          }}
          maxHeight={440}
        />
      )}

      {/* Label Inputs Panel */}
      {labels.length === 0 ? (
        <div
          style={{
            border: "1px dashed var(--border-strong)",
            borderRadius: "10px",
            padding: "24px",
            textAlign: "center",
            backgroundColor: "var(--bg-secondary)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "12px",
          }}
        >
          <div style={{ fontWeight: 600 }}>No numbered labels have been indexed on this diagram yet.</div>
          <div style={{ fontSize: "0.85rem", color: "var(--text-secondary)", maxWidth: "480px" }}>
            Click below to have Vision AI automatically detect (or auto-fill missing/blank) labels on this diagram so you can memorise them right now!
          </div>
          {detectError && (
            <div style={{ fontSize: "0.82rem", color: "var(--danger-color)" }}>{detectError}</div>
          )}
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="notion-btn"
              onClick={handleDetectLabelsNow}
              disabled={detectingMissingLabels || !diagramSrc}
            >
              <Sparkles size={15} />{" "}
              {detectingMissingLabels ? "Detecting & Auto-Filling..." : "AI Auto-Detect & Fill Labels"}
            </button>
            <button type="button" className="notion-btn secondary" onClick={handleAdvanceCard}>
              Skip to Next Diagram <ChevronRight size={15} />
            </button>
          </div>
        </div>
      ) : (
        <div
          style={{
            border: "1px solid var(--border-color)",
            borderRadius: "10px",
            padding: "18px",
            backgroundColor: "var(--bg-secondary)",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontWeight: 700, fontSize: "0.95rem" }}>
              Re-enter Diagram Labels
            </span>
            <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
              Click any # badge on the diagram or press Enter to jump to the next label
            </span>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
              gap: "10px",
            }}
          >
            {labels.map((lbl) => {
              const isSolved = solvedNumbers.has(lbl.number);
              const isRevealed = revealedNumbers.has(lbl.number);
              const isWrong = wrongNumbers.has(lbl.number);
              const isFocused = activeLabelNum === lbl.number;

              return (
                <div
                  key={lbl.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "6px 10px",
                    borderRadius: "8px",
                    border: isSolved
                      ? "1.5px solid var(--success-color)"
                      : isWrong
                      ? "1.5px solid var(--danger-color)"
                      : isRevealed
                      ? "1.5px solid var(--warning-color)"
                      : isFocused
                      ? "1.5px solid var(--accent-color)"
                      : "1px solid var(--border-color)",
                    backgroundColor: isSolved
                      ? "var(--success-light)"
                      : isWrong
                      ? "var(--danger-light)"
                      : "var(--bg-primary)",
                  }}
                >
                  <span
                    style={{
                      backgroundColor: isSolved
                        ? "var(--success-color)"
                        : isWrong
                        ? "var(--danger-color)"
                        : isRevealed
                        ? "var(--warning-color)"
                        : isFocused
                        ? "var(--accent-color)"
                        : "#475569",
                      color: "#fff",
                      fontSize: "0.75rem",
                      fontWeight: 700,
                      padding: "3px 7px",
                      borderRadius: "999px",
                      flexShrink: 0,
                    }}
                  >
                    #{lbl.number}
                  </span>

                  <input
                    ref={(el) => {
                      inputRefs.current[lbl.number] = el;
                    }}
                    type="text"
                    className="notion-input"
                    style={{
                      border: "none",
                      background: "transparent",
                      padding: "4px 4px",
                      fontSize: "0.88rem",
                      fontWeight: isSolved || isRevealed ? 600 : 400,
                      flex: 1,
                    }}
                    placeholder={`Type label #${lbl.number}...`}
                    value={typedValues[lbl.number] || ""}
                    readOnly={isSolved || isRevealed}
                    onFocus={() => setActiveLabelNum(lbl.number)}
                    onChange={(e) => handleInputChange(lbl.number, e.target.value, lbl.text)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const nextTarget =
                          labels.find(
                            (l) =>
                              l.number > lbl.number &&
                              !solvedNumbers.has(l.number) &&
                              !revealedNumbers.has(l.number)
                          ) ||
                          labels.find(
                            (l) => !solvedNumbers.has(l.number) && !revealedNumbers.has(l.number)
                          );
                        if (nextTarget) {
                          setActiveLabelNum(nextTarget.number);
                          inputRefs.current[nextTarget.number]?.focus();
                        } else {
                          handleCheckAll();
                        }
                      }
                    }}
                  />

                  {isSolved && <Check size={16} color="var(--success-color)" />}
                  {isWrong && <X size={16} color="var(--danger-color)" />}
                </div>
              );
            })}
          </div>

          {/* Action Footer */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "10px",
              paddingTop: "8px",
              borderTop: "1px solid var(--border-color)",
            }}
          >
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={handlePreviousCard}
                disabled={cardIndex === 0}
              >
                <ChevronLeft size={15} /> Previous
              </button>

              {!allAccountedFor && (
                <button type="button" className="notion-btn" onClick={handleCheckAll}>
                  <CheckCircle2 size={15} /> Check Labels
                </button>
              )}

              {(wrongNumbers.size > 0 || revealedNumbers.size > 0) && (
                <button
                  type="button"
                  className="notion-btn secondary"
                  onClick={handleRetryMissed}
                >
                  <RotateCcw size={14} /> Retry Missed Labels
                </button>
              )}
            </div>

            {allAccountedFor || checkedOnce ? (
              <button type="button" className="notion-btn" onClick={handleAdvanceCard}>
                {cardIndex + 1 < cardList.length ? (
                  <>
                    Next Diagram <ChevronRight size={16} />
                  </>
                ) : (
                  <>
                    Finish Session <CheckCircle2 size={16} />
                  </>
                )}
              </button>
            ) : (
              <button type="button" className="notion-btn secondary" onClick={handleSkipCard}>
                {cardIndex + 1 < cardList.length ? (
                  <>
                    Skip Diagram <SkipForward size={14} />
                  </>
                ) : (
                  <>
                    Skip & Finish <SkipForward size={14} />
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
