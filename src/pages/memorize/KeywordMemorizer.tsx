import { useState, useEffect, useMemo, useRef } from "react";
import {
  tokenizeText,
  analyzeVerbatimDiff,
  VerbatimDiffAnalysis,
  isTokenHiddenAtLevel,
  formatPlaceholder,
  checkTokenMatch,
  normalizeTextForMatch,
  VanishingLevel,
  WordMatchOptions,
} from "../../utils/memorizeDiff";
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
} from "lucide-react";

export interface KeywordCard {
  id: string;
  front: string;
  back: string;
  tags?: string | null;
  front_image_url?: string | null;
  back_image_url?: string | null;
  image_url?: string | null;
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
  onComplete: (result: KeywordMemorizeResult) => void;
  onExit: () => void;
}

export default function KeywordMemorizer({
  cards,
  settings,
  onComplete,
  onExit,
}: KeywordMemorizerProps) {
  const [cardQueue, setCardQueue] = useState<KeywordCard[]>(cards);
  const [cardIndex, setCardIndex] = useState(0);
  const activeCard = cardQueue[cardIndex] || cardQueue[0] || cards[0];
  const [hasMistakeOnCurrentCard, setHasMistakeOnCurrentCard] = useState(false);
  const [attemptsOnCurrentCard, setAttemptsOnCurrentCard] = useState(0);
  const [cleanRecallCount, setCleanRecallCount] = useState<Record<string, number>>({});

  useEffect(() => {
    setCardQueue(cards);
    setCardIndex(0);
    setHasMistakeOnCurrentCard(false);
    setAttemptsOnCurrentCard(0);
    setCleanRecallCount({});
  }, [cards]);

  // Mode: 'scramble' (Tile Jumble), 'vanishing' (Disappearing Letters), or 'diff-racer' (Verbatim Typing)
  const [subMode, setSubMode] = useState<"scramble" | "vanishing" | "diff-racer">(
    settings?.keywordSubMode || "scramble"
  );

  // Tile Scramble states
  const targetWords = useMemo(() => {
    if (!activeCard) return [];
    return tokenizeText(activeCard.back).filter((t) => t.isWord);
  }, [activeCard]);

  const [availableTiles, setAvailableTiles] = useState<{ id: string; word: string; originalIdx: number }[]>([]);
  const [assembledTiles, setAssembledTiles] = useState<{ id: string; word: string; originalIdx: number }[]>([]);
  const [tileErrorId, setTileErrorId] = useState<string | null>(null);

  // Vanishing Letters Mode states
  const startingVanishingLvl = ((settings?.startingVanishingLevel as VanishingLevel) || 1) as VanishingLevel;
  const [vanishingLevel, setVanishingLevel] = useState<VanishingLevel>(startingVanishingLvl);
  const [ghostRun, setGhostRun] = useState<number>(1);
  const [vanishingRevealedIds, setVanishingRevealedIds] = useState<Set<string>>(new Set());
  const [vanishingWordIdx, setVanishingWordIdx] = useState(0);
  const [vanishingTypedInput, setVanishingTypedInput] = useState("");
  const [vanishingInputError, setVanishingInputError] = useState(false);
  const [vanishingErrorNotice, setVanishingErrorNotice] = useState<string | null>(null);
  const vanishingInputRef = useRef<HTMLInputElement>(null);

  const vanishingTokens = useMemo(() => {
    if (!activeCard) return [];
    return tokenizeText(activeCard.back);
  }, [activeCard]);

  const vanishingWordTokens = useMemo(() => {
    return vanishingTokens.filter((t) => t.isWord);
  }, [vanishingTokens]);

  // Verbatim Diff-Racer states
  const [userTyped, setUserTyped] = useState("");
  const [diffAnalysis, setDiffAnalysis] = useState<VerbatimDiffAnalysis | null>(null);
  const [forgivingAccents, setForgivingAccents] = useState(settings?.forgivingAccents ?? true);
  const [diffPeekActive, setDiffPeekActive] = useState(false);

  // Global Session Stats
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const [masteredCardIds, setMasteredCardIds] = useState<string[]>([]);
  const [weakCardIds, setWeakCardIds] = useState<string[]>([]);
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
      masteredCardIds,
      weakCardIds,
    };
  }, [maxStreak, masteredCardIds, weakCardIds]);

  const matchOptions: WordMatchOptions = useMemo(
    () => ({
      caseSensitive: settings?.caseSensitive ?? false,
      ignorePunctuation: settings?.ignorePunctuation ?? true,
      forgivingAccents: subMode === "diff-racer" ? forgivingAccents : settings?.forgivingAccents ?? true,
    }),
    [settings?.caseSensitive, settings?.ignorePunctuation, settings?.forgivingAccents, subMode, forgivingAccents]
  );

  // Sync mute state with settings
  useEffect(() => {
    if (settings?.soundEffects !== undefined) {
      const muted = !settings.soundEffects;
      sounds.setMuted(muted);
      setSoundMuted(muted);
    }
  }, [settings?.soundEffects]);

  // Cancel speechSynthesis on unmount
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
  }, [activeCard?.id, cardIndex, settings?.autoPronounce, settings?.speechRate]);

  // Initialize or re-scramble tiles when active card or mode changes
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
      setVanishingLevel(startingVanishingLvl);
      setGhostRun(1);
      setVanishingRevealedIds(new Set());
      setVanishingWordIdx(0);
      setVanishingTypedInput("");
      setVanishingErrorNotice(null);
      setTimeout(() => vanishingInputRef.current?.focus(), 100);
    } else {
      setUserTyped("");
      setDiffAnalysis(null);
      setDiffPeekActive(false);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [cardIndex, subMode, activeCard, targetWords, startingVanishingLvl]);

  const toggleSound = () => {
    const next = sounds.toggleMute();
    setSoundMuted(next);
  };

  const finishSession = (overrideMasteredIds?: string[], overrideWeakIds?: string[]) => {
    if (hasCompletedRef.current) return;
    hasCompletedRef.current = true;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    sounds.playLevelComplete();

    const finalMastered = overrideMasteredIds ?? statsRef.current.masteredCardIds;
    const finalWeak = overrideWeakIds ?? statsRef.current.weakCardIds;
    const elapsed = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));
    const weakSet = new Set(finalWeak);
    const cleanMasteredCount = finalMastered.filter((id) => !weakSet.has(id)).length;
    // Partial credit (0.75) for cards mastered after struggle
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

  // Separate completion check when countdown reaches 0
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

  const recordCardMistake = () => {
    setHasMistakeOnCurrentCard(true);
    let nextWeak = weakCardIds;
    if (activeCard && !weakCardIds.includes(activeCard.id)) {
      nextWeak = [...weakCardIds, activeCard.id];
      setWeakCardIds(nextWeak);
      statsRef.current.weakCardIds = nextWeak;
    }

    const nextAttempts = attemptsOnCurrentCard + 1;
    setAttemptsOnCurrentCard(nextAttempts);

    // Check maxAttempts enforcement (if set to 1 or 3)
    const maxAllowed = settings?.maxAttempts;
    if (typeof maxAllowed === "number" && nextAttempts >= maxAllowed) {
      // Exhausted allowed attempts on this card: move to next (and re-queue later if adaptive)
      let nextQueue = [...cardQueue];
      if (settings?.adaptiveMastery && activeCard) {
        setCleanRecallCount((prev) => ({ ...prev, [activeCard.id]: 0 }));
        const remainingSlots = nextQueue.length - (cardIndex + 1);
        const offset = Math.min(remainingSlots, 2);
        nextQueue.splice(cardIndex + 1 + offset, 0, activeCard);
        setCardQueue(nextQueue);
      }
      setTimeout(() => {
        if (cardIndex < nextQueue.length - 1) {
          setCardIndex((c) => c + 1);
          setHasMistakeOnCurrentCard(false);
          setAttemptsOnCurrentCard(0);
        } else {
          finishSession(statsRef.current.masteredCardIds, nextWeak);
        }
      }, 450);
    }
  };

  const handleCardSuccess = (hadMistakeOverride?: boolean) => {
    if (!activeCard) return;
    const hadMistake = hadMistakeOverride ?? hasMistakeOnCurrentCard;
    const isClean = !hadMistake;
    const nextClean = isClean ? (cleanRecallCount[activeCard.id] || 0) + 1 : 0;
    const targetClean = settings?.masteryTarget || 1;

    let nextQueue = [...cardQueue];
    let nextMastered = [...statsRef.current.masteredCardIds];

    if (settings?.adaptiveMastery && (!isClean || nextClean < targetClean)) {
      setCleanRecallCount((prev) => ({ ...prev, [activeCard.id]: nextClean }));
      const remainingSlots = nextQueue.length - (cardIndex + 1);
      const offset = Math.min(remainingSlots, Math.floor(Math.random() * 2) + 2);
      const insertAt = cardIndex + 1 + offset;
      nextQueue.splice(insertAt, 0, activeCard);
      setCardQueue(nextQueue);
    } else {
      setCleanRecallCount((prev) => ({ ...prev, [activeCard.id]: nextClean }));
      if (!nextMastered.includes(activeCard.id)) {
        nextMastered = [...nextMastered, activeCard.id];
        setMasteredCardIds(nextMastered);
        statsRef.current.masteredCardIds = nextMastered;
      }
    }

    if (cardIndex < nextQueue.length - 1) {
      setTimeout(() => {
        setCardIndex((c) => c + 1);
        setHasMistakeOnCurrentCard(false);
        setAttemptsOnCurrentCard(0);
      }, 450);
    } else {
      finishSession(nextMastered, statsRef.current.weakCardIds);
    }
  };

  // --- TILE SCRAMBLE LOGIC WITH DUPLICATE WORD TOLERANCE ---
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
        handleCardSuccess();
      }
    } else {
      sounds.playError();
      setStreak(0);
      setTileErrorId(clickedTile.id);
      setTimeout(() => setTileErrorId(null), 400);
      recordCardMistake();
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
    setHasMistakeOnCurrentCard(true);
    if (activeCard && !weakCardIds.includes(activeCard.id)) {
      const updatedWeak = [...weakCardIds, activeCard.id];
      setWeakCardIds(updatedWeak);
      statsRef.current.weakCardIds = updatedWeak;
    }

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
      handleCardSuccess(true);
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
    setHasMistakeOnCurrentCard(true);
    if (activeCard && !weakCardIds.includes(activeCard.id)) {
      const updatedWeak = [...weakCardIds, activeCard.id];
      setWeakCardIds(updatedWeak);
      statsRef.current.weakCardIds = updatedWeak;
    }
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

      if (vanishingLevel < 5) {
        const nextLvl = (vanishingLevel + 1) as VanishingLevel;
        setTimeout(() => {
          setVanishingLevel(nextLvl);
          if (nextLvl === 5) setGhostRun(1);
          setVanishingRevealedIds(new Set());
          setVanishingWordIdx(0);
          setVanishingTypedInput("");
          setVanishingErrorNotice(null);
          vanishingInputRef.current?.focus();
        }, 400);
      } else if (vanishingLevel === 5 && ghostRun === 1) {
        setTimeout(() => {
          setGhostRun(2);
          setVanishingRevealedIds(new Set());
          setVanishingWordIdx(0);
          setVanishingTypedInput("");
          setVanishingErrorNotice("Final Level: Blind Ghost — Word lengths are now hidden!");
          vanishingInputRef.current?.focus();
        }, 400);
      } else {
        handleCardSuccess();
      }
    }
  };

  const triggerVanishingError = (notice?: string) => {
    sounds.playError();
    setVanishingInputError(true);
    if (notice) setVanishingErrorNotice(notice);
    setStreak(0);
    recordCardMistake();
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
      setTimeout(() => handleCardSuccess(), 700);
    } else {
      sounds.playError();
      setStreak(0);
      recordCardMistake();
    }
  };

  const handleDiffPeekHint = () => {
    if (settings?.allowHints === false || !activeCard) return;
    setDiffPeekActive(true);
    setHasMistakeOnCurrentCard(true);
    if (!weakCardIds.includes(activeCard.id)) {
      const updatedWeak = [...weakCardIds, activeCard.id];
      setWeakCardIds(updatedWeak);
      statsRef.current.weakCardIds = updatedWeak;
    }
    sounds.playTileSnap();
    setTimeout(() => setDiffPeekActive(false), 2500);
  };

  const handleSkipCard = () => {
    if (!activeCard) return;
    sounds.playMatchSuccess();
    const nextStreak = streak + 1;
    setStreak(nextStreak);
    if (nextStreak > maxStreak) {
      setMaxStreak(nextStreak);
      statsRef.current.maxStreak = nextStreak;
    }

    const nextMastered = masteredCardIds.includes(activeCard.id)
      ? masteredCardIds
      : [...masteredCardIds, activeCard.id];
    const filteredWeak = weakCardIds.filter((id) => id !== activeCard.id);
    setMasteredCardIds(nextMastered);
    setWeakCardIds(filteredWeak);
    statsRef.current.masteredCardIds = nextMastered;
    statsRef.current.weakCardIds = filteredWeak;

    const targetClean = settings?.masteryTarget || 1;
    setCleanRecallCount((prev) => ({ ...prev, [activeCard.id]: targetClean }));
    setHasMistakeOnCurrentCard(false);
    setAttemptsOnCurrentCard(0);

    if (cardIndex < cardQueue.length - 1) {
      setCardIndex((c) => c + 1);
    } else {
      finishSession(nextMastered, filteredWeak);
    }
  };

  const scrambleProgressPct =
    targetWords.length > 0 ? Math.round((assembledTiles.length / targetWords.length) * 100) : 0;

  const isRetryCard = cardIndex >= cards.length;
  const displayedCardNum = Math.min(masteredCardIds.length + 1, cards.length);
  const formatClock = (secs: number) =>
    `${Math.floor(secs / 60)}:${(secs % 60).toString().padStart(2, "0")}`;

  return (
    <div className="memorize-engine">
      {/* Header */}
      <div className="memorize-header">
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <button className="notion-btn secondary" onClick={onExit} title="Exit to Launcher">
            ← Exit
          </button>
          <div>
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", textTransform: "uppercase", fontWeight: 700 }}>
              Keyword & Verbatim Memoriser
            </span>
            <h2 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 700 }}>
              Card {displayedCardNum} of {cards.length}
            </h2>
          </div>
          {isRetryCard && (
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
              Adaptive Retry
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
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
              Vanishing Letters
            </button>
            <button
              className={`segmented-mini-btn ${subMode === "diff-racer" ? "active" : ""}`}
              onClick={() => setSubMode("diff-racer")}
            >
              Verbatim Diff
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
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "0.75rem", textTransform: "uppercase", fontWeight: 700, color: "var(--accent-color)", letterSpacing: "0.5px" }}>
            Target Term / Prompt
          </span>
          <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
            Step {cardIndex + 1} of {cardQueue.length}
          </span>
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
                    title="Place next expected word tile"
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
                  <span>Tap the word tiles below in the exact verbatim sequence...</span>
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
                  ✨ All tiles placed! Verifying answer...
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

      {/* SUB-MODE 2: VANISHING LETTERS */}
      {subMode === "vanishing" && (
        <div className="scramble-arena">
          <div className="vanishing-ladder" style={{ margin: "0 0 10px 0" }}>
            <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--text-secondary)" }}>
              Vanishing Ladder:
            </span>
            {([1, 2, 3, 4, 5] as VanishingLevel[]).map((lvl) => {
              const labels = [
                "1. Full Read",
                "2. 25% Vanished",
                "3. 50% Vanished",
                "4. First-Letter",
                vanishingLevel === 5
                  ? ghostRun === 2
                    ? "5. Blind Ghost"
                    : "5. Ghost (1/2)"
                  : "5. Ghost & Blind",
              ];
              return (
                <button
                  key={lvl}
                  className={`ladder-step ${vanishingLevel === lvl ? "active" : ""}`}
                  onClick={() => {
                    if (vanishingLevel === 5 && lvl === 5) {
                      setGhostRun((r) => (r === 1 ? 2 : 1));
                    } else {
                      setVanishingLevel(lvl);
                      if (lvl === 5) setGhostRun(1);
                    }
                    setVanishingRevealedIds(new Set());
                    setVanishingWordIdx(0);
                    setVanishingTypedInput("");
                    setVanishingErrorNotice(null);
                    vanishingInputRef.current?.focus();
                  }}
                  title={
                    lvl === 5
                      ? "Step 5 includes Ghost (with letter counts) followed by Blind Ghost (lengths hidden)"
                      : undefined
                  }
                >
                  {labels[lvl - 1]}
                </button>
              );
            })}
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
                const isBlindGhost = vanishingLevel === 5 && ghostRun === 2;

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
                  ? vanishingLevel === 5
                    ? ghostRun === 2
                      ? "Blind Ghost (Lengths Hidden) — type word and press Enter for new line ↵"
                      : "Ghost Run 1/2 — type word and press Enter for new line ↵"
                    : "End of line — type word and press Enter for new line ↵"
                  : matchOptions.ignorePunctuation === false && vanishingWordTokens[vanishingWordIdx]?.suffix
                  ? `Type word with "${vanishingWordTokens[vanishingWordIdx].suffix}" and press Space`
                  : vanishingLevel === 5
                  ? ghostRun === 2
                    ? "Blind Ghost (Lengths Hidden) — type word and press Space"
                    : "Ghost Run 1/2 — type word and press Space"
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
                title="Reveal current word (Tab key)"
                style={{ display: "flex", alignItems: "center", gap: "6px" }}
              >
                <HelpCircle size={15} /> Hint
              </button>
            )}

            <button
              className="notion-btn secondary"
              onClick={handleVanishingResetLevel}
              title="Restart this card"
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
                Press <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to check
              </span>
              <span className="diff-word-counter">
                {userTyped.trim() ? userTyped.trim().split(/\s+/).length : 0} words typed
              </span>
            </div>
          </div>

          <div style={{ display: "flex", gap: "10px", marginTop: "14px" }}>
            <button className="notion-btn" onClick={handleCheckVerbatim} disabled={!userTyped.trim()}>
              <CheckCircle2 size={16} /> Check Verbatim Match
            </button>
            {settings?.allowHints !== false && (
              <button className="notion-btn secondary" onClick={handleDiffPeekHint}>
                <HelpCircle size={15} /> Peek Hint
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
                        ? `Missing expected word: ${dt.expected}`
                        : dt.type === "typo"
                        ? `Typo! Expected: ${dt.expected}`
                        : dt.type === "extra"
                        ? "Extraneous word"
                        : "Exact match"
                    }
                  >
                    {dt.text}
                  </span>
                ))}
              </div>

              {diffAnalysis.accuracyPct < 95 && (
                <div className="gold-standard-card">
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "4px" }}>
                    <Sparkles size={14} color="var(--accent-color)" />
                    <strong style={{ fontSize: "0.85rem", color: "var(--accent-color)" }}>
                      Target Definition (Gold Standard):
                    </strong>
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

      {/* Footer Navigation */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "18px", paddingTop: "14px", borderTop: "1px solid var(--border-color)" }}>
        <button className="notion-btn secondary" onClick={handleSkipCard} style={{ fontSize: "0.82rem" }}>
          Skip Card <ChevronRight size={14} />
        </button>
        <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)", fontWeight: 600 }}>
          Mastered {masteredCardIds.length} of {cards.length}
        </span>
      </div>
    </div>
  );
}
