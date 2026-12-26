import { useState, useEffect, useRef, useMemo } from "react";
import {
  normalizeTextForMatch,
  levenshteinDistance,
  evaluateExtremeRecallSimilarity,
  WordMatchOptions,
} from "../../utils/memorizeDiff";
import {
  createMemorizeQueue,
  getCurrentQueueCardId,
  completeCardCleanly,
  markCardKnownShortcut,
  recordCardNeedsRetry,
  skipCardForNow,
  type MemorizeQueueState,
} from "../../utils/memorizeQueue";
import {
  getMasteryBadgeMeta,
  computeNextMemorizeDataAndRating,
  serializeMemorizeData,
  type MemorizeAttemptInput,
} from "../../services/memorizeMastery";
import { sounds } from "../../utils/soundEffects";
import { MemorizeSessionSettings } from "../../services/memorizeSettings";
import MathText from "../../components/MathText";
import {
  Zap,
  Volume2,
  VolumeX,
  CheckCircle2,
  ChevronRight,
  HelpCircle,
  Undo2,
  RotateCcw,
  Clock,
  Check,
  Eye,
} from "lucide-react";

export interface TranslationPair {
  id: string;
  source: string;
  target: string;
  notes?: string | null;
  state?: number | null;
  stability?: number | null;
  difficulty?: number | null;
  reps?: number | null;
  lapses?: number | null;
  last_review?: string | null;
  next_review?: string | null;
  memorize_data?: string | null;
}

export interface TranslationMemorizeResult {
  accuracyPct: number;
  maxStreak: number;
  timeSpentSeconds: number;
  pairsMastered: number;
  totalPairs: number;
  masteredPairIds: string[];
  weakPairIds: string[];
}

interface TranslationMemorizerProps {
  pairs: TranslationPair[];
  settings?: MemorizeSessionSettings;
  onCardOutcome?: (cardId: string, attempt: MemorizeAttemptInput) => void;
  onComplete: (result: TranslationMemorizeResult) => void;
  onExit: () => void;
}

interface MatchTile {
  id: string;
  pairId: string;
  text: string;
  type: "source" | "target";
  isMatched: boolean;
}

interface SpellingSlot {
  slotIdx: number;
  expected: string;
  isStaticSeparator: boolean;
}

interface SpellingTile {
  id: string;
  text: string;
}

const COMMON_ACCENTS = [
  "é", "è", "ê", "à", "â", "ô", "î", "ï", "ù",
  "ñ", "ü", "ö", "ä", "ß", "ç", "á", "í", "ó", "ú", "¿", "¡",
];

const MATCH_BATCH_SIZE = 8;

