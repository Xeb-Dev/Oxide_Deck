import React, { useState, useEffect, useRef } from "react";
import {
  Deck,
  Flashcard,
  getDecks,
  getFlashcards,
  getDueFlashcards,
  getAllFlashcards,
  recordCardMemorizeAttempt,
  addRevisionHistory,
} from "../services/db";
import { scoreToRating } from "../services/fsrs";
import {
  classifyCardKnowledge,
  sortCardsBySmartPriority,
  type MemorizeAttemptInput,
} from "../services/memorizeMastery";
import { triggerBackgroundSyncIfEnabled } from "../services/syncEngine";
import MemorizeLauncher, { MemorizeModeType } from "./memorize/MemorizeLauncher";
import TextMemorizer, { TextMemorizeResult } from "./memorize/TextMemorizer";
import KeywordMemorizer, { KeywordCard, KeywordMemorizeResult } from "./memorize/KeywordMemorizer";
import TranslationMemorizer, { TranslationPair, TranslationMemorizeResult } from "./memorize/TranslationMemorizer";
import MemorizeSummary, { SessionStats } from "./memorize/MemorizeSummary";
import MemorizeConfigModal from "./memorize/MemorizeConfigModal";
import {
  MemorizeSessionSettings,
  loadMemorizeSettings,
  saveMemorizeSettings,
} from "../services/memorizeSettings";

interface MemorizePageProps {
  currentNav: {
    page: string;
    deckId?: string;
    memorizeMode?: MemorizeModeType;
    quickText?: string;
    returnNav?: {
      page: string;
      deckId?: string;
      folderId?: string;
      subjectId?: string;
    };
  };
  setCurrentNav: (nav: any) => void;
}

const ALL_VIRTUAL_DECK: Deck = {
  id: "all",
  folder_id: null,
  name: "All Due & Library Cards",
  icon: "⚡",
  description: "Due cards across all decks (or full library if none currently due)",
  created_at: "",
  updated_at: "",
};

function filterTextableCards(items: Flashcard[]): Flashcard[] {
  return items.filter(
    (c) => Boolean(c.front?.trim()) && Boolean(c.back?.trim()) && c.back.trim() !== "(Image)"
  );
}

