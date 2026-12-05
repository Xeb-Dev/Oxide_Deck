import React, { useState, useEffect } from "react";
import {
  Deck,
  Flashcard,
  getDecks,
  getFlashcards,
  getDueFlashcards,
  getAllFlashcards,
  reviewFlashcard,
  addRevisionHistory,
} from "../services/db";
import { Rating, scoreToRating } from "../services/fsrs";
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

/**
 * Fisher-Yates array shuffle
 */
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

    if (stagedSession.quickPassage) {
      // Quick passage session
      setQuickPassage(stagedSession.quickPassage);
      setCards([]);
      setActiveCardsQueue([]);
    } else {
      // Deck session: apply textable filter, Focus Scope, Order, Limit, and Direction
      setQuickPassage(null);
      const baseCards = filterTextableCards(stagedSession.cards);
      if (baseCards.length === 0) {
        setShowConfigModal(false);
        setStagedSession(null);
        return;
      }

      // 1. FOCUS SCOPE FILTER
      let filteredCards = [...baseCards];
      if (settings.focusScope === "unlearned_and_struggling") {
        const matching = baseCards.filter(
          (c) =>
            c.state === 0 ||
            c.reps === 0 ||
            (c.lapses && c.lapses > 0) ||
            c.state === 1 ||
            c.state === 3 ||
            c.difficulty >= 6.5
        );
        if (matching.length > 0) {
          filteredCards = matching;
        }
      } else if (settings.focusScope === "struggling_only") {
        const matching = baseCards.filter(
          (c) => (c.lapses && c.lapses > 0) || c.state === 1 || c.state === 3 || c.difficulty >= 6.5
        );
        if (matching.length > 0) {
          filteredCards = matching;
        }
      } else if (settings.focusScope === "new_only") {
        const matching = baseCards.filter((c) => c.state === 0 || (c.reps === 0 && !c.last_review));
        if (matching.length > 0) {
          filteredCards = matching;
        }
      }

      // 2. QUEUE ORDER
      if (settings.cardOrder === "shuffled") {
        filteredCards = shuffleArray(filteredCards);
      } else if (settings.cardOrder === "hardest_first") {
        filteredCards.sort((a, b) => {
          const diffA = a.difficulty || 5;
          const diffB = b.difficulty || 5;
          const lapsesA = a.lapses || 0;
          const lapsesB = b.lapses || 0;
          return lapsesB * 3 + diffB - (lapsesA * 3 + diffA);
        });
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

      setCards(filteredCards);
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

  const finalizeMemorizeSession = async ({
    summaryStats,
    masteredIds,
    weakIds,
  }: {
    summaryStats: SessionStats;
    masteredIds: string[];
    weakIds: string[];
  }) => {
    setSessionStats(summaryStats);
    setGameState("summary");

    let fsrsUpdatedCount = 0;
    if (
      !quickPassage &&
      sessionSettings.updateSpacedRepetition !== false &&
      activeCardsQueue.length > 0
    ) {
      const masteredSet = new Set(masteredIds);
      const weakSet = new Set(weakIds);
      const studiedCards = activeCardsQueue.filter(
        (c) => masteredSet.has(c.id) || weakSet.has(c.id)
      );

      for (const card of studiedCards) {
        const isWeak = weakSet.has(card.id);
        const isMastered = masteredSet.has(card.id);

        let rating: Rating;
        if (isWeak && !isMastered) {
          rating = Rating.Again;
        } else if (isWeak && isMastered) {
          rating = Rating.Hard;
        } else if (summaryStats.accuracyPct >= 95 && summaryStats.maxStreak >= 5) {
          rating = Rating.Easy;
        } else {
          rating = Rating.Good;
        }

        try {
          await reviewFlashcard(card.id, rating);
          fsrsUpdatedCount += 1;
        } catch (err) {
          console.warn(`Failed to update FSRS schedule for card ${card.id}:`, err);
        }
      }
    }

    if (fsrsUpdatedCount > 0) {
      setSessionStats((prev) => (prev ? { ...prev, fsrsUpdatedCount } : prev));
    }

    try {
      await addRevisionHistory(
        null,
        "memorize",
        summaryStats.accuracyPct,
        scoreToRating(summaryStats.accuracyPct)
      );
      window.dispatchEvent(new CustomEvent("oxide-deck-db-refresh"));
      triggerBackgroundSyncIfEnabled("exit-memorize", true);
    } catch (e) {
      console.warn("Failed to record memorize history:", e);
    }
  };

  // Callback when Text Memorizer completes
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
      masteredIds: res.masteredCardIds || [],
      weakIds: res.weakCardIds || [],
    });
  };

  // Callback when Keyword Memorizer completes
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
      masteredIds: res.masteredCardIds || [],
      weakIds: res.weakCardIds || [],
    });
  };

  // Callback when Translation Memorizer completes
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
      masteredIds: res.masteredPairIds || [],
      weakIds: res.weakPairIds || [],
    });
  };

  // Drill weak spots: filter cards down to only the ones that were missed
  const handleDrillWeakSpots = () => {
    if (!sessionStats?.weakItemIds || sessionStats.weakItemIds.length === 0) return;
    const weakSet = new Set(sessionStats.weakItemIds);
    const filtered = cards.filter((c) => weakSet.has(c.id));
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
    setStagedSession({
      title: sessionTitle,
      cards: cards.length > 0 ? cards : activeCardsQueue,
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

  // Translation pairs adapter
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
    }));
  }, [quickPassage, activeCardsQueue]);

  // Keyword cards adapter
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
              onComplete={handleTextComplete}
              onExit={() => setGameState("launcher")}
            />
          )}

          {activeMode === "keywords" && (
            <KeywordMemorizer
              cards={keywordCards}
              settings={sessionSettings}
              onComplete={handleKeywordComplete}
              onExit={() => setGameState("launcher")}
            />
          )}

          {activeMode === "translations" && (
            <TranslationMemorizer
              pairs={translationPairs.length > 0 ? translationPairs : [{ id: "1", source: "Hello", target: "Bonjour" }]}
              settings={sessionSettings}
              onComplete={handleTranslationComplete}
              onExit={() => setGameState("launcher")}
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
