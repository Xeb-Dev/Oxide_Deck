import { useState, useMemo, useEffect } from "react";
import {
  X,
  RotateCcw,
  Play,
  Brain,
  Languages,
  FileText,
  Target,
  Clock,
  Sliders,
  Volume2,
  Sparkles,
  Zap,
  Flame,
  Shuffle,
  ArrowLeftRight,
} from "lucide-react";
import { Flashcard } from "../../services/db";
import { classifyCardKnowledge } from "../../services/memorizeMastery";
import { MemorizeModeType } from "./MemorizeLauncher";
import {
  MemorizeSessionSettings,
  DEFAULT_MEMORIZE_SETTINGS,
  saveMemorizeSettings,
} from "../../services/memorizeSettings";
import {
  VANISHING_LADDER_LEVELS,
  VANISHING_LADDER_LABELS,
  VANISHING_LADDER_DESCRIPTIONS,
} from "../../utils/memorizeDiff";

interface MemorizeConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStart: (settings: MemorizeSessionSettings, mode: MemorizeModeType) => void;
  title: string;
  totalAvailableItems: number;
  deckCards?: Flashcard[];
  initialMode: MemorizeModeType;
  initialSettings: MemorizeSessionSettings;
}

type TabType = "scope" | "timer" | "rules" | "audio" | "method";