interface StagedSession {
  title: string;
  deck?: Deck;
  cards: Flashcard[];
  quickPassage?: { title: string; text: string } | null;
  mode: MemorizeModeType;
  source: "launcher" | "deck_view" | "scratchpad" | "retry_all" | "weak_spots";
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export default function MemorizePage({ currentNav, setCurrentNav }: MemorizePageProps) {
  const [gameState, setGameState] = useState<"launcher" | "playing" | "summary">("launcher");
  const [activeMode, setActiveMode] = useState<MemorizeModeType>(currentNav.memorizeMode || "keywords");

  // Persistent settings state
  const [sessionSettings, setSessionSettings] = useState<MemorizeSessionSettings>(loadMemorizeSettings);

  // Pre-session configuration modal state
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [stagedSession, setStagedSession] = useState<StagedSession | null>(null);

  const [cards, setCards] = useState<Flashcard[]>([]);
  const [activeCardsQueue, setActiveCardsQueue] = useState<Flashcard[]>([]);

  // Quick text scratchpad payload
  const [quickPassage, setQuickPassage] = useState<{ title: string; text: string } | null>(null);

  // Completed session stats
  const [sessionStats, setSessionStats] = useState<SessionStats | null>(null);
  const [sessionTitle, setSessionTitle] = useState("Memorise Session");
  const [originReturnNav, setOriginReturnNav] = useState<
    MemorizePageProps["currentNav"]["returnNav"] | null
  >(currentNav.returnNav || null);

  // Live per-session persistence tracking refs (so every card outcome saves immediately to SQLite!)
  const firstOutcomeRecordedIdsRef = useRef<Set<string>>(new Set());
  const fsrsUpdatedIdsRef = useRef<Set<string>>(new Set());
  const latestCardsMapRef = useRef<Record<string, Flashcard>>({});
  const pendingWritesRef = useRef<Promise<unknown>[]>([]);

  useEffect(() => {
    setOriginReturnNav(currentNav.returnNav || null);
    if (currentNav.deckId) {
      setGameState("launcher");
      setSessionStats(null);
      stageDeckFromNav(currentNav.deckId, currentNav.memorizeMode);
    } else if (currentNav.quickText) {
      setGameState("launcher");
      setSessionStats(null);
      stageQuickTextFromNav(currentNav.quickText, currentNav.memorizeMode);
    } else {
      setShowConfigModal(false);
      setStagedSession(null);
      setSessionStats(null);
      setGameState("launcher");
    }
  }, [currentNav]);

  const stageDeckFromNav = async (deckId: string, preferredMode?: MemorizeModeType) => {
    try {
      let deck: Deck | undefined;
      let loadedCards: Flashcard[] = [];

      if (deckId === "all") {
        deck = ALL_VIRTUAL_DECK;
        const due = await getDueFlashcards();
        loadedCards = due.length > 0 ? due : await getAllFlashcards();
      } else {
        const allDecks = await getDecks();
        deck = allDecks.find((d) => d.id === deckId);
        if (deck) {
          loadedCards = await getFlashcards(deckId);
        }
      }

      const usableCards = filterTextableCards(loadedCards);
      if (deck && usableCards.length > 0) {
        let mode: MemorizeModeType = preferredMode || "keywords";
        if (!preferredMode) {
          const avgBackLength =
            usableCards.reduce((acc, c) => acc + (c.back ? c.back.length : 0), 0) /
            usableCards.length;
          const avgWords =
            usableCards.reduce((acc, c) => acc + (c.back ? c.back.split(/\s+/).length : 0), 0) /
            usableCards.length;
          if (avgWords > 25 || avgBackLength > 140) {
            mode = "texts";
          } else if (
            usableCards.some(
              (c) =>
                c.tags?.toLowerCase().includes("vocab") ||
                c.tags?.toLowerCase().includes("lang")
            )
          ) {
            mode = "translations";
          }
        }

        setStagedSession({
          title: deck.name,
          deck,
          cards: usableCards,
          mode,
          source: "deck_view",
        });
        setShowConfigModal(true);
      }
    } catch (e) {
      console.error("Failed to preload deck for memorize:", e);
    }
  };

  const stageQuickTextFromNav = (text: string, preferredMode?: MemorizeModeType) => {
    setStagedSession({
      title: "Quick Text",
      cards: [],
      quickPassage: { title: "Quick Text", text },
      mode: preferredMode || "texts",
      source: "scratchpad",
    });
    setShowConfigModal(true);
  };

  // Entry: Launch from MemorizeLauncher deck click
  const handleStartDeck = (deck: Deck, deckCards: Flashcard[], mode: MemorizeModeType) => {
    setStagedSession({
      title: deck.name,
      deck,
      cards: deckCards,
      mode,
      source: "launcher",
    });
    setShowConfigModal(true);
  };

  // Entry: Launch from MemorizeLauncher quick scratchpad click
  const handleStartQuickText = (text: string, title: string, mode: MemorizeModeType) => {
    setStagedSession({
      title: title || "Quick Text",
      cards: [],
      quickPassage: { title: title || "Quick Text", text },
      mode,
      source: "scratchpad",
    });
    setShowConfigModal(true);
  };

  // Transform cards according to user settings and launch active game
  const handleConfirmStartSession = (settings: MemorizeSessionSettings, mode: MemorizeModeType) => {
    if (!stagedSession) return;

    setSessionSettings(settings);
    saveMemorizeSettings(settings);
    setActiveMode(mode);
    setSessionTitle(stagedSession.title);

    firstOutcomeRecordedIdsRef.current = new Set();
    fsrsUpdatedIdsRef.current = new Set();
    pendingWritesRef.current = [];

    if (stagedSession.quickPassage) {
      setQuickPassage(stagedSession.quickPassage);
      setCards([]);
      setActiveCardsQueue([]);
      latestCardsMapRef.current = {};
    } else {
      setQuickPassage(null);
      const baseCards = filterTextableCards(stagedSession.cards);
      if (baseCards.length === 0) {
        setShowConfigModal(false);
        setStagedSession(null);
        return;
      }

      const now = new Date();

      // 1. FOCUS SCOPE FILTER (Using live classifyCardKnowledge — no forever-lapse bug!)
      let filteredCards = [...baseCards];
      if (settings.focusScope === "unlearned_and_struggling") {
        const matching = baseCards.filter((c) => classifyCardKnowledge(c, now).tier !== "strong");
        filteredCards = matching.length > 0 ? matching : sortCardsBySmartPriority(baseCards, now);
      } else if (settings.focusScope === "struggling_only") {
        const matching = baseCards.filter((c) => classifyCardKnowledge(c, now).tier === "struggling");
        filteredCards = matching.length > 0 ? matching : sortCardsBySmartPriority(baseCards, now);
      } else if (settings.focusScope === "new_only") {
        const matching = baseCards.filter((c) => classifyCardKnowledge(c, now).tier === "new");
        filteredCards = matching.length > 0 ? matching : sortCardsBySmartPriority(baseCards, now);
      }

      // 2. QUEUE ORDER
      if (settings.cardOrder === "smart_priority") {
        filteredCards = sortCardsBySmartPriority(filteredCards, now);
      } else if (settings.cardOrder === "shuffled") {
        filteredCards = shuffleArray(filteredCards);
      } else if (settings.cardOrder === "hardest_first") {
        filteredCards.sort(
          (a, b) =>
            classifyCardKnowledge(b, now).priorityScore -
            classifyCardKnowledge(a, now).priorityScore
        );
      }

      // 3. CARD LIMIT (Micro-burst sessions)
      if (settings.cardLimit !== "all") {
        const limit =
          typeof settings.cardLimit === "number"
            ? settings.cardLimit
            : settings.customCardLimit || 10;
        filteredCards = filteredCards.slice(0, Math.max(1, limit));
      }

      // 4. PROMPT DIRECTION (Reverse Testing)
      if (settings.promptSide === "back_to_front") {
        filteredCards = filteredCards.map((c) => ({
          ...c,
          front: c.back,
          back: c.front,
          front_image_url: c.back_image_url,
          back_image_url: c.front_image_url,
        }));
      } else if (settings.promptSide === "random") {
        filteredCards = filteredCards.map((c) => {
          if (Math.random() > 0.5) {
            return {
              ...c,
              front: c.back,
              back: c.front,
              front_image_url: c.back_image_url,
              back_image_url: c.front_image_url,
            };
          }
          return c;
        });
      }

      // Keep canonical original-side card snapshot map for Retry All / Weak Spots Drill
      latestCardsMapRef.current = Object.fromEntries(baseCards.map((c) => [c.id, c]));
      setCards(baseCards);
      setActiveCardsQueue(filteredCards);
    }

    setShowConfigModal(false);
    setGameState("playing");
  };

  // Close modal without starting
  const handleCloseConfigModal = () => {
    const shouldReturnExternally =
      stagedSession?.source === "deck_view" ||
      (stagedSession?.source === "scratchpad" && Boolean(currentNav.quickText));
    setShowConfigModal(false);
    setStagedSession(null);
    if (shouldReturnExternally) {
      setCurrentNav(originReturnNav || { page: "dashboard" });
    }
  };

  /**
   * Immediately persists each completed card's Memorise mastery & FSRS rating to SQLite
   * so mid-session exits NEVER lose progress!
   */
  const handleImmediateCardOutcome = (cardId: string, attempt: MemorizeAttemptInput) => {
    if (quickPassage || !cardId || cardId.startsWith("quick-")) return;

    const isFirstOutcomeForCard = !firstOutcomeRecordedIdsRef.current.has(cardId);
    firstOutcomeRecordedIdsRef.current.add(cardId);

    const shouldApplyFsrs =
      isFirstOutcomeForCard && sessionSettings.updateSpacedRepetition !== false;
    if (shouldApplyFsrs) {
      fsrsUpdatedIdsRef.current.add(cardId);
    }

    const writePromise = recordCardMemorizeAttempt(cardId, attempt, {
      applyFsrs: shouldApplyFsrs,
      logHistory: isFirstOutcomeForCard,
    })
      .then((res) => {
        if (res?.updatedCard) {
          latestCardsMapRef.current[cardId] = res.updatedCard;
        }
      })
      .catch((err) => {
        console.warn(`Failed to persist immediate Memorise outcome for card ${cardId}:`, err);
      });

    pendingWritesRef.current.push(writePromise);
  };

  const syncInMemoryCardsFromLatestSnapshots = () => {
    if (Object.keys(latestCardsMapRef.current).length === 0) return;
    setCards((prev) =>
      prev.map((c) => latestCardsMapRef.current[c.id] || c)
    );
  };

  const handleMidSessionExit = async () => {
    if (pendingWritesRef.current.length > 0) {
      await Promise.allSettled(pendingWritesRef.current);
      pendingWritesRef.current = [];
    }
    syncInMemoryCardsFromLatestSnapshots();
    if (firstOutcomeRecordedIdsRef.current.size > 0) {
      window.dispatchEvent(new CustomEvent("oxide-deck-db-refresh"));
      triggerBackgroundSyncIfEnabled("exit-memorize", true);
    }
    setGameState("launcher");
  };

  const finalizeMemorizeSession = async ({
    summaryStats,
  }: {
    summaryStats: SessionStats;
  }) => {
    if (pendingWritesRef.current.length > 0) {
      await Promise.allSettled(pendingWritesRef.current);
      pendingWritesRef.current = [];
    }
    syncInMemoryCardsFromLatestSnapshots();

    const fsrsUpdatedCount = fsrsUpdatedIdsRef.current.size;
    setSessionStats({
      ...summaryStats,
      ...(fsrsUpdatedCount > 0 ? { fsrsUpdatedCount } : {}),
    });
    setGameState("summary");

    try {
      // Deck cards already logged per-card 'memorize' history rows via recordCardMemorizeAttempt;
      // log a single summary row for quickPassage scratchpad sessions so study streaks count!
      if (quickPassage || firstOutcomeRecordedIdsRef.current.size === 0) {
        await addRevisionHistory(
          null,
          "memorize",
          summaryStats.accuracyPct,
          scoreToRating(summaryStats.accuracyPct)
        );
      }
      window.dispatchEvent(new CustomEvent("oxide-deck-db-refresh"));
      triggerBackgroundSyncIfEnabled("exit-memorize", true);
    } catch (e) {
      console.warn("Failed to finalize memorize history:", e);
    }
  };

  const handleTextComplete = async (res: TextMemorizeResult) => {
    const itemsMastered =
      res.cardsMastered !== undefined ? res.cardsMastered : res.wordsMastered;
    const totalItems =
      res.totalCards !== undefined ? res.totalCards : res.totalWords;
    await finalizeMemorizeSession({
      summaryStats: {
        accuracyPct: res.accuracyPct,
        maxStreak: res.maxStreak,
        timeSpentSeconds: res.timeSpentSeconds,
        itemsMastered,
        totalItems,
        weakItemIds: res.weakCardIds,
      },
    });
  };

  const handleKeywordComplete = async (res: KeywordMemorizeResult) => {
    await finalizeMemorizeSession({
      summaryStats: {
        accuracyPct: res.accuracyPct,
        maxStreak: res.maxStreak,
        timeSpentSeconds: res.timeSpentSeconds,
        itemsMastered: res.cardsMastered,
        totalItems: res.totalCards,
        weakItemIds: res.weakCardIds,
      },
    });
  };

  const handleTranslationComplete = async (res: TranslationMemorizeResult) => {
    await finalizeMemorizeSession({
      summaryStats: {
        accuracyPct: res.accuracyPct,
        maxStreak: res.maxStreak,
        timeSpentSeconds: res.timeSpentSeconds,
        itemsMastered: res.pairsMastered,
        totalItems: res.totalPairs,
        weakItemIds: res.weakPairIds,
      },
    });
  };

  // Drill weak spots: filter cards down to only the ones that needed hints/retries
  const handleDrillWeakSpots = () => {
    if (!sessionStats?.weakItemIds || sessionStats.weakItemIds.length === 0) return;
    const weakSet = new Set(sessionStats.weakItemIds);
    const sourceCards = cards.map((c) => latestCardsMapRef.current[c.id] || c);
    const filtered = sourceCards.filter((c) => weakSet.has(c.id));
    if (filtered.length > 0) {
      setStagedSession({
        title: `${sessionTitle} (Weak Spots Drill)`,
        cards: filtered,
        mode: activeMode,
        source: "weak_spots",
      });
      setShowConfigModal(true);
    }
  };

  const handleRetryAll = () => {
    const sourceCards = (cards.length > 0 ? cards : activeCardsQueue).map(
      (c) => latestCardsMapRef.current[c.id] || c
    );
    setStagedSession({
      title: sessionTitle,
      cards: sourceCards,
      quickPassage,
      mode: activeMode,
      source: "retry_all",
    });
    setShowConfigModal(true);
  };

  const handleExit = () => {
    triggerBackgroundSyncIfEnabled("exit-memorize", true);
    setGameState("launcher");
    setCurrentNav(originReturnNav || { page: "dashboard" });
  };

  // Translation pairs adapter (preserving FSRS + memorize_data snapshot fields)
  const translationPairs: TranslationPair[] = React.useMemo(() => {
    if (quickPassage) {
      const lines = quickPassage.text.split("\n");
      return lines
        .map((line, idx) => {
          const parts = line.split(/[-:=]/);
          if (parts.length >= 2) {
            return {
              id: `quick-pair-${idx}`,
              source: parts[0].trim(),
              target: parts[1].trim(),
            };
          }
          return null;
        })
        .filter(Boolean) as TranslationPair[];
    }
    return activeCardsQueue.map((c) => ({
      id: c.id,
      source: c.front,
      target: c.back,
      notes: c.tags,
      state: c.state,
      stability: c.stability,
      difficulty: c.difficulty,
      reps: c.reps,
      lapses: c.lapses,
      last_review: c.last_review,
      next_review: c.next_review,
      memorize_data: c.memorize_data,
    }));
  }, [quickPassage, activeCardsQueue]);

  // Keyword cards adapter (preserving FSRS + memorize_data snapshot fields)
  const keywordCards: KeywordCard[] = React.useMemo(() => {
    if (quickPassage) {
      return [
        {
          id: "quick-1",
          front: quickPassage.title,
          back: quickPassage.text,
        },
      ];
    }
    return activeCardsQueue.map((c) => ({
      id: c.id,
      front: c.front,
      back: c.back,
      tags: c.tags,
      front_image_url: c.front_image_url,
      back_image_url: c.back_image_url,
      image_url: c.image_url,
      state: c.state,
      stability: c.stability,
      difficulty: c.difficulty,
      reps: c.reps,
      lapses: c.lapses,
      last_review: c.last_review,
      next_review: c.next_review,
      memorize_data: c.memorize_data,
    }));
  }, [quickPassage, activeCardsQueue]);

  // Text passage adapter
  const textPassage = React.useMemo(() => {
    if (quickPassage) return quickPassage.text;
    if (activeCardsQueue.length > 0) {
      const first = activeCardsQueue[0];
      return first.back || first.front;
    }
    return "";
  }, [quickPassage, activeCardsQueue]);

  const stagedFilteredCards = React.useMemo(
    () => (stagedSession ? filterTextableCards(stagedSession.cards) : []),
    [stagedSession]
  );

  const modeLabels: Record<MemorizeModeType, string> = {
    texts: "📖 Text Memoriser",
    keywords: "🎯 Word-for-Word Keywords",
    translations: "🌐 Translation Rush",
  };

  return (
    <div className="page-container" style={{ maxWidth: "860px", margin: "0 auto", padding: "24px 16px" }}>
      {gameState === "launcher" && (
        <MemorizeLauncher
          initialDeckId={currentNav.deckId}
          initialMode={currentNav.memorizeMode}
          onStartDeck={handleStartDeck}
          onStartQuickText={handleStartQuickText}
        />
      )}

      {gameState === "playing" && (
        <>
          {activeMode === "texts" && (
            <TextMemorizer
              title={sessionTitle}
              fullText={textPassage}
              cards={quickPassage ? undefined : keywordCards}
              settings={sessionSettings}
              onCardOutcome={handleImmediateCardOutcome}
              onComplete={handleTextComplete}
              onExit={handleMidSessionExit}
            />
          )}

          {activeMode === "keywords" && (
            <KeywordMemorizer
              cards={keywordCards}
              settings={sessionSettings}
              onCardOutcome={handleImmediateCardOutcome}
              onComplete={handleKeywordComplete}
              onExit={handleMidSessionExit}
            />
          )}

          {activeMode === "translations" && (
            <TranslationMemorizer
              pairs={translationPairs.length > 0 ? translationPairs : [{ id: "1", source: "Hello", target: "Bonjour" }]}
              settings={sessionSettings}
              onCardOutcome={handleImmediateCardOutcome}
              onComplete={handleTranslationComplete}
              onExit={handleMidSessionExit}
            />
          )}
        </>
      )}

      {gameState === "summary" && sessionStats && (
        <MemorizeSummary
          title={sessionTitle}
          modeLabel={modeLabels[activeMode]}
          stats={sessionStats}
          onRetryAll={handleRetryAll}
          onDrillWeakSpots={handleDrillWeakSpots}
          onExit={handleExit}
        />
      )}

      {/* Pre-session settings configuration modal */}
      {showConfigModal && stagedSession && (
        <MemorizeConfigModal
          isOpen={showConfigModal}
          onClose={handleCloseConfigModal}
          onStart={handleConfirmStartSession}
          title={stagedSession.title}
          totalAvailableItems={
            stagedSession.quickPassage
              ? stagedSession.quickPassage.text.split(/\s+/).filter(Boolean).length
              : stagedFilteredCards.length
          }
          deckCards={stagedFilteredCards}
          initialMode={stagedSession.mode}
          initialSettings={sessionSettings}
        />
      )}
    </div>
  );
}
