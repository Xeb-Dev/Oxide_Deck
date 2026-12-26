import { sounds } from "../utils/soundEffects";

/**
 * Memorize Session Settings Service
 * Manages persistent preferences for Memorise mode sessions across all entry points.
 */

export type FocusScopeType = 'all' | 'unlearned_and_struggling' | 'struggling_only' | 'new_only';
export type CardOrderType = 'smart_priority' | 'original' | 'shuffled' | 'hardest_first';
export type RequeueStrategyType = 'round_waves' | 'wide_spaced';
export type CardLimitType = 'all' | 5 | 10 | 15 | 20 | number;
export type PromptSideType = 'front_to_back' | 'back_to_front' | 'random';
export type TimerModeType = 'none' | 'stopwatch' | 'countdown';

export type KeywordSubModeType = 'scramble' | 'vanishing' | 'diff-racer';
export type TextChunkSizeType = 'sentence' | 'paragraph' | 'full';
export type TranslationSubModeType = 'match-grid' | 'spelling-builder' | 'bidirectional';
export type TranslationDirectionType = 'source_to_target' | 'target_to_source' | 'mixed';

export interface MemorizeSessionSettings {
  // Focus & Adaptive Mastery
  focusScope: FocusScopeType;
  adaptiveMastery: boolean;
  requeueStrategy: RequeueStrategyType;
  adaptiveScaffolding: boolean;
  updateSpacedRepetition: boolean;
  masteryTarget: 1 | 2;

  // Queue & Scope
  cardOrder: CardOrderType;
  cardLimit: CardLimitType;
  customCardLimit?: number;
  promptSide: PromptSideType;

  // Timer & Pacing
  timerMode: TimerModeType;
  countdownSeconds: number;

  // Strictness & Rules
  forgivingAccents: boolean;
  ignorePunctuation: boolean;
  caseSensitive: boolean;
  firstLetterSpeed: boolean;

  // Audio & TTS
  soundEffects: boolean;
  autoPronounce: boolean;
  speechRate: 0.75 | 1.0 | 1.25;

  // Method specific: Keywords
  keywordSubMode: KeywordSubModeType;
  startingVanishingLevel: 1 | 2 | 3 | 4 | 5 | 6;

  // Method specific: Texts
  chunkSize: TextChunkSizeType;
  textInitialLevel: 1 | 2 | 3 | 4 | 5 | 6;

  // Method specific: Translations
  translationSubMode: TranslationSubModeType;
  translationDirection: TranslationDirectionType;

  // Assistance & Extreme Mode
  allowHints: boolean;
  maxAttempts: 'unlimited' | 3 | 1;
  extremeMode: boolean;
  extremeSimilarityThreshold: 70 | 80 | 90 | 95;
}

export const DEFAULT_MEMORIZE_SETTINGS: MemorizeSessionSettings = {
  // Focus & Adaptive Mastery
  focusScope: 'unlearned_and_struggling',
  adaptiveMastery: true,
  requeueStrategy: 'round_waves',
  adaptiveScaffolding: true,
  updateSpacedRepetition: true,
  masteryTarget: 1,

  // Queue & Scope
  cardOrder: 'smart_priority',
  cardLimit: 'all',
  customCardLimit: 10,
  promptSide: 'front_to_back',

  // Timer & Pacing
  timerMode: 'none',
  countdownSeconds: 60,

  // Strictness & Rules
  forgivingAccents: true,
  ignorePunctuation: true,
  caseSensitive: false,
  firstLetterSpeed: false,

  // Audio & TTS
  soundEffects: true,
  autoPronounce: false,
  speechRate: 1.0,

  // Method specific: Keywords
  keywordSubMode: 'scramble',
  startingVanishingLevel: 1,

  // Method specific: Texts
  chunkSize: 'sentence',
  textInitialLevel: 1,

  // Method specific: Translations
  translationSubMode: 'match-grid',
  translationDirection: 'source_to_target',

  // Assistance & Extreme Mode
  allowHints: true,
  maxAttempts: 'unlimited',
  extremeMode: false,
  extremeSimilarityThreshold: 80,
};

const STORAGE_KEY = 'oxide_deck_memorize_settings';

function pickEnum<T extends string | number>(val: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(val as T) ? (val as T) : fallback;
}

