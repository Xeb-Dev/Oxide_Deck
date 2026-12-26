import { useState, useEffect, useMemo, useRef } from "react";
import {
  tokenizeText,
  analyzeVerbatimDiff,
  VerbatimDiffAnalysis,
  evaluateExtremeRecallSimilarity,
  ExtremeSimilarityAnalysis,
  isTokenHiddenAtLevel,
  formatPlaceholder,
  checkTokenMatch,
  normalizeTextForMatch,
  VanishingLevel,
  VANISHING_LADDER_LEVELS,
  VANISHING_LADDER_LABELS,
  VANISHING_LADDER_DESCRIPTIONS,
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
  recommendStartingScaffoldLevel,
  getMasteryBadgeMeta,
  computeNextMemorizeDataAndRating,
  serializeMemorizeData,
  type MemorizeAttemptInput,
} from "../../services/memorizeMastery";
import { sounds } from "../../utils/soundEffects";
import { MemorizeSessionSettings } from "../../services/memorizeSettings";
import MathText from "../../components/MathText";
import FlashcardImage from "../../components/FlashcardImage";
import {
  Sparkles,
  Zap,
  CheckCircle2,
  ChevronRight,
  Volume2,
  VolumeX,
  Shuffle,
  Undo2,
  X,
  CornerDownLeft,
  HelpCircle,
  RotateCcw,
  Clock,
  Eye,
  Check,
  Flame,
} from "lucide-react";

export interface KeywordCard {
  id: string;
  front: string;
  back: string;
  tags?: string | null;
  front_image_url?: string | null;
  back_image_url?: string | null;
  image_url?: string | null;
  state?: number | null;
  stability?: number | null;
  difficulty?: number | null;
  reps?: number | null;
  lapses?: number | null;
  last_review?: string | null;
  next_review?: string | null;
  memorize_data?: string | null;
}

export interface KeywordMemorizeResult {
  accuracyPct: number;
  maxStreak: number;
  timeSpentSeconds: number;
  cardsMastered: number;
  totalCards: number;
  masteredCardIds: string[];
  weakCardIds: string[];
}

interface KeywordMemorizerProps {
  cards: KeywordCard[];
  settings?: MemorizeSessionSettings;
  onCardOutcome?: (cardId: string, attempt: MemorizeAttemptInput) => void;
  onComplete: (result: KeywordMemorizeResult) => void;
  onExit: () => void;
}

