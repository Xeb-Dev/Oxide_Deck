import { useState, useEffect } from "react";
import {
  Deck,
  Folder,
  Flashcard,
  getDecks,
  getFolders,
  getFlashcards,
  createDeck,
  createFlashcard,
  updateFlashcard,
  deleteFlashcard,
  parseDiagramData,
  reviewFlashcard,
  addRevisionHistory,
} from "../services/db";
import { Rating, scoreToRating } from "../services/fsrs";
import { triggerBackgroundSyncIfEnabled } from "../services/syncEngine";
import { useModal } from "../context/ModalContext";
import StatusBanner, { StatusVariant } from "../components/StatusBanner";
import FlashcardImage from "../components/FlashcardImage";
import DeckModal from "./folders/DeckModal";
import DiagramCardModal, {
  type BulkDiagramSaveItem,
  type DiagramSourceMode,
} from "./diagrams/DiagramCardModal";
import DiagramModePromptModal, {
  DiagramMemorizeMode,
  DiagramSessionConfig,
} from "./diagrams/DiagramModePromptModal";
import DiagramWordsMemorizer, {
  DiagramSessionOutcome,
} from "./diagrams/DiagramWordsMemorizer";
import DiagramDrawingMemorizer from "./diagrams/DiagramDrawingMemorizer";
import MemorizeSummary, { SessionStats } from "./memorize/MemorizeSummary";
import {
  Shapes,
  Plus,
  Play,
  FileText,
  Edit3,
  Trash2,
  FolderOpen,
  Tag,
} from "lucide-react";