function pickBool(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function pickBoundedNumber(val: unknown, min: number, max: number, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? Math.min(max, Math.max(min, Math.round(val))) : fallback;
}

export function sanitizeMemorizeSettings(raw: unknown): MemorizeSessionSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_MEMORIZE_SETTINGS };
  }
  const p = raw as Record<string, unknown>;
  const d = DEFAULT_MEMORIZE_SETTINGS;

  const rawLimit = p.cardLimit;
  const cardLimit: CardLimitType =
    rawLimit === 'all'
      ? 'all'
      : typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.round(rawLimit)
      : d.cardLimit;

  return {
    focusScope: pickEnum(p.focusScope, ['all', 'unlearned_and_struggling', 'struggling_only', 'new_only'] as const, d.focusScope),
    adaptiveMastery: pickBool(p.adaptiveMastery, d.adaptiveMastery),
    requeueStrategy: pickEnum(p.requeueStrategy, ['round_waves', 'wide_spaced'] as const, d.requeueStrategy),
    adaptiveScaffolding: pickBool(p.adaptiveScaffolding, d.adaptiveScaffolding),
    updateSpacedRepetition: pickBool(p.updateSpacedRepetition, d.updateSpacedRepetition),
    masteryTarget: pickEnum(p.masteryTarget, [1, 2] as const, d.masteryTarget),

    cardOrder: pickEnum(p.cardOrder, ['smart_priority', 'original', 'shuffled', 'hardest_first'] as const, d.cardOrder),
    cardLimit,
    customCardLimit: pickBoundedNumber(p.customCardLimit, 1, 500, d.customCardLimit ?? 10),
    promptSide: pickEnum(p.promptSide, ['front_to_back', 'back_to_front', 'random'] as const, d.promptSide),

    timerMode: pickEnum(p.timerMode, ['none', 'stopwatch', 'countdown'] as const, d.timerMode),
    countdownSeconds: pickBoundedNumber(p.countdownSeconds, 5, 3600, d.countdownSeconds),

    forgivingAccents: pickBool(p.forgivingAccents, d.forgivingAccents),
    ignorePunctuation: pickBool(p.ignorePunctuation, d.ignorePunctuation),
    caseSensitive: pickBool(p.caseSensitive, d.caseSensitive),
    firstLetterSpeed: pickBool(p.firstLetterSpeed, d.firstLetterSpeed),

    soundEffects: pickBool(p.soundEffects, d.soundEffects),
    autoPronounce: pickBool(p.autoPronounce, d.autoPronounce),
    speechRate: pickEnum(p.speechRate, [0.75, 1.0, 1.25] as const, d.speechRate),

    keywordSubMode: pickEnum(p.keywordSubMode, ['scramble', 'vanishing', 'diff-racer'] as const, d.keywordSubMode),
    startingVanishingLevel: pickEnum(p.startingVanishingLevel, [1, 2, 3, 4, 5, 6] as const, d.startingVanishingLevel),

    chunkSize: pickEnum(p.chunkSize, ['sentence', 'paragraph', 'full'] as const, d.chunkSize),
    textInitialLevel: pickEnum(p.textInitialLevel, [1, 2, 3, 4, 5, 6] as const, d.textInitialLevel),

    translationSubMode: pickEnum(p.translationSubMode, ['match-grid', 'spelling-builder', 'bidirectional'] as const, d.translationSubMode),
    translationDirection: pickEnum(p.translationDirection, ['source_to_target', 'target_to_source', 'mixed'] as const, d.translationDirection),

    allowHints: pickBool(p.allowHints, d.allowHints),
    maxAttempts: pickEnum(p.maxAttempts, ['unlimited', 3, 1] as const, d.maxAttempts),
    extremeMode: pickBool(p.extremeMode, d.extremeMode),
    extremeSimilarityThreshold: pickEnum(p.extremeSimilarityThreshold, [70, 80, 90, 95] as const, d.extremeSimilarityThreshold),
  };
}

/**
 * Load saved settings from localStorage, falling back to default values.
 */
export function loadMemorizeSettings(): MemorizeSessionSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MEMORIZE_SETTINGS };
    const parsed = JSON.parse(raw);
    const sanitized = sanitizeMemorizeSettings(parsed);
    sounds.setMuted(!sanitized.soundEffects);
    return sanitized;
  } catch (e) {
    console.warn('Failed to parse memorize settings from localStorage:', e);
    return { ...DEFAULT_MEMORIZE_SETTINGS };
  }
}

/**
 * Save updated settings to localStorage.
 */
export function saveMemorizeSettings(
  updates: Partial<MemorizeSessionSettings>
): MemorizeSessionSettings {
  try {
    const current = loadMemorizeSettings();
    const updated = sanitizeMemorizeSettings({ ...current, ...updates });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    sounds.setMuted(!updated.soundEffects);
    return updated;
  } catch (e) {
    console.warn('Failed to save memorize settings to localStorage:', e);
    const fallback = sanitizeMemorizeSettings({ ...DEFAULT_MEMORIZE_SETTINGS, ...updates });
    sounds.setMuted(!fallback.soundEffects);
    return fallback;
  }
}

/**
 * Reset all settings back to default.
 */
export function resetMemorizeSettings(): MemorizeSessionSettings {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    console.warn('Failed to clear memorize settings from localStorage:', e);
  }
  const defaults = { ...DEFAULT_MEMORIZE_SETTINGS };
  sounds.setMuted(!defaults.soundEffects);
  return defaults;
}
