import { Rating } from "./fsrs";
import type { CardMemorizeData } from "./db/types";

export type CardKnowledgeTier = "new" | "struggling" | "developing" | "strong";

export interface MemorizeCardSnapshot {
  id: string;
  state?: number | null;
  stability?: number | null;
  difficulty?: number | null;
  reps?: number | null;
  lapses?: number | null;
  last_review?: string | null;
  next_review?: string | null;
  memorize_data?: string | null;
}

export interface CardKnowledgeClassification {
  tier: CardKnowledgeTier;
  /** Live 0..100 proficiency combining word-for-word mastery & FSRS forgetting curve */
  effectiveMastery: number;
  /** Higher score = higher urgency to study first in Smart Priority order (0..100+) */
  priorityScore: number;
  /** Live FSRS retrievability R(t, S) in [0, 1] (0 for brand-new unreviewed cards) */
  retrievability: number;
  memorizeData: CardMemorizeData | null;
}

export interface MemorizeAttemptInput {
  /** Number of hints / peeks / reveals used on this card attempt (typos do NOT count!) */
  hintsUsed: number;
  /** True only if numeric maxAttempts was exhausted before completing the card */
  failedMaxAttempts?: boolean;
  /** True when user clicked 'I Know This' to retire a well-known card immediately */
  knownShortcut?: boolean;
  /** Highest Vanishing Ladder level (1..6) completed on this attempt */
  scaffoldLevelCompleted?: 1 | 2 | 3 | 4 | 5 | 6;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function clampScaffoldLevel(
  v: unknown,
  fallback: 1 | 2 | 3 | 4 | 5 | 6 = 1
): 1 | 2 | 3 | 4 | 5 | 6 {
  if (v === 1 || v === 2 || v === 3 || v === 4 || v === 5 || v === 6) return v;
  return fallback;
}

export function parseMemorizeData(raw?: string | null): CardMemorizeData | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== "object") return null;
    const masteryScore =
      typeof p.masteryScore === "number" && Number.isFinite(p.masteryScore)
        ? clamp(Math.round(p.masteryScore), 0, 100)
        : 0;
    const cleanStreak =
      typeof p.cleanStreak === "number" && Number.isFinite(p.cleanStreak)
        ? Math.max(0, Math.round(p.cleanStreak))
        : 0;
    const totalReps =
      typeof p.totalReps === "number" && Number.isFinite(p.totalReps)
        ? Math.max(0, Math.round(p.totalReps))
        : 0;
    const hintedReps =
      typeof p.hintedReps === "number" && Number.isFinite(p.hintedReps)
        ? Math.max(0, Math.round(p.hintedReps))
        : 0;
    const bestScaffoldLevel = clampScaffoldLevel(p.bestScaffoldLevel, 1);
    const lastOutcome =
      p.lastOutcome === "clean" ||
      p.lastOutcome === "known_shortcut" ||
      p.lastOutcome === "hinted" ||
      p.lastOutcome === "failed"
        ? p.lastOutcome
        : "clean";
    const lastMemorizeAt =
      typeof p.lastMemorizeAt === "string" && p.lastMemorizeAt
        ? p.lastMemorizeAt
        : new Date(0).toISOString();

    return {
      masteryScore,
      cleanStreak,
      totalReps,
      hintedReps,
      bestScaffoldLevel,
      lastOutcome,
      lastMemorizeAt,
    };
  } catch {
    return null;
  }
}

export function serializeMemorizeData(data: CardMemorizeData): string {
  return JSON.stringify(data);
}

/**
 * Computes live FSRS-4.5 power-law retrievability R(t, S) in [0, 1].
 * R(t, S) = (1 + (19/81) * (elapsedDays / S))^(-0.5)
 */
export function computeLiveRetrievability(
  card: MemorizeCardSnapshot,
  now: Date = new Date()
): number {
  const stability = card.stability ?? 0;
  if (stability <= 0 || !card.last_review) {
    return 0;
  }
  const lastMs = new Date(card.last_review).getTime();
  if (!Number.isFinite(lastMs)) return 0;
  const elapsedDays = Math.max(0, (now.getTime() - lastMs) / 86_400_000);
  const r = Math.pow(1 + (19 / 81) * (elapsedDays / stability), -0.5);
  return clamp(r, 0, 1);
}