export default function MemorizeConfigModal({
  isOpen,
  onClose,
  onStart,
  title,
  totalAvailableItems,
  deckCards = [],
  initialMode,
  initialSettings,
}: MemorizeConfigModalProps) {
  const [activeTab, setActiveTab] = useState<TabType>("scope");
  const [selectedMode, setSelectedMode] = useState<MemorizeModeType>(initialMode);
  const [settings, setSettings] = useState<MemorizeSessionSettings>(initialSettings);

  const isQuickPassage = !deckCards || deckCards.length === 0;

  useEffect(() => {
    if (isOpen) {
      setSelectedMode(initialMode);
      setSettings(initialSettings);
    }
  }, [isOpen, initialMode, initialSettings]);

  // Calculate live active-recall knowledge tiers (New, Struggling/Due, Developing, Strong)
  const stats = useMemo(() => {
    if (!deckCards || deckCards.length === 0) {
      return { unlearnedCount: 0, strugglingCount: 0, developingCount: 0, masteredCount: 0 };
    }
    let unlearned = 0;
    let struggling = 0;
    let developing = 0;
    let mastered = 0;
    const now = new Date();

    deckCards.forEach((card) => {
      const info = classifyCardKnowledge(card, now);
      if (info.tier === "new") {
        unlearned++;
      } else if (info.tier === "struggling") {
        struggling++;
      } else if (info.tier === "developing") {
        developing++;
      } else {
        mastered++;
      }
    });

    return {
      unlearnedCount: unlearned,
      strugglingCount: struggling,
      developingCount: developing,
      masteredCount: mastered,
    };
  }, [deckCards]);

  if (!isOpen) return null;

  const updateSetting = <K extends keyof MemorizeSessionSettings>(
    key: K,
    value: MemorizeSessionSettings[K]
  ) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      saveMemorizeSettings(next);
      return next;
    });
  };

  const handleResetDefaults = () => {
    setSettings(DEFAULT_MEMORIZE_SETTINGS);
    saveMemorizeSettings(DEFAULT_MEMORIZE_SETTINGS);
  };

  const handleStartSession = () => {
    saveMemorizeSettings(settings);
    onStart(settings, selectedMode);
  };

  // Determine effective item count preview based on scope and limit
  const previewItemCount = () => {
    let baseCount = totalAvailableItems;
    if (deckCards.length > 0) {
      if (settings.focusScope === "unlearned_and_struggling") {
        const activeTarget = stats.unlearnedCount + stats.strugglingCount + stats.developingCount;
        baseCount = activeTarget > 0 ? activeTarget : totalAvailableItems;
      } else if (settings.focusScope === "struggling_only") {
        baseCount = stats.strugglingCount > 0 ? stats.strugglingCount : totalAvailableItems;
      } else if (settings.focusScope === "new_only") {
        baseCount = stats.unlearnedCount > 0 ? stats.unlearnedCount : totalAvailableItems;
      }
    }

    if (settings.cardLimit !== "all") {
      const limit =
        typeof settings.cardLimit === "number"
          ? settings.cardLimit
          : settings.customCardLimit || 10;
      return Math.min(baseCount, limit);
    }
    return baseCount;
  };

  return (
    <div className="memorize-modal-overlay" onClick={onClose} role="dialog" aria-modal="true">
      <div className="memorize-config-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="config-modal-header">
          <div className="config-header-titles">
            <div className="config-modal-badge">
              <Sparkles size={13} />
              Session Configuration
            </div>
            <h2 className="config-modal-title">{title}</h2>
            <p className="config-modal-subtitle">
              Configure your practice preferences. Settings are remembered automatically.
            </p>
          </div>
          <button className="config-close-btn" onClick={onClose} aria-label="Close modal">
            <X size={18} />
          </button>
        </div>

        {/* Method Mode Selector Pills */}
        <div className="config-mode-selector-bar">
          <span className="config-mode-label">Method:</span>
          <div className="config-mode-pills">
            <button
              type="button"
              className={`config-mode-pill ${selectedMode === "keywords" ? "active" : ""}`}
              onClick={() => setSelectedMode("keywords")}
            >
              <Target size={14} /> Word-for-Word
            </button>
            <button
              type="button"
              className={`config-mode-pill ${selectedMode === "texts" ? "active" : ""}`}
              onClick={() => setSelectedMode("texts")}
            >
              <FileText size={14} /> Text Passage
            </button>
            <button
              type="button"
              className={`config-mode-pill ${selectedMode === "translations" ? "active" : ""}`}
              onClick={() => setSelectedMode("translations")}
            >
              <Languages size={14} /> Translation Rush
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="config-tab-bar">
          <button
            type="button"
            className={`config-tab-btn ${activeTab === "scope" ? "active" : ""}`}
            onClick={() => setActiveTab("scope")}
          >
            <Target size={15} />
            Focus & Scope
          </button>
          <button
            type="button"
            className={`config-tab-btn ${activeTab === "timer" ? "active" : ""}`}
            onClick={() => setActiveTab("timer")}
          >
            <Clock size={15} />
            Timer & Pacing
          </button>
          <button
            type="button"
            className={`config-tab-btn ${activeTab === "rules" ? "active" : ""}`}
            onClick={() => setActiveTab("rules")}
          >
            <Sliders size={15} />
            Rules & Strictness
          </button>
          <button
            type="button"
            className={`config-tab-btn ${activeTab === "audio" ? "active" : ""}`}
            onClick={() => setActiveTab("audio")}
          >
            <Volume2 size={15} />
            Audio & Speech
          </button>
          <button
            type="button"
            className={`config-tab-btn ${activeTab === "method" ? "active" : ""}`}
            onClick={() => setActiveTab("method")}
          >
            <Brain size={15} />
            Activity Setup
          </button>
        </div>

        {/* Tab Body */}
        <div className="config-modal-body">
          {/* TAB 1: FOCUS & SCOPE */}
          {activeTab === "scope" && (
            <div className="config-panel">
              {/* Focus Priority Setting */}
              <div className="config-section">
                <div className="config-section-header">
                  <div className="config-section-title">
                    <Zap size={16} style={{ color: "var(--accent-color)" }} />
                    Learning Focus
                  </div>
                  <span className="config-section-hint">
                    Choose what material to prioritize in this session
                  </span>
                </div>
                <div className="segmented-pill-group">
                  <button
                    type="button"
                    className={`segmented-pill ${settings.focusScope === "all" ? "active" : ""}`}
                    onClick={() => updateSetting("focusScope", "all")}
                  >
                    All Cards ({totalAvailableItems})
                  </button>
                  <button
                    type="button"
                    className={`segmented-pill ${
                      settings.focusScope === "unlearned_and_struggling" ? "active" : ""
                    }`}
                    onClick={() => updateSetting("focusScope", "unlearned_and_struggling")}
                  >
                    🎯 Unmastered & Due ({stats.unlearnedCount + stats.strugglingCount + stats.developingCount})
                  </button>
                  <button
                    type="button"
                    className={`segmented-pill ${
                      settings.focusScope === "struggling_only" ? "active" : ""
                    }`}
                    onClick={() => updateSetting("focusScope", "struggling_only")}
                  >
                    ⚠️ Struggling & Overdue ({stats.strugglingCount})
                  </button>
                  <button
                    type="button"
                    className={`segmented-pill ${settings.focusScope === "new_only" ? "active" : ""}`}
                    onClick={() => updateSetting("focusScope", "new_only")}
                  >
                    ✨ New / Unlearned ({stats.unlearnedCount})
                  </button>
                </div>
                <p className="config-field-note">
                  {settings.focusScope === "all" &&
                    "Includes all cards in the deck (ordered by Smart Priority when selected below)."}
                  {settings.focusScope === "unlearned_and_struggling" &&
                    "Focuses on new, struggling, overdue, and still-developing cards—skipping definitions you already know cold (falls back to full deck if all are strong)."}
                  {settings.focusScope === "struggling_only" &&
                    "Isolates cards where you recently needed hints, had low word-for-word mastery, or whose FSRS retention has decayed."}
                  {settings.focusScope === "new_only" &&
                    "Includes only brand new cards that have 0 reviews."}
                </p>
              </div>

              {/* Adaptive Mastery Loop */}
              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">Adaptive Mastery Loop (No-Hint Rule)</span>
                    <span className="config-toggle-desc">
                      Completing a card without using a Hint counts as remembered—regardless of typos.
                      Hinted cards are re-tested until recalled cleanly without hints.
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.adaptiveMastery}
                      onChange={(e) => updateSetting("adaptiveMastery", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>

                {settings.adaptiveMastery && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginTop: "8px" }}>
                    <div className="config-sub-setting">
                      <span className="config-sub-label">When Hinted Cards Reappear:</span>
                      <div className="segmented-pill-group small">
                        <button
                          type="button"
                          className={`segmented-pill ${
                            settings.requeueStrategy === "round_waves" ? "active" : ""
                          }`}
                          onClick={() => updateSetting("requeueStrategy", "round_waves")}
                        >
                          🌊 Round 2 Wave (After Unseen Cards)
                        </button>
                        <button
                          type="button"
                          className={`segmented-pill ${
                            settings.requeueStrategy === "wide_spaced" ? "active" : ""
                          }`}
                          onClick={() => updateSetting("requeueStrategy", "wide_spaced")}
                        >
                          📏 Wide Spaced Gap (6+ Cards Later)
                        </button>
                      </div>
                    </div>

                    <div className="config-sub-setting">
                      <span className="config-sub-label">Mastery Target:</span>
                      <div className="segmented-pill-group small">
                        <button
                          type="button"
                          className={`segmented-pill ${settings.masteryTarget === 1 ? "active" : ""}`}
                          onClick={() => updateSetting("masteryTarget", 1)}
                        >
                          1 No-Hint Recall
                        </button>
                        <button
                          type="button"
                          className={`segmented-pill ${settings.masteryTarget === 2 ? "active" : ""}`}
                          onClick={() => updateSetting("masteryTarget", 2)}
                        >
                          2 Consecutive No-Hint Recalls
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Auto-Adjust Starting Vanishing Ladder Level */}
              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">Adaptive Vanishing Ladder Level</span>
                    <span className="config-toggle-desc">
                      Automatically starts weak/new cards on lower Vanishing Ladder steps (Level 1–2) while jumping
                      well-known definitions straight to Ghost / Blind Ghost verification (Level 5–6).
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.adaptiveScaffolding}
                      onChange={(e) => updateSetting("adaptiveScaffolding", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>
              </div>

              {/* Spaced Repetition (FSRS) Integration */}
              {!isQuickPassage && (
                <div className="config-section">
                  <div className="config-toggle-row">
                    <div className="config-toggle-text">
                      <span className="config-toggle-label">Update Spaced Repetition (FSRS)</span>
                      <span className="config-toggle-desc">
                        Automatically record card recall ratings into your FSRS review schedule so
                        mastered cards advance on your Dashboard.
                      </span>
                    </div>
                    <label className="config-switch">
                      <input
                        type="checkbox"
                        checked={settings.updateSpacedRepetition}
                        onChange={(e) => updateSetting("updateSpacedRepetition", e.target.checked)}
                      />
                      <span className="config-slider"></span>
                    </label>
                  </div>
                </div>
              )}

              {/* Card Limit */}
              <div className="config-section">
                <div className="config-section-header">
                  <div className="config-section-title">Session Card Limit</div>
                  <span className="config-section-hint">Select batch size for quick study bursts</span>
                </div>
                <div className="segmented-pill-group">
                  {(["all", 5, 10, 15, 20] as const).map((limit) => (
                    <button
                      key={limit}
                      type="button"
                      className={`segmented-pill ${settings.cardLimit === limit ? "active" : ""}`}
                      onClick={() => updateSetting("cardLimit", limit)}
                    >
                      {limit === "all" ? "All Cards" : `${limit} Cards`}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`segmented-pill ${typeof settings.cardLimit === "number" && ![5, 10, 15, 20].includes(settings.cardLimit) ? "active" : ""}`}
                    onClick={() => updateSetting("cardLimit", settings.customCardLimit || 25)}
                  >
                    Custom
                  </button>
                </div>
                {typeof settings.cardLimit === "number" && ![5, 10, 15, 20].includes(settings.cardLimit) && (
                  <div className="config-custom-input-row" style={{ marginTop: "10px" }}>
                    <label style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                      Number of cards:
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={totalAvailableItems || 100}
                      className="notion-input"
                      style={{ width: "90px", padding: "4px 8px", fontSize: "0.85rem" }}
                      value={settings.customCardLimit || 10}
                      onChange={(e) => {
                        const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                        updateSetting("customCardLimit", val);
                        updateSetting("cardLimit", val);
                      }}
                    />
                  </div>
                )}
              </div>

              {/* Card Order & Direction */}
              <div className="config-grid-two">
                <div className="config-section">
                  <div className="config-section-title">Queue Order</div>
                  <div className="segmented-pill-group vertical">
                    <button
                      type="button"
                      className={`segmented-pill ${settings.cardOrder === "smart_priority" ? "active" : ""}`}
                      onClick={() => updateSetting("cardOrder", "smart_priority")}
                    >
                      🎯 Smart Priority (Weak & Due First)
                    </button>
                    <button
                      type="button"
                      className={`segmented-pill ${settings.cardOrder === "shuffled" ? "active" : ""}`}
                      onClick={() => updateSetting("cardOrder", "shuffled")}
                    >
                      <Shuffle size={13} /> Shuffled (Random)
                    </button>
                    <button
                      type="button"
                      className={`segmented-pill ${settings.cardOrder === "original" ? "active" : ""}`}
                      onClick={() => updateSetting("cardOrder", "original")}
                    >
                      📋 Original Deck Order
                    </button>
                    <button
                      type="button"
                      className={`segmented-pill ${settings.cardOrder === "hardest_first" ? "active" : ""}`}
                      onClick={() => updateSetting("cardOrder", "hardest_first")}
                    >
                      ⚡ Hardest Cards First
                    </button>
                  </div>
                </div>

                <div className="config-section">
                  <div className="config-section-title">Prompt Direction</div>
                  <div className="segmented-pill-group vertical">
                    <button
                      type="button"
                      className={`segmented-pill ${settings.promptSide === "front_to_back" ? "active" : ""}`}
                      onClick={() => updateSetting("promptSide", "front_to_back")}
                    >
                      Front &rarr; Back (Term &rarr; Def)
                    </button>
                    <button
                      type="button"
                      className={`segmented-pill ${settings.promptSide === "back_to_front" ? "active" : ""}`}
                      onClick={() => updateSetting("promptSide", "back_to_front")}
                    >
                      Back &rarr; Front (Def &rarr; Term)
                    </button>
                    <button
                      type="button"
                      className={`segmented-pill ${settings.promptSide === "random" ? "active" : ""}`}
                      onClick={() => updateSetting("promptSide", "random")}
                    >
                      <ArrowLeftRight size={13} /> Mixed Bidirectional
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: TIMER & PACING */}
          {activeTab === "timer" && (
            <div className="config-panel">
              <div className="config-section">
                <div className="config-section-header">
                  <div className="config-section-title">Pacing Mode</div>
                  <span className="config-section-hint">Select your target study atmosphere</span>
                </div>
                <div className="segmented-pill-group">
                  <button
                    type="button"
                    className={`segmented-pill ${settings.timerMode === "none" ? "active" : ""}`}
                    onClick={() => updateSetting("timerMode", "none")}
                  >
                    ☕ Relaxed (No Timer)
                  </button>
                  <button
                    type="button"
                    className={`segmented-pill ${settings.timerMode === "stopwatch" ? "active" : ""}`}
                    onClick={() => updateSetting("timerMode", "stopwatch")}
                  >
                    ⏱️ Stopwatch (Count-up)
                  </button>
                  <button
                    type="button"
                    className={`segmented-pill ${settings.timerMode === "countdown" ? "active" : ""}`}
                    onClick={() => updateSetting("timerMode", "countdown")}
                  >
                    ⏳ Countdown Sprint
                  </button>
                </div>
              </div>

              {settings.timerMode === "countdown" && (
                <div className="config-section">
                  <div className="config-section-title">Sprint Duration</div>
                  <div className="segmented-pill-group">
                    {[30, 60, 120, 300, 600].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        className={`segmented-pill ${settings.countdownSeconds === sec ? "active" : ""}`}
                        onClick={() => updateSetting("countdownSeconds", sec)}
                      >
                        {sec < 60 ? `${sec}s` : `${sec / 60}m`}
                      </button>
                    ))}
                  </div>
                  <p className="config-field-note">
                    A visual countdown bar will display at the top of the session. When the timer
                    expires, your session summary is presented with your completed score.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: RULES & STRICTNESS */}
          {activeTab === "rules" && (
            <div className="config-panel">
              <div
                className="config-section"
                style={{
                  border: settings.extremeMode
                    ? "1.5px solid rgba(225, 29, 72, 0.45)"
                    : undefined,
                  backgroundColor: settings.extremeMode
                    ? "rgba(225, 29, 72, 0.04)"
                    : undefined,
                  borderRadius: settings.extremeMode ? "10px" : undefined,
                  padding: settings.extremeMode ? "12px 14px" : undefined,
                }}
              >
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span
                      className="config-toggle-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                    >
                      <Flame
                        size={16}
                        style={{
                          color: settings.extremeMode
                            ? "var(--danger-color)"
                            : "var(--text-secondary)",
                        }}
                      />
                      Extreme Mode (Pure Blind Recall + Similarity Check)
                    </span>
                    <span className="config-toggle-desc">
                      Disables all tiles, blanks, word counts, and hints. Type the full definition
                      from scratch with zero assistance while the similarity algorithm scores how
                      closely your recall matches the target.
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.extremeMode}
                      onChange={(e) => updateSetting("extremeMode", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>

                {settings.extremeMode && (
                  <div className="config-sub-setting" style={{ marginTop: "12px" }}>
                    <span className="config-sub-label">Passing Similarity Threshold:</span>
                    <div className="segmented-pill-group small">
                      {([70, 80, 90, 95] as const).map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          className={`segmented-pill ${
                            settings.extremeSimilarityThreshold === pct ? "active" : ""
                          }`}
                          onClick={() => updateSetting("extremeSimilarityThreshold", pct)}
                        >
                          {pct === 70
                            ? "70% (Key Concepts)"
                            : pct === 80
                            ? "80% (Balanced)"
                            : pct === 90
                            ? "90% (Strict)"
                            : "95% (Near-Verbatim)"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">Forgiving Accents & Diacritics</span>
                    <span className="config-toggle-desc">
                      Treats letters like é, ñ, ü, ç as equal to e, n, u, c so you can type rapidly
                      on standard keyboards without switching layout.
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.forgivingAccents}
                      onChange={(e) => updateSetting("forgivingAccents", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>
              </div>

              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">Ignore Punctuation</span>
                    <span className="config-toggle-desc">
                      Ignores commas, periods, quotes, semicolons, and dashes during verbatim typing
                      and recall checks.
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.ignorePunctuation}
                      onChange={(e) => updateSetting("ignorePunctuation", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>
              </div>

              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">Exact Case Sensitivity</span>
                    <span className="config-toggle-desc">
                      Requires matching uppercase and lowercase letters (useful for German nouns,
                      chemical formulas, and coding symbols).
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.caseSensitive}
                      onChange={(e) => updateSetting("caseSensitive", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>
              </div>

              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">First-Letter Speed Drill (Orator Mode)</span>
                    <span className="config-toggle-desc">
                      Classical recitation technique: typing just the first letter of each target
                      word auto-completes and advances immediately for high-speed speech rehearsal.
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.firstLetterSpeed}
                      onChange={(e) => updateSetting("firstLetterSpeed", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>
              </div>

              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">Allow Hints & Peek Action</span>
                    <span className="config-toggle-desc">
                      Show hint button during practice to unmask obscured letters or display the
                      first character.
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.allowHints}
                      onChange={(e) => updateSetting("allowHints", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: AUDIO & TTS */}
          {activeTab === "audio" && (
            <div className="config-panel">
              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">Tactile Sound Effects</span>
                    <span className="config-toggle-desc">
                      Plays snappy UI chimes on keystrokes, correct tile placements, streaks, and
                      level completions.
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.soundEffects}
                      onChange={(e) => updateSetting("soundEffects", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>
              </div>

              <div className="config-section">
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span className="config-toggle-label">Auto-Pronounce Prompts (TTS)</span>
                    <span className="config-toggle-desc">
                      Automatically reads aloud each card prompt or translation word as it appears
                      using speech synthesis.
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.autoPronounce}
                      onChange={(e) => updateSetting("autoPronounce", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>

                {settings.autoPronounce && (
                  <div className="config-sub-setting" style={{ marginTop: "12px" }}>
                    <span className="config-sub-label">Speech Playback Rate:</span>
                    <div className="segmented-pill-group small">
                      {([0.75, 1.0, 1.25] as const).map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          className={`segmented-pill ${settings.speechRate === rate ? "active" : ""}`}
                          onClick={() => updateSetting("speechRate", rate)}
                        >
                          {rate === 1.0 ? "1.0x (Normal)" : `${rate}x`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: METHOD SPECIFIC */}
          {activeTab === "method" && (
            <div className="config-panel">
              <div
                className="config-section"
                style={{
                  border: settings.extremeMode
                    ? "1.5px solid rgba(225, 29, 72, 0.45)"
                    : undefined,
                  backgroundColor: settings.extremeMode
                    ? "rgba(225, 29, 72, 0.04)"
                    : undefined,
                  borderRadius: settings.extremeMode ? "10px" : undefined,
                  padding: settings.extremeMode ? "12px 14px" : undefined,
                }}
              >
                <div className="config-toggle-row">
                  <div className="config-toggle-text">
                    <span
                      className="config-toggle-label"
                      style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                    >
                      <Flame
                        size={16}
                        style={{
                          color: settings.extremeMode
                            ? "var(--danger-color)"
                            : "var(--text-secondary)",
                        }}
                      />
                      Extreme Mode (No-Help Definition Recall)
                    </span>
                    <span className="config-toggle-desc">
                      Overrides standard scaffolds so you type the entire definition with no hints or
                      word-length clues, graded by the similarity algorithm ({settings.extremeSimilarityThreshold}% target).
                    </span>
                  </div>
                  <label className="config-switch">
                    <input
                      type="checkbox"
                      checked={settings.extremeMode}
                      onChange={(e) => updateSetting("extremeMode", e.target.checked)}
                    />
                    <span className="config-slider"></span>
                  </label>
                </div>
              </div>

              {selectedMode === "keywords" && (
                <>
                  <div className="config-section">
                    <div className="config-section-title">Word-for-Word Practice Activity</div>
                    <div className="segmented-pill-group vertical">
                      <button
                        type="button"
                        className={`segmented-pill ${settings.keywordSubMode === "scramble" ? "active" : ""}`}
                        onClick={() => updateSetting("keywordSubMode", "scramble")}
                      >
                        <Shuffle size={14} /> Tile Jumble (Arrange tiles into correct order)
                      </button>
                      <button
                        type="button"
                        className={`segmented-pill ${settings.keywordSubMode === "vanishing" ? "active" : ""}`}
                        onClick={() => updateSetting("keywordSubMode", "vanishing")}
                      >
                        👻 Vanishing Ladder (Progressive 6-step word fading)
                      </button>
                      <button
                        type="button"
                        className={`segmented-pill ${settings.keywordSubMode === "diff-racer" ? "active" : ""}`}
                        onClick={() => updateSetting("keywordSubMode", "diff-racer")}
                      >
                        ⚡ Diff Racer (Real-time typed verbatim recall)
                      </button>
                    </div>
                  </div>

                  <div className="config-section">
                    <div className="config-section-header">
                      <div className="config-section-title">Vanishing Ladder (Starting Level)</div>
                      <span className="config-section-hint">Choose which step of the Vanishing Ladder each card begins on</span>
                    </div>
                    <div className="segmented-pill-group">
                      {VANISHING_LADDER_LEVELS.map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          className={`segmented-pill ${settings.startingVanishingLevel === lvl ? "active" : ""}`}
                          onClick={() => updateSetting("startingVanishingLevel", lvl)}
                          title={VANISHING_LADDER_DESCRIPTIONS[lvl]}
                        >
                          {VANISHING_LADDER_LABELS[lvl]}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {selectedMode === "texts" && (
                <>
                  <div className="config-section">
                    <div className="config-section-title">Passage Chunk Size</div>
                    <div className="segmented-pill-group">
                      <button
                        type="button"
                        className={`segmented-pill ${settings.chunkSize === "sentence" ? "active" : ""}`}
                        onClick={() => updateSetting("chunkSize", "sentence")}
                      >
                        Sentence by Sentence
                      </button>
                      <button
                        type="button"
                        className={`segmented-pill ${settings.chunkSize === "paragraph" ? "active" : ""}`}
                        onClick={() => updateSetting("chunkSize", "paragraph")}
                      >
                        Paragraph by Paragraph
                      </button>
                      <button
                        type="button"
                        className={`segmented-pill ${settings.chunkSize === "full" ? "active" : ""}`}
                        onClick={() => updateSetting("chunkSize", "full")}
                      >
                        Full Passage at Once
                      </button>
                    </div>
                  </div>

                  <div className="config-section">
                    <div className="config-section-header">
                      <div className="config-section-title">Vanishing Ladder (Starting Level)</div>
                      <span className="config-section-hint">Choose which step of the Vanishing Ladder each passage begins on</span>
                    </div>
                    <div className="segmented-pill-group">
                      {VANISHING_LADDER_LEVELS.map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          className={`segmented-pill ${settings.textInitialLevel === lvl ? "active" : ""}`}
                          onClick={() => updateSetting("textInitialLevel", lvl)}
                          title={VANISHING_LADDER_DESCRIPTIONS[lvl]}
                        >
                          {VANISHING_LADDER_LABELS[lvl]}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {selectedMode === "translations" && (
                <>
                  <div className="config-section">
                    <div className="config-section-title">Translation Rush Mode</div>
                    <div className="segmented-pill-group vertical">
                      <button
                        type="button"
                        className={`segmented-pill ${settings.translationSubMode === "match-grid" ? "active" : ""}`}
                        onClick={() => updateSetting("translationSubMode", "match-grid")}
                      >
                        🧩 Tile Rush (Fast paired tile matching)
                      </button>
                      <button
                        type="button"
                        className={`segmented-pill ${settings.translationSubMode === "spelling-builder" ? "active" : ""}`}
                        onClick={() => updateSetting("translationSubMode", "spelling-builder")}
                      >
                        🔤 Spelling & Accent Builder (Letter-by-letter)
                      </button>
                      <button
                        type="button"
                        className={`segmented-pill ${settings.translationSubMode === "bidirectional" ? "active" : ""}`}
                        onClick={() => updateSetting("translationSubMode", "bidirectional")}
                      >
                        💡 Active Recall (Typed translation memory)
                      </button>
                    </div>
                  </div>

                  <div className="config-section">
                    <div className="config-section-title">Translation Direction</div>
                    <div className="segmented-pill-group">
                      <button
                        type="button"
                        className={`segmented-pill ${settings.translationDirection === "source_to_target" ? "active" : ""}`}
                        onClick={() => updateSetting("translationDirection", "source_to_target")}
                      >
                        Source &rarr; Target
                      </button>
                      <button
                        type="button"
                        className={`segmented-pill ${settings.translationDirection === "target_to_source" ? "active" : ""}`}
                        onClick={() => updateSetting("translationDirection", "target_to_source")}
                      >
                        Target &rarr; Source
                      </button>
                      <button
                        type="button"
                        className={`segmented-pill ${settings.translationDirection === "mixed" ? "active" : ""}`}
                        onClick={() => updateSetting("translationDirection", "mixed")}
                      >
                        Mixed
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="config-modal-footer">
          <button
            type="button"
            className="config-reset-btn"
            onClick={handleResetDefaults}
            title="Reset all settings to factory default"
          >
            <RotateCcw size={14} /> Reset Defaults
          </button>
          <div className="config-footer-actions">
            <button type="button" className="notion-btn secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="notion-btn primary config-start-btn"
              onClick={handleStartSession}
            >
              <Play size={15} fill="currentColor" />
              Start Memorising ({previewItemCount()}{" "}
              {isQuickPassage && selectedMode === "texts"
                ? "words"
                : selectedMode === "translations"
                ? "pairs"
                : "cards"})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