interface DiagramsPageProps {
  currentNav: {
    page: string;
    deckId?: string;
    returnNav?: {
      page: string;
      deckId?: string;
      folderId?: string;
      subjectId?: string;
    };
  };
  setCurrentNav: (nav: any) => void;
  onSidebarRefresh?: () => void;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function isDiagramCapableCard(c: Flashcard): boolean {
  return Boolean(c.back_image_url || c.front_image_url || c.image_url || c.diagram_data);
}

export default function DiagramsPage({
  currentNav,
  setCurrentNav,
  onSidebarRefresh,
}: DiagramsPageProps) {
  const { confirm } = useModal();

  const [viewState, setViewState] = useState<"hub" | "playing" | "summary">("hub");
  const [decks, setDecks] = useState<Deck[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [deckCardsMap, setDeckCardsMap] = useState<Record<string, Flashcard[]>>({});
  const [selectedHubDeckId, setSelectedHubDeckId] = useState<string>("");
  const [banner, setBanner] = useState<{ message: string; variant: StatusVariant } | null>(null);
  const [loading, setLoading] = useState(true);

  // Modals
  const [showNewDeckModal, setShowNewDeckModal] = useState(false);
  const [showRecordModal, setShowRecordModal] = useState(false);
  const [recordInitialMode, setRecordInitialMode] = useState<DiagramSourceMode>("pdf");
  const [recordTargetDeckId, setRecordTargetDeckId] = useState<string>("");
  const [editingDiagramCard, setEditingDiagramCard] = useState<Flashcard | null>(null);

  // Mode Prompt & Session State
  const [promptDeck, setPromptDeck] = useState<Deck | null>(null);
  const [promptCards, setPromptCards] = useState<Flashcard[]>([]);
  const [activeMode, setActiveMode] = useState<DiagramMemorizeMode>("words");
  const [sessionConfig, setSessionConfig] = useState<DiagramSessionConfig>({
    mode: "words",
    shuffle: true,
    updateFsrs: true,
  });
  const [sessionTitle, setSessionTitle] = useState("Diagram Session");
  const [sessionCards, setSessionCards] = useState<Flashcard[]>([]);
  const [sessionStats, setSessionStats] = useState<SessionStats | null>(null);

  useEffect(() => {
    loadWorkspace(Boolean(currentNav.deckId));
  }, [currentNav.deckId]);

  const loadWorkspace = async (autoPromptDeck = false) => {
    try {
      setLoading(true);
      const [allDecks, allFolders] = await Promise.all([getDecks(), getFolders()]);
      setDecks(allDecks);
      setFolders(allFolders);

      const cardsByDeck: Record<string, Flashcard[]> = {};
      await Promise.all(
        allDecks.map(async (d) => {
          cardsByDeck[d.id] = await getFlashcards(d.id);
        })
      );
      setDeckCardsMap(cardsByDeck);

      const diagramDecks = allDecks.filter(
        (d) =>
          d.deck_type === "diagram" ||
          (cardsByDeck[d.id] || []).some((c) => Boolean(c.diagram_data))
      );

      if (currentNav.deckId && allDecks.some((d) => d.id === currentNav.deckId)) {
        setSelectedHubDeckId(currentNav.deckId);
        if (autoPromptDeck) {
          const target = allDecks.find((d) => d.id === currentNav.deckId)!;
          const usable = (cardsByDeck[target.id] || []).filter(isDiagramCapableCard);
          if (usable.length > 0) {
            setPromptDeck(target);
            setPromptCards(usable);
          }
        }
      } else if (diagramDecks.length > 0 && !selectedHubDeckId) {
        setSelectedHubDeckId(diagramDecks[0].id);
      }
    } catch (err) {
      console.error("Failed to load diagram decks:", err);
    } finally {
      setLoading(false);
    }
  };

  const diagramDecks = decks.filter(
    (d) =>
      d.deck_type === "diagram" ||
      (deckCardsMap[d.id] || []).some((c) => Boolean(c.diagram_data))
  );

  const handleCreateDiagramDeck = async (
    name: string,
    icon: string,
    description: string,
    folderId: string | null
  ) => {
    const created = await createDeck(
      name,
      folderId,
      icon === "🎴" ? "📐" : icon,
      description,
      "diagram"
    );
    onSidebarRefresh?.();
    await loadWorkspace(false);
    setSelectedHubDeckId(created.id);
    setBanner({ message: `Created Diagram Deck "${created.name}"!`, variant: "success" });
  };

  const openRecordDiagramForDeck = (deckId?: string, mode: DiagramSourceMode = "pdf") => {
    const targetId = deckId || selectedHubDeckId || diagramDecks[0]?.id || "";
    setRecordTargetDeckId(targetId);
    setRecordInitialMode(mode);
    setEditingDiagramCard(null);
    setShowRecordModal(true);
  };

  const ensureTargetDiagramDeckId = async (fallbackName = "PDF Diagrams"): Promise<string> => {
    if (editingDiagramCard?.deck_id) return editingDiagramCard.deck_id;
    if (recordTargetDeckId) return recordTargetDeckId;
    if (selectedHubDeckId) return selectedHubDeckId;
    if (diagramDecks[0]?.id) return diagramDecks[0].id;

    const created = await createDeck(fallbackName, null, "📐", "AI-extracted & recorded diagrams", "diagram");
    onSidebarRefresh?.();
    setSelectedHubDeckId(created.id);
    setRecordTargetDeckId(created.id);
    return created.id;
  };

  const handleSaveRecordedDiagram = async (
    front: string,
    back: string,
    tags: string,
    frontImg: string | null,
    backImg: string | null,
    diagramData: string | null
  ) => {
    const targetDeckId = await ensureTargetDiagramDeckId(front || "Diagram Deck");

    if (editingDiagramCard) {
      await updateFlashcard(
        editingDiagramCard.id,
        front,
        back,
        tags,
        null,
        frontImg,
        backImg,
        diagramData
      );
      setBanner({ message: `Updated diagram "${front}"!`, variant: "success" });
    } else {
      await createFlashcard(
        targetDeckId,
        front,
        back,
        tags,
        null,
        frontImg,
        backImg,
        diagramData
      );
      setBanner({ message: `Recorded diagram "${front}"!`, variant: "success" });
    }

    setEditingDiagramCard(null);
    await loadWorkspace(false);
  };

  const handleBulkSaveExtractedDiagrams = async (items: BulkDiagramSaveItem[]) => {
    if (items.length === 0) return;
    const targetDeckId = await ensureTargetDiagramDeckId("PDF Diagrams");
    for (const item of items) {
      await createFlashcard(
        targetDeckId,
        item.front,
        item.back,
        item.tags,
        null,
        null,
        item.backImg,
        item.diagramData
      );
    }
    setBanner({
      message: `Saved ${items.length} AI-extracted PDF diagram(s) into your Diagram Deck!`,
      variant: "success",
    });
    await loadWorkspace(false);
  };

  const handleDeleteDiagramCard = async (card: Flashcard) => {
    const ok = await confirm({
      title: "Delete Diagram",
      message: `Delete recorded diagram "${card.front}" from this deck?`,
      confirmLabel: "Delete Diagram",
      variant: "danger",
    });
    if (!ok) return;
    await deleteFlashcard(card.id);
    await loadWorkspace(false);
  };

  const handlePromptMemoriseDeck = (deck: Deck) => {
    const usable = (deckCardsMap[deck.id] || []).filter(isDiagramCapableCard);
    if (usable.length === 0) {
      setBanner({
        message: "This deck doesn't have any recorded diagrams yet. Click '+ Record Diagram' first!",
        variant: "warning",
      });
      return;
    }
    setPromptDeck(deck);
    setPromptCards(usable);
  };

  const handleStartSession = (config: DiagramSessionConfig) => {
    if (!promptDeck || promptCards.length === 0) return;
    setSessionConfig(config);
    setActiveMode(config.mode);
    setSessionTitle(promptDeck.name);
    const ordered = config.shuffle ? shuffleArray(promptCards) : [...promptCards];
    setSessionCards(ordered);
    setPromptDeck(null);
    setViewState("playing");
  };

  const handleSessionComplete = async (outcome: DiagramSessionOutcome) => {
    const stats: SessionStats = {
      accuracyPct: outcome.accuracyPct,
      maxStreak: outcome.maxStreak,
      timeSpentSeconds: outcome.timeSpentSeconds,
      itemsMastered: outcome.itemsMastered,
      totalItems: outcome.totalItems,
      weakItemIds: outcome.weakCardIds,
    };
    setSessionStats(stats);
    setViewState("summary");

    let fsrsCount = 0;
    if (sessionConfig.updateFsrs && sessionCards.length > 0) {
      const masteredSet = new Set(outcome.masteredCardIds);
      const weakSet = new Set(outcome.weakCardIds);
      for (const card of sessionCards) {
        let rating: Rating = Rating.Good;
        if (weakSet.has(card.id) && !masteredSet.has(card.id)) {
          rating = Rating.Again;
        } else if (weakSet.has(card.id) && masteredSet.has(card.id)) {
          rating = Rating.Hard;
        } else if (outcome.accuracyPct >= 95) {
          rating = Rating.Easy;
        }
        try {
          await reviewFlashcard(card.id, rating);
          fsrsCount++;
        } catch (err) {
          console.warn("Failed FSRS update on diagram card:", err);
        }
      }
    }

    if (fsrsCount > 0) {
      setSessionStats((prev) => (prev ? { ...prev, fsrsUpdatedCount: fsrsCount } : prev));
    }

    try {
      await addRevisionHistory(
        null,
        "diagram",
        outcome.accuracyPct,
        scoreToRating(outcome.accuracyPct)
      );
      window.dispatchEvent(new CustomEvent("oxide-deck-db-refresh"));
      triggerBackgroundSyncIfEnabled("exit-diagram-memorize", true);
    } catch (err) {
      console.warn("Failed to log diagram history:", err);
    }
  };

  const handleDrillWeakDiagrams = () => {
    if (!sessionStats?.weakItemIds || sessionStats.weakItemIds.length === 0) return;
    const weakSet = new Set(sessionStats.weakItemIds);
    const subset = sessionCards.filter((c) => weakSet.has(c.id));
    if (subset.length > 0) {
      setSessionTitle(`${sessionTitle} (Weak Diagrams)`);
      setSessionCards(subset);
      setViewState("playing");
    }
  };

  const handleRetryAllDiagrams = () => {
    const ordered = sessionConfig.shuffle ? shuffleArray(sessionCards) : [...sessionCards];
    setSessionCards(ordered);
    setViewState("playing");
  };

  const handleExitSummary = () => {
    setViewState("hub");
    if (currentNav.returnNav) {
      setCurrentNav(currentNav.returnNav);
    } else {
      loadWorkspace(false);
    }
  };

  const activeHubDeck = diagramDecks.find((d) => d.id === selectedHubDeckId) || diagramDecks[0];
  const activeHubCards = activeHubDeck
    ? (deckCardsMap[activeHubDeck.id] || []).filter(isDiagramCapableCard)
    : [];

  return (
    <div style={{ maxWidth: "960px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "20px" }}>
      {banner && (
        <StatusBanner
          message={banner.message}
          variant={banner.variant}
          onDismiss={() => setBanner(null)}
        />
      )}

      {viewState === "hub" && (
        <>
          {/* Page Header */}
          <div className="page-header-row">
            <div>
              <div className="page-emoji">📐</div>
              <h1 className="page-title">Memorise Diagrams</h1>
              <p className="sub-description">
                Record anatomical, scientific, or technical diagrams into special Diagram Decks—then master purely the labels or sketch the full diagram for Vision AI verification.
              </p>
            </div>

            <div className="page-header-actions">
              <button
                type="button"
                className="notion-btn"
                onClick={() => openRecordDiagramForDeck(undefined, "pdf")}
                style={{
                  background: "linear-gradient(135deg, #0ea5e9, #2563eb)",
                  color: "#fff",
                }}
                title="Upload a PDF and let Vision AI extract and label every diagram automatically"
              >
                <FileText size={16} /> AI Extract from PDF
              </button>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={() => setShowNewDeckModal(true)}
              >
                <Plus size={16} /> New Diagram Deck
              </button>
              <button
                type="button"
                className="notion-btn secondary"
                onClick={() => openRecordDiagramForDeck(undefined, "upload")}
              >
                <Plus size={16} /> Record Diagram
              </button>
            </div>
          </div>

          <div className="divider" />

          {loading ? (
            <div style={{ padding: "40px", textAlign: "center", color: "var(--text-muted)" }}>
              Loading Diagram Decks...
            </div>
          ) : diagramDecks.length === 0 ? (
            <div
              style={{
                border: "2px dashed var(--border-color)",
                borderRadius: "12px",
                padding: "48px 24px",
                textAlign: "center",
                backgroundColor: "var(--bg-secondary)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "14px",
              }}
            >
              <Shapes size={42} color="var(--accent-color)" />
              <h2 style={{ margin: 0, fontSize: "1.25rem" }}>No Diagram Decks Yet</h2>
              <p style={{ margin: 0, maxWidth: "520px", fontSize: "0.9rem", color: "var(--text-secondary)", lineHeight: 1.5 }}>
                Create your first <strong>Diagram Deck</strong> to record diagrams via image upload, camera, or drawing—or extract every diagram from a textbook PDF in one click.
              </p>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginTop: "4px" }}>
                <button
                  type="button"
                  className="notion-btn"
                  onClick={() => openRecordDiagramForDeck(undefined, "pdf")}
                  style={{
                    background: "linear-gradient(135deg, #0ea5e9, #2563eb)",
                    color: "#fff",
                  }}
                >
                  <FileText size={16} /> AI Extract Diagrams from PDF
                </button>
                <button
                  type="button"
                  className="notion-btn secondary"
                  onClick={() => setShowNewDeckModal(true)}
                >
                  <Plus size={16} /> Create Empty Diagram Deck
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Diagram Decks Grid */}
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <h2 className="section-title" style={{ fontSize: "1.05rem", margin: 0 }}>
                  Your Diagram Decks ({diagramDecks.length})
                </h2>

                <div className="decks-grid">
                  {diagramDecks.map((deck) => {
                    const cards = (deckCardsMap[deck.id] || []).filter(isDiagramCapableCard);
                    const totalLabels = cards.reduce(
                      (sum, c) => sum + parseDiagramData(c.diagram_data).labels.length,
                      0
                    );
                    const isSelected = activeHubDeck?.id === deck.id;

                    return (
                      <div
                        key={deck.id}
                        className="deck-card"
                        onClick={() => setSelectedHubDeckId(deck.id)}
                        style={{
                          border: isSelected
                            ? "2px solid var(--accent-color)"
                            : "1px solid var(--border-color)",
                          backgroundColor: isSelected ? "var(--accent-light)" : undefined,
                          display: "flex",
                          flexDirection: "column",
                          gap: "10px",
                        }}
                      >
                        <div className="deck-card-header" style={{ justifyContent: "space-between" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                            <span className="deck-card-emoji">{deck.icon || "📐"}</span>
                            <span className="deck-card-title">{deck.name}</span>
                          </div>
                          <span
                            style={{
                              fontSize: "0.68rem",
                              fontWeight: 700,
                              padding: "2px 7px",
                              borderRadius: "999px",
                              backgroundColor: "rgba(35, 131, 226, 0.14)",
                              color: "var(--accent-color)",
                              whiteSpace: "nowrap",
                            }}
                          >
                            Diagram Deck
                          </span>
                        </div>

                        <p className="deck-card-desc" style={{ margin: 0 }}>
                          {deck.description || "Recorded visual diagrams & labels."}
                        </p>

                        <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", fontWeight: 600 }}>
                          {cards.length} diagram{cards.length === 1 ? "" : "s"} · {totalLabels} label{totalLabels === 1 ? "" : "s"}
                        </div>

                        <div style={{ display: "flex", gap: "8px", marginTop: "auto", flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="notion-btn"
                            style={{ flex: 1, justifyContent: "center", padding: "6px 10px", fontSize: "0.82rem" }}
                            disabled={cards.length === 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePromptMemoriseDeck(deck);
                            }}
                          >
                            <Play size={14} /> Memorise
                          </button>
                          <button
                            type="button"
                            className="notion-btn secondary"
                            style={{ padding: "6px 10px", fontSize: "0.82rem" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              openRecordDiagramForDeck(deck.id);
                            }}
                            title="Record a new diagram into this deck"
                          >
                            <Plus size={14} /> Add
                          </button>
                          <button
                            type="button"
                            className="notion-btn secondary"
                            style={{ padding: "6px 10px", fontSize: "0.82rem" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setCurrentNav({ page: "folders", deckId: deck.id });
                            }}
                            title="Open full deck view"
                          >
                            <FolderOpen size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Active Deck Recorded Diagrams Gallery */}
              {activeHubDeck && (
                <div
                  style={{
                    marginTop: "12px",
                    border: "1px solid var(--border-color)",
                    borderRadius: "12px",
                    padding: "20px",
                    backgroundColor: "var(--bg-secondary)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "16px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
                    <div>
                      <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 700 }}>
                        {activeHubDeck.icon || "📐"} {activeHubDeck.name} — Recorded Diagrams ({activeHubCards.length})
                      </h3>
                      <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                        Click <strong>Memorise Deck</strong> to practice either masked labels or full diagram drawing.
                      </span>
                    </div>

                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="notion-btn secondary"
                        onClick={() => openRecordDiagramForDeck(activeHubDeck.id, "pdf")}
                      >
                        <FileText size={15} /> Extract from PDF
                      </button>
                      <button
                        type="button"
                        className="notion-btn secondary"
                        onClick={() => openRecordDiagramForDeck(activeHubDeck.id, "upload")}
                      >
                        <Plus size={15} /> Record Diagram
                      </button>
                      <button
                        type="button"
                        className="notion-btn"
                        disabled={activeHubCards.length === 0}
                        onClick={() => handlePromptMemoriseDeck(activeHubDeck)}
                      >
                        <Play size={15} /> Memorise Deck
                      </button>
                    </div>
                  </div>

                  {activeHubCards.length === 0 ? (
                    <div
                      style={{
                        border: "1px dashed var(--border-color)",
                        borderRadius: "8px",
                        padding: "32px",
                        textAlign: "center",
                        color: "var(--text-muted)",
                        fontSize: "0.88rem",
                      }}
                    >
                      No diagrams recorded in <strong>{activeHubDeck.name}</strong> yet. Click{" "}
                      <strong>+ Record Diagram</strong> above!
                    </div>
                  ) : (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                        gap: "14px",
                      }}
                    >
                      {activeHubCards.map((card) => {
                        const lbls = parseDiagramData(card.diagram_data).labels;
                        const imgSrc =
                          card.back_image_url || card.front_image_url || card.image_url;
                        return (
                          <div
                            key={card.id}
                            style={{
                              border: "1px solid var(--border-color)",
                              borderRadius: "10px",
                              padding: "12px",
                              backgroundColor: "var(--bg-primary)",
                              display: "flex",
                              flexDirection: "column",
                              gap: "10px",
                            }}
                          >
                            {imgSrc && (
                              <div
                                style={{
                                  height: "150px",
                                  borderRadius: "6px",
                                  border: "1px solid var(--border-color)",
                                  backgroundColor: "#ffffff",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  overflow: "hidden",
                                  padding: "6px",
                                }}
                              >
                                <FlashcardImage
                                  src={imgSrc}
                                  alt={card.front}
                                  style={{
                                    maxWidth: "100%",
                                    maxHeight: "100%",
                                    objectFit: "contain",
                                  }}
                                />
                              </div>
                            )}

                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
                              <div style={{ minWidth: 0 }}>
                                <div
                                  style={{
                                    fontWeight: 700,
                                    fontSize: "0.95rem",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {card.front}
                                </div>
                                <div
                                  style={{
                                    fontSize: "0.76rem",
                                    color: "var(--text-secondary)",
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "4px",
                                    marginTop: "2px",
                                  }}
                                >
                                  <Tag size={12} color="var(--accent-color)" />
                                  {lbls.length} label{lbls.length === 1 ? "" : "s"} recorded
                                </div>
                              </div>

                              <div style={{ display: "flex", gap: "4px", flexShrink: 0 }}>
                                <button
                                  type="button"
                                  className="theme-toggle-btn"
                                  title="Edit Diagram & Labels"
                                  onClick={() => {
                                    setEditingDiagramCard(card);
                                    setRecordTargetDeckId(card.deck_id);
                                    setShowRecordModal(true);
                                  }}
                                >
                                  <Edit3 size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="theme-toggle-btn"
                                  style={{ color: "var(--danger-color)" }}
                                  title="Delete Diagram"
                                  onClick={() => handleDeleteDiagramCard(card)}
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}

      {viewState === "playing" && activeMode === "words" && (
        <DiagramWordsMemorizer
          title={sessionTitle}
          cards={sessionCards}
          onComplete={handleSessionComplete}
          onExit={() => setViewState("hub")}
        />
      )}

      {viewState === "playing" && activeMode === "drawing" && (
        <DiagramDrawingMemorizer
          title={sessionTitle}
          cards={sessionCards}
          onComplete={handleSessionComplete}
          onExit={() => setViewState("hub")}
        />
      )}

      {viewState === "summary" && sessionStats && (
        <MemorizeSummary
          title={sessionTitle}
          modeLabel={
            activeMode === "words"
              ? "🏷️ Diagram Labels (Words Only)"
              : "✏️ Diagram Drawing + AI Verification"
          }
          stats={sessionStats}
          onRetryAll={handleRetryAllDiagrams}
          onDrillWeakSpots={handleDrillWeakDiagrams}
          onExit={handleExitSummary}
        />
      )}

      {/* Create New Diagram Deck Modal */}
      <DeckModal
        editingDeck={null}
        defaultDeckType="diagram"
        isOpen={showNewDeckModal}
        folders={folders}
        onClose={() => setShowNewDeckModal(false)}
        onSave={handleCreateDiagramDeck}
      />

      {/* Record / Edit Diagram Card Modal */}
      <DiagramCardModal
        editingCard={editingDiagramCard}
        initialSourceMode={recordInitialMode}
        isOpen={showRecordModal}
        onClose={() => {
          setShowRecordModal(false);
          setEditingDiagramCard(null);
        }}
        onSave={handleSaveRecordedDiagram}
        onBulkSave={handleBulkSaveExtractedDiagrams}
        onShowBanner={(message, variant) => setBanner({ message, variant })}
      />

      {/* Prompt User: Purely the Words vs The Drawing */}
      <DiagramModePromptModal
        isOpen={Boolean(promptDeck)}
        deckName={promptDeck?.name || ""}
        diagramCount={promptCards.length}
        onClose={() => {
          setPromptDeck(null);
          if (currentNav.deckId && currentNav.returnNav) {
            setCurrentNav(currentNav.returnNav);
          }
        }}
        onStart={handleStartSession}
      />
    </div>
  );
}