/**
 * Classifies a flashcard's real-time word-for-word mastery & urgency without the
 * legacy "lapses > 0 forever struggling" bug.
 */
export function classifyCardKnowledge(
  card: MemorizeCardSnapshot,
  now: Date = new Date()
): CardKnowledgeClassification {
  const mem = parseMemorizeData(card.memorize_data);
  const state = card.state ?? 0;
  const reps = card.reps ?? 0;
  const stability = card.stability ?? 0;
  const difficulty = card.difficulty ?? 0;
  const retrievability = computeLiveRetrievability(card, now);

  const isBrandNew = !mem && state === 0 && reps === 0 && !card.last_review;
  if (isBrandNew) {
    return {
      tier: "new",
      effectiveMastery: 0,
      priorityScore: 86,
      retrievability: 0,
      memorizeData: null,
    };
  }

  let effectiveMastery = 0;
  if (mem) {
    if (stability > 0 && card.last_review) {
      // Blend stored active-recall mastery with live FSRS retention decay
      effectiveMastery = Math.round(mem.masteryScore * (0.62 + 0.38 * retrievability));
    } else {
      // Gentle time decay from lastMemorizeAt when FSRS updates were turned off
      const memMs = new Date(mem.lastMemorizeAt).getTime();
      const daysSinceMem = Number.isFinite(memMs)
        ? Math.max(0, (now.getTime() - memMs) / 86_400_000)
        : 0;
      const decayFactor = Math.pow(1 + daysSinceMem / 21, -0.35);
      effectiveMastery = Math.round(mem.masteryScore * (0.65 + 0.35 * decayFactor));
    }
  } else {
    // Card was only reviewed passively via flashcard flip (never word-for-word in Memorise yet)
    const passiveBase = retrievability > 0 ? retrievability : 0.7;
    const diffPenalty = difficulty > 0 ? (difficulty - 1) * 3.2 : 12;
    effectiveMastery = clamp(Math.round(passiveBase * (85 - diffPenalty)), 15, 68);
  }
  effectiveMastery = clamp(effectiveMastery, 0, 100);

  const isDueByTimestamp = card.next_review
    ? new Date(card.next_review).getTime() <= now.getTime()
    : false;

  const isStruggling =
    (mem !== null &&
      (mem.lastOutcome === "hinted" ||
        mem.lastOutcome === "failed" ||
        mem.masteryScore < 55 ||
        effectiveMastery < 52)) ||
    state === 1 || // Learning
    state === 3 || // Relearning
    (stability > 0 && retrievability < 0.80) ||
    (!mem && difficulty >= 7.0 && stability < 7);

  if (isStruggling) {
    // Lower effectiveMastery & overdue status push priority highest (90..115)
    const urgencyBoost = isDueByTimestamp ? 8 : 0;
    const priorityScore = clamp(108 - Math.round(effectiveMastery * 0.4) + urgencyBoost, 88, 120);
    return {
      tier: "struggling",
      effectiveMastery,
      priorityScore,
      retrievability,
      memorizeData: mem,
    };
  }

  const isStrong =
    mem !== null &&
    mem.cleanStreak >= 2 &&
    effectiveMastery >= 80 &&
    (stability === 0 || retrievability >= 0.80);

  if (isStrong) {
    const dueNudge = isDueByTimestamp ? 14 : 0;
    const priorityScore = clamp(Math.round((100 - effectiveMastery) * 0.9) + dueNudge, 2, 38);
    return {
      tier: "strong",
      effectiveMastery,
      priorityScore,
      retrievability,
      memorizeData: mem,
    };
  }

  // Developing (55..79% or 1st clean recall or passive-only review)
  const dueNudge = isDueByTimestamp ? 12 : 0;
  const unverifiedInMemorizeBoost = !mem ? 10 : 0;
  const priorityScore = clamp(
    Math.round(84 - effectiveMastery * 0.45) + dueNudge + unverifiedInMemorizeBoost,
    40,
    84
  );

  return {
    tier: "developing",
    effectiveMastery,
    priorityScore,
    retrievability,
    memorizeData: mem,
  };
}

