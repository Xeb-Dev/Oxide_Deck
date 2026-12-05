import { useState, useEffect, useRef, useMemo } from "react";
import {
  normalizeTextForMatch,
  levenshteinDistance,
  WordMatchOptions,
} from "../../utils/memorizeDiff";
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
} from "lucide-react";

export interface TranslationPair {
  id: string;
  source: string;
  target: string;
  notes?: string | null;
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

  // For long solutions (> 28 non-space chars), split into 2-char chunks per word so tiles stay tidy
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

  // Fisher-Yates shuffle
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
  onComplete,
  onExit,
}: TranslationMemorizerProps) {
  const [subMode, setSubMode] = useState<"match-grid" | "spelling-builder" | "bidirectional">(
    settings?.translationSubMode || "match-grid"
  );
  const [directionMode, setDirectionMode] = useState<"source_to_target" | "target_to_source" | "mixed">(
    settings?.translationDirection || "source_to_target"
  );

  // Queue for step-by-step sub-modes (spelling-builder & bidirectional)
  const [pairQueue, setPairQueue] = useState<TranslationPair[]>(pairs);
  const [activePairIdx, setActivePairIdx] = useState(0);
  const [hasMistakeOnCurrentPair, setHasMistakeOnCurrentPair] = useState(false);
  const [attemptsOnCurrentPair, setAttemptsOnCurrentPair] = useState(0);
  const [cleanRecallCount, setCleanRecallCount] = useState<Record<string, number>>({});

  useEffect(() => {
    setPairQueue(pairs);
    setActivePairIdx(0);
    setHasMistakeOnCurrentPair(false);
    setAttemptsOnCurrentPair(0);
    setCleanRecallCount({});
  }, [pairs]);

  const currentPair = pairQueue[activePairIdx] || pairQueue[0] || pairs[0];

  const isReversedForCurrentPair = useMemo(() => {
    if (directionMode === "target_to_source") return true;
    if (directionMode === "mixed") {
      return activePairIdx % 2 === 1;
    }
    return false;
  }, [directionMode, activePairIdx]);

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
  const [matchedPairIds, setMatchedPairIds] = useState<Set<string>>(new Set());
  const [weakPairIds, setWeakPairIds] = useState<string[]>([]);
  const [soundMuted, setSoundMuted] = useState(
    settings?.soundEffects === false ? true : sounds.isMuted()
  );

  // Timers
  const totalCountdownSeconds = settings?.countdownSeconds || 60;
  const [countdownLeft, setCountdownLeft] = useState<number>(totalCountdownSeconds);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);

  const startTimeRef = useRef<number>(Date.now());
  const hasCompletedRef = useRef<boolean>(false);

  const statsRef = useRef({
    maxStreak: 0,
    matchedPairIds: new Set<string>(),
    weakPairIds: [] as string[],
  });

  useEffect(() => {
    statsRef.current = {
      maxStreak,
      matchedPairIds,
      weakPairIds,
    };
  }, [maxStreak, matchedPairIds, weakPairIds]);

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

  // Auto-pronounce prompt question
  useEffect(() => {
    if (settings?.autoPronounce && subMode !== "match-grid" && promptQuestion && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(promptQuestion);
      utterance.rate = settings.speechRate || 1.0;
      window.speechSynthesis.speak(utterance);
    }
  }, [currentPair?.id, activePairIdx, subMode, promptQuestion, settings?.autoPronounce, settings?.speechRate]);

  // Initialize Match Grid batch when batch/mode/pairs change
  useEffect(() => {
    if (subMode === "match-grid" && pairs.length > 0) {
      const batchSlice = pairs.slice(
        matchBatchIdx * MATCH_BATCH_SIZE,
        (matchBatchIdx + 1) * MATCH_BATCH_SIZE
      );
      const tiles: MatchTile[] = [];
      const alreadyMatched = statsRef.current.matchedPairIds;

      batchSlice.forEach((p) => {
        const matched = alreadyMatched.has(p.id);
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
  }, [subMode, pairs, matchBatchIdx]);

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
      setFeedbackNotice(null);
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [subMode, currentPair?.id, activePairIdx, targetSolution]);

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

  const handleSessionComplete = (
    overrideMatchedSet?: Set<string>,
    overrideWeakIds?: string[]
  ) => {
    if (hasCompletedRef.current) return;
    hasCompletedRef.current = true;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    sounds.playLevelComplete();

    const finalMatchedSet = overrideMatchedSet ?? statsRef.current.matchedPairIds;
    const finalWeak = overrideWeakIds ?? statsRef.current.weakPairIds;
    const weakSet = new Set(finalWeak);

    const masteredIds = Array.from(finalMatchedSet);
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

  // Trigger completion safely outside setState updater when countdown expires
  useEffect(() => {
    if (settings?.timerMode === "countdown" && countdownLeft === 0 && !hasCompletedRef.current) {
      handleSessionComplete();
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
      const nextMatched = new Set(statsRef.current.matchedPairIds);
      nextMatched.add(tile.pairId);
      setMatchedPairIds(nextMatched);
      statsRef.current.matchedPairIds = nextMatched;
      setHintHighlightPairId(null);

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
            () => handleSessionComplete(nextMatched, statsRef.current.weakPairIds),
            550
          );
        }
      }
    } else {
      sounds.playError();
      setStreak(0);
      setWrongPairTileIds([selectedTileId, tile.id]);

      const nextWeak = [...statsRef.current.weakPairIds];
      if (!nextWeak.includes(firstTile.pairId)) nextWeak.push(firstTile.pairId);
      if (!nextWeak.includes(tile.pairId)) nextWeak.push(tile.pairId);
      setWeakPairIds(nextWeak);
      statsRef.current.weakPairIds = nextWeak;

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
    if (!weakPairIds.includes(unmatchedTile.pairId)) {
      const nextWeak = [...weakPairIds, unmatchedTile.pairId];
      setWeakPairIds(nextWeak);
      statsRef.current.weakPairIds = nextWeak;
    }
    sounds.playTileSnap();
    setTimeout(() => setHintHighlightPairId(null), 1800);
  };

  // --- SHARED PAIR ADVANCE / ADAPTIVE RE-QUEUE (SPELLING BUILDER & BIDIRECTIONAL) ---
  const completeCurrentPairStep = (hadMistakeOverride?: boolean) => {
    if (!currentPair) return;
    const hadMistake = hadMistakeOverride ?? hasMistakeOnCurrentPair;
    const isClean = !hadMistake;
    const nextClean = isClean ? (cleanRecallCount[currentPair.id] || 0) + 1 : 0;
    const targetClean = settings?.masteryTarget || 1;

    let nextQueue = [...pairQueue];
    const nextMatchedSet = new Set(statsRef.current.matchedPairIds);

    if (settings?.adaptiveMastery && (!isClean || nextClean < targetClean)) {
      setCleanRecallCount((prev) => ({ ...prev, [currentPair.id]: nextClean }));
      const remainingSlots = nextQueue.length - (activePairIdx + 1);
      const offset = Math.min(remainingSlots, Math.floor(Math.random() * 2) + 2);
      nextQueue.splice(activePairIdx + 1 + offset, 0, currentPair);
      setPairQueue(nextQueue);
    } else {
      setCleanRecallCount((prev) => ({ ...prev, [currentPair.id]: nextClean }));
      nextMatchedSet.add(currentPair.id);
      setMatchedPairIds(nextMatchedSet);
      statsRef.current.matchedPairIds = nextMatchedSet;
    }

    if (activePairIdx < nextQueue.length - 1) {
      setTimeout(() => {
        setActivePairIdx((p) => p + 1);
        setHasMistakeOnCurrentPair(false);
        setAttemptsOnCurrentPair(0);
        setUserTyped("");
        setFeedbackNotice(null);
      }, 650);
    } else {
      setTimeout(
        () => handleSessionComplete(nextMatchedSet, statsRef.current.weakPairIds),
        550
      );
    }
  };

  const recordPairMistake = () => {
    setHasMistakeOnCurrentPair(true);
    let nextWeak = statsRef.current.weakPairIds;
    if (currentPair && !nextWeak.includes(currentPair.id)) {
      nextWeak = [...nextWeak, currentPair.id];
      setWeakPairIds(nextWeak);
      statsRef.current.weakPairIds = nextWeak;
    }

    const nextAttempts = attemptsOnCurrentPair + 1;
    setAttemptsOnCurrentPair(nextAttempts);

    const maxAllowed = settings?.maxAttempts;
    if (typeof maxAllowed === "number" && nextAttempts >= maxAllowed) {
      let nextQueue = [...pairQueue];
      if (settings?.adaptiveMastery && currentPair) {
        setCleanRecallCount((prev) => ({ ...prev, [currentPair.id]: 0 }));
        const remainingSlots = nextQueue.length - (activePairIdx + 1);
        const offset = Math.min(remainingSlots, 2);
        nextQueue.splice(activePairIdx + 1 + offset, 0, currentPair);
        setPairQueue(nextQueue);
      }
      setTimeout(() => {
        if (activePairIdx < nextQueue.length - 1) {
          setActivePairIdx((p) => p + 1);
          setHasMistakeOnCurrentPair(false);
          setAttemptsOnCurrentPair(0);
          setUserTyped("");
          setFeedbackNotice(null);
        } else {
          handleSessionComplete(statsRef.current.matchedPairIds, nextWeak);
        }
      }, 800);
    }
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

    // Fallback direct compare for standalone punctuation tiles when ignorePunctuation is true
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
        setFeedbackNotice({ text: `Mastered: "${targetSolution}"`, type: "success" });
        completeCurrentPairStep();
      }
    } else {
      sounds.playError();
      setStreak(0);
      setSpellingErrorTileId(tile.id);
      setTimeout(() => setSpellingErrorTileId(null), 400);
      recordPairMistake();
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
    setHasMistakeOnCurrentPair(true);
    if (currentPair && !weakPairIds.includes(currentPair.id)) {
      const nextWeak = [...weakPairIds, currentPair.id];
      setWeakPairIds(nextWeak);
      statsRef.current.weakPairIds = nextWeak;
    }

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
      setFeedbackNotice({ text: `Completed: "${targetSolution}"`, type: "warning" });
      completeCurrentPairStep(true);
    }
  };

  // Allow keyboard typing directly into Spelling Builder when active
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
    setHasMistakeOnCurrentPair(true);
    if (currentPair && !weakPairIds.includes(currentPair.id)) {
      const nextWeak = [...weakPairIds, currentPair.id];
      setWeakPairIds(nextWeak);
      statsRef.current.weakPairIds = nextWeak;
    }
    sounds.playTileSnap();
    inputRef.current?.focus();
  };

  const handleCheckTranslation = () => {
    if (!userTyped.trim() || !currentPair) return;
    const cleanUser = normalizeTextForMatch(userTyped, matchOptions);
    const cleanTarget = normalizeTextForMatch(targetSolution, matchOptions);

    if (cleanUser === cleanTarget) {
      sounds.playMatchSuccess();
      const nextStreak = streak + 1;
      setStreak(nextStreak);
      if (nextStreak > maxStreak) {
        setMaxStreak(nextStreak);
        statsRef.current.maxStreak = nextStreak;
      }
      if (nextStreak % 5 === 0) sounds.playStreak();

      if (forgivingAccents && userTyped.trim() !== targetSolution.trim()) {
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
      recordPairMistake();

      const dist = levenshteinDistance(cleanUser, cleanTarget, settings?.caseSensitive ?? false);
      if (dist <= 2) {
        setFeedbackNotice({
          text: `Close! Check spelling. Target: "${targetSolution}"`,
          type: "warning",
        });
      } else {
        setFeedbackNotice({
          text: `Incorrect. Expected: "${targetSolution}"`,
          type: "error",
        });
      }
    }
  };

  const handleNextPair = () => {
    if (!currentPair) return;
    sounds.playMatchSuccess();

    const nextMatched = new Set(statsRef.current.matchedPairIds);
    nextMatched.add(currentPair.id);
    setMatchedPairIds(nextMatched);
    statsRef.current.matchedPairIds = nextMatched;

    const nextStreak = streak + 1;
    setStreak(nextStreak);
    if (nextStreak > maxStreak) {
      setMaxStreak(nextStreak);
      statsRef.current.maxStreak = nextStreak;
    }

    const filteredWeak = statsRef.current.weakPairIds.filter((id) => id !== currentPair.id);
    setWeakPairIds(filteredWeak);
    statsRef.current.weakPairIds = filteredWeak;

    const targetClean = settings?.masteryTarget || 1;
    setCleanRecallCount((prev) => ({ ...prev, [currentPair.id]: targetClean }));
    setHasMistakeOnCurrentPair(false);
    setAttemptsOnCurrentPair(0);

    if (activePairIdx < pairQueue.length - 1) {
      setActivePairIdx((p) => p + 1);
      setUserTyped("");
      setFeedbackNotice(null);
    } else {
      handleSessionComplete(nextMatched, filteredWeak);
    }
  };

  const isRetryPair = subMode !== "match-grid" && activePairIdx >= pairs.length;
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
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <button className="notion-btn secondary" onClick={onExit} title="Exit to Launcher">
            ← Exit
          </button>
          <div>
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", textTransform: "uppercase", fontWeight: 700 }}>
              Translation Rush & Accent Builder
            </span>
            <h2 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 700 }}>
              {subMode === "match-grid"
                ? `Match Grid Rush (Round ${matchBatchIdx + 1}/${totalBatches})`
                : `Pair ${Math.min(matchedPairIds.size + 1, pairs.length)} of ${pairs.length}`}
            </h2>
          </div>
          {isRetryPair && (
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
                {matchedPairIds.size} / {pairs.length} Pairs Cleared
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
              Click letter tiles or type directly on your keyboard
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
                    title="Fill next character (Tab)"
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

          <div style={{ display: "flex", gap: "10px", marginTop: "14px" }}>
            <button className="notion-btn secondary" onClick={handleNextPair}>
              Skip Pair <ChevronRight size={14} />
            </button>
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

          <div style={{ display: "flex", gap: "10px", marginTop: "16px", flexWrap: "wrap" }}>
            <button className="notion-btn" onClick={handleCheckTranslation}>
              <CheckCircle2 size={16} /> Check Answer
            </button>
            {settings?.allowHints !== false && (
              <button className="notion-btn secondary" onClick={handleBidirectionalHint}>
                <HelpCircle size={15} /> Reveal Letter
              </button>
            )}
            <button className="notion-btn secondary" onClick={handleNextPair}>
              Skip Pair <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