export default function KeywordMemorizer({
  cards,
  settings,
  onCardOutcome,
  onComplete,
  onExit,
}: KeywordMemorizerProps) {
  const sessionSignature = useMemo(() => cards.map((c) => c.id).join("|"), [cards]);

  const [cardSnapshots, setCardSnapshots] = useState<Record<string, KeywordCard>>(() =>
    Object.fromEntries(cards.map((c) => [c.id, c]))
  );
  const [queueState, setQueueState] = useState<MemorizeQueueState>(() =>
    createMemorizeQueue(cards.map((c) => c.id))
  );

  // Per-attempt counters: ONLY hints (or numeric maxAttempts exhaustion) trigger retries — typos never do!
  const [hintsUsedOnCard, setHintsUsedOnCard] = useState(0);
  const [wrongAttemptsOnCard, setWrongAttemptsOnCard] = useState(0);

  useEffect(() => {
    setCardSnapshots(Object.fromEntries(cards.map((c) => [c.id, c])));
    setQueueState(createMemorizeQueue(cards.map((c) => c.id)));
    setHintsUsedOnCard(0);
    setWrongAttemptsOnCard(0);
    hasCompletedRef.current = false;
  }, [sessionSignature]);

  const activeCardId = getCurrentQueueCardId(queueState);
  const activeCard = (activeCardId ? cardSnapshots[activeCardId] : undefined) || cards[0];

  // Mode: 'scramble' (Tile Jumble), 'vanishing' (Vanishing Ladder), 'diff-racer' (Verbatim Typing), or 'extreme' (No-Help Blind Recall + Similarity Check)
  const [subMode, setSubMode] = useState<"scramble" | "vanishing" | "diff-racer" | "extreme">(
    settings?.extremeMode ? "extreme" : settings?.keywordSubMode || "scramble"
  );

  useEffect(() => {
    if (settings?.extremeMode) {
      setSubMode("extreme");
    }
  }, [settings?.extremeMode]);

  // Tile Scramble states
  const targetWords = useMemo(() => {
    if (!activeCard) return [];
    return tokenizeText(activeCard.back).filter((t) => t.isWord);
  }, [activeCard?.id, activeCard?.back]);

  const [availableTiles, setAvailableTiles] = useState<{ id: string; word: string; originalIdx: number }[]>([]);
  const [assembledTiles, setAssembledTiles] = useState<{ id: string; word: string; originalIdx: number }[]>([]);
  const [tileErrorId, setTileErrorId] = useState<string | null>(null);

  // Vanishing Ladder Mode states
  const baseVanishingLvl = ((settings?.startingVanishingLevel as VanishingLevel) || 1) as VanishingLevel;
  const [vanishingLevel, setVanishingLevel] = useState<VanishingLevel>(baseVanishingLvl);
  const [vanishingRevealedIds, setVanishingRevealedIds] = useState<Set<string>>(new Set());
  const [vanishingWordIdx, setVanishingWordIdx] = useState(0);
  const [vanishingTypedInput, setVanishingTypedInput] = useState("");
  const [vanishingInputError, setVanishingInputError] = useState(false);
  const [vanishingErrorNotice, setVanishingErrorNotice] = useState<string | null>(null);
  const vanishingInputRef = useRef<HTMLInputElement>(null);

  const vanishingTokens = useMemo(() => {
    if (!activeCard) return [];
    return tokenizeText(activeCard.back);
  }, [activeCard?.id, activeCard?.back]);

  const vanishingWordTokens = useMemo(() => {
    return vanishingTokens.filter((t) => t.isWord);
  }, [vanishingTokens]);

  // Verbatim Diff-Racer & Extreme Mode states
  const [userTyped, setUserTyped] = useState("");
  const [diffAnalysis, setDiffAnalysis] = useState<VerbatimDiffAnalysis | null>(null);
  const [extremeAnalysis, setExtremeAnalysis] = useState<ExtremeSimilarityAnalysis | null>(null);
  const [extremeRevealedAfterSubmit, setExtremeRevealedAfterSubmit] = useState(false);
  const [forgivingAccents, setForgivingAccents] = useState(settings?.forgivingAccents ?? true);
  const [diffPeekActive, setDiffPeekActive] = useState(false);
  const [diffGoldRevealed, setDiffGoldRevealed] = useState(false);

  // Global Session Stats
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
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const hasCompletedRef = useRef<boolean>(false);

  const statsRef = useRef({
    maxStreak: 0,
    masteredCardIds: [] as string[],
    weakCardIds: [] as string[],
  });

  useEffect(() => {
    statsRef.current = {
      maxStreak,
      masteredCardIds: queueState.masteredIds,
      weakCardIds: queueState.weakIds,
    };
  }, [maxStreak, queueState.masteredIds, queueState.weakIds]);

  const matchOptions: WordMatchOptions = useMemo(
    () => ({
      caseSensitive: settings?.caseSensitive ?? false,
      ignorePunctuation: settings?.ignorePunctuation ?? true,
      forgivingAccents:
        subMode === "diff-racer" || subMode === "extreme"
          ? forgivingAccents
          : settings?.forgivingAccents ?? true,
    }),
    [settings?.caseSensitive, settings?.ignorePunctuation, settings?.forgivingAccents, subMode, forgivingAccents]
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

  // Auto-pronounce TTS effect
  useEffect(() => {
    if (settings?.autoPronounce && activeCard?.front) {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(activeCard.front);
        utterance.rate = settings.speechRate || 1.0;
        window.speechSynthesis.speak(utterance);
      }
    }
  }, [activeCard?.id, queueState.roundNumber, queueState.cursor, settings?.autoPronounce, settings?.speechRate]);

  // Initialize card workspace whenever active queue slot or subMode changes
  useEffect(() => {
    if (!activeCard) return;

    if (subMode === "scramble") {
      const tiles = targetWords.map((t, idx) => ({
        id: `tile-${idx}-${Math.random().toString(36).substring(2, 6)}`,
        word: t.cleanWord,
        originalIdx: idx,
      }));
      const shuffled = [...tiles];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      setAvailableTiles(shuffled);
      setAssembledTiles([]);
      setTileErrorId(null);
    } else if (subMode === "vanishing") {
      const adaptiveOn = settings?.adaptiveScaffolding ?? true;
      let startLvl = recommendStartingScaffoldLevel(
        activeCard,
        baseVanishingLvl,
        adaptiveOn
      ) as VanishingLevel;
      // On Round 2+ retries for a hinted card, give supportive mid-ladder scaffolding (at most Level 3)
      if (queueState.roundNumber > 1 && queueState.weakIds.includes(activeCard.id)) {
        startLvl = Math.min(startLvl, Math.max(baseVanishingLvl, 2)) as VanishingLevel;
      }
      setVanishingLevel(startLvl);
      setVanishingRevealedIds(new Set());
      setVanishingWordIdx(0);
      setVanishingTypedInput("");
      setVanishingErrorNotice(null);
      setTimeout(() => vanishingInputRef.current?.focus(), 80);
    } else {
      setUserTyped("");
      setDiffAnalysis(null);
      setExtremeAnalysis(null);
      setExtremeRevealedAfterSubmit(false);
      setDiffPeekActive(false);
      setDiffGoldRevealed(false);
      setTimeout(() => inputRef.current?.focus(), 80);
    }
  }, [
    queueState.roundNumber,
    queueState.cursor,
    activeCard?.id,
    subMode,
    targetWords,
    baseVanishingLvl,
    settings?.adaptiveScaffolding,
  ]);

  const toggleSound = () => {
    const next = sounds.toggleMute();
    setSoundMuted(next);
  };

  const applyLocalAttemptSnapshot = (cardId: string, attempt: MemorizeAttemptInput) => {
    onCardOutcome?.(cardId, attempt);
    setCardSnapshots((prev) => {
      const existing = prev[cardId];
      if (!existing) return prev;
      const { nextData } = computeNextMemorizeDataAndRating(existing.memorize_data, attempt);
      return {
        ...prev,
        [cardId]: {
          ...existing,
          memorize_data: serializeMemorizeData(nextData),
        },
      };
    });
  };

  const finishSession = (finalQueue?: MemorizeQueueState) => {
    if (hasCompletedRef.current) return;
    hasCompletedRef.current = true;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    sounds.playLevelComplete();

    const q = finalQueue ?? queueState;
    const finalMastered = q.masteredIds;
    const finalWeak = q.weakIds;
    const elapsed = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));
    const weakSet = new Set(finalWeak);
    const cleanMasteredCount = finalMastered.filter((id) => !weakSet.has(id)).length;
    const struggledMasteredCount = finalMastered.filter((id) => weakSet.has(id)).length;
    const weightedScore = cleanMasteredCount + struggledMasteredCount * 0.75;
    const finalAcc =
      finalMastered.length === 0
        ? 0
        : Math.round((weightedScore / Math.max(1, cards.length)) * 100);

    onComplete({
      accuracyPct: Math.min(100, Math.max(0, finalAcc)),
      maxStreak: statsRef.current.maxStreak,
      timeSpentSeconds: elapsed,
      cardsMastered: Math.min(cards.length, finalMastered.length),
      totalCards: cards.length,
      masteredCardIds: finalMastered,
      weakCardIds: finalWeak,
    });
  };

  // Countdown tick effect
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
      finishSession();
    }
  }, [countdownLeft, settings?.timerMode]);

  // Stopwatch tick effect
  useEffect(() => {
    if (settings?.timerMode !== "stopwatch") return;
    const timer = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [settings?.timerMode]);

  const commitQueueTransition = (nextQueue: MemorizeQueueState, delayMs = 420) => {
    if (nextQueue.finished) {
      if (delayMs > 0) {
        setTimeout(() => {
          setQueueState(nextQueue);
          finishSession(nextQueue);
        }, delayMs);
      } else {
        setQueueState(nextQueue);
        finishSession(nextQueue);
      }
      return;
    }

    if (delayMs > 0) {
      setTimeout(() => {
        setQueueState(nextQueue);
        setHintsUsedOnCard(0);
        setWrongAttemptsOnCard(0);
      }, delayMs);
    } else {
      setQueueState(nextQueue);
      setHintsUsedOnCard(0);
      setWrongAttemptsOnCard(0);
    }
  };

  /**
   * Typos / wrong tile taps NEVER mark a card weak or force re-queuing!
   * Only if the user explicitly configured a strict numeric maxAttempts (1 or 3)
   * and exhausted all allowed tries does the card fail & queue for retry.
   */
  const recordNonPenalizingTypo = () => {
    const nextTries = wrongAttemptsOnCard + 1;
    setWrongAttemptsOnCard(nextTries);

    const maxAllowed = settings?.maxAttempts;
    if (typeof maxAllowed === "number" && nextTries >= maxAllowed && activeCard) {
      applyLocalAttemptSnapshot(activeCard.id, {
        hintsUsed: hintsUsedOnCard,
        failedMaxAttempts: true,
      });
      const nextQ = recordCardNeedsRetry(queueState, activeCard.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitQueueTransition(nextQ, 450);
    }
  };

  /**
   * Called when the learner finishes assembling/typing the active card.
   * Strict No-Hint Rule: 0 hints used => Remembered cleanly (regardless of typos!).
   */
  const handleCardCompleted = (overrideHintsUsed?: number) => {
    if (!activeCard) return;
    const effectiveHints = overrideHintsUsed ?? hintsUsedOnCard;

    applyLocalAttemptSnapshot(activeCard.id, {
      hintsUsed: effectiveHints,
      scaffoldLevelCompleted: subMode === "vanishing" ? vanishingLevel : 6,
    });

    if (effectiveHints === 0) {
      const nextQ = completeCardCleanly(queueState, activeCard.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        masteryTarget: settings?.masteryTarget || 1,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitQueueTransition(nextQ, 420);
    } else {
      const nextQ = recordCardNeedsRetry(queueState, activeCard.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitQueueTransition(nextQ, 420);
    }
  };

  // --- SKIP FOR NOW (Defers to end of current round, zero fake mastery / zero FSRS lie) ---
  const handleSkipForNow = () => {
    if (!activeCard) return;
    sounds.playTileSnap();
    const nextQ = skipCardForNow(queueState, activeCard.id);
    commitQueueTransition(nextQ, 0);
  };

  // --- I KNOW THIS (Immediate retirement as known + saves Easy/Mastered to SQLite) ---
  const handleMarkKnownShortcut = () => {
    if (!activeCard) return;
    sounds.playMatchSuccess();
    const nextStreak = streak + 1;
    setStreak(nextStreak);
    if (nextStreak > maxStreak) {
      setMaxStreak(nextStreak);
      statsRef.current.maxStreak = nextStreak;
    }

    applyLocalAttemptSnapshot(activeCard.id, {
      hintsUsed: 0,
      knownShortcut: true,
      scaffoldLevelCompleted: 6,
    });
    const nextQ = markCardKnownShortcut(queueState, activeCard.id);
    commitQueueTransition(nextQ, 0);
  };

  // --- TILE SCRAMBLE LOGIC ---
  const handleTileClick = (clickedTile: { id: string; word: string; originalIdx: number }) => {
    const nextExpectedIdx = assembledTiles.length;
    if (nextExpectedIdx >= targetWords.length) return;

    const expectedTarget = targetWords[nextExpectedIdx];
    const expectedWord = normalizeTextForMatch(expectedTarget.cleanWord, matchOptions);
    const clickedWord = normalizeTextForMatch(clickedTile.word, matchOptions);

    if (clickedWord === expectedWord) {
      sounds.playTileSnap();

      setAssembledTiles((prev) => [
        ...prev,
        {
          id: clickedTile.id,
          word: expectedTarget.cleanWord,
          originalIdx: nextExpectedIdx,
        },
      ]);
      setAvailableTiles((prev) => prev.filter((t) => t.id !== clickedTile.id));

      const nextStreak = streak + 1;
      setStreak(nextStreak);
      if (nextStreak > maxStreak) {
        setMaxStreak(nextStreak);
        statsRef.current.maxStreak = nextStreak;
      }
      if (nextStreak % 5 === 0) sounds.playStreak();

      if (assembledTiles.length + 1 === targetWords.length) {
        sounds.playMatchSuccess();
        handleCardCompleted();
      }
    } else {
      sounds.playError();
      setStreak(0);
      setTileErrorId(clickedTile.id);
      setTimeout(() => setTileErrorId(null), 400);
      recordNonPenalizingTypo();
    }
  };

  const handleScrambleHint = () => {
    if (settings?.allowHints === false) return;
    const nextExpectedIdx = assembledTiles.length;
    if (nextExpectedIdx >= targetWords.length) return;
    const expectedTarget = targetWords[nextExpectedIdx];
    const expectedNorm = normalizeTextForMatch(expectedTarget.cleanWord, matchOptions);
    const matchingTile = availableTiles.find(
      (t) => normalizeTextForMatch(t.word, matchOptions) === expectedNorm
    );
    if (!matchingTile) return;

    sounds.playTileSnap();
    const nextHints = hintsUsedOnCard + 1;
    setHintsUsedOnCard(nextHints);
    setStreak(0);

    setAssembledTiles((prev) => [
      ...prev,
      {
        id: matchingTile.id,
        word: expectedTarget.cleanWord,
        originalIdx: nextExpectedIdx,
      },
    ]);
    setAvailableTiles((prev) => prev.filter((t) => t.id !== matchingTile.id));

    if (assembledTiles.length + 1 === targetWords.length) {
      sounds.playMatchSuccess();
      handleCardCompleted(nextHints);
    }
  };

  const handleRemoveAssembledTile = (index: number) => {
    if (index < 0 || index >= assembledTiles.length) return;
    const returnedTiles = assembledTiles.slice(index);
    setAssembledTiles((prev) => prev.slice(0, index));
    setAvailableTiles((prev) => [...prev, ...returnedTiles]);
    sounds.playTileSnap();
  };

  const handleUndoTile = () => {
    if (assembledTiles.length === 0) return;
    const lastTile = assembledTiles[assembledTiles.length - 1];
    setAssembledTiles((prev) => prev.slice(0, -1));
    setAvailableTiles((prev) => [...prev, lastTile]);
    sounds.playTileSnap();
  };

  const handleResetScramble = () => {
    const all = [...assembledTiles, ...availableTiles];
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [all[i], all[j]] = [all[j], all[i]];
    }
    setAvailableTiles(all);
    setAssembledTiles([]);
    setTileErrorId(null);
    sounds.playTileSnap();
  };

  // --- VANISHING LETTERS LOGIC ---
  const handleVanishingHint = () => {
    if (settings?.allowHints === false) return;
    if (vanishingWordIdx >= vanishingWordTokens.length) return;
    const target = vanishingWordTokens[vanishingWordIdx];
    setVanishingRevealedIds((prev) => new Set(prev).add(target.id));
    setVanishingErrorNotice(null);
    setHintsUsedOnCard((h) => h + 1);
    setStreak(0);
    sounds.playTileSnap();
    vanishingInputRef.current?.focus();
  };

  const handleVanishingResetLevel = () => {
    setVanishingRevealedIds(new Set());
    setVanishingWordIdx(0);
    setVanishingTypedInput("");
    setVanishingErrorNotice(null);
    vanishingInputRef.current?.focus();
  };

  const advanceVanishingWord = (targetWord: any) => {
    sounds.playTileSnap();
    setVanishingErrorNotice(null);
    setVanishingRevealedIds((prev) => new Set(prev).add(targetWord.id));

    const nextStreak = streak + 1;
    setStreak(nextStreak);
    if (nextStreak > maxStreak) {
      setMaxStreak(nextStreak);
      statsRef.current.maxStreak = nextStreak;
    }
    if (nextStreak > 0 && nextStreak % 5 === 0) sounds.playStreak();

    const nextWordIdx = vanishingWordIdx + 1;
    setVanishingWordIdx(nextWordIdx);
    setVanishingTypedInput("");
    setVanishingInputError(false);

    if (nextWordIdx >= vanishingWordTokens.length) {
      sounds.playMatchSuccess();

      if (vanishingLevel < 6) {
        const nextLvl = (vanishingLevel + 1) as VanishingLevel;
        setTimeout(() => {
          setVanishingLevel(nextLvl);
          setVanishingRevealedIds(new Set());
          setVanishingWordIdx(0);
          setVanishingTypedInput("");
          setVanishingErrorNotice(null);
          vanishingInputRef.current?.focus();
        }, 400);
      } else {
        handleCardCompleted();
      }
    }
  };

  const triggerVanishingError = (notice?: string) => {
    sounds.playError();
    setVanishingInputError(true);
    if (notice) setVanishingErrorNotice(notice);
    setStreak(0);
    recordNonPenalizingTypo();
    setTimeout(() => setVanishingInputError(false), 350);
  };

  const handleVanishingInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setVanishingTypedInput(val);
    if (vanishingErrorNotice) setVanishingErrorNotice(null);

    if (!val.trim()) {
      setVanishingTypedInput("");
      return;
    }

    if (vanishingWordIdx >= vanishingWordTokens.length) return;
    const targetWord = vanishingWordTokens[vanishingWordIdx];

    if (settings?.firstLetterSpeed && targetWord) {
      const firstCharExpected = normalizeTextForMatch(targetWord.cleanWord[0] || "", {
        ...matchOptions,
        ignorePunctuation: true,
      });
      const firstCharTyped = normalizeTextForMatch(val.trim()[0] || "", {
        ...matchOptions,
        ignorePunctuation: true,
      });
      if (firstCharExpected && firstCharTyped === firstCharExpected) {
        advanceVanishingWord(targetWord);
        setVanishingTypedInput("");
        return;
      }
    }

    if (targetWord.isFollowedByNewline) {
      if (val.endsWith(" ")) {
        setVanishingErrorNotice("End of line — press Enter ↵");
      }
      return;
    }

    const { isMatch, needsPunctuation } = checkTokenMatch(val, targetWord, matchOptions);
    const suffix = targetWord.suffix.trim();
    const hasTrailingPunct = suffix.length > 0 && /[.,;:!?'"”’)\]]/.test(suffix);

    if (hasTrailingPunct && /[.,;:!?'"”’)\]]$/.test(val) && isMatch) {
      advanceVanishingWord(targetWord);
      return;
    }

    if (val.endsWith(" ")) {
      if (isMatch) {
        advanceVanishingWord(targetWord);
      } else if (needsPunctuation) {
        triggerVanishingError(
          needsPunctuation === "."
            ? "Add the full stop (.) at the end!"
            : `Add "${needsPunctuation}" at the end!`
        );
      } else {
        triggerVanishingError();
      }
    }
  };

  const handleVanishingSubmitWord = () => {
    if (vanishingWordIdx >= vanishingWordTokens.length) return;
    const targetWord = vanishingWordTokens[vanishingWordIdx];
    const val = vanishingTypedInput.trim();

    if (!val) {
      sounds.playError();
      setVanishingInputError(true);
      setTimeout(() => setVanishingInputError(false), 350);
      return;
    }

    const { isMatch, needsPunctuation } = checkTokenMatch(val, targetWord, matchOptions);
    if (isMatch) {
      advanceVanishingWord(targetWord);
    } else if (needsPunctuation) {
      triggerVanishingError(
        needsPunctuation === "."
          ? "Add the full stop (.) at the end!"
          : `Add "${needsPunctuation}" at the end!`
      );
    } else {
      triggerVanishingError();
    }
  };

  // --- VERBATIM DIFF-RACER LOGIC ---
  const handleCheckVerbatim = () => {
    if (!userTyped.trim() || !activeCard) return;
    const analysis = analyzeVerbatimDiff(activeCard.back, userTyped, {
      forgivingAccents,
      ignorePunctuation: settings?.ignorePunctuation ?? true,
      caseSensitive: settings?.caseSensitive ?? false,
    });
    setDiffAnalysis(analysis);

    if (analysis.isPerfect || analysis.accuracyPct >= 95) {
      sounds.playMatchSuccess();
      const nextStreak = streak + 1;
      setStreak(nextStreak);
      if (nextStreak > maxStreak) {
        setMaxStreak(nextStreak);
        statsRef.current.maxStreak = nextStreak;
      }
      setTimeout(() => handleCardCompleted(), 650);
    } else {
      sounds.playError();
      setStreak(0);
      recordNonPenalizingTypo();
    }
  };

  const handleDiffPeekHint = () => {
    if (settings?.allowHints === false || !activeCard) return;
    setDiffPeekActive(true);
    setHintsUsedOnCard((h) => h + 1);
    setStreak(0);
    sounds.playTileSnap();
    setTimeout(() => setDiffPeekActive(false), 2800);
  };

  const handleRevealDiffGoldStandard = () => {
    setDiffGoldRevealed(true);
    setHintsUsedOnCard((h) => Math.max(1, h + 1));
    setStreak(0);
    sounds.playTileSnap();
  };

  // --- EXTREME MODE (NO-HELP BLIND RECALL + SIMILARITY CHECK) ---
  const extremeThreshold = settings?.extremeSimilarityThreshold || 80;

  const handleCheckExtremeSimilarity = () => {
    if (!userTyped.trim() || !activeCard) return;
    const evaluation = evaluateExtremeRecallSimilarity(
      activeCard.back,
      userTyped,
      {
        forgivingAccents,
        ignorePunctuation: settings?.ignorePunctuation ?? true,
        caseSensitive: settings?.caseSensitive ?? false,
      },
      extremeThreshold
    );
    setExtremeAnalysis(evaluation);

    if (evaluation.passed) {
      sounds.playMatchSuccess();
      const nextStreak = streak + 1;
      setStreak(nextStreak);
      if (nextStreak > maxStreak) {
        setMaxStreak(nextStreak);
        statsRef.current.maxStreak = nextStreak;
      }
      if (nextStreak > 0 && nextStreak % 5 === 0) sounds.playStreak();
      setTimeout(() => handleCardCompleted(), 950);
    } else {
      sounds.playError();
      setStreak(0);
      recordNonPenalizingTypo();
    }
  };

  const handleExtremeRevealAndRetry = () => {
    setExtremeRevealedAfterSubmit(true);
    setHintsUsedOnCard((h) => Math.max(1, h + 1));
    setStreak(0);
    sounds.playTileSnap();
  };

  const scrambleProgressPct =
    targetWords.length > 0 ? Math.round((assembledTiles.length / targetWords.length) * 100) : 0;

  const isRetryRound = queueState.roundNumber > 1;
  const isDeferredPass =
    activeCard && queueState.deferredInRoundIds.includes(activeCard.id);
  const masteryBadge = getMasteryBadgeMeta(activeCard);

  const formatClock = (secs: number) =>
    `${Math.floor(secs / 60)}:${(secs % 60).toString().padStart(2, "0")}`;

  return (
    <div className="memorize-engine">
      {/* Header */}
      <div className="memorize-header">
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <button className="notion-btn secondary" onClick={onExit} title="Exit (progress so far is already saved)">
            ← Exit
          </button>
          <div>
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", textTransform: "uppercase", fontWeight: 700 }}>
              Keyword & Verbatim Memoriser
            </span>
            <h2 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 700 }}>
              {isRetryRound
                ? `Round ${queueState.roundNumber} Retry (${queueState.cursor + 1} of ${queueState.activeRoundIds.length})`
                : `Card ${queueState.cursor + 1} of ${queueState.activeRoundIds.length}`}
            </h2>
          </div>

          <span
            style={{
              fontSize: "0.73rem",
              fontWeight: 700,
              padding: "3px 9px",
              borderRadius: "99px",
              backgroundColor: masteryBadge.bg,
              color: masteryBadge.color,
            }}
            title="Live word-for-word mastery level for this card"
          >
            {masteryBadge.label}
          </span>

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
              Deferred Card
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          {/* Mode Switcher */}
          <div className="memorize-mode-segmented-mini">
            <button
              className={`segmented-mini-btn ${subMode === "scramble" ? "active" : ""}`}
              onClick={() => setSubMode("scramble")}
            >
              Tile Scramble
            </button>
            <button
              className={`segmented-mini-btn ${subMode === "vanishing" ? "active" : ""}`}
              onClick={() => setSubMode("vanishing")}
            >
              Vanishing Ladder
            </button>
            <button
              className={`segmented-mini-btn ${subMode === "diff-racer" ? "active" : ""}`}
              onClick={() => setSubMode("diff-racer")}
            >
              Verbatim Diff
            </button>
            <button
              className={`segmented-mini-btn ${subMode === "extreme" ? "active" : ""}`}
              onClick={() => setSubMode("extreme")}
              title="Type the definition completely from scratch with no help and check similarity"
            >
              🔥 Extreme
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
              <span>{streak}x Streak</span>
            </div>
          )}
        </div>
      </div>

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

      {/* Front Prompt Question */}
      <div className="memorize-prompt-box">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
          <span style={{ fontSize: "0.75rem", textTransform: "uppercase", fontWeight: 700, color: "var(--accent-color)", letterSpacing: "0.5px" }}>
            Target Term / Prompt
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            {hintsUsedOnCard > 0 && (
              <span style={{ fontSize: "0.74rem", fontWeight: 700, color: "var(--warning-color)" }}>
                {hintsUsedOnCard} hint{hintsUsedOnCard > 1 ? "s" : ""} used (queued for retry)
              </span>
            )}
            <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
              Mastered {queueState.masteredIds.length} / {cards.length}
            </span>
          </div>
        </div>
        <div style={{ fontSize: "1.25rem", fontWeight: 700, marginTop: "6px", color: "var(--text-primary)", lineHeight: 1.4 }}>
          <MathText as="span">{activeCard?.front || ""}</MathText>
        </div>
        {(activeCard?.front_image_url || activeCard?.image_url) && (
          <FlashcardImage
            src={activeCard.front_image_url || activeCard.image_url}
            style={{ maxHeight: "170px", borderRadius: "8px", marginTop: "8px", objectFit: "contain" }}
          />
        )}
      </div>

      {/* SUB-MODE 1: SPATIAL TILE SCRAMBLE */}
      {subMode === "scramble" && (
        <div className="scramble-arena">
          <div className="assembled-slots-box">
            <div className="assembled-slots-header">
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span className="slots-title">Assembled Sequence:</span>
                <span className="slots-counter">
                  {assembledTiles.length} of {targetWords.length} words
                </span>
              </div>
              <div style={{ display: "flex", gap: "6px" }}>
                {settings?.allowHints !== false && (
                  <button
                    className="notion-btn secondary"
                    style={{ fontSize: "0.78rem", padding: "4px 8px", display: "flex", alignItems: "center", gap: "4px" }}
                    onClick={handleScrambleHint}
                    disabled={assembledTiles.length >= targetWords.length}
                    title="Place next expected word tile (marks card for retry)"
                  >
                    <HelpCircle size={13} /> Hint
                  </button>
                )}
                <button
                  className="notion-btn secondary"
                  style={{ fontSize: "0.78rem", padding: "4px 8px", display: "flex", alignItems: "center", gap: "4px" }}
                  onClick={handleUndoTile}
                  disabled={assembledTiles.length === 0}
                  title="Undo last placed word"
                >
                  <Undo2 size={13} /> Undo
                </button>
                <button
                  className="notion-btn secondary"
                  style={{ fontSize: "0.78rem", padding: "4px 8px", display: "flex", alignItems: "center", gap: "4px" }}
                  onClick={handleResetScramble}
                  disabled={assembledTiles.length === 0}
                  title="Reset and re-shuffle all tiles"
                >
                  <Shuffle size={13} /> Shuffle
                </button>
              </div>
            </div>

            <div className="slots-container">
              {assembledTiles.length === 0 ? (
                <div className="slots-empty-placeholder">
                  <span>Tap the word tiles below in sequence (typos/misclicks don't penalize recall unless you use Hint)...</span>
                </div>
              ) : (
                assembledTiles.map((t, idx) => (
                  <button
                    key={`${t.id}-${idx}`}
                    className="assembled-pill"
                    onClick={() => handleRemoveAssembledTile(idx)}
                    title="Click to remove back to available pool"
                  >
                    <span>{t.word}</span>
                    <X size={12} className="pill-remove-icon" />
                  </button>
                ))
              )}
            </div>

            <div className="scramble-progress-track">
              <div className="scramble-progress-fill" style={{ width: `${scrambleProgressPct}%` }} />
            </div>
          </div>

          <div className="word-pool-box">
            <div className="word-pool-header">
              <span className="pool-title">Available Word Tiles</span>
              <span className="pool-count">{availableTiles.length} tiles remaining</span>
            </div>

            <div className="tiles-pool">
              {targetWords.length === 0 ? (
                <div style={{ padding: "12px", textAlign: "center", color: "var(--text-secondary)", fontSize: "0.9rem" }}>
                  No draggable word tokens on this card. Switch mode or skip card.
                </div>
              ) : availableTiles.length === 0 ? (
                <div style={{ padding: "12px", textAlign: "center", color: "var(--success-color)", fontWeight: 600, fontSize: "0.9rem" }}>
                  ✨ All tiles placed! Saving mastery...
                </div>
              ) : (
                availableTiles.map((tile) => (
                  <button
                    key={tile.id}
                    className={`scramble-pill ${tileErrorId === tile.id ? "tile-error field-shake" : ""}`}
                    onClick={() => handleTileClick(tile)}
                  >
                    {tile.word}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUB-MODE 2: VANISHING LADDER */}
      {subMode === "vanishing" && (
        <div className="scramble-arena">
          <div className="vanishing-ladder" style={{ margin: "0 0 10px 0" }}>
            <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--text-secondary)" }}>
              Vanishing Ladder:
            </span>
            {VANISHING_LADDER_LEVELS.map((lvl) => (
              <button
                key={lvl}
                className={`ladder-step ${vanishingLevel === lvl ? "active" : ""}`}
                onClick={() => {
                  setVanishingLevel(lvl);
                  setVanishingRevealedIds(new Set());
                  setVanishingWordIdx(0);
                  setVanishingTypedInput("");
                  setVanishingErrorNotice(null);
                  vanishingInputRef.current?.focus();
                }}
                title={VANISHING_LADDER_DESCRIPTIONS[lvl]}
              >
                {VANISHING_LADDER_LABELS[lvl]}
              </button>
            ))}
          </div>

          <div className="memorize-card-box">
            <div className="memorize-text-arena">
              {vanishingTokens.map((token, idx) => {
                if (!token.isWord) {
                  return (
                    <span key={token.id || idx} style={{ whiteSpace: "pre-wrap" }}>
                      {token.original}
                    </span>
                  );
                }

                const wordOrder = vanishingWordTokens.findIndex((w) => w.id === token.id);
                const isCurrent = wordOrder === vanishingWordIdx;
                const isRevealed = vanishingRevealedIds.has(token.id);
                const isHidden = isTokenHiddenAtLevel(token, wordOrder, vanishingLevel, vanishingRevealedIds);
                const isBlindGhost = vanishingLevel === 6;

                let renderedWord = token.cleanWord;
                if (isHidden) {
                  renderedWord = formatPlaceholder(token.cleanWord, vanishingLevel === 4, isBlindGhost);
                }

                const showPrefix = !isHidden || vanishingLevel < 5;
                const showSuffix = !isHidden || vanishingLevel < 5;

                return (
                  <span
                    key={token.id}
                    className={`vanishing-token ${isCurrent ? "current-word" : ""} ${
                      isRevealed ? "revealed" : ""
                    } ${isHidden ? "hidden-token" : ""} ${isBlindGhost && isHidden ? "blind-token" : ""}`}
                    title={isRevealed ? "Revealed" : isCurrent ? "Type this word and press Space or Enter" : ""}
                  >
                    {showPrefix ? token.prefix : ""}
                    <span className="token-text">{renderedWord}</span>
                    {showSuffix ? token.suffix : ""}
                  </span>
                );
              })}
            </div>

            <div style={{ marginTop: "16px", display: "flex", alignItems: "center", gap: "10px" }}>
              <div className="progress-bar-container" style={{ flex: 1 }}>
                <div
                  className="progress-bar-fill"
                  style={{
                    width: `${
                      vanishingWordTokens.length > 0
                        ? Math.round((vanishingWordIdx / vanishingWordTokens.length) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
              <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", minWidth: "40px" }}>
                {vanishingWordTokens.length > 0
                  ? Math.round((vanishingWordIdx / vanishingWordTokens.length) * 100)
                  : 0}
                %
              </span>
            </div>
          </div>

          <div className="memorize-input-bar">
            <input
              ref={vanishingInputRef}
              type="text"
              className={`notion-input ${vanishingInputError ? "field-error field-shake" : ""}`}
              style={{ fontSize: "1.05rem", padding: "10px 14px", flex: 1 }}
              placeholder={
                !vanishingWordTokens[vanishingWordIdx]
                  ? "Card definition completed!"
                  : settings?.firstLetterSpeed
                  ? "First-Letter Speed Mode — type the first letter of the highlighted word"
                  : vanishingWordTokens[vanishingWordIdx]?.isFollowedByNewline
                  ? vanishingLevel === 6
                    ? "Blind Ghost (Lengths Hidden) — type word and press Enter for new line ↵"
                    : vanishingLevel === 5
                    ? "Ghost — type word and press Enter for new line ↵"
                    : "End of line — type word and press Enter for new line ↵"
                  : matchOptions.ignorePunctuation === false && vanishingWordTokens[vanishingWordIdx]?.suffix
                  ? `Type word with "${vanishingWordTokens[vanishingWordIdx].suffix}" and press Space`
                  : vanishingLevel === 6
                  ? "Blind Ghost (Lengths Hidden) — type word and press Space"
                  : vanishingLevel === 5
                  ? "Ghost — type word and press Space"
                  : "Type word and press Space to advance"
              }
              value={vanishingTypedInput}
              onChange={handleVanishingInputChange}
              onKeyDown={(e) => {
                if (e.key === "Tab") {
                  e.preventDefault();
                  handleVanishingHint();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  handleVanishingSubmitWord();
                }
              }}
            />

            <button
              className="notion-btn"
              onClick={handleVanishingSubmitWord}
              title="Submit word (or press Enter)"
              style={{ display: "flex", alignItems: "center", gap: "6px" }}
            >
              <CornerDownLeft size={15} /> Enter
            </button>

            {settings?.allowHints !== false && (
              <button
                className="notion-btn secondary"
                onClick={handleVanishingHint}
                title="Reveal current word (Tab key — marks card for retry)"
                style={{ display: "flex", alignItems: "center", gap: "6px" }}
              >
                <HelpCircle size={15} /> Hint
              </button>
            )}

            <button
              className="notion-btn secondary"
              onClick={handleVanishingResetLevel}
              title="Restart this level"
              style={{ display: "flex", alignItems: "center", gap: "6px" }}
            >
              <RotateCcw size={15} />
            </button>
          </div>

          {vanishingErrorNotice && (
            <div style={{ marginTop: "6px", fontSize: "0.82rem", color: "var(--danger-color)", fontWeight: 600, display: "flex", alignItems: "center", gap: "6px" }}>
              <span>⚠️ {vanishingErrorNotice}</span>
            </div>
          )}
        </div>
      )}

      {/* SUB-MODE 3: VERBATIM DIFF-RACER */}
      {subMode === "diff-racer" && (
        <div className="diff-racer-arena">
          <div className="diff-editor-card">
            <div className="diff-editor-top">
              <span style={{ fontWeight: 700, fontSize: "0.88rem", color: "var(--text-primary)" }}>
                Type the definition verbatim from memory:
              </span>
              <label className="diacritic-toggle-label">
                <input
                  type="checkbox"
                  checked={forgivingAccents}
                  onChange={(e) => setForgivingAccents(e.target.checked)}
                />
                <span>Forgive Accents/Diacritics</span>
              </label>
            </div>

            {diffPeekActive && activeCard && (
              <div
                style={{
                  margin: "8px 0",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  backgroundColor: "rgba(35, 131, 226, 0.08)",
                  border: "1px dashed var(--accent-color)",
                  fontSize: "0.92rem",
                  color: "var(--text-primary)",
                }}
              >
                <strong>Quick Peek:</strong> {activeCard.back}
              </div>
            )}

            <textarea
              ref={inputRef}
              className="diff-textarea"
              rows={4}
              placeholder="Write the exact word-for-word definition..."
              value={userTyped}
              onChange={(e) => setUserTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  handleCheckVerbatim();
                }
              }}
            />

            <div className="diff-editor-bottom">
              <span className="diff-keyboard-hint">
                Press <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to check (edit & re-check typos freely without penalty!)
              </span>
              <span className="diff-word-counter">
                {userTyped.trim() ? userTyped.trim().split(/\s+/).length : 0} words typed
              </span>
            </div>
          </div>

          <div style={{ display: "flex", gap: "10px", marginTop: "14px", flexWrap: "wrap" }}>
            <button className="notion-btn" onClick={handleCheckVerbatim} disabled={!userTyped.trim()}>
              <CheckCircle2 size={16} /> Check Verbatim Match
            </button>
            {settings?.allowHints !== false && (
              <button className="notion-btn secondary" onClick={handleDiffPeekHint}>
                <HelpCircle size={15} /> Peek Hint
              </button>
            )}
            {diffAnalysis && diffAnalysis.accuracyPct < 95 && !diffGoldRevealed && (
              <button className="notion-btn secondary" onClick={handleRevealDiffGoldStandard}>
                <Eye size={15} /> Reveal Target Answer (Hint)
              </button>
            )}
          </div>

          {/* Visual Diff Output */}
          {diffAnalysis && (
            <div className="diff-analysis-box">
              <div className="diff-score-row">
                <div className="diff-score-pill">
                  <span className="score-num">{diffAnalysis.accuracyPct}%</span>
                  <span className="score-desc">Verbatim Match</span>
                </div>
                {diffAnalysis.keywordAccuracyPct !== diffAnalysis.accuracyPct && (
                  <div className="diff-score-pill" style={{ borderColor: "var(--accent-color)" }}>
                    <span className="score-num" style={{ color: "var(--accent-color)" }}>
                      {diffAnalysis.keywordAccuracyPct}%
                    </span>
                    <span className="score-desc">Keywords Match</span>
                  </div>
                )}
                <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginLeft: "auto" }}>
                  {diffAnalysis.matchedWords} of {diffAnalysis.totalWords} words matched
                </span>
              </div>

              <div className="diff-legend-bar">
                <span className="legend-chip legend-exact">● Exact</span>
                <span className="legend-chip legend-typo">● Typo / Order</span>
                <span className="legend-chip legend-missing">● Missing</span>
                <span className="legend-chip legend-extra">● Extra</span>
              </div>

              <div className="diff-tokens-stream">
                {diffAnalysis.tokens.map((dt, idx) => (
                  <span
                    key={idx}
                    className={`diff-token diff-token--${dt.type} ${dt.isKeyword ? "keyword-highlight" : ""}`}
                    title={
                      dt.type === "missing"
                        ? diffGoldRevealed
                          ? `Missing word: ${dt.expected}`
                          : "Missing expected word (fix above or click Reveal Target Answer)"
                        : dt.type === "typo"
                        ? "Check spelling/word order"
                        : dt.type === "extra"
                        ? "Extraneous word"
                        : "Exact match"
                    }
                  >
                    {dt.type === "missing" && !diffGoldRevealed ? "____" : dt.text}
                  </span>
                ))}
              </div>

              {diffGoldRevealed && activeCard && (
                <div className="gold-standard-card">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: "6px", flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <Sparkles size={14} color="var(--accent-color)" />
                      <strong style={{ fontSize: "0.85rem", color: "var(--accent-color)" }}>
                        Target Definition (Gold Standard):
                      </strong>
                    </div>
                    <button
                      type="button"
                      className="notion-btn secondary"
                      style={{ fontSize: "0.76rem", padding: "3px 10px" }}
                      onClick={() => handleCardCompleted(Math.max(1, hintsUsedOnCard))}
                    >
                      Queue for Retry & Next <ChevronRight size={13} />
                    </button>
                  </div>
                  <div style={{ fontSize: "0.95rem", lineHeight: 1.5, color: "var(--text-primary)" }}>
                    <MathText as="span">{activeCard.back}</MathText>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* SUB-MODE 4: EXTREME MODE (NO-HELP DEFINITION RECALL + SIMILARITY ALGORITHM) */}
      {subMode === "extreme" && (
        <div className="diff-racer-arena">
          <div
            className="diff-editor-card"
            style={{
              borderColor: "rgba(225, 29, 72, 0.35)",
              boxShadow: "0 3px 12px rgba(225, 29, 72, 0.05)",
            }}
          >
            <div className="diff-editor-top">
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    fontSize: "0.75rem",
                    fontWeight: 800,
                    textTransform: "uppercase",
                    letterSpacing: "0.5px",
                    padding: "3px 9px",
                    borderRadius: "99px",
                    backgroundColor: "rgba(225, 29, 72, 0.12)",
                    color: "var(--danger-color)",
                  }}
                >
                  <Flame size={13} /> Extreme Mode · Zero Assistance
                </span>
                <span style={{ fontWeight: 700, fontSize: "0.86rem", color: "var(--text-secondary)" }}>
                  Target Similarity: {extremeThreshold}%+
                </span>
              </div>
              <label className="diacritic-toggle-label">
                <input
                  type="checkbox"
                  checked={forgivingAccents}
                  onChange={(e) => setForgivingAccents(e.target.checked)}
                />
                <span>Forgive Accents/Diacritics</span>
              </label>
            </div>

            <textarea
              ref={inputRef}
              className="diff-textarea"
              rows={4}
              placeholder="Type the complete definition from pure memory (no hints, blanks, or word-count clues)..."
              value={userTyped}
              onChange={(e) => setUserTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  handleCheckExtremeSimilarity();
                }
              }}
            />

            <div className="diff-editor-bottom">
              <span className="diff-keyboard-hint">
                Press <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to evaluate similarity
              </span>
              <span className="diff-word-counter">
                {userTyped.trim() ? userTyped.trim().split(/\s+/).length : 0} words typed
              </span>
            </div>
          </div>

          <div style={{ display: "flex", gap: "10px", marginTop: "4px", flexWrap: "wrap" }}>
            <button
              className="notion-btn"
              onClick={handleCheckExtremeSimilarity}
              disabled={!userTyped.trim()}
            >
              <CheckCircle2 size={16} /> Check Similarity
            </button>
            {extremeAnalysis && !extremeAnalysis.passed && !extremeRevealedAfterSubmit && (
              <button
                className="notion-btn secondary"
                onClick={handleExtremeRevealAndRetry}
                title="Give up on blind recall for now, view target answer, and queue this card for retry"
              >
                <Eye size={15} /> Give Up & View Target (Queues Retry)
              </button>
            )}
          </div>

          {extremeAnalysis && (
            <div className="diff-analysis-box">
              <div className="diff-score-row">
                <div
                  className="diff-score-pill"
                  style={{
                    borderColor: extremeAnalysis.passed
                      ? "var(--success-color)"
                      : "var(--danger-color)",
                  }}
                >
                  <span
                    className="score-num"
                    style={{
                      color: extremeAnalysis.passed
                        ? "var(--success-color)"
                        : "var(--danger-color)",
                    }}
                  >
                    {extremeAnalysis.similarityPct}%
                  </span>
                  <span className="score-desc">
                    Overall Similarity {extremeAnalysis.passed ? "✓ Passed" : `(Need ${extremeThreshold}%)`}
                  </span>
                </div>

                <div className="diff-score-pill">
                  <span className="score-num" style={{ color: "var(--accent-color)", fontSize: "1.1rem" }}>
                    {extremeAnalysis.keywordRecallPct}%
                  </span>
                  <span className="score-desc">Key Concepts</span>
                </div>

                <div className="diff-score-pill">
                  <span className="score-num" style={{ color: "var(--text-primary)", fontSize: "1.1rem" }}>
                    {extremeAnalysis.verbatimPct}%
                  </span>
                  <span className="score-desc">Exact Order</span>
                </div>

                <span style={{ fontSize: "0.84rem", color: "var(--text-secondary)", marginLeft: "auto" }}>
                  {extremeAnalysis.passed
                    ? "✨ Recall verified! Advancing..."
                    : "Refine your answer above and re-check, or reveal target to retry later."}
                </span>
              </div>

              {!extremeAnalysis.passed && !extremeRevealedAfterSubmit && (
                <div style={{ marginTop: "12px", fontSize: "0.86rem", color: "var(--text-secondary)", lineHeight: 1.5 }}>
                  <strong>Blind Feedback:</strong> You matched{" "}
                  <strong>{extremeAnalysis.matchedKeywords.length}</strong> of{" "}
                  <strong>
                    {extremeAnalysis.matchedKeywords.length + extremeAnalysis.missingKeywords.length}
                  </strong>{" "}
                  key terms ({extremeAnalysis.conceptOverlapPct}% concept overlap). Missing words stay hidden in Extreme Mode unless you click{" "}
                  <em>Give Up &amp; View Target</em>.
                </div>
              )}

              {(extremeAnalysis.passed || extremeRevealedAfterSubmit) && (
                <>
                  <div className="diff-legend-bar">
                    <span className="legend-chip legend-exact">● Exact</span>
                    <span className="legend-chip legend-typo">● Typo / Close</span>
                    <span className="legend-chip legend-missing">● Missing</span>
                    <span className="legend-chip legend-extra">● Extra</span>
                  </div>

                  <div className="diff-tokens-stream">
                    {extremeAnalysis.diff.tokens.map((dt, idx) => (
                      <span
                        key={idx}
                        className={`diff-token diff-token--${dt.type} ${dt.isKeyword ? "keyword-highlight" : ""}`}
                      >
                        {dt.text}
                      </span>
                    ))}
                  </div>
                </>
              )}

              {extremeRevealedAfterSubmit && activeCard && (
                <div className="gold-standard-card">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      marginBottom: "6px",
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <Sparkles size={14} color="var(--accent-color)" />
                      <strong style={{ fontSize: "0.85rem", color: "var(--accent-color)" }}>
                        Target Definition:
                      </strong>
                    </div>
                    <button
                      type="button"
                      className="notion-btn secondary"
                      style={{ fontSize: "0.76rem", padding: "3px 10px" }}
                      onClick={() => handleCardCompleted(Math.max(1, hintsUsedOnCard))}
                    >
                      Queue for Retry & Next <ChevronRight size={13} />
                    </button>
                  </div>
                  <div style={{ fontSize: "0.95rem", lineHeight: 1.5, color: "var(--text-primary)" }}>
                    <MathText as="span">{activeCard.back}</MathText>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Footer Navigation: Two Explicit Actions ('Skip for Now' vs 'I Know This') */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "10px",
          marginTop: "18px",
          paddingTop: "14px",
          borderTop: "1px solid var(--border-color)",
        }}
      >
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="notion-btn secondary"
            onClick={handleSkipForNow}
            style={{ fontSize: "0.82rem" }}
            title="Defer this card to the very end of the current round without altering FSRS or mastery"
          >
            Skip for Now <ChevronRight size={14} />
          </button>
          <button
            type="button"
            className="notion-btn secondary"
            onClick={handleMarkKnownShortcut}
            style={{ fontSize: "0.82rem", color: "var(--success-color)", borderColor: "rgba(16, 185, 129, 0.35)" }}
            title="Already know this definition cold? Retire it from this session and mark mastered"
          >
            <Check size={14} /> I Know This
          </button>
        </div>
        <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)", fontWeight: 600 }}>
          Mastered {queueState.masteredIds.length} of {cards.length}
        </span>
      </div>
    </div>
  );
}
