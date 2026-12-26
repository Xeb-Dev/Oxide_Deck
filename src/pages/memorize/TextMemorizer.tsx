import { useState, useEffect, useRef, useMemo } from "react";
import {
  tokenizeText,
  chunkPassage,
  formatPlaceholder,
  isTokenHiddenAtLevel,
  checkTokenMatch,
  normalizeTextForMatch,
  evaluateExtremeRecallSimilarity,
  ExtremeSimilarityAnalysis,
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
import { KeywordCard } from "./KeywordMemorizer";
import MathText from "../../components/MathText";
import FlashcardImage from "../../components/FlashcardImage";
import {
  Volume2,
  HelpCircle,
  RotateCcw,
  ChevronRight,
  ChevronLeft,
  Zap,
  VolumeX,
  CornerDownLeft,
  Clock,
  Check,
  CheckCircle2,
  Eye,
  Flame,
  Sparkles,
} from "lucide-react";

export interface TextMemorizeResult {
  accuracyPct: number;
  maxStreak: number;
  timeSpentSeconds: number;
  totalWords: number;
  wordsMastered: number;
  cardsMastered?: number;
  totalCards?: number;
  masteredCardIds?: string[];
  weakCardIds?: string[];
}

interface TextMemorizerProps {
  title?: string;
  fullText: string;
  cards?: KeywordCard[];
  settings?: MemorizeSessionSettings;
  onCardOutcome?: (cardId: string, attempt: MemorizeAttemptInput) => void;
  onComplete: (result: TextMemorizeResult) => void;
  onExit: () => void;
}

export default function TextMemorizer({
  title = "Text Passage",
  fullText,
  cards,
  settings,
  onCardOutcome,
  onComplete,
  onExit,
}: TextMemorizerProps) {
  const isDeckMode = Boolean(cards && cards.length > 0);
  const initialQueue: KeywordCard[] = useMemo(() => {
    if (cards && cards.length > 0) return cards;
    return [{ id: "quick-passage", front: title, back: fullText }];
  }, [cards, title, fullText]);

  const sessionSignature = useMemo(
    () => initialQueue.map((c) => c.id).join("|"),
    [initialQueue]
  );

  const [cardSnapshots, setCardSnapshots] = useState<Record<string, KeywordCard>>(() =>
    Object.fromEntries(initialQueue.map((c) => [c.id, c]))
  );
  const [queueState, setQueueState] = useState<MemorizeQueueState>(() =>
    createMemorizeQueue(initialQueue.map((c) => c.id))
  );
  const [hintsUsedOnCurrentCard, setHintsUsedOnCurrentCard] = useState(0);
  const [wrongAttemptsOnCurrentCard, setWrongAttemptsOnCurrentCard] = useState(0);

  const baseInitialLevel = ((settings?.textInitialLevel as VanishingLevel) || 1) as VanishingLevel;

  useEffect(() => {
    setCardSnapshots(Object.fromEntries(initialQueue.map((c) => [c.id, c])));
    setQueueState(createMemorizeQueue(initialQueue.map((c) => c.id)));
    setHintsUsedOnCurrentCard(0);
    setWrongAttemptsOnCurrentCard(0);
    hasCompletedRef.current = false;
  }, [sessionSignature]);

  const activeCardId = getCurrentQueueCardId(queueState);
  const activeCard =
    (activeCardId ? cardSnapshots[activeCardId] : undefined) || initialQueue[0];
  const activeCardText = activeCard?.back || fullText;

  const chunks = useMemo(() => {
    if (settings?.chunkSize === "paragraph") {
      const paras = activeCardText.split(/\n\s*\n/).filter((p) => p.trim());
      return paras.length > 0 ? paras : [activeCardText];
    }
    if (settings?.chunkSize === "full") {
      return [activeCardText];
    }
    return chunkPassage(activeCardText);
  }, [activeCardText, settings?.chunkSize]);

  const [currentChunkIdx, setCurrentChunkIdx] = useState(0);
  const activeChunkText = chunks[currentChunkIdx] || activeCardText;

  const computeCardStartingLevel = (
    targetCard?: KeywordCard,
    roundNum = 1,
    weakIds: string[] = []
  ): VanishingLevel => {
    if (!isDeckMode || !targetCard) return baseInitialLevel;
    const adaptiveOn = settings?.adaptiveScaffolding ?? true;
    let startLvl = recommendStartingScaffoldLevel(
      targetCard,
      baseInitialLevel,
      adaptiveOn
    ) as VanishingLevel;
    if (roundNum > 1 && weakIds.includes(targetCard.id)) {
      startLvl = Math.min(startLvl, Math.max(baseInitialLevel, 2)) as VanishingLevel;
    }
    return startLvl;
  };

  const [level, setLevel] = useState<VanishingLevel>(() =>
    computeCardStartingLevel(activeCard, 1, [])
  );
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());

  const [extremeModeActive, setExtremeModeActive] = useState<boolean>(
    Boolean(settings?.extremeMode)
  );
  const [extremeTyped, setExtremeTyped] = useState("");
  const [extremeAnalysis, setExtremeAnalysis] = useState<ExtremeSimilarityAnalysis | null>(null);
  const [extremeRevealed, setExtremeRevealed] = useState(false);
  const extremeTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setExtremeModeActive(Boolean(settings?.extremeMode));
  }, [settings?.extremeMode]);

  // When arriving on a new queue slot/card, compute its adaptive starting Vanishing Ladder level!
  useEffect(() => {
    setCurrentChunkIdx(0);
    const startLvl = computeCardStartingLevel(
      activeCard,
      queueState.roundNumber,
      queueState.weakIds
    );
    setLevel(startLvl);
    setRevealedIds(new Set());
    setCurrentWordIdx(0);
    setTypedInput("");
    setErrorNotice(null);
    setExtremeTyped("");
    setExtremeAnalysis(null);
    setExtremeRevealed(false);
    if (extremeModeActive) {
      setTimeout(() => extremeTextareaRef.current?.focus(), 80);
    }
  }, [
    queueState.roundNumber,
    queueState.cursor,
    activeCard?.id,
    baseInitialLevel,
    settings?.adaptiveScaffolding,
  ]);

  const tokens = useMemo(() => tokenizeText(activeChunkText), [activeChunkText]);
  const wordTokens = useMemo(() => tokens.filter((t) => t.isWord), [tokens]);

  const [currentWordIdx, setCurrentWordIdx] = useState(0);
  const [typedInput, setTypedInput] = useState("");
  const [inputError, setInputError] = useState(false);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [totalAttempts, setTotalAttempts] = useState(0);
  const [correctAttempts, setCorrectAttempts] = useState(0);
  const [completedUniqueWordKeys, setCompletedUniqueWordKeys] = useState<Set<string>>(new Set());

  const [isSpeaking, setIsSpeaking] = useState(false);
  const [soundMuted, setSoundMuted] = useState(
    settings?.soundEffects === false ? true : sounds.isMuted()
  );

  // Timers
  const totalCountdownSeconds = settings?.countdownSeconds || 60;
  const [countdownLeft, setCountdownLeft] = useState<number>(totalCountdownSeconds);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const startTimeRef = useRef<number>(Date.now());
  const hasCompletedRef = useRef<boolean>(false);

  const totalWordsAcrossAllCards = useMemo(() => {
    const sourceCards = cards && cards.length > 0 ? cards : initialQueue;
    return Math.max(
      1,
      sourceCards.reduce(
        (acc, card) => acc + tokenizeText(card.back || "").filter((t) => t.isWord).length,
        0
      )
    );
  }, [cards, initialQueue]);

  const statsRef = useRef({
    maxStreak: 0,
    hintsUsed: 0,
    totalAttempts: 0,
    correctAttempts: 0,
    wordsMasteredCount: 0,
    masteredCardIds: [] as string[],
    weakCardIds: [] as string[],
  });

  useEffect(() => {
    statsRef.current = {
      maxStreak,
      hintsUsed,
      totalAttempts,
      correctAttempts,
      wordsMasteredCount: completedUniqueWordKeys.size,
      masteredCardIds: queueState.masteredIds,
      weakCardIds: queueState.weakIds,
    };
  }, [
    maxStreak,
    hintsUsed,
    totalAttempts,
    correctAttempts,
    completedUniqueWordKeys,
    queueState.masteredIds,
    queueState.weakIds,
  ]);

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

  const matchOptions: WordMatchOptions = useMemo(
    () => ({
      caseSensitive: settings?.caseSensitive ?? false,
      ignorePunctuation: settings?.ignorePunctuation ?? true,
      forgivingAccents: settings?.forgivingAccents ?? true,
    }),
    [settings?.caseSensitive, settings?.ignorePunctuation, settings?.forgivingAccents]
  );

  const applyLocalAttemptSnapshot = (cardId: string, attempt: MemorizeAttemptInput) => {
    if (!isDeckMode) return;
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

  const finishSession = (
    finalQueue?: MemorizeQueueState,
    overrides?: Partial<typeof statsRef.current>
  ) => {
    if (hasCompletedRef.current) return;
    hasCompletedRef.current = true;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    sounds.playLevelComplete();

    const q = finalQueue ?? queueState;
    const s = {
      ...statsRef.current,
      masteredCardIds: q.masteredIds,
      weakCardIds: q.weakIds,
      ...(overrides || {}),
    };
    const elapsed = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));

    let sessionAcc = 0;
    if (isDeckMode && cards && cards.length > 0) {
      const weakSet = new Set(s.weakCardIds);
      const cleanMastered = s.masteredCardIds.filter((id) => !weakSet.has(id)).length;
      const hintedMastered = s.masteredCardIds.filter((id) => weakSet.has(id)).length;
      const weighted = cleanMastered + hintedMastered * 0.75;
      sessionAcc =
        s.masteredCardIds.length === 0
          ? 0
          : Math.round((weighted / Math.max(1, cards.length)) * 100);
    } else {
      const denominator = Math.max(1, s.totalAttempts + s.hintsUsed);
      sessionAcc =
        s.totalAttempts > 0 || s.hintsUsed > 0
          ? Math.round((s.correctAttempts / denominator) * 100)
          : 0;
    }

    onComplete({
      accuracyPct: Math.min(100, Math.max(0, sessionAcc)),
      maxStreak: s.maxStreak,
      timeSpentSeconds: elapsed,
      totalWords: totalWordsAcrossAllCards,
      wordsMastered: Math.min(totalWordsAcrossAllCards, s.wordsMasteredCount),
      ...(isDeckMode && cards
        ? {
            cardsMastered: s.masteredCardIds.length,
            totalCards: cards.length,
            masteredCardIds: s.masteredCardIds,
            weakCardIds: s.weakCardIds,
          }
        : {}),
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
      finishSession();
    }
  }, [countdownLeft, settings?.timerMode]);

  useEffect(() => {
    if (settings?.timerMode !== "stopwatch") return;
    const timer = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [settings?.timerMode]);

  useEffect(() => {
    if (settings?.autoPronounce && activeChunkText && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(activeChunkText);
      utterance.rate = settings.speechRate || 1.0;
      window.speechSynthesis.speak(utterance);
    }
  }, [activeChunkText, queueState.cursor, queueState.roundNumber, settings?.autoPronounce, settings?.speechRate]);

  useEffect(() => {
    if (extremeModeActive) {
      extremeTextareaRef.current?.focus();
    } else {
      inputRef.current?.focus();
    }
    setRevealedIds(new Set());
    setCurrentWordIdx(0);
    setTypedInput("");
    setErrorNotice(null);
    setExtremeTyped("");
    setExtremeAnalysis(null);
    setExtremeRevealed(false);
  }, [currentChunkIdx, level, extremeModeActive]);

  const handleSpeak = () => {
    if (!("speechSynthesis" in window)) return;
    if (isSpeaking) {
      window.speechSynthesis.cancel();
      setIsSpeaking(false);
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(activeChunkText);
    utterance.rate = settings?.speechRate || 1.0;
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);
    setIsSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  const toggleSound = () => {
    const next = sounds.toggleMute();
    setSoundMuted(next);
  };

  const commitQueueTransition = (
    nextQueue: MemorizeQueueState,
    delayMs = 420,
    statOverrides?: Partial<typeof statsRef.current>
  ) => {
    if (nextQueue.finished) {
      if (delayMs > 0) {
        setTimeout(() => {
          setQueueState(nextQueue);
          finishSession(nextQueue, statOverrides);
        }, delayMs);
      } else {
        setQueueState(nextQueue);
        finishSession(nextQueue, statOverrides);
      }
      return;
    }

    if (delayMs > 0) {
      setTimeout(() => {
        setQueueState(nextQueue);
        setHintsUsedOnCurrentCard(0);
        setWrongAttemptsOnCurrentCard(0);
      }, delayMs);
    } else {
      setQueueState(nextQueue);
      setHintsUsedOnCurrentCard(0);
      setWrongAttemptsOnCurrentCard(0);
    }
  };

  const handleHint = () => {
    if (settings?.allowHints === false) return;
    if (currentWordIdx >= wordTokens.length) return;
    const targetToken = wordTokens[currentWordIdx];
    const nextHints = hintsUsed + 1;
    setHintsUsed(nextHints);
    statsRef.current.hintsUsed = nextHints;
    setHintsUsedOnCurrentCard((h) => h + 1);
    setStreak(0);
    setRevealedIds((prev) => new Set(prev).add(targetToken.id));
    setErrorNotice(null);
    sounds.playTileSnap();
    inputRef.current?.focus();
  };

  const completeActiveCard = (
    updatedStats: Partial<typeof statsRef.current>,
    overrideHintsUsed?: number
  ) => {
    if (!isDeckMode || !activeCard) {
      const doneQ: MemorizeQueueState = { ...queueState, finished: true };
      finishSession(doneQ, updatedStats);
      return;
    }

    const effectiveHints = overrideHintsUsed ?? hintsUsedOnCurrentCard;

    applyLocalAttemptSnapshot(activeCard.id, {
      hintsUsed: effectiveHints,
      scaffoldLevelCompleted: 6,
    });

    if (effectiveHints === 0) {
      const nextQ = completeCardCleanly(queueState, activeCard.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        masteryTarget: settings?.masteryTarget || 1,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitQueueTransition(nextQ, 420, updatedStats);
    } else {
      const nextQ = recordCardNeedsRetry(queueState, activeCard.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitQueueTransition(nextQ, 420, updatedStats);
    }
  };

  // --- SKIP FOR NOW (Defers to end of current round without fake FSRS / fake mastery!) ---
  const handleSkipForNow = () => {
    if (!isDeckMode || !activeCard) return;
    sounds.playTileSnap();
    const nextQ = skipCardForNow(queueState, activeCard.id);
    commitQueueTransition(nextQ, 0);
  };

  // --- I KNOW THIS (Immediate retirement as known + saves Easy/Mastered to SQLite!) ---
  const handleMarkKnownShortcut = () => {
    if (!isDeckMode || !activeCard) return;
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

  const advanceWord = (targetWord: any) => {
    sounds.playTileSnap();
    setErrorNotice(null);
    setRevealedIds((prev) => new Set(prev).add(targetWord.id));

    const nextCorrect = correctAttempts + 1;
    const nextTotal = totalAttempts + 1;
    setCorrectAttempts(nextCorrect);
    setTotalAttempts(nextTotal);

    const wordKey = `${activeCard?.id || "q"}::${currentChunkIdx}::${targetWord.id}`;
    const nextUniqueWords = new Set(completedUniqueWordKeys);
    nextUniqueWords.add(wordKey);
    setCompletedUniqueWordKeys(nextUniqueWords);

    const nextStreak = streak + 1;
    setStreak(nextStreak);
    const nextMaxStreak = Math.max(maxStreak, nextStreak);
    if (nextMaxStreak > maxStreak) setMaxStreak(nextMaxStreak);
    if (nextStreak > 0 && nextStreak % 5 === 0) {
      sounds.playStreak();
    }

    statsRef.current.correctAttempts = nextCorrect;
    statsRef.current.totalAttempts = nextTotal;
    statsRef.current.maxStreak = nextMaxStreak;
    statsRef.current.wordsMasteredCount = nextUniqueWords.size;

    const nextWordIdx = currentWordIdx + 1;
    setCurrentWordIdx(nextWordIdx);
    setTypedInput("");
    setInputError(false);

    if (nextWordIdx >= wordTokens.length) {
      sounds.playMatchSuccess();
      if (level < 6) {
        const nextLvl = (level + 1) as VanishingLevel;
        setTimeout(() => {
          setLevel(nextLvl);
        }, 400);
      } else if (currentChunkIdx < chunks.length - 1) {
        setTimeout(() => {
          setCurrentChunkIdx((c) => c + 1);
          const startLvl = computeCardStartingLevel(
            activeCard,
            queueState.roundNumber,
            queueState.weakIds
          );
          setLevel(startLvl);
        }, 500);
      } else {
        completeActiveCard({
          correctAttempts: nextCorrect,
          totalAttempts: nextTotal,
          maxStreak: nextMaxStreak,
          wordsMasteredCount: nextUniqueWords.size,
        });
      }
    }
  };

  /**
   * Typos NEVER mark a card weak or force re-queuing unless a strict numeric maxAttempts was exhausted!
   */
  const triggerWordError = (notice?: string) => {
    sounds.playError();
    setInputError(true);
    if (notice) setErrorNotice(notice);
    setStreak(0);
    const nextTotal = totalAttempts + 1;
    setTotalAttempts(nextTotal);
    statsRef.current.totalAttempts = nextTotal;

    const nextWrong = wrongAttemptsOnCurrentCard + 1;
    setWrongAttemptsOnCurrentCard(nextWrong);
    const maxAllowed = settings?.maxAttempts;
    if (isDeckMode && typeof maxAllowed === "number" && nextWrong >= maxAllowed && activeCard) {
      applyLocalAttemptSnapshot(activeCard.id, {
        hintsUsed: hintsUsedOnCurrentCard,
        failedMaxAttempts: true,
      });
      const nextQ = recordCardNeedsRetry(queueState, activeCard.id, {
        adaptiveMastery: settings?.adaptiveMastery ?? true,
        requeueStrategy: settings?.requeueStrategy ?? "round_waves",
      });
      commitQueueTransition(nextQ, 450);
    }

    setTimeout(() => setInputError(false), 350);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setTypedInput(val);
    if (errorNotice) setErrorNotice(null);

    if (!val.trim()) {
      setTypedInput("");
      return;
    }

    if (currentWordIdx >= wordTokens.length) return;
    const targetWord = wordTokens[currentWordIdx];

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
        advanceWord(targetWord);
        setTypedInput("");
        return;
      }
    }

    if (targetWord.isFollowedByNewline) {
      if (val.endsWith(" ")) {
        setErrorNotice("End of line — press Enter ↵");
      }
      return;
    }

    const { isMatch, needsPunctuation } = checkTokenMatch(val, targetWord, matchOptions);
    const suffix = targetWord.suffix.trim();
    const hasTrailingPunct = suffix.length > 0 && /[.,;:!?'"”’)\]]/.test(suffix);

    if (hasTrailingPunct && /[.,;:!?'"”’)\]]$/.test(val) && isMatch) {
      advanceWord(targetWord);
      return;
    }

    if (val.endsWith(" ")) {
      if (isMatch) {
        advanceWord(targetWord);
      } else if (needsPunctuation) {
        triggerWordError(
          needsPunctuation === "."
            ? "Add the full stop (.) at the end!"
            : `Add "${needsPunctuation}" at the end!`
        );
      } else {
        triggerWordError();
      }
    }
  };

  const handleSubmitWord = () => {
    if (currentWordIdx >= wordTokens.length) return;
    const targetWord = wordTokens[currentWordIdx];
    const val = typedInput.trim();

    if (!val) {
      sounds.playError();
      setInputError(true);
      setTimeout(() => setInputError(false), 350);
      return;
    }

    const { isMatch, needsPunctuation } = checkTokenMatch(val, targetWord, matchOptions);
    if (isMatch) {
      advanceWord(targetWord);
    } else if (needsPunctuation) {
      triggerWordError(
        needsPunctuation === "."
          ? "Add the full stop (.) at the end!"
          : `Add "${needsPunctuation}" at the end!`
      );
    } else {
      triggerWordError();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      handleHint();
    } else if (e.key === "Enter") {
      e.preventDefault();
      handleSubmitWord();
    }
  };

  const handleNextChunk = () => {
    if (currentChunkIdx < chunks.length - 1) {
      setCurrentChunkIdx((c) => c + 1);
      setLevel(computeCardStartingLevel(activeCard, queueState.roundNumber, queueState.weakIds));
    }
  };

  const handlePrevChunk = () => {
    if (currentChunkIdx > 0) {
      setCurrentChunkIdx((c) => c - 1);
      setLevel(computeCardStartingLevel(activeCard, queueState.roundNumber, queueState.weakIds));
    }
  };

  const handleResetLevel = () => {
    setRevealedIds(new Set());
    setCurrentWordIdx(0);
    setTypedInput("");
    setErrorNotice(null);
    inputRef.current?.focus();
  };

  // --- EXTREME MODE (NO-HELP PASSAGE/DEFINITION RECALL + SIMILARITY CHECK) ---
  const extremeThreshold = settings?.extremeSimilarityThreshold || 80;

  const advanceAfterExtremeChunkComplete = (overrideHintsUsed?: number) => {
    const nextUniqueWords = new Set(completedUniqueWordKeys);
    for (const wt of wordTokens) {
      nextUniqueWords.add(`${activeCard?.id || "q"}::${currentChunkIdx}::${wt.id}`);
    }
    setCompletedUniqueWordKeys(nextUniqueWords);

    const addedWords = Math.max(1, wordTokens.length);
    const nextCorrect = correctAttempts + addedWords;
    const nextTotal = totalAttempts + addedWords;
    setCorrectAttempts(nextCorrect);
    setTotalAttempts(nextTotal);

    if (currentChunkIdx < chunks.length - 1) {
      setTimeout(() => {
        setCurrentChunkIdx((c) => c + 1);
      }, 650);
    } else {
      completeActiveCard(
        {
          correctAttempts: nextCorrect,
          totalAttempts: nextTotal,
          maxStreak: statsRef.current.maxStreak,
          wordsMasteredCount: nextUniqueWords.size,
        },
        overrideHintsUsed
      );
    }
  };

  const handleCheckExtremePassage = () => {
    if (!extremeTyped.trim()) return;
    const evaluation = evaluateExtremeRecallSimilarity(
      activeChunkText,
      extremeTyped,
      matchOptions,
      extremeThreshold
    );
    setExtremeAnalysis(evaluation);

    if (evaluation.passed) {
      sounds.playMatchSuccess();
      const nextStreak = streak + 1;
      setStreak(nextStreak);
      const nextMax = Math.max(maxStreak, nextStreak);
      if (nextMax > maxStreak) {
        setMaxStreak(nextMax);
        statsRef.current.maxStreak = nextMax;
      }
      setTimeout(() => advanceAfterExtremeChunkComplete(), 900);
    } else {
      triggerWordError();
    }
  };

  const handleExtremeRevealPassage = () => {
    setExtremeRevealed(true);
    const nextHints = hintsUsed + 1;
    setHintsUsed(nextHints);
    statsRef.current.hintsUsed = nextHints;
    setHintsUsedOnCurrentCard((h) => Math.max(1, h + 1));
    setStreak(0);
    sounds.playTileSnap();
  };

  const chunkProgressPct =
    wordTokens.length > 0 ? Math.round((currentWordIdx / wordTokens.length) * 100) : 0;

  const totalUniqueCards = cards?.length || 1;
  const isRetryRound = isDeckMode && queueState.roundNumber > 1;
  const isDeferredPass =
    isDeckMode && activeCard && queueState.deferredInRoundIds.includes(activeCard.id);
  const masteryBadge = getMasteryBadgeMeta(activeCard);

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

      {/* Top Header Bar */}
      <div className="memorize-header">
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <button className="notion-btn secondary" onClick={onExit} title="Exit (progress so far is already saved)">
            ← Exit
          </button>
          <div>
            <span
              style={{
                fontSize: "0.8rem",
                color: "var(--text-muted)",
                textTransform: "uppercase",
                fontWeight: 700,
              }}
            >
              Text Memoriser
            </span>
            <h2 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 700 }}>
              {isDeckMode
                ? isRetryRound
                  ? `${title} · Round ${queueState.roundNumber} (${queueState.cursor + 1} of ${queueState.activeRoundIds.length})`
                  : `${title} · Card ${queueState.cursor + 1} of ${queueState.activeRoundIds.length}`
                : title}
            </h2>
          </div>

          {isDeckMode && (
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
              Deferred Card
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <button
            className="theme-toggle-btn"
            onClick={toggleSound}
            title={soundMuted ? "Unmute Sound" : "Mute Sound"}
          >
            {soundMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>

          {streak > 1 && (
            <div className="combo-badge">
              <Zap size={14} />
              <span>{streak}x Combo</span>
            </div>
          )}

          <button
            className="notion-btn secondary"
            onClick={handleSpeak}
            style={{ fontSize: "0.82rem", padding: "6px 10px" }}
          >
            <Volume2 size={14} /> {isSpeaking ? "Stop" : "Read Aloud"}
          </button>
        </div>
      </div>

      {/* Card Front Prompt Header when studying a Deck */}
      {isDeckMode && activeCard && (
        <div className="memorize-prompt-box">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <span
                style={{
                  fontSize: "0.75rem",
                  textTransform: "uppercase",
                  fontWeight: 700,
                  color: "var(--accent-color)",
                  letterSpacing: "0.5px",
                }}
              >
                Card Prompt
              </span>
              {hintsUsedOnCurrentCard > 0 && (
                <span style={{ fontSize: "0.74rem", fontWeight: 700, color: "var(--warning-color)" }}>
                  {hintsUsedOnCurrentCard} hint{hintsUsedOnCurrentCard > 1 ? "s" : ""} used (queued for retry)
                </span>
              )}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={handleMarkKnownShortcut}
                style={{
                  fontSize: "0.76rem",
                  padding: "4px 10px",
                  color: "var(--success-color)",
                  borderColor: "rgba(16, 185, 129, 0.35)",
                }}
                title="Already know this definition cold? Retire it from this session and mark mastered"
              >
                <Check size={13} /> I Know This
              </button>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={handleSkipForNow}
                style={{ fontSize: "0.76rem", padding: "4px 10px" }}
                title="Defer this card to the very end of the round without altering FSRS or mastery"
              >
                Skip for Now <ChevronRight size={13} />
              </button>
            </div>
          </div>
          <div
            style={{
              fontSize: "1.15rem",
              fontWeight: 700,
              marginTop: "6px",
              color: "var(--text-primary)",
              lineHeight: 1.4,
            }}
          >
            <MathText as="span">{activeCard.front}</MathText>
          </div>
          {(activeCard.front_image_url || activeCard.image_url) && (
            <FlashcardImage
              src={activeCard.front_image_url || activeCard.image_url}
              style={{ maxHeight: "160px", borderRadius: "8px", marginTop: "8px", objectFit: "contain" }}
            />
          )}
        </div>
      )}

      {/* Stepped Vanishing Ladder Selector + Extreme Mode Switch */}
      <div className="vanishing-ladder" style={{ justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--text-secondary)" }}>
            Vanishing Ladder:
          </span>
          {VANISHING_LADDER_LEVELS.map((lvl) => (
            <button
              key={lvl}
              className={`ladder-step ${!extremeModeActive && level === lvl ? "active" : ""}`}
              onClick={() => {
                setExtremeModeActive(false);
                setLevel(lvl);
              }}
              title={VANISHING_LADDER_DESCRIPTIONS[lvl]}
            >
              {VANISHING_LADDER_LABELS[lvl]}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`ladder-step ${extremeModeActive ? "active" : ""}`}
          style={
            extremeModeActive
              ? {
                  borderColor: "var(--danger-color)",
                  color: "var(--danger-color)",
                  backgroundColor: "rgba(225, 29, 72, 0.12)",
                }
              : undefined
          }
          onClick={() => setExtremeModeActive((v) => !v)}
          title="Extreme Mode: Type the full text/definition with zero hints or word-length scaffolding and check similarity"
        >
          🔥 Extreme Mode
        </button>
      </div>

      {extremeModeActive ? (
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
              {chunks.length > 1 && (
                <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--text-muted)" }}>
                  Part {currentChunkIdx + 1} of {chunks.length}
                </span>
              )}
            </div>

            <textarea
              ref={extremeTextareaRef}
              className="diff-textarea"
              rows={5}
              placeholder="Type the complete passage or definition from pure memory (no blanks, word lengths, or hints)..."
              value={extremeTyped}
              onChange={(e) => setExtremeTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  handleCheckExtremePassage();
                }
              }}
            />

            <div className="diff-editor-bottom">
              <span className="diff-keyboard-hint">
                Press <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to evaluate similarity
              </span>
              <span className="diff-word-counter">
                {extremeTyped.trim() ? extremeTyped.trim().split(/\s+/).length : 0} words typed
              </span>
            </div>
          </div>

          <div style={{ display: "flex", gap: "10px", marginTop: "4px", flexWrap: "wrap" }}>
            <button
              className="notion-btn"
              onClick={handleCheckExtremePassage}
              disabled={!extremeTyped.trim()}
            >
              <CheckCircle2 size={16} /> Check Similarity
            </button>
            {extremeAnalysis && !extremeAnalysis.passed && !extremeRevealed && (
              <button
                className="notion-btn secondary"
                onClick={handleExtremeRevealPassage}
                title="Give up on blind recall for now, view target text, and queue for retry"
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

              {!extremeAnalysis.passed && !extremeRevealed && (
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

              {(extremeAnalysis.passed || extremeRevealed) && (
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

              {extremeRevealed && (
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
                        Target Text:
                      </strong>
                    </div>
                    <button
                      type="button"
                      className="notion-btn secondary"
                      style={{ fontSize: "0.76rem", padding: "3px 10px" }}
                      onClick={() =>
                        advanceAfterExtremeChunkComplete(Math.max(1, hintsUsedOnCurrentCard))
                      }
                    >
                      Queue for Retry & Next <ChevronRight size={13} />
                    </button>
                  </div>
                  <div style={{ fontSize: "0.95rem", lineHeight: 1.5, color: "var(--text-primary)", whiteSpace: "pre-wrap" }}>
                    <MathText as="span">{activeChunkText}</MathText>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Main Text Display Arena */}
          <div className="memorize-card-box">
        <div className="memorize-text-arena">
          {tokens.map((token, idx) => {
            if (!token.isWord) {
              return (
                <span key={token.id || idx} style={{ whiteSpace: "pre-wrap" }}>
                  {token.original}
                </span>
              );
            }

            const wordOrder = wordTokens.findIndex((w) => w.id === token.id);
            const isCurrent = wordOrder === currentWordIdx;
            const isRevealed = revealedIds.has(token.id);
            const isHidden = isTokenHiddenAtLevel(token, wordOrder, level, revealedIds);
            const isBlindGhost = level === 6;

            let renderedWord = token.cleanWord;
            if (isHidden) {
              renderedWord = formatPlaceholder(token.cleanWord, level === 4, isBlindGhost);
            }

            const showPrefix = !isHidden || level < 5;
            const showSuffix = !isHidden || level < 5;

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

        {/* Real-time Progress Track */}
        <div style={{ marginTop: "16px", display: "flex", alignItems: "center", gap: "10px" }}>
          <div className="progress-bar-container" style={{ flex: 1 }}>
            <div className="progress-bar-fill" style={{ width: `${chunkProgressPct}%` }} />
          </div>
          <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", minWidth: "40px" }}>
            {chunkProgressPct}%
          </span>
        </div>
      </div>

      {/* Typing Input Flow Box */}
      <div className="memorize-input-bar">
        <input
          ref={inputRef}
          type="text"
          className={`notion-input ${inputError ? "field-error field-shake" : ""}`}
          style={{ fontSize: "1.05rem", padding: "10px 14px", flex: 1 }}
          placeholder={
            !wordTokens[currentWordIdx]
              ? "Passage completed!"
              : settings?.firstLetterSpeed
              ? "First-Letter Speed Mode — type the first letter of the highlighted word"
              : wordTokens[currentWordIdx]?.isFollowedByNewline
              ? level === 6
                ? "Blind Ghost (Lengths Hidden) — type word and press Enter for new line ↵"
                : level === 5
                ? "Ghost — type word and press Enter for new line ↵"
                : `End of line — type word and press Enter for new line ↵`
              : matchOptions.ignorePunctuation === false && wordTokens[currentWordIdx]?.suffix
              ? level >= 5
                ? `${level === 6 ? "Blind Ghost" : "Ghost"} — include "${wordTokens[currentWordIdx].suffix}" and press Space`
                : `Type word with "${wordTokens[currentWordIdx].suffix}" and press Space`
              : level === 6
              ? "Blind Ghost (Lengths Hidden) — type word and press Space"
              : level === 5
              ? "Ghost — type word and press Space"
              : "Type word and press Space to advance (typos don't penalize recall!)"
          }
          value={typedInput}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
        />

        <button
          className="notion-btn"
          onClick={handleSubmitWord}
          title="Submit word (or press Enter)"
          style={{ display: "flex", alignItems: "center", gap: "6px" }}
        >
          <CornerDownLeft size={15} /> Enter
        </button>

        {settings?.allowHints !== false && (
          <button
            className="notion-btn secondary"
            onClick={handleHint}
            title="Reveal current word (Tab key — marks card for retry)"
            style={{ display: "flex", alignItems: "center", gap: "6px" }}
          >
            <HelpCircle size={15} /> Hint
          </button>
        )}

        <button
          className="notion-btn secondary"
          onClick={handleResetLevel}
          title="Restart this level"
          style={{ display: "flex", alignItems: "center", gap: "6px" }}
        >
          <RotateCcw size={15} />
        </button>
      </div>

      {errorNotice && (
        <div
          style={{
            marginTop: "6px",
            fontSize: "0.82rem",
            color: "var(--danger-color)",
            fontWeight: 600,
            display: "flex",
            alignItems: "center",
            gap: "6px",
          }}
        >
          <span>⚠️ {errorNotice}</span>
        </div>
      )}
        </>
      )}

      {/* Chunk Navigation & Controls */}
      {chunks.length > 1 && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "12px" }}>
          <button
            className="notion-btn secondary"
            onClick={handlePrevChunk}
            disabled={currentChunkIdx === 0}
            style={{ fontSize: "0.82rem" }}
          >
            <ChevronLeft size={14} /> Previous Stanza
          </button>
          <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)", fontWeight: 600 }}>
            Stanza {currentChunkIdx + 1} of {chunks.length}
          </span>
          <button
            className="notion-btn secondary"
            onClick={handleNextChunk}
            disabled={currentChunkIdx === chunks.length - 1}
            style={{ fontSize: "0.82rem" }}
          >
            Next Stanza <ChevronRight size={14} />
          </button>
        </div>
      )}

      {isDeckMode && (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "10px",
            marginTop: "16px",
            paddingTop: "12px",
            borderTop: "1px solid var(--border-color)",
          }}
        >
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button type="button" className="notion-btn secondary" onClick={handleSkipForNow} style={{ fontSize: "0.82rem" }}>
              Skip for Now <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="notion-btn secondary"
              onClick={handleMarkKnownShortcut}
              style={{ fontSize: "0.82rem", color: "var(--success-color)", borderColor: "rgba(16, 185, 129, 0.35)" }}
            >
              <Check size={14} /> I Know This
            </button>
          </div>
          <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)", fontWeight: 600 }}>
            Mastered {queueState.masteredIds.length} of {totalUniqueCards}
          </span>
        </div>
      )}
    </div>
  );
}