/**
 * Auto-selects the starting Vanishing Ladder level (1..6) for a card based on its active-recall mastery.
 * Weak/new cards receive full scaffolding; well-known cards jump directly to high-recall verification.
 */
export function recommendStartingScaffoldLevel(
  card: MemorizeCardSnapshot | undefined | null,
  baseLevel: 1 | 2 | 3 | 4 | 5 | 6 = 1,
  adaptiveEnabled: boolean = true
): 1 | 2 | 3 | 4 | 5 | 6 {
  if (!adaptiveEnabled || !card) {
    return baseLevel;
  }
  const info = classifyCardKnowledge(card);
  if (info.tier === "new") {
    return baseLevel;
  }
  if (info.tier === "struggling") {
    if (info.memorizeData && info.effectiveMastery >= 40) {
      return clampScaffoldLevel(Math.max(baseLevel, 2), baseLevel);
    }
    return baseLevel;
  }
  if (info.tier === "developing") {
    const rec = info.effectiveMastery >= 68 ? 4 : 3;
    return clampScaffoldLevel(Math.max(baseLevel, rec), 3);
  }
  // 'strong' -> fast high-recall verification at Level 5 (Ghost) or Level 6 (Blind Ghost)
  if (info.memorizeData && info.memorizeData.bestScaffoldLevel >= 6 && info.memorizeData.cleanStreak >= 3) {
    return 6;
  }
  return clampScaffoldLevel(Math.max(baseLevel, 5), 5);
}

/**
 * Sorts cards by Smart Priority (struggling & overdue first -> new -> developing -> strong),
 * adding a tiny deterministic-safe jitter (+/- 2.5 pts) so cards at identical scores vary naturally.
 */
export function sortCardsBySmartPriority<T extends MemorizeCardSnapshot>(
  items: T[],
  now: Date = new Date()
): T[] {
  const decorated = items.map((item) => {
    const info = classifyCardKnowledge(item, now);
    const jitter = (Math.random() - 0.5) * 4;
    return {
      item,
      sortKey: info.priorityScore + jitter,
    };
  });
  decorated.sort((a, b) => b.sortKey - a.sortKey);
  return decorated.map((d) => d.item);
}

/**
 * Computes updated CardMemorizeData, FSRS Rating, and 0..100 history score from a single card attempt.
 * Honors the strict No-Hint Recall Rule: completing a card with 0 hints counts as remembered regardless of typos!
 */
