import { useState, useEffect, useRef } from "react";
import {
  Deck,
  getDecks,
  getFlashcards,
  getDueFlashcards,
  getAllFlashcards,
  Flashcard,
} from "../../services/db";
import {
  Brain,
  Languages,
  FileText,
  Sparkles,
  Play,
  Layers,
  AlertCircle,
} from "lucide-react";
import { sounds } from "../../utils/soundEffects";

export type MemorizeModeType = "texts" | "keywords" | "translations";

interface MemorizeLauncherProps {
  initialDeckId?: string;
  initialMode?: MemorizeModeType;
  onStartDeck: (deck: Deck, cards: Flashcard[], mode: MemorizeModeType) => void;
  onStartQuickText: (text: string, title: string, mode: MemorizeModeType) => void;
}

export default function MemorizeLauncher({
  initialDeckId,
  initialMode,
  onStartDeck,
  onStartQuickText,
}: MemorizeLauncherProps) {
  const [decks, setDecks] = useState<Deck[]>([]);
  const [selectedDeckId, setSelectedDeckId] = useState<string>(initialDeckId || "");
  const [deckCards, setDeckCards] = useState<Flashcard[]>([]);
  const [selectedMode, setSelectedMode] = useState<MemorizeModeType>(initialMode || "keywords");
  const [activeTab, setActiveTab] = useState<"deck" | "quick">("deck");

  // Quick Memorise scratchpad states
  const [quickTitle, setQuickTitle] = useState("");
  const [quickText, setQuickText] = useState("");
  const [loading, setLoading] = useState(false);
  const didMountRef = useRef(false);

  const ALL_VIRTUAL_DECK: Deck = {
    id: "all",
    name: "All Due & Library Cards",
    description: "Due cards across all decks (or full library if none currently due)",
    folder_id: null,
    icon: "⚡",
    created_at: "",
    updated_at: "",
  };

  useEffect(() => {
    loadDecks();
  }, []);

  useEffect(() => {
    if (initialMode) {
      setSelectedMode(initialMode);
    }
  }, [initialMode]);

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    if (!initialDeckId) return;
    if (initialDeckId === "all" || decks.some((d) => d.id === initialDeckId)) {
      setActiveTab("deck");
      handleSelectDeck(initialDeckId);
    }
  }, [initialDeckId]);

  const loadDecks = async () => {
    try {
      const d = await getDecks();
      setDecks(d);
      if (initialDeckId === "all") {
        setActiveTab("deck");
        handleSelectDeck("all");
      } else if (initialDeckId && d.some((deck) => deck.id === initialDeckId)) {
        setActiveTab("deck");
        handleSelectDeck(initialDeckId);
      } else if (d.length > 0 && !selectedDeckId) {
        handleSelectDeck(d[0].id);
      }
    } catch (err) {
      console.error("Failed to load decks for memorise launcher:", err);
    }
  };

  const handleSelectDeck = async (deckId: string) => {
    setSelectedDeckId(deckId);
    try {
      setLoading(true);
      let cards: Flashcard[];
      if (deckId === "all") {
        const due = await getDueFlashcards();
        cards = due.length > 0 ? due : await getAllFlashcards();
      } else {
        cards = await getFlashcards(deckId);
      }
      setDeckCards(cards);

      const usable = cards.filter(
        (c) => Boolean(c.front?.trim()) && Boolean(c.back?.trim()) && c.back.trim() !== "(Image)"
      );
      const sample = usable.length > 0 ? usable : cards;

      // Auto-detect recommended mode based on card characteristics
      if (!initialMode && sample.length > 0) {
        const avgBackLength =
          sample.reduce((acc, c) => acc + (c.back ? c.back.length : 0), 0) / sample.length;
        const avgWords =
          sample.reduce((acc, c) => acc + (c.back ? c.back.split(/\s+/).length : 0), 0) / sample.length;

        if (avgWords > 25 || avgBackLength > 140) {
          setSelectedMode("texts");
        } else if (sample.some((c) => c.tags?.toLowerCase().includes("vocab") || c.tags?.toLowerCase().includes("lang"))) {
          setSelectedMode("translations");
        } else {
          setSelectedMode("keywords");
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const usableCards = deckCards.filter(
    (c) => Boolean(c.front?.trim()) && Boolean(c.back?.trim()) && c.back.trim() !== "(Image)"
  );
  const excludedImageCardCount = deckCards.length - usableCards.length;

  const selectedDeck =
    selectedDeckId === "all"
      ? ALL_VIRTUAL_DECK
      : decks.find((d) => d.id === selectedDeckId);

  const handleLaunchDeckSession = () => {
    if (!selectedDeck || usableCards.length === 0) return;
    sounds.playTileSnap();
    onStartDeck(selectedDeck, usableCards, selectedMode);
  };

  const handleLaunchQuickSession = () => {
    if (!quickText.trim()) return;
    sounds.playTileSnap();
    onStartQuickText(quickText.trim(), quickTitle.trim() || "Scratchpad Passage", selectedMode);
  };



  return (
    <div className="memorize-launcher-container">
      {/* Title Header */}
      <div style={{ textAlign: "center", marginBottom: "26px" }}>
        <div className="memorise-pill-badge">
          <Brain size={15} /> Oxide Deck Memorise Arena
        </div>
        <h1 style={{ margin: "6px 0 8px 0", fontSize: "1.95rem", fontWeight: 800, letterSpacing: "-0.5px" }}>
          Train Your Brain to Memorise
        </h1>
        <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: "0.95rem", maxWidth: "620px", marginInline: "auto", lineHeight: 1.5 }}>
          Scientifically backed cognitive protocols for committing texts, verbatim keywords, and vocabulary pairs to memory.
        </p>
      </div>

      {/* DISCIPLINE / MODE CARDS */}
      <div style={{ marginBottom: "26px" }}>
        <span className="section-label-center">
          Choose Memorisation Method
        </span>
        <div className="memorize-modes-grid">
          {/* Mode 1: Text Memoriser */}
          <div
            className={`memorize-mode-card ${selectedMode === "texts" ? "active" : ""}`}
            onClick={() => {
              setSelectedMode("texts");
              sounds.playTileSnap();
            }}
          >
            <div className="mode-card-icon" style={{ backgroundColor: "rgba(35, 131, 226, 0.12)", color: "var(--accent-color)" }}>
              <FileText size={24} />
            </div>
            <h3 style={{ margin: "12px 0 4px 0", fontSize: "1.1rem" }}>📖 Text Memoriser</h3>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--text-secondary)", lineHeight: 1.45 }}>
              For speeches, poetry, articles, and long definitions. Uses the <strong>5-Level Vanishing Scaffold</strong> and <strong>First-Letter Stepping</strong>.
            </p>
          </div>

          {/* Mode 2: Keyword Memoriser */}
          <div
            className={`memorize-mode-card ${selectedMode === "keywords" ? "active" : ""}`}
            onClick={() => {
              setSelectedMode("keywords");
              sounds.playTileSnap();
            }}
          >
            <div className="mode-card-icon" style={{ backgroundColor: "rgba(16, 185, 129, 0.12)", color: "var(--success-color)" }}>
              <Brain size={24} />
            </div>
            <h3 style={{ margin: "12px 0 4px 0", fontSize: "1.1rem" }}>🎯 Word-for-Word Keywords</h3>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--text-secondary)", lineHeight: 1.45 }}>
              For mark schemes, formulas, and exact phrasing. Features <strong>Spatial Tile Scramble</strong>, <strong>Vanishing Letters</strong>, and <strong>Verbatim Diff-Racer</strong>.
            </p>
          </div>

          {/* Mode 3: Translation Rush */}
          <div
            className={`memorize-mode-card ${selectedMode === "translations" ? "active" : ""}`}
            onClick={() => {
              setSelectedMode("translations");
              sounds.playTileSnap();
            }}
          >
            <div className="mode-card-icon" style={{ backgroundColor: "rgba(245, 158, 11, 0.12)", color: "var(--warning-color)" }}>
              <Languages size={24} />
            </div>
            <h3 style={{ margin: "12px 0 4px 0", fontSize: "1.1rem" }}>🌐 Translation Rush</h3>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--text-secondary)", lineHeight: 1.45 }}>
              For vocabulary pairs and idioms. Features <strong>Match Grid Rush</strong>, <strong>Syllable Builder</strong>, and <strong>On-Screen Accents</strong>.
            </p>
          </div>
        </div>
      </div>

      {/* Source Selector Segmented Control: Existing Deck vs. Quick Memorise */}
      <div className="memorise-source-segmented">
        <button
          className={`source-segment-btn ${activeTab === "deck" ? "active" : ""}`}
          onClick={() => {
            setActiveTab("deck");
            sounds.playTileSnap();
          }}
        >
          <Layers size={16} />
          <span>Select Existing Deck</span>
        </button>
        <button
          className={`source-segment-btn ${activeTab === "quick" ? "active" : ""}`}
          onClick={() => {
            setActiveTab("quick");
            sounds.playTileSnap();
          }}
        >
          <Sparkles size={16} />
          <span>Quick Memorise Scratchpad</span>
        </button>
      </div>

      {/* PANEL 1: SELECT EXISTING DECK */}
      {activeTab === "deck" && (
        <div className="launcher-deck-panel">
          <div className="deck-selector-row">
            <div style={{ flex: 1 }}>
              <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, color: "var(--text-secondary)", marginBottom: "6px" }}>
                Target Flashcard Deck:
              </label>
              <select
                className="notion-input"
                style={{ fontSize: "1rem", padding: "10px 12px", width: "100%" }}
                value={selectedDeckId}
                onChange={(e) => handleSelectDeck(e.target.value)}
              >
                {decks.length === 0 && selectedDeckId !== "all" ? (
                  <option value="" disabled>No decks found (Create one in Folders)</option>
                ) : (
                  <>
                    <option value="all">⚡ All Due Cards / Library</option>
                    {decks.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.icon || "🎴"} {d.name}
                      </option>
                    ))}
                  </>
                )}
              </select>
            </div>
          </div>

          {/* Active Deck Preview Card */}
          {selectedDeck ? (
            <div className="deck-preview-card">
              <div className="deck-preview-avatar">
                {selectedDeck.icon || "🎴"}
              </div>
              <div className="deck-preview-info">
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <h4 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 700, color: "var(--text-primary)" }}>
                    {selectedDeck.name}
                  </h4>
                  <span className="deck-cards-count-badge">
                    {usableCards.length} flashcard{usableCards.length === 1 ? "" : "s"}
                  </span>
                </div>
                {selectedDeck.description ? (
                  <p style={{ margin: "4px 0 0 0", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                    {selectedDeck.description}
                  </p>
                ) : (
                  <span style={{ fontSize: "0.82rem", color: "var(--text-muted)", fontStyle: "italic" }}>
                    No description provided
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="deck-empty-callout">
              <AlertCircle size={20} color="var(--warning-color)" />
              <div>
                <strong>No deck selected.</strong> Please choose a deck above or switch to the Quick Memorise Scratchpad.
              </div>
            </div>
          )}

          {excludedImageCardCount > 0 && usableCards.length > 0 && !loading && (
            <div className="deck-empty-callout" style={{ marginTop: "12px" }}>
              <AlertCircle size={20} color="var(--warning-color)" />
              <div>
                <strong>{excludedImageCardCount} image-only or incomplete card{excludedImageCardCount === 1 ? "" : "s"} excluded.</strong> Memorise mode drills text-based prompts and answers.
              </div>
            </div>
          )}

          {usableCards.length === 0 && selectedDeck && !loading && (
            <div className="deck-empty-callout" style={{ marginTop: "12px" }}>
              <AlertCircle size={20} color="var(--warning-color)" />
              <div>
                {deckCards.length === 0 ? (
                  <>
                    <strong>This deck has 0 flashcards.</strong> Add cards to this deck first, or use the Quick Memorise Scratchpad to paste text directly.
                  </>
                ) : (
                  <>
                    <strong>No text-based cards available.</strong> All {deckCards.length} card(s) in this selection are image-only or blank. Add text answers or use Standard Revision / Quick Memorise Scratchpad.
                  </>
                )}
              </div>
            </div>
          )}

          <button
            className="memorise-primary-cta-btn"
            onClick={handleLaunchDeckSession}
            disabled={!selectedDeck || usableCards.length === 0 || loading}
          >
            <Play size={18} />
            <span>Start Memorise Session</span>
          </button>
        </div>
      )}

      {/* PANEL 2: QUICK MEMORISE SCRATCHPAD */}
      {activeTab === "quick" && (
        <div className="launcher-scratchpad-panel">
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            <div className="notion-input-group">
              <label style={{ fontSize: "0.82rem", fontWeight: 700 }}>Title / Passage Reference (Optional):</label>
              <input
                type="text"
                className="notion-input"
                style={{ fontSize: "0.95rem" }}
                placeholder="e.g. Shakespeare Sonnet 18 or Newton's Law"
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
              />
            </div>

            <div className="notion-input-group">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                <label style={{ fontSize: "0.82rem", fontWeight: 700 }}>
                  {selectedMode === "texts"
                    ? "Paste or write passage to memorise:"
                    : selectedMode === "translations"
                    ? "Paste vocabulary pairs (one per line, e.g. 'hello - bonjour'):"
                    : "Paste concept or definition to drill word-for-word:"}
                </label>
                <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                  {quickText.trim() ? `${quickText.trim().split(/\s+/).length} words` : "Empty"}
                </span>
              </div>
              <textarea
                className="scratchpad-editor-textarea"
                rows={6}
                placeholder={
                  selectedMode === "texts"
                    ? "Paste your speech, poem, or study text here..."
                    : selectedMode === "translations"
                    ? "the apple - la manzana\nthe house - la casa\nthe water - el agua"
                    : "The mitochondria is the powerhouse of the cell, responsible for ATP synthesis through cellular respiration."
                }
                value={quickText}
                onChange={(e) => setQuickText(e.target.value)}
              />
            </div>
          </div>

          <button
            className="memorise-primary-cta-btn"
            onClick={handleLaunchQuickSession}
            disabled={!quickText.trim()}
          >
            <Play size={18} />
            <span>Start Quick Memorise</span>
          </button>
        </div>
      )}
    </div>
  );
}
