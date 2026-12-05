import { useState, useEffect, useRef, useMemo } from "react";
import {
  tokenizeText,
  chunkPassage,
  formatPlaceholder,
  isTokenHiddenAtLevel,
  checkTokenMatch,
  normalizeTextForMatch,
  VanishingLevel,
  WordMatchOptions,
} from "../../utils/memorizeDiff";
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
  onComplete: (result: TextMemorizeResult) => void;
  onExit: () => void;
}

export default function TextMemorizer({
  title = "Text Passage",
  fullText,
  cards,
  settings,
  onComplete,
  onExit,
}: TextMemorizerProps) {
  const isDeckMode = Boolean(cards && cards.length > 0);
  const initialQueue: KeywordCard[] = useMemo(() => {
    if (cards && cards.length > 0) return cards;
    return [{ id: "quick-passage", front: title, back: fullText }];
  }, [cards, title, fullText]);

  const [cardQueue, setCardQueue] = useState<KeywordCard[]>(initialQueue);
  const [cardIndex, setCardIndex] = useState(0);
  const [hasMistakeOnCurrentCard, setHasMistakeOnCurrentCard] = useState(false);
  const [cleanRecallCount, setCleanRecallCount] = useState<Record<string, number>>({});
  const [masteredCardIds, setMasteredCardIds] = useState<string[]>([]);
  const [weakCardIds, setWeakCardIds] = useState<string[]>([]);

  useEffect(() => {
    setCardQueue(initialQueue);
    setCardIndex(0);
    setHasMistakeOnCurrentCard(false);
    setCleanRecallCount({});
    setMasteredCardIds([]);
    setWeakCardIds([]);
  }, [initialQueue]);

  const activeCard = cardQueue[cardIndex] || cardQueue[0];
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

  const initialLevel = ((settings?.textInitialLevel as VanishingLevel) || 1) as VanishingLevel;
  const [level, setLevel] = useState<VanishingLevel>(initialLevel);
  const [ghostRun, setGhostRun] = useState<number>(1);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());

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

  // Ref mirroring mutable session stats so countdown/timeout closures never read stale zeros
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
      masteredCardIds,
      weakCardIds,
    };
  }, [
    maxStreak,
    hintsUsed,
    totalAttempts,
    correctAttempts,
    completedUniqueWordKeys,
    masteredCardIds,
    weakCardIds,
  ]);

  // Sync mute state with settings
  useEffect(() => {
    if (settings?.soundEffects !== undefined) {
      const muted = !settings.soundEffects;
      sounds.setMuted(muted);
      setSoundMuted(muted);
    }
  }, [settings?.soundEffects]);

  // Cancel TTS on unmount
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

  const finishSession = (overrides?: Partial<typeof statsRef.current>) => {
    if (hasCompletedRef.current) return;
    hasCompletedRef.current = true;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    sounds.playLevelComplete();

    const s = { ...statsRef.current, ...(overrides || {}) };
    const elapsed = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));
    const denominator = Math.max(1, s.totalAttempts + s.hintsUsed);
    const attemptAcc =
      s.totalAttempts > 0 || s.hintsUsed > 0
        ? Math.round((s.correctAttempts / denominator) * 100)
        : 0;

    onComplete({
      accuracyPct: Math.min(100, Math.max(0, attemptAcc)),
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

  // Separate effect triggers completion when countdownLeft reaches 0 (avoids stale closure)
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

  // Auto-pronounce active card/chunk when displayed
  useEffect(() => {
    if (settings?.autoPronounce && activeChunkText && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(activeChunkText);
      utterance.rate = settings.speechRate || 1.0;
      window.speechSynthesis.speak(utterance);
    }
  }, [activeChunkText, cardIndex, settings?.autoPronounce, settings?.speechRate]);

  // Focus input automatically on mount and chunk/level/card change
  useEffect(() => {
    inputRef.current?.focus();
    setRevealedIds(new Set());
    setCurrentWordIdx(0);
    setTypedInput("");
    setErrorNotice(null);
  }, [cardIndex, currentChunkIdx, level]);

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

  const markMistakeOnCard = () => {
    setHasMistakeOnCurrentCard(true);
    if (isDeckMode && activeCard && !weakCardIds.includes(activeCard.id)) {
      const updatedWeak = [...weakCardIds, activeCard.id];
      setWeakCardIds(updatedWeak);
      statsRef.current.weakCardIds = updatedWeak;
    }
  };

  const handleHint = () => {
    if (settings?.allowHints === false) return;
    if (currentWordIdx >= wordTokens.length) return;
    const targetToken = wordTokens[currentWordIdx];
    const nextHints = hintsUsed + 1;
    setHintsUsed(nextHints);
    statsRef.current.hintsUsed = nextHints;
    setRevealedIds((prev) => new Set(prev).add(targetToken.id));
    setErrorNotice(null);
    markMistakeOnCard();
    sounds.playTileSnap();
    inputRef.current?.focus();
  };

  const completeActiveCard = (updatedStats: Partial<typeof statsRef.current>) => {
    let nextQueue = [...cardQueue];
    let nextMasteredIds = [...statsRef.current.masteredCardIds];
    let nextWeakIds = [...statsRef.current.weakCardIds];

    if (isDeckMode && activeCard) {
      const isClean = !hasMistakeOnCurrentCard;
      const prevClean = cleanRecallCount[activeCard.id] || 0;
      const nextClean = isClean ? prevClean + 1 : 0;
      const targetClean = settings?.masteryTarget || 1;

      if (settings?.adaptiveMastery && (!isClean || nextClean < targetClean)) {
        setCleanRecallCount((prev) => ({ ...prev, [activeCard.id]: nextClean }));
        const remainingSlots = nextQueue.length - (cardIndex + 1);
        const offset = Math.min(remainingSlots, Math.floor(Math.random() * 2) + 2);
        const insertAt = cardIndex + 1 + offset;
        nextQueue.splice(insertAt, 0, activeCard);
        setCardQueue(nextQueue);
      } else {
        setCleanRecallCount((prev) => ({ ...prev, [activeCard.id]: nextClean }));
        if (!nextMasteredIds.includes(activeCard.id)) {
          nextMasteredIds.push(activeCard.id);
        }
        setMasteredCardIds(nextMasteredIds);
        statsRef.current.masteredCardIds = nextMasteredIds;
      }
    }

    if (cardIndex < nextQueue.length - 1) {
      setTimeout(() => {
        setCardIndex((c) => c + 1);
        setCurrentChunkIdx(0);
        setLevel(initialLevel);
        setGhostRun(1);
        setHasMistakeOnCurrentCard(false);
      }, 450);
    } else {
      finishSession({
        ...updatedStats,
        masteredCardIds: nextMasteredIds,
        weakCardIds: nextWeakIds,
      });
    }
  };

  const handleSkipCard = () => {
    if (!isDeckMode || !activeCard) return;
    sounds.playMatchSuccess();
    const targetClean = settings?.masteryTarget || 1;
    setCleanRecallCount((prev) => ({ ...prev, [activeCard.id]: targetClean }));

    const nextMasteredIds = masteredCardIds.includes(activeCard.id)
      ? masteredCardIds
      : [...masteredCardIds, activeCard.id];
    const filteredWeak = weakCardIds.filter((id) => id !== activeCard.id);
    setMasteredCardIds(nextMasteredIds);
    setWeakCardIds(filteredWeak);
    statsRef.current.masteredCardIds = nextMasteredIds;
    statsRef.current.weakCardIds = filteredWeak;
    setHasMistakeOnCurrentCard(false);

    if (cardIndex < cardQueue.length - 1) {
      setCardIndex((c) => c + 1);
      setCurrentChunkIdx(0);
      setLevel(initialLevel);
      setGhostRun(1);
    } else {
      finishSession({
        masteredCardIds: nextMasteredIds,
        weakCardIds: filteredWeak,
      });
    }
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
      if (level < 5) {
        const nextLvl = (level + 1) as VanishingLevel;
        setTimeout(() => {
          setLevel(nextLvl);
          if (nextLvl === 5) setGhostRun(1);
        }, 400);
      } else if (level === 5 && ghostRun === 1) {
        setTimeout(() => {
          setGhostRun(2);
          setRevealedIds(new Set());
          setCurrentWordIdx(0);
          setTypedInput("");
          setErrorNotice("Final Level: Blind Ghost — Word lengths are now hidden!");
          inputRef.current?.focus();
        }, 400);
      } else if (currentChunkIdx < chunks.length - 1) {
        setTimeout(() => {
          setCurrentChunkIdx((c) => c + 1);
          setLevel(initialLevel);
          setGhostRun(1);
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

  const triggerWordError = (notice?: string) => {
    sounds.playError();
    setInputError(true);
    if (notice) setErrorNotice(notice);
    setStreak(0);
    const nextTotal = totalAttempts + 1;
    setTotalAttempts(nextTotal);
    statsRef.current.totalAttempts = nextTotal;
    markMistakeOnCard();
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

    // First-letter speed drill (Orator mode)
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

    // At the end of a line, require pressing Enter instead of Space
    if (targetWord.isFollowedByNewline) {
      if (val.endsWith(" ")) {
        setErrorNotice("End of line — press Enter ↵");
      }
      return;
    }

    const { isMatch, needsPunctuation } = checkTokenMatch(val, targetWord, matchOptions);
    const suffix = targetWord.suffix.trim();
    const hasTrailingPunct = suffix.length > 0 && /[.,;:!?'"”’)\]]/.test(suffix);

    // 1. Direct trailing punctuation auto-advance (e.g. typing "word," immediately advances)
    if (hasTrailingPunct && /[.,;:!?'"”’)\]]$/.test(val) && isMatch) {
      advanceWord(targetWord);
      return;
    }

    // 2. Spacebar advance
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
      setLevel(initialLevel);
      setGhostRun(1);
    }
  };

  const handlePrevChunk = () => {
    if (currentChunkIdx > 0) {
      setCurrentChunkIdx((c) => c - 1);
      setLevel(initialLevel);
      setGhostRun(1);
    }
  };

  const handleResetLevel = () => {
    setRevealedIds(new Set());
    setCurrentWordIdx(0);
    setTypedInput("");
    setErrorNotice(null);
    inputRef.current?.focus();
  };

  const chunkProgressPct =
    wordTokens.length > 0 ? Math.round((currentWordIdx / wordTokens.length) * 100) : 0;

  const totalUniqueCards = cards?.length || 1;
  const masteredUniqueCount = masteredCardIds.length;
  const isRetryCard = isDeckMode && cardIndex >= totalUniqueCards;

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
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <button className="notion-btn secondary" onClick={onExit} title="Exit to Launcher">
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
                ? `${title} · Card ${Math.min(masteredUniqueCount + 1, totalUniqueCards)} of ${totalUniqueCards}`
                : title}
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

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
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
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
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
            <button
              className="notion-btn secondary"
              onClick={handleSkipCard}
              style={{ fontSize: "0.76rem", padding: "4px 10px" }}
              title="Skip this card"
            >
              Skip Card <ChevronRight size={13} />
            </button>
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

      {/* Stepped Vanishing Level Selector */}
      <div className="vanishing-ladder">
        <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--text-secondary)" }}>
          Vanishing Ladder:
        </span>
        {([1, 2, 3, 4, 5] as VanishingLevel[]).map((lvl) => {
          const labels = [
            "1. Full Read",
            "2. 25% Vanished",
            "3. 50% Vanished",
            "4. First-Letter",
            level === 5
              ? ghostRun === 2
                ? "5. Blind Ghost"
                : "5. Ghost (1/2)"
              : "5. Ghost & Blind",
          ];
          return (
            <button
              key={lvl}
              className={`ladder-step ${level === lvl ? "active" : ""}`}
              onClick={() => {
                if (level === 5 && lvl === 5) {
                  setGhostRun((r) => (r === 1 ? 2 : 1));
                } else {
                  setLevel(lvl);
                  if (lvl === 5) setGhostRun(1);
                }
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
            const isBlindGhost = level === 5 && ghostRun === 2;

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
              ? level === 5
                ? ghostRun === 2
                  ? "Blind Ghost (Lengths Hidden) — type word and press Enter for new line ↵"
                  : "Ghost Run 1/2 — type word and press Enter for new line ↵"
                : `End of line — type word and press Enter for new line ↵`
              : matchOptions.ignorePunctuation === false && wordTokens[currentWordIdx]?.suffix
              ? level === 5
                ? `Ghost Run — include "${wordTokens[currentWordIdx].suffix}" and press Space`
                : `Type word with "${wordTokens[currentWordIdx].suffix}" and press Space`
              : level === 5
              ? ghostRun === 2
                ? "Blind Ghost (Lengths Hidden) — type word and press Space"
                : "Ghost Run 1/2 — type word and press Space"
              : "Type word and press Space to advance"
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
            title="Reveal current word (Tab key)"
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
    </div>
  );
}