export function computeNextMemorizeDataAndRating(
  prevRaw: string | null | undefined,
  attempt: MemorizeAttemptInput,
  nowIso: string = new Date().toISOString()
): {
  nextData: CardMemorizeData;
  fsrsRating: Rating;
  historyScore: number;
  isCleanRecall: boolean;
} {
  const prev = parseMemorizeData(prevRaw);
  const prevScore = prev?.masteryScore ?? 0;
  const prevStreak = prev?.cleanStreak ?? 0;
  const prevTotal = prev?.totalReps ?? 0;
  const prevHinted = prev?.hintedReps ?? 0;
  const prevBestLvl = prev?.bestScaffoldLevel ?? 1;
  const completedLvl = clampScaffoldLevel(attempt.scaffoldLevelCompleted, prevBestLvl);

  // Case 1: Explicit 'I Know This' shortcut -> immediate mastery retirement
  if (attempt.knownShortcut) {
    const nextStreak = prevStreak + 1;
    const nextScore = clamp(Math.max(prevScore, 80) + 14, 80, 100);
    return {
      nextData: {
        masteryScore: nextScore,
        cleanStreak: nextStreak,
        totalReps: prevTotal + 1,
        hintedReps: prevHinted,
        bestScaffoldLevel: 6,
        lastOutcome: "known_shortcut",
        lastMemorizeAt: nowIso,
      },
      fsrsRating: Rating.Easy,
      historyScore: 100,
      isCleanRecall: true,
    };
  }

  const hints = Math.max(0, Math.round(attempt.hintsUsed || 0));
  const failedMax = Boolean(attempt.failedMaxAttempts);

  // Case 2: 0 Hints & completed -> Remembered cleanly (regardless of any typos!)
  if (hints === 0 && !failedMax) {
    const nextStreak = prevStreak + 1;
    let nextScore: number;
    if (!prev) {
      nextScore = completedLvl >= 5 ? 86 : 78;
    } else if (nextStreak === 1) {
      nextScore = Math.max(72, Math.round(prevScore * 0.45 + 48));
    } else if (nextStreak === 2) {
      nextScore = Math.max(85, Math.round(prevScore * 0.4 + 56));
    } else {
      nextScore = Math.max(92, Math.round(prevScore * 0.35 + 65));
    }
    nextScore = clamp(nextScore, 0, 100);

    const fsrsRating =
      prev && prev.cleanStreak >= 2 && prev.masteryScore >= 82
        ? Rating.Easy
        : Rating.Good;

    return {
      nextData: {
        masteryScore: nextScore,
        cleanStreak: nextStreak,
        totalReps: prevTotal + 1,
        hintedReps: prevHinted,
        bestScaffoldLevel: clampScaffoldLevel(Math.max(prevBestLvl, completedLvl), 6),
        lastOutcome: "clean",
        lastMemorizeAt: nowIso,
      },
      fsrsRating,
      historyScore: nextScore,
      isCleanRecall: true,
    };
  }

  // Case 3: Heavy struggle (3+ hints OR exhausted maxAttempts without completing)
  if (hints >= 3 || failedMax) {
    const base = prev ? prevScore : 30;
    const nextScore = clamp(Math.round(base * 0.35 + 10), 8, 35);
    return {
      nextData: {
        masteryScore: nextScore,
        cleanStreak: 0,
        totalReps: prevTotal + 1,
        hintedReps: prevHinted + 1,
        bestScaffoldLevel: prevBestLvl,
        lastOutcome: failedMax ? "failed" : "hinted",
        lastMemorizeAt: nowIso,
      },
      fsrsRating: Rating.Again,
      historyScore: 20,
      isCleanRecall: false,
    };
  }

  // Case 4: Mild struggle (1–2 hints used to complete card)
  const base = prev ? prevScore : 42;
  const nextScore = clamp(Math.round(base * 0.5 + 22), 20, 54);
  return {
    nextData: {
      masteryScore: nextScore,
      cleanStreak: 0,
      totalReps: prevTotal + 1,
      hintedReps: prevHinted + 1,
      bestScaffoldLevel: prevBestLvl,
      lastOutcome: "hinted",
      lastMemorizeAt: nowIso,
    },
    fsrsRating: Rating.Hard,
    historyScore: 52,
    isCleanRecall: false,
  };
}

export function getMasteryBadgeMeta(card?: MemorizeCardSnapshot | null): {
  label: string;
  bg: string;
  color: string;
} {
  if (!card) {
    return { label: "New", bg: "rgba(99, 102, 241, 0.12)", color: "#6366f1" };
  }
  const info = classifyCardKnowledge(card);
  if (info.tier === "new") {
    return { label: "✨ New", bg: "rgba(99, 102, 241, 0.13)", color: "#6366f1" };
  }
  if (info.tier === "struggling") {
    return {
      label: `⚠️ Focus · ${info.effectiveMastery}%`,
      bg: "rgba(239, 68, 68, 0.13)",
      color: "var(--danger-color)",
    };
  }
  if (info.tier === "strong") {
    return {
      label: `✓ Strong · ${info.effectiveMastery}%`,
      bg: "rgba(16, 185, 129, 0.14)",
      color: "var(--success-color)",
    };
  }
  return {
    label: `Developing · ${info.effectiveMastery}%`,
    bg: "rgba(245, 158, 11, 0.14)",
    color: "var(--warning-color)",
  };
}