function buildSpellingUnits(solution: string): { slots: SpellingSlot[]; tiles: SpellingTile[] } {
  const chars = Array.from(solution.trim());
  const buildableCount = chars.filter((c) => !/\s/.test(c)).length;

  const useChunks = buildableCount > 28;
  const slots: SpellingSlot[] = [];
  const rawTiles: SpellingTile[] = [];
  let idx = 0;

  if (!useChunks) {
    chars.forEach((ch) => {
      const isSeparator = /\s/.test(ch);
      slots.push({ slotIdx: idx, expected: ch, isStaticSeparator: isSeparator });
      if (!isSeparator) {
        rawTiles.push({
          id: `sp-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          text: ch,
        });
      }
      idx++;
    });
  } else {
    const words = solution.trim().split(/(\s+)/);
    words.forEach((part) => {
      if (/^\s+$/.test(part)) {
        slots.push({ slotIdx: idx++, expected: " ", isStaticSeparator: true });
      } else {
        const letters = Array.from(part);
        for (let i = 0; i < letters.length; i += 2) {
          const chunk = letters.slice(i, i + 2).join("");
          slots.push({ slotIdx: idx, expected: chunk, isStaticSeparator: false });
          rawTiles.push({
            id: `sp-${idx}-${Math.random().toString(36).slice(2, 6)}`,
            text: chunk,
          });
          idx++;
        }
      }
    });
  }

  const shuffled = [...rawTiles];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return { slots, tiles: shuffled };
}

export default function TranslationMemorizer({
  pairs,
  settings,
  onCardOutcome,
  onComplete,
  onExit,
}: TranslationMemorizerProps) {
  const [subMode, setSubMode] = useState<"match-grid" | "spelling-builder" | "bidirectional">(
    settings?.extremeMode ? "bidirectional" : settings?.translationSubMode || "match-grid"
  );

  useEffect(() => {
    if (settings?.extremeMode) {
      setSubMode("bidirectional");
    }
  }, [settings?.extremeMode]);
  const [directionMode, setDirectionMode] = useState<"source_to_target" | "target_to_source" | "mixed">(
    settings?.translationDirection || "source_to_target"
  );

  const sessionSignature = useMemo(() => pairs.map((p) => p.id).join("|"), [pairs]);

  const [pairSnapshots, setPairSnapshots] = useState<Record<string, TranslationPair>>(() =>
    Object.fromEntries(pairs.map((p) => [p.id, p]))
  );
  const [queueState, setQueueState] = useState<MemorizeQueueState>(() =>
    createMemorizeQueue(pairs.map((p) => p.id))
  );

  // Per-pair counters for step-by-step modes (typos NEVER count as hints!)
  const [hintsUsedOnCurrentPair, setHintsUsedOnCurrentPair] = useState(0);
  const [wrongAttemptsOnCurrentPair, setWrongAttemptsOnCurrentPair] = useState(0);

  // Match-grid tracking
  const [gridMatchedIds, setGridMatchedIds] = useState<Set<string>>(new Set());
  const [gridHintedIds, setGridHintedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    setPairSnapshots(Object.fromEntries(pairs.map((p) => [p.id, p])));
    setQueueState(createMemorizeQueue(pairs.map((p) => p.id)));
    setHintsUsedOnCurrentPair(0);
    setWrongAttemptsOnCurrentPair(0);
    setGridMatchedIds(new Set());
    setGridHintedIds(new Set());
    hasCompletedRef.current = false;
  }, [sessionSignature]);

  const activePairId = getCurrentQueueCardId(queueState);
  const currentPair =
    (activePairId ? pairSnapshots[activePairId] : undefined) || pairs[0];

  const isReversedForCurrentPair = useMemo(() => {
    if (directionMode === "target_to_source") return true;
    if (directionMode === "mixed") {
      return (queueState.cursor + queueState.roundNumber) % 2 === 1;
    }
    return false;
  }, [directionMode, queueState.cursor, queueState.roundNumber]);

  const promptQuestion = currentPair
    ? isReversedForCurrentPair
      ? currentPair.target
      : currentPair.source
    : "";
  const targetSolution = currentPair
    ? isReversedForCurrentPair
      ? currentPair.source
      : currentPair.target
    : "";

  // Global Session State
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const [soundMuted, setSoundMuted] = useState(
    settings?.soundEffects === false ? true : sounds.isMuted()
  );

  // Timers
  const totalCountdownSeconds = settings?.countdownSeconds || 60;
  const [countdownLeft, setCountdownLeft] = useState<number>(totalCountdownSeconds);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);

  const startTimeRef = useRef<number>(Date.now());
  const hasCompletedRef = useRef<boolean>(false);

  const effectiveMasteredIds =
    subMode === "match-grid" ? Array.from(gridMatchedIds) : queueState.masteredIds;
  const effectiveWeakIds =
    subMode === "match-grid" ? Array.from(gridHintedIds) : queueState.weakIds;

  const statsRef = useRef({
    maxStreak: 0,
    masteredIds: [] as string[],
    weakIds: [] as string[],
  });

  useEffect(() => {
    statsRef.current = {
      maxStreak,
      masteredIds: effectiveMasteredIds,
      weakIds: effectiveWeakIds,
    };
  }, [maxStreak, effectiveMasteredIds, effectiveWeakIds]);

  // --- MATCH GRID STATES ---
  const totalBatches = Math.max(1, Math.ceil(pairs.length / MATCH_BATCH_SIZE));
  const [matchBatchIdx, setMatchBatchIdx] = useState(0);
  const [gridTiles, setGridTiles] = useState<MatchTile[]>([]);
  const [selectedTileId, setSelectedTileId] = useState<string | null>(null);
  const [wrongPairTileIds, setWrongPairTileIds] = useState<[string, string] | null>(null);
  const [hintHighlightPairId, setHintHighlightPairId] = useState<string | null>(null);

  // --- SPELLING BUILDER STATES ---
  const [spellingSlots, setSpellingSlots] = useState<SpellingSlot[]>([]);
  const [availableSpellingTiles, setAvailableSpellingTiles] = useState<SpellingTile[]>([]);
  const [assembledSpellingMap, setAssembledSpellingMap] = useState<Record<number, SpellingTile>>({});
  const [spellingErrorTileId, setSpellingErrorTileId] = useState<string | null>(null);

  // --- BIDIRECTIONAL RECALL STATES ---
  const [userTyped, setUserTyped] = useState("");
  const [forgivingAccents, setForgivingAccents] = useState(settings?.forgivingAccents ?? true);
  const [answerRevealedAsHint, setAnswerRevealedAsHint] = useState(false);
  const [feedbackNotice, setFeedbackNotice] = useState<{
    text: string;
    type: "success" | "warning" | "error";
  } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const matchOptions: WordMatchOptions = useMemo(
    () => ({
      caseSensitive: settings?.caseSensitive ?? false,
      ignorePunctuation: settings?.ignorePunctuation ?? true,
      forgivingAccents,
    }),
    [settings?.caseSensitive, settings?.ignorePunctuation, forgivingAccents]
  );

  useEffect(() => {
    if (settings?.soundEffects !== undefined) {
      const muted = !settings.soundEffects;
      sounds.setMuted(muted);
      setSoundMuted(muted);
    }
  }, [settings?.soundEffects]);

  useEffect(() => {
    return () => {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  useEffect(() => {
    if (settings?.autoPronounce && subMode !== "match-grid" && promptQuestion && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(promptQuestion);
      utterance.rate = settings.speechRate || 1.0;
      window.speechSynthesis.speak(utterance);
    }
  }, [currentPair?.id, queueState.cursor, queueState.roundNumber, subMode, promptQuestion, settings?.autoPronounce, settings?.speechRate]);

  // Initialize Match Grid batch when batch/mode/pairs change
  useEffect(() => {
    if (subMode === "match-grid" && pairs.length > 0) {
      const batchSlice = pairs.slice(
        matchBatchIdx * MATCH_BATCH_SIZE,
        (matchBatchIdx + 1) * MATCH_BATCH_SIZE
      );
      const tiles: MatchTile[] = [];

      batchSlice.forEach((p) => {
        const matched = gridMatchedIds.has(p.id);
        tiles.push({
          id: `s-${p.id}`,
          pairId: p.id,
          text: p.source,
          type: "source",
          isMatched: matched,
        });
        tiles.push({
          id: `t-${p.id}`,
          pairId: p.id,
          text: p.target,
          type: "target",
          isMatched: matched,
        });
      });

      for (let i = tiles.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
      }

      setGridTiles(tiles);
      setSelectedTileId(null);
      setWrongPairTileIds(null);
      setHintHighlightPairId(null);
    }
  }, [subMode, sessionSignature, matchBatchIdx]);

  // Initialize Spelling Builder & Bidirectional when active pair or mode changes
  useEffect(() => {
    if (!currentPair) return;
    if (subMode === "spelling-builder") {
      const { slots, tiles } = buildSpellingUnits(targetSolution);
      setSpellingSlots(slots);
      setAvailableSpellingTiles(tiles);
      setAssembledSpellingMap({});
      setSpellingErrorTileId(null);
      setFeedbackNotice(null);
    } else if (subMode === "bidirectional") {
      setUserTyped("");
      setAnswerRevealedAsHint(false);
      setFeedbackNotice(null);
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [subMode, currentPair?.id, queueState.cursor, queueState.roundNumber, targetSolution]);

  const toggleSound = () => {
    const next = sounds.toggleMute();
    setSoundMuted(next);
  };

  const handlePronounce = (text: string) => {
    if (!("speechSynthesis" in window) || !text) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = settings?.speechRate || 0.95;
    window.speechSynthesis.speak(utterance);
  };

  const applyLocalAttemptSnapshot = (pairId: string, attempt: MemorizeAttemptInput) => {
    onCardOutcome?.(pairId, attempt);
    setPairSnapshots((prev) => {
      const existing = prev[pairId];
      if (!existing) return prev;
      const { nextData } = computeNextMemorizeDataAndRating(existing.memorize_data, attempt);
      return {
        ...prev,
        [pairId]: {
          ...existing,
          memorize_data: serializeMemorizeData(nextData),
        },
      };
    });
  };

  const handleSessionComplete = (
    overrideMasteredIds?: string[],
    overrideWeakIds?: string[]
  ) => {
    if (hasCompletedRef.current) return;
    hasCompletedRef.current = true;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    sounds.playLevelComplete();

    const masteredIds = overrideMasteredIds ?? statsRef.current.masteredIds;
    const finalWeak = overrideWeakIds ?? statsRef.current.weakIds;
    const weakSet = new Set(finalWeak);

    const cleanCount = masteredIds.filter((id) => !weakSet.has(id)).length;
    const struggledCount = masteredIds.filter((id) => weakSet.has(id)).length;
    const weighted = cleanCount + struggledCount * 0.75;
    const accuracy =
      masteredIds.length === 0
        ? 0
        : Math.round((weighted / Math.max(1, pairs.length)) * 100);
    const elapsed = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));

    onComplete({
      accuracyPct: Math.min(100, Math.max(0, accuracy)),
      maxStreak: statsRef.current.maxStreak,
      timeSpentSeconds: elapsed,
      pairsMastered: masteredIds.length,
      totalPairs: pairs.length,
      masteredPairIds: masteredIds,
      weakPairIds: finalWeak,
    });
  };

  useEffect(() => {
    if (settings?.timerMode !== "countdown") return;
    const timer = setInterval(() => {
      setCountdownLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [settings?.timerMode, settings?.countdownSeconds]);

  useEffect(() => {
    if (settings?.timerMode === "countdown" && countdownLeft === 0 && !hasCompletedRef.current) {
      handleSessionComplete();
    }
  }, [countdownLeft, settings?.timerMode]);

  useEffect(() => {
    if (settings?.timerMode !== "stopwatch") return;
    const timer = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [settings?.timerMode]);

  // --- MATCH GRID LOGIC ---
  const handleTileClick = (tile: MatchTile) => {
    if (tile.isMatched || wrongPairTileIds) return;
    sounds.playTileSnap();

    if (!selectedTileId) {
      setSelectedTileId(tile.id);
      return;
    }
    if (selectedTileId === tile.id) {
      setSelectedTileId(null);
      return;
    }

    const firstTile = gridTiles.find((t) => t.id === selectedTileId);
    if (!firstTile) {
      setSelectedTileId(tile.id);
      return;
    }

    if (firstTile.pairId === tile.pairId && firstTile.type !== tile.type) {
      sounds.playMatchSuccess();
      const nextMatched = new Set(gridMatchedIds);
      nextMatched.add(tile.pairId);
      setGridMatchedIds(nextMatched);
      setHintHighlightPairId(null);

      const usedHintForPair = gridHintedIds.has(tile.pairId) ? 1 : 0;
      applyLocalAttemptSnapshot(tile.pairId, {
        hintsUsed: usedHintForPair,
        scaffoldLevelCompleted: 6,
      });

      setGridTiles((prev) =>
        prev.map((t) => (t.pairId === tile.pairId ? { ...t, isMatched: true } : t))
      );

      const nextStreak = streak + 1;
      setStreak(nextStreak);
      if (nextStreak > maxStreak) {
        setMaxStreak(nextStreak);
        statsRef.current.maxStreak = nextStreak;
      }
      if (nextStreak % 5 === 0) sounds.playStreak();

      setSelectedTileId(null);

      const allBatchMatched = gridTiles.every(
        (t) => t.pairId === tile.pairId || t.isMatched
      );
      if (allBatchMatched) {
        if (matchBatchIdx < totalBatches - 1) {
          setTimeout(() => {
            setMatchBatchIdx((b) => b + 1);
          }, 550);
        } else {
          setTimeout(
            () => handleSessionComplete(Array.from(nextMatched), Array.from(gridHintedIds)),
            550
          );
        }
      }
    } else {
      // Misclicks do NOT mark weak unless Hint was used (No-Hint Rule!)
      sounds.playError();
      setStreak(0);
      setWrongPairTileIds([selectedTileId, tile.id]);

      setTimeout(() => {
        setWrongPairTileIds(null);
        setSelectedTileId(null);
      }, 480);
    }
  };

  const handleMatchGridHint = () => {
    if (settings?.allowHints === false) return;
    const unmatchedTile = gridTiles.find((t) => !t.isMatched);
    if (!unmatchedTile) return;
    setHintHighlightPairId(unmatchedTile.pairId);
    setGridHintedIds((prev) => new Set(prev).add(unmatchedTile.pairId));
    setStreak(0);
    sounds.playTileSnap();
    setTimeout(() => setHintHighlightPairId(null), 1800);
  };

  // --- STEP-BY-STEP QUEUE TRANSITION (SPELLING BUILDER & BIDIRECTIONAL) ---
  const commitStepQueueTransition = (nextQ: MemorizeQueueState, delayMs = 550) => {
    if (nextQ.finished) {
      if (delayMs > 0) {
        setTimeout(() => {
          setQueueState(nextQ);
          handleSessionComplete(nextQ.masteredIds, nextQ.weakIds);
        }, delayMs);
      } else {
        setQueueState(nextQ);
        handleSessionComplete(nextQ.masteredIds, nextQ.weakIds);
      }
      return;
    }

    if (delayMs > 0) {
      setTimeout(() => {
        setQueueState(nextQ);
        setHintsUsedOnCurrentPair(0);
        setWrongAttemptsOnCurrentPair(0);
        setUserTyped("");
        setAnswerRevealedAsHint(false);
        setFeedbackNotice(null);
      }, delayMs);
    } else {
      setQueueState(nextQ);
      setHintsUsedOnCurrentPair(0);
      setWrongAttemptsOnCurrentPair(0);
      setUserTyped("");
      setAnswerRevealedAsHint(false);
      setFeedbackNotice(null);
    }
  };

  const completeCurrentPairStep = (overrideHintsUsed?: number) => {
    if (!currentPair) return;
    const effectiveHints = overrideHintsUsed ?? hintsUsedOnCurrentPair;

    applyLocalAttemptSnapshot(currentPair.id, {
      hintsUsed: effectiveHints,
      scaffoldLevelCompleted: 6,
    });

    if (effectiveHints === 0) {
      const nextQ = completeCardCleanly(queueState, currentPair.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        masteryTarget: settings?.masteryTarget || 1,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitStepQueueTransition(nextQ, 550);
    } else {
      const nextQ = recordCardNeedsRetry(queueState, currentPair.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitStepQueueTransition(nextQ, 550);
    }
  };

  /**
   * Typos / wrong tile picks do NOT mark weak unless strict numeric maxAttempts was exhausted!
   */
  const recordNonPenalizingPairTypo = () => {
    const nextTries = wrongAttemptsOnCurrentPair + 1;
    setWrongAttemptsOnCurrentPair(nextTries);

    const maxAllowed = settings?.maxAttempts;
    if (typeof maxAllowed === "number" && nextTries >= maxAllowed && currentPair) {
      setFeedbackNotice({
        text: `Max attempts reached — Target: "${targetSolution}" (queued for retry)`,
        type: "warning",
      });
      applyLocalAttemptSnapshot(currentPair.id, {
        hintsUsed: hintsUsedOnCurrentPair,
        failedMaxAttempts: true,
      });
      const nextQ = recordCardNeedsRetry(queueState, currentPair.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitStepQueueTransition(nextQ, 900);
    }
  };

  // --- SKIP FOR NOW (Defers to end of round without fake FSRS / fake mastery!) ---
  const handleSkipPairForNow = () => {
    if (!currentPair) return;
    sounds.playTileSnap();
    const nextQ = skipCardForNow(queueState, currentPair.id);
    commitStepQueueTransition(nextQ, 0);
  };

  // --- I KNOW THIS (Immediate retirement as known + saves Easy/Mastered to SQLite!) ---
  const handleMarkPairKnown = () => {
    if (!currentPair) return;
    sounds.playMatchSuccess();
    const nextStreak = streak + 1;
    setStreak(nextStreak);
    if (nextStreak > maxStreak) {
      setMaxStreak(nextStreak);
      statsRef.current.maxStreak = nextStreak;
    }
    applyLocalAttemptSnapshot(currentPair.id, {
      hintsUsed: 0,
      knownShortcut: true,
      scaffoldLevelCompleted: 6,
    });
    const nextQ = markCardKnownShortcut(queueState, currentPair.id);
    commitStepQueueTransition(nextQ, 0);
  };

  // --- SPELLING BUILDER LOGIC ---
  const nextUnfilledSlot = useMemo(
    () =>
      spellingSlots.find(
        (s) => !s.isStaticSeparator && !assembledSpellingMap[s.slotIdx]
      ),
    [spellingSlots, assembledSpellingMap]
  );

  const handleSpellingTilePick = (tile: SpellingTile) => {
    if (!nextUnfilledSlot) return;

    const compareOpts: WordMatchOptions = {
      caseSensitive: settings?.caseSensitive ?? false,
      ignorePunctuation: settings?.ignorePunctuation ?? true,
      forgivingAccents: settings?.forgivingAccents ?? true,
    };
    const expectedNorm = normalizeTextForMatch(nextUnfilledSlot.expected, compareOpts);
    const tileNorm = normalizeTextForMatch(tile.text, compareOpts);

    const matches =
      expectedNorm.length > 0
        ? tileNorm === expectedNorm
        : tile.text === nextUnfilledSlot.expected;

    if (matches) {
      sounds.playTileSnap();
      const updatedMap = {
        ...assembledSpellingMap,
        [nextUnfilledSlot.slotIdx]: { id: tile.id, text: nextUnfilledSlot.expected },
      };
      setAssembledSpellingMap(updatedMap);
      setAvailableSpellingTiles((prev) => prev.filter((t) => t.id !== tile.id));

      const nextStreak = streak + 1;
      setStreak(nextStreak);
      if (nextStreak > maxStreak) {
        setMaxStreak(nextStreak);
        statsRef.current.maxStreak = nextStreak;
      }
      if (nextStreak % 5 === 0) sounds.playStreak();

      const allFilled = spellingSlots.every(
        (s) => s.isStaticSeparator || Boolean(updatedMap[s.slotIdx])
      );
      if (allFilled) {
        sounds.playMatchSuccess();
        setFeedbackNotice({
          text:
            hintsUsedOnCurrentPair === 0
              ? `Remembered: "${targetSolution}"`
              : `Completed with hint (queued for retry): "${targetSolution}"`,
          type: hintsUsedOnCurrentPair === 0 ? "success" : "warning",
        });
        completeCurrentPairStep();
      }
    } else {
      sounds.playError();
      setStreak(0);
      setSpellingErrorTileId(tile.id);
      setTimeout(() => setSpellingErrorTileId(null), 400);
      recordNonPenalizingPairTypo();
    }
  };

  const handleSpellingUndo = () => {
    const filledIndices = spellingSlots
      .filter((s) => !s.isStaticSeparator && assembledSpellingMap[s.slotIdx])
      .map((s) => s.slotIdx);
    if (filledIndices.length === 0) return;

    const lastIdx = filledIndices[filledIndices.length - 1];
    const removed = assembledSpellingMap[lastIdx];
    const nextMap = { ...assembledSpellingMap };
    delete nextMap[lastIdx];
    setAssembledSpellingMap(nextMap);
    setAvailableSpellingTiles((prev) => [...prev, removed]);
    sounds.playTileSnap();
  };

  const handleSpellingReset = () => {
    const { slots, tiles } = buildSpellingUnits(targetSolution);
    setSpellingSlots(slots);
    setAvailableSpellingTiles(tiles);
    setAssembledSpellingMap({});
    setFeedbackNotice(null);
    sounds.playTileSnap();
  };

  const handleSpellingHint = () => {
    if (settings?.allowHints === false || !nextUnfilledSlot) return;
    const compareOpts: WordMatchOptions = {
      caseSensitive: settings?.caseSensitive ?? false,
      ignorePunctuation: settings?.ignorePunctuation ?? true,
      forgivingAccents: settings?.forgivingAccents ?? true,
    };
    const expectedNorm = normalizeTextForMatch(nextUnfilledSlot.expected, compareOpts);
    const matchingTile =
      availableSpellingTiles.find((t) => t.text === nextUnfilledSlot.expected) ||
      availableSpellingTiles.find(
        (t) => normalizeTextForMatch(t.text, compareOpts) === expectedNorm
      );

    if (!matchingTile) return;
    const nextHints = hintsUsedOnCurrentPair + 1;
    setHintsUsedOnCurrentPair(nextHints);
    setStreak(0);

    sounds.playTileSnap();
    const updatedMap = {
      ...assembledSpellingMap,
      [nextUnfilledSlot.slotIdx]: { id: matchingTile.id, text: nextUnfilledSlot.expected },
    };
    setAssembledSpellingMap(updatedMap);
    setAvailableSpellingTiles((prev) => prev.filter((t) => t.id !== matchingTile.id));

    const allFilled = spellingSlots.every(
      (s) => s.isStaticSeparator || Boolean(updatedMap[s.slotIdx])
    );
    if (allFilled) {
      sounds.playMatchSuccess();
      setFeedbackNotice({
        text: `Completed with hint (queued for retry): "${targetSolution}"`,
        type: "warning",
      });
      completeCurrentPairStep(nextHints);
    }
  };

  useEffect(() => {
    if (subMode !== "spelling-builder") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "Backspace") {
        e.preventDefault();
        handleSpellingUndo();
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        handleSpellingHint();
        return;
      }
      if (e.key.length === 1 && !/\s/.test(e.key) && nextUnfilledSlot) {
        const keyNorm = normalizeTextForMatch(e.key, {
          caseSensitive: settings?.caseSensitive ?? false,
          ignorePunctuation: false,
          forgivingAccents: settings?.forgivingAccents ?? true,
        });
        const candidate = availableSpellingTiles.find((t) => {
          const tFirst = Array.from(t.text)[0] || "";
          return (
            normalizeTextForMatch(tFirst, {
              caseSensitive: settings?.caseSensitive ?? false,
              ignorePunctuation: false,
              forgivingAccents: settings?.forgivingAccents ?? true,
            }) === keyNorm
          );
        });
        if (candidate) {
          e.preventDefault();
          handleSpellingTilePick(candidate);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [subMode, nextUnfilledSlot, availableSpellingTiles, assembledSpellingMap, spellingSlots]);

  // --- BIDIRECTIONAL ACTIVE RECALL LOGIC ---
  const handleAccentClick = (char: string) => {
    if (subMode === "spelling-builder") {
      const candidate = availableSpellingTiles.find((t) => t.text.toLowerCase() === char.toLowerCase());
      if (candidate) handleSpellingTilePick(candidate);
      return;
    }
    setUserTyped((prev) => prev + char);
    sounds.playTileSnap();
    inputRef.current?.focus();
  };

  const handleBidirectionalHint = () => {
    if (settings?.allowHints === false || !targetSolution) return;
    const currentLen = userTyped.length;
    const targetPrefix = targetSolution.slice(0, currentLen);
    let nextRevealLen = currentLen + 1;
    if (!targetSolution.toLowerCase().startsWith(userTyped.toLowerCase())) {
      nextRevealLen = Math.min(targetSolution.length, Math.max(1, currentLen > 0 ? currentLen : 1));
    } else {
      nextRevealLen = Math.min(targetSolution.length, targetPrefix.length + 1);
    }
    setUserTyped(targetSolution.slice(0, nextRevealLen));
    setHintsUsedOnCurrentPair((h) => h + 1);
    setStreak(0);
    sounds.playTileSnap();
    inputRef.current?.focus();
  };

  const handleRevealFullTranslationAsHint = () => {
    setAnswerRevealedAsHint(true);
    setHintsUsedOnCurrentPair((h) => Math.max(1, h + 1));
    setStreak(0);
    setFeedbackNotice({
      text: `Answer: "${targetSolution}" — type it above or click Queue for Retry to continue.`,
      type: "warning",
    });
    sounds.playTileSnap();
  };

  const handleCheckTranslation = () => {
    if (!userTyped.trim() || !currentPair) return;
    const cleanUser = normalizeTextForMatch(userTyped, matchOptions);
    const cleanTarget = normalizeTextForMatch(targetSolution, matchOptions);

    const extremeThreshold = settings?.extremeSimilarityThreshold || 80;
    const extremeEval = settings?.extremeMode
      ? evaluateExtremeRecallSimilarity(targetSolution, userTyped, matchOptions, extremeThreshold)
      : null;

    if (cleanUser === cleanTarget || (extremeEval && extremeEval.passed)) {
      sounds.playMatchSuccess();
      const nextStreak = streak + 1;
      setStreak(nextStreak);
      if (nextStreak > maxStreak) {
        setMaxStreak(nextStreak);
        statsRef.current.maxStreak = nextStreak;
      }
      if (nextStreak % 5 === 0) sounds.playStreak();

      if (extremeEval && cleanUser !== cleanTarget) {
        setFeedbackNotice({
          text: `Passed Extreme Similarity (${extremeEval.similarityPct}%)! Target: "${targetSolution}"`,
          type: "success",
        });
      } else if (forgivingAccents && userTyped.trim() !== targetSolution.trim()) {
        setFeedbackNotice({
          text: `Correct! Note exact spelling/accents: "${targetSolution}"`,
          type: "warning",
        });
      } else {
        setFeedbackNotice({ text: "Perfect match!", type: "success" });
      }

      completeCurrentPairStep();
    } else {
      sounds.playError();
      setStreak(0);

      if (extremeEval) {
        setFeedbackNotice({
          text: `Similarity: ${extremeEval.similarityPct}% (need ${extremeThreshold}%). Refine your recall and press Enter!`,
          type: "error",
        });
      } else {
        const dist = levenshteinDistance(cleanUser, cleanTarget, settings?.caseSensitive ?? false);
        if (dist <= 2) {
          setFeedbackNotice({
            text: "Almost! Fix the typo and press Enter again (no hint penalty unless you reveal).",
            type: "warning",
          });
        } else {
          setFeedbackNotice({
            text: answerRevealedAsHint
              ? `Target: "${targetSolution}"`
              : "Not quite — try again, Reveal Letter, or Reveal Answer.",
            type: "error",
          });
        }
      }
      recordNonPenalizingPairTypo();
    }
  };

  const isRetryRound = subMode !== "match-grid" && queueState.roundNumber > 1;
  const isDeferredPass =
    subMode !== "match-grid" &&
    currentPair &&
    queueState.deferredInRoundIds.includes(currentPair.id);
  const masteryBadge = getMasteryBadgeMeta(currentPair);

  const formatClock = (secs: number) =>
    `${Math.floor(secs / 60)}:${(secs % 60).toString().padStart(2, "0")}`;

  return (
    <div className="memorize-engine">
      {/* Countdown Timer Banner */}
      {settings?.timerMode === "countdown" && (
        <div className="countdown-timer-banner">
          <div className="countdown-timer-info">
            <span>⏳ Time Remaining:</span>
            <span className="countdown-timer-digits">{formatClock(countdownLeft)}</span>
          </div>
          <div className="countdown-progress-track">
            <div
              className="countdown-progress-fill"
              style={{
                width: `${Math.max(0, Math.min(100, (countdownLeft / totalCountdownSeconds) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Stopwatch Banner */}
      {settings?.timerMode === "stopwatch" && (
        <div className="countdown-timer-banner" style={{ borderColor: "var(--accent-color)" }}>
          <div className="countdown-timer-info">
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <Clock size={14} /> Stopwatch Elapsed:
            </span>
            <span className="countdown-timer-digits">{formatClock(elapsedSeconds)}</span>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="memorize-header">
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <button className="notion-btn secondary" onClick={onExit} title="Exit (progress so far is already saved)">
            ← Exit
          </button>
          <div>
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", textTransform: "uppercase", fontWeight: 700 }}>
              Translation Rush & Accent Builder
            </span>
            <h2 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 700 }}>
              {subMode === "match-grid"
                ? `Match Grid Rush (Round ${matchBatchIdx + 1}/${totalBatches})`
                : isRetryRound
                  ? `Round ${queueState.roundNumber} Retry (${queueState.cursor + 1} of ${queueState.activeRoundIds.length})`
                  : `Pair ${queueState.cursor + 1} of ${queueState.activeRoundIds.length}`}
            </h2>
          </div>

          {subMode !== "match-grid" && (
            <span
              style={{
                fontSize: "0.73rem",
                fontWeight: 700,
                padding: "3px 9px",
                borderRadius: "99px",
                backgroundColor: masteryBadge.bg,
                color: masteryBadge.color,
              }}
            >
              {masteryBadge.label}
            </span>
          )}

          {isRetryRound && (
            <span
              style={{
                fontSize: "0.72rem",
                fontWeight: 700,
                padding: "3px 8px",
                borderRadius: "99px",
                backgroundColor: "rgba(245, 158, 11, 0.14)",
                color: "var(--warning-color)",
              }}
            >
              🌊 Round {queueState.roundNumber} Wave
            </span>
          )}

          {isDeferredPass && !isRetryRound && (
            <span
              style={{
                fontSize: "0.72rem",
                fontWeight: 700,
                padding: "3px 8px",
                borderRadius: "99px",
                backgroundColor: "rgba(100, 116, 139, 0.14)",
                color: "var(--text-secondary)",
              }}
            >
              Deferred Pair
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          {/* Unified 3-Mode Switcher */}
          <div className="memorize-mode-segmented-mini">
            <button
              className={`segmented-mini-btn ${subMode === "match-grid" ? "active" : ""}`}
              onClick={() => setSubMode("match-grid")}
            >
              Match Grid
            </button>
            <button
              className={`segmented-mini-btn ${subMode === "spelling-builder" ? "active" : ""}`}
              onClick={() => setSubMode("spelling-builder")}
            >
              Spelling Builder
            </button>
            <button
              className={`segmented-mini-btn ${subMode === "bidirectional" ? "active" : ""}`}
              onClick={() => setSubMode("bidirectional")}
            >
              Active Recall
            </button>
          </div>

          <button
            className="theme-toggle-btn"
            onClick={toggleSound}
            title={soundMuted ? "Unmute" : "Mute"}
          >
            {soundMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>

          {streak > 1 && (
            <div className="combo-badge">
              <Zap size={14} />
              <span>{streak}x Combo</span>
            </div>
          )}
        </div>
      </div>

      {/* SUB-MODE 1: MATCH GRID RUSH */}
      {subMode === "match-grid" && (
        <div className="match-grid-arena">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "10px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
              Tap matching word and translation pairs to clear each board!
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              {settings?.allowHints !== false && (
                <button
                  className="notion-btn secondary"
                  style={{ fontSize: "0.78rem", padding: "4px 10px" }}
                  onClick={handleMatchGridHint}
                >
                  <HelpCircle size={13} /> Highlight a Pair
                </button>
              )}
              <span style={{ fontSize: "0.85rem", fontWeight: 700, color: "var(--accent-color)" }}>
                {gridMatchedIds.size} / {pairs.length} Pairs Cleared
              </span>
            </div>
          </div>

          <div className="memorize-match-grid">
            {gridTiles.map((tile) => {
              const isSelected = selectedTileId === tile.id;
              const isWrong = wrongPairTileIds && wrongPairTileIds.includes(tile.id);
              const isHinted = hintHighlightPairId === tile.pairId && !tile.isMatched;

              return (
                <button
                  key={tile.id}
                  className={`memorize-tile ${
                    tile.isMatched ? "memorize-tile--matched" : ""
                  } ${isSelected ? "memorize-tile--selected" : ""} ${
                    isWrong ? "memorize-tile--wrong field-shake" : ""
                  } ${isHinted ? "memorize-tile--hinted" : ""}`}
                  onClick={() => handleTileClick(tile)}
                  disabled={tile.isMatched}
                >
                  <span className="tile-text">
                    <MathText as="span">{tile.text}</MathText>
                  </span>
                  <span className={`tile-type-indicator ${tile.type === "source" ? "l1" : "l2"}`}>
                    {tile.type === "source" ? "L1" : "L2"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* SUB-MODE 2: SPELLING & ACCENT BUILDER */}
      {subMode === "spelling-builder" && currentPair && (
        <div className="spelling-builder-arena">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                className={`notion-btn ${directionMode === "source_to_target" ? "" : "secondary"}`}
                style={{ fontSize: "0.8rem", padding: "4px 10px" }}
                onClick={() => setDirectionMode("source_to_target")}
              >
                L1 → L2
              </button>
              <button
                className={`notion-btn ${directionMode === "target_to_source" ? "" : "secondary"}`}
                style={{ fontSize: "0.8rem", padding: "4px 10px" }}
                onClick={() => setDirectionMode("target_to_source")}
              >
                L2 → L1
              </button>
              <button
                className={`notion-btn ${directionMode === "mixed" ? "" : "secondary"}`}
                style={{ fontSize: "0.8rem", padding: "4px 10px" }}
                onClick={() => setDirectionMode("mixed")}
              >
                Mixed
              </button>
            </div>
            <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
              Click letter tiles or type on your keyboard (typos don't penalize recall unless you use Hint)
            </span>
          </div>

          {/* Prompt Box */}
          <div className="memorize-prompt-box">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: "0.75rem", textTransform: "uppercase", fontWeight: 700, color: "var(--accent-color)" }}>
                {isReversedForCurrentPair ? "Translate L2 → L1" : "Spell Translation L1 → L2"}
              </span>
              <button
                className="theme-toggle-btn"
                style={{ padding: "4px" }}
                onClick={() => handlePronounce(promptQuestion)}
                title="Pronounce Word"
              >
                <Volume2 size={16} />
              </button>
            </div>
            <div style={{ fontSize: "1.35rem", fontWeight: 700, marginTop: "6px", color: "var(--text-primary)" }}>
              <MathText as="span">{promptQuestion}</MathText>
            </div>
          </div>

          {/* Character Slot Tray */}
          <div className="assembled-slots-box" style={{ marginTop: "14px" }}>
            <div className="assembled-slots-header">
              <span className="slots-title">Assembled Spelling:</span>
              <div style={{ display: "flex", gap: "6px" }}>
                {settings?.allowHints !== false && (
                  <button
                    className="notion-btn secondary"
                    style={{ fontSize: "0.78rem", padding: "4px 8px" }}
                    onClick={handleSpellingHint}
                    disabled={!nextUnfilledSlot}
                    title="Fill next character (Tab — marks pair for retry)"
                  >
                    <HelpCircle size={13} /> Hint
                  </button>
                )}
                <button
                  className="notion-btn secondary"
                  style={{ fontSize: "0.78rem", padding: "4px 8px" }}
                  onClick={handleSpellingUndo}
                  disabled={Object.keys(assembledSpellingMap).length === 0}
                  title="Undo last character (Backspace)"
                >
                  <Undo2 size={13} /> Undo
                </button>
                <button
                  className="notion-btn secondary"
                  style={{ fontSize: "0.78rem", padding: "4px 8px" }}
                  onClick={handleSpellingReset}
                  title="Reset"
                >
                  <RotateCcw size={13} />
                </button>
              </div>
            </div>

            <div className="spelling-slots-row">
              {spellingSlots.map((slot) => {
                if (slot.isStaticSeparator) {
                  return <span key={slot.slotIdx} className="spelling-slot-space" />;
                }
                const filled = assembledSpellingMap[slot.slotIdx];
                const isNext = nextUnfilledSlot?.slotIdx === slot.slotIdx;
                return (
                  <span
                    key={slot.slotIdx}
                    className={`spelling-slot ${filled ? "spelling-slot--filled" : ""} ${
                      isNext ? "spelling-slot--active" : ""
                    }`}
                  >
                    {filled ? filled.text : ""}
                  </span>
                );
              })}
            </div>
          </div>

          {/* Scrambled Character Tiles */}
          <div className="word-pool-box" style={{ marginTop: "14px" }}>
            <div className="word-pool-header">
              <span className="pool-title">Letter & Character Bank</span>
              <span className="pool-count">{availableSpellingTiles.length} remaining</span>
            </div>
            <div className="tiles-pool">
              {availableSpellingTiles.map((tile) => (
                <button
                  key={tile.id}
                  className={`scramble-pill spelling-char-tile ${
                    spellingErrorTileId === tile.id ? "tile-error field-shake" : ""
                  }`}
                  onClick={() => handleSpellingTilePick(tile)}
                >
                  {tile.text}
                </button>
              ))}
            </div>
          </div>

          {/* On-screen Accent Quick-Bar */}
          <div className="accent-palette-bar">
            <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)", fontWeight: 600 }}>
              Accents:
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
              {COMMON_ACCENTS.map((acc) => (
                <button
                  key={acc}
                  type="button"
                  className="accent-key"
                  onClick={() => handleAccentClick(acc)}
                >
                  {acc}
                </button>
              ))}
            </div>
          </div>

          {feedbackNotice && (
            <div className={`status-banner status-banner--${feedbackNotice.type}`} style={{ marginTop: "12px" }}>
              {feedbackNotice.text}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", marginTop: "14px", flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button type="button" className="notion-btn secondary" onClick={handleSkipPairForNow}>
                Skip for Now <ChevronRight size={14} />
              </button>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={handleMarkPairKnown}
                style={{ color: "var(--success-color)", borderColor: "rgba(16, 185, 129, 0.35)" }}
              >
                <Check size={14} /> I Know This
              </button>
            </div>
            <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)", fontWeight: 600 }}>
              Mastered {queueState.masteredIds.length} of {pairs.length}
            </span>
          </div>
        </div>
      )}

      {/* SUB-MODE 3: BIDIRECTIONAL ACTIVE RECALL & ACCENT BUILDER */}
      {subMode === "bidirectional" && currentPair && (
        <div className="bidirectional-arena">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                className={`notion-btn ${directionMode === "source_to_target" ? "" : "secondary"}`}
                style={{ fontSize: "0.8rem", padding: "4px 10px" }}
                onClick={() => setDirectionMode("source_to_target")}
              >
                L1 → L2
              </button>
              <button
                className={`notion-btn ${directionMode === "target_to_source" ? "" : "secondary"}`}
                style={{ fontSize: "0.8rem", padding: "4px 10px" }}
                onClick={() => setDirectionMode("target_to_source")}
              >
                L2 → L1
              </button>
              <button
                className={`notion-btn ${directionMode === "mixed" ? "" : "secondary"}`}
                style={{ fontSize: "0.8rem", padding: "4px 10px" }}
                onClick={() => setDirectionMode("mixed")}
              >
                Mixed
              </button>
            </div>

            <label style={{ fontSize: "0.78rem", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={forgivingAccents}
                onChange={(e) => setForgivingAccents(e.target.checked)}
              />
              Forgiving Accents
            </label>
          </div>

          {/* Prompt Box */}
          <div className="memorize-prompt-box">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: "0.75rem", textTransform: "uppercase", fontWeight: 700, color: "var(--accent-color)" }}>
                {isReversedForCurrentPair ? "Translate L2 → L1" : "Translate L1 → L2"}
              </span>
              <button
                className="theme-toggle-btn"
                style={{ padding: "4px" }}
                onClick={() => handlePronounce(promptQuestion)}
                title="Pronounce Word"
              >
                <Volume2 size={16} />
              </button>
            </div>
            <div style={{ fontSize: "1.35rem", fontWeight: 700, marginTop: "6px", color: "var(--text-primary)" }}>
              <MathText as="span">{promptQuestion}</MathText>
            </div>
          </div>

          {/* Input Box */}
          <div style={{ marginTop: "16px" }}>
            <input
              ref={inputRef}
              type="text"
              className="notion-input"
              style={{ fontSize: "1.1rem", padding: "12px 14px" }}
              placeholder={`Write the ${isReversedForCurrentPair ? "native meaning" : "foreign translation"}...`}
              value={userTyped}
              onChange={(e) => setUserTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCheckTranslation();
              }}
              autoFocus
            />
          </div>

          {/* On-screen Accent Palette */}
          <div className="accent-palette-bar">
            <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)", fontWeight: 600 }}>
              Accents:
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
              {COMMON_ACCENTS.map((acc) => (
                <button
                  key={acc}
                  type="button"
                  className="accent-key"
                  onClick={() => handleAccentClick(acc)}
                >
                  {acc}
                </button>
              ))}
            </div>
          </div>

          {feedbackNotice && (
            <div className={`status-banner status-banner--${feedbackNotice.type}`} style={{ marginTop: "12px" }}>
              {feedbackNotice.text}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", marginTop: "16px", flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button type="button" className="notion-btn" onClick={handleCheckTranslation}>
                <CheckCircle2 size={16} /> {settings?.extremeMode ? "Check Similarity" : "Check Answer"}
              </button>
              {settings?.allowHints !== false && !settings?.extremeMode && (
                <>
                  <button type="button" className="notion-btn secondary" onClick={handleBidirectionalHint}>
                    <HelpCircle size={15} /> Reveal Letter (Hint)
                  </button>
                  {!answerRevealedAsHint ? (
                    <button type="button" className="notion-btn secondary" onClick={handleRevealFullTranslationAsHint}>
                      <Eye size={15} /> Reveal Answer (Hint)
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="notion-btn secondary"
                      onClick={() => completeCurrentPairStep(Math.max(1, hintsUsedOnCurrentPair))}
                    >
                      Queue for Retry & Next <ChevronRight size={14} />
                    </button>
                  )}
                </>
              )}
              {settings?.extremeMode && (
                !answerRevealedAsHint ? (
                  <button type="button" className="notion-btn secondary" onClick={handleRevealFullTranslationAsHint}>
                    <Eye size={15} /> Give Up & View Target (Queues Retry)
                  </button>
                ) : (
                  <button
                    type="button"
                    className="notion-btn secondary"
                    onClick={() => completeCurrentPairStep(Math.max(1, hintsUsedOnCurrentPair))}
                  >
                    Queue for Retry & Next <ChevronRight size={14} />
                  </button>
                )
              )}
            </div>

            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button type="button" className="notion-btn secondary" onClick={handleSkipPairForNow}>
                Skip for Now <ChevronRight size={14} />
              </button>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={handleMarkPairKnown}
                style={{ color: "var(--success-color)", borderColor: "rgba(16, 185, 129, 0.35)" }}
              >
                <Check size={14} /> I Know This
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
