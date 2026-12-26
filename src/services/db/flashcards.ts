import { getDB, generateUUID } from "./connection";
import type { Flashcard, DiagramData, DiagramLabel } from "./types";
import { cardFromRow, rowFromCard, getFSRS, ratingToScore, type Grade, type Rating } from "../fsrs";
import {
  computeNextMemorizeDataAndRating,
  serializeMemorizeData,
  type MemorizeAttemptInput,
} from "../memorizeMastery";
import { addRevisionHistory } from "./revisionHistory";
import { triggerBackgroundSyncIfEnabled } from "../syncEngine";

export function parseDiagramData(raw?: string | null): DiagramData {
  if (!raw) return { labels: [] };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.labels)) {
      const labels: DiagramLabel[] = parsed.labels
        .filter((l: any) => l && typeof l.text === "string")
        .map((l: any, idx: number) => ({
          id: typeof l.id === "string" && l.id ? l.id : `lbl-${idx + 1}`,
          number: idx + 1,
          text: l.text.trim(),
          box_2d:
            Array.isArray(l.box_2d) &&
            l.box_2d.length === 4 &&
            l.box_2d.every((n: any) => typeof n === "number" && Number.isFinite(n))
              ? (l.box_2d as [number, number, number, number])
              : null,
          ...(l.auto_filled ? { auto_filled: true } : {}),
        }));
      return { labels };
    }
  } catch (err) {
    console.warn("Failed to parse diagram_data JSON:", err);
  }
  return { labels: [] };
}

export function serializeDiagramData(data?: DiagramData | null): string | null {
  if (!data || !Array.isArray(data.labels) || data.labels.length === 0) {
    return null;
  }
  const normalized: DiagramData = {
    labels: data.labels.map((l, idx) => ({
      id: l.id || `lbl-${idx + 1}`,
      number: idx + 1,
      text: l.text.trim(),
      box_2d: l.box_2d || null,
      ...(l.auto_filled ? { auto_filled: true } : {}),
    })),
  };
  return JSON.stringify(normalized);
}

export async function getFlashcards(deckId: string): Promise<Flashcard[]> {
  const db = await getDB();
  return db.select<Flashcard[]>(
    "SELECT * FROM flashcards WHERE deck_id = $1 ORDER BY created_at DESC",
    [deckId]
  );
}

export async function getAllFlashcards(): Promise<Flashcard[]> {
  const db = await getDB();
  return db.select<Flashcard[]>("SELECT * FROM flashcards ORDER BY created_at DESC");
}

export async function createFlashcard(
  deckId: string,
  front: string,
  back: string,
  tags: string | null = "",
  imageUrl: string | null = null,
  frontImageUrl: string | null = null,
  backImageUrl: string | null = null,
  diagramData: string | null = null
): Promise<Flashcard> {
  const db = await getDB();
  const id = generateUUID();
  const now = new Date().toISOString();

  const fImg = frontImageUrl || imageUrl || null;
  const bImg = backImageUrl || null;

  await db.execute(
    "INSERT INTO flashcards (id, deck_id, front, back, tags, ease, interval_days, repetitions, next_review, created_at, stability, difficulty, state, reps, lapses, elapsed_days, scheduled_days, last_review, image_url, front_image_url, back_image_url, diagram_data) VALUES ($1, $2, $3, $4, $5, 2.5, 0, 0, $6, $7, 0, 0, 0, 0, 0, 0, 0, NULL, $8, $9, $10, $11)",
    [id, deckId, front, back, tags, now, now, fImg, fImg, bImg, diagramData]
  );
  triggerBackgroundSyncIfEnabled("new flashcard");
  return {
    id,
    deck_id: deckId,
    front,
    back,
    tags,
    ease: 2.5,
    interval_days: 0,
    repetitions: 0,
    next_review: now,
    created_at: now,
    stability: 0,
    difficulty: 0,
    state: 0,
    reps: 0,
    lapses: 0,
    elapsed_days: 0,
    scheduled_days: 0,
    last_review: null,
    image_url: fImg,
    front_image_url: fImg,
    back_image_url: bImg,
    diagram_data: diagramData,
  };
}

export async function updateFlashcard(
  id: string,
  front: string,
  back: string,
  tags: string | null,
  imageUrl: string | null = null,
  frontImageUrl: string | null = null,
  backImageUrl: string | null = null,
  diagramData?: string | null
): Promise<void> {
  const db = await getDB();
  const fImg = frontImageUrl || imageUrl || null;
  const bImg = backImageUrl || null;

  if (diagramData !== undefined) {
    await db.execute(
      "UPDATE flashcards SET front = $1, back = $2, tags = $3, image_url = $4, front_image_url = $5, back_image_url = $6, diagram_data = $7 WHERE id = $8",
      [front, back, tags, fImg, fImg, bImg, diagramData, id]
    );
  } else {
    await db.execute(
      "UPDATE flashcards SET front = $1, back = $2, tags = $3, image_url = $4, front_image_url = $5, back_image_url = $6 WHERE id = $7",
      [front, back, tags, fImg, fImg, bImg, id]
    );
  }
  triggerBackgroundSyncIfEnabled("update flashcard");
}

export async function deleteFlashcard(id: string): Promise<void> {
  const db = await getDB();
  await db.execute("DELETE FROM flashcards WHERE id = $1", [id]);
  triggerBackgroundSyncIfEnabled("delete flashcard");
}

export async function moveFlashcardToDeck(cardId: string, deckId: string): Promise<void> {
  const db = await getDB();
  await db.execute("UPDATE flashcards SET deck_id = $1 WHERE id = $2", [deckId, cardId]);
  triggerBackgroundSyncIfEnabled("move flashcard");
}

export interface ReviewResult {
  updatedCard: Flashcard;
  requeuedInSameSession: boolean;
}

// FSRS SPACED REPETITION ALGORITHM
// rating: 1=Again, 2=Hard, 3=Good, 4=Easy (ts-fsrs Rating enum)
export async function reviewFlashcard(id: string, rating: number): Promise<ReviewResult | null> {
  const db = await getDB();
  const cardResults = await db.select<Flashcard[]>("SELECT * FROM flashcards WHERE id = $1", [id]);
  if (cardResults.length === 0) return null;
  const row = cardResults[0];

  const f = await getFSRS(db);
  const card = cardFromRow(row);
  const now = new Date();
  const { card: updatedCard } = f.next(card, now, rating as Grade);
  const cols = rowFromCard(updatedCard);

  await db.execute(
    "UPDATE flashcards SET stability = $1, difficulty = $2, state = $3, reps = $4, lapses = $5, elapsed_days = $6, scheduled_days = $7, last_review = $8, next_review = $9 WHERE id = $10",
    [cols.stability, cols.difficulty, cols.state, cols.reps, cols.lapses, cols.elapsed_days, cols.scheduled_days, cols.last_review, cols.next_review, id]
  );

  await addRevisionHistory(id, 'flashcard', ratingToScore(rating as Rating), rating);

  // FSRS decides whether the card needs in-session review:
  // In FSRS, scheduled_days === 0 represents short-term / intraday review (interval in minutes)
  const requeuedInSameSession = cols.scheduled_days === 0;

  const updatedFlashcard: Flashcard = {
    ...row,
    stability: cols.stability,
    difficulty: cols.difficulty,
    state: cols.state,
    reps: cols.reps,
    lapses: cols.lapses,
    elapsed_days: cols.elapsed_days,
    scheduled_days: cols.scheduled_days,
    last_review: cols.last_review,
    next_review: cols.next_review,
  };

  return {
    updatedCard: updatedFlashcard,
    requeuedInSameSession
  };
}

export interface RecordMemorizeAttemptOptions {
  /** Whether to apply an FSRS schedule update on this attempt (typically once per card per session on Round 1) */
  applyFsrs: boolean;
  /** Whether to record a per-card revision_history row (default: true on Round 1 / first outcome) */
  logHistory?: boolean;
}

/**
 * Immediately persists per-card active word-for-word Memorise mastery (memorize_data)
 * and optionally updates FSRS schedule + revision_history so mid-session exits never lose progress.
 */
export async function recordCardMemorizeAttempt(
  id: string,
  attempt: MemorizeAttemptInput,
  options: RecordMemorizeAttemptOptions
): Promise<{ updatedCard: Flashcard; fsrsApplied: boolean; fsrsRating: Rating } | null> {
  const db = await getDB();
  const cardResults = await db.select<Flashcard[]>("SELECT * FROM flashcards WHERE id = $1", [id]);
  if (cardResults.length === 0) return null;
  const row = cardResults[0];

  const now = new Date();
  const nowIso = now.toISOString();
  const { nextData, fsrsRating, historyScore } = computeNextMemorizeDataAndRating(
    row.memorize_data,
    attempt,
    nowIso
  );
  const memorizeJson = serializeMemorizeData(nextData);

  let updatedFlashcard: Flashcard;
  let fsrsApplied = false;

  if (options.applyFsrs) {
    const f = await getFSRS(db);
    const card = cardFromRow(row);
    const { card: updatedCard } = f.next(card, now, fsrsRating as Grade);
    const cols = rowFromCard(updatedCard);

    await db.execute(
      "UPDATE flashcards SET stability = $1, difficulty = $2, state = $3, reps = $4, lapses = $5, elapsed_days = $6, scheduled_days = $7, last_review = $8, next_review = $9, memorize_data = $10 WHERE id = $11",
      [
        cols.stability,
        cols.difficulty,
        cols.state,
        cols.reps,
        cols.lapses,
        cols.elapsed_days,
        cols.scheduled_days,
        cols.last_review,
        cols.next_review,
        memorizeJson,
        id,
      ]
    );
    fsrsApplied = true;
    updatedFlashcard = {
      ...row,
      stability: cols.stability,
      difficulty: cols.difficulty,
      state: cols.state,
      reps: cols.reps,
      lapses: cols.lapses,
      elapsed_days: cols.elapsed_days,
      scheduled_days: cols.scheduled_days,
      last_review: cols.last_review,
      next_review: cols.next_review,
      memorize_data: memorizeJson,
    };
  } else {
    await db.execute("UPDATE flashcards SET memorize_data = $1 WHERE id = $2", [
      memorizeJson,
      id,
    ]);
    updatedFlashcard = {
      ...row,
      memorize_data: memorizeJson,
    };
  }

  if (options.logHistory !== false) {
    await addRevisionHistory(id, "memorize", historyScore, fsrsRating);
  }

  return {
    updatedCard: updatedFlashcard,
    fsrsApplied,
    fsrsRating,
  };
}

export interface DueDeckSummary {
  id: string;
  name: string;
  icon: string;
  count: number;
}

export async function getDueDecksSummary(): Promise<{ dueDecks: DueDeckSummary[]; totalDueCount: number }> {
  const db = await getDB();
  const rows = await db.select<{ id: string; name: string; icon: string | null; count: number }[]>(
    `SELECT 
      d.id, 
      d.name, 
      d.icon, 
      COUNT(f.id) as count 
     FROM flashcards f 
     JOIN decks d ON f.deck_id = d.id 
     WHERE datetime(f.next_review) <= datetime('now') 
     GROUP BY d.id, d.name, d.icon 
     ORDER BY count DESC`
  );

  let totalDueCount = 0;
  const dueDecks: DueDeckSummary[] = rows.map((r) => {
    totalDueCount += r.count;
    return {
      id: r.id,
      name: r.name,
      icon: r.icon || "🎴",
      count: r.count,
    };
  });

  return { dueDecks, totalDueCount };
}

export async function getDueFlashcards(): Promise<(Flashcard & { deck_name: string })[]> {
  const db = await getDB();
  return db.select<(Flashcard & { deck_name: string })[]>(
    "SELECT f.*, d.name as deck_name FROM flashcards f JOIN decks d ON f.deck_id = d.id WHERE datetime(f.next_review) <= datetime('now') ORDER BY f.next_review ASC"
  );
}

export interface CardStateStats {
  newCount: number;
  learningCount: number;
  reviewCount: number;
  relearningCount: number;
  totalCount: number;
}

export async function getCardStateStats(): Promise<CardStateStats> {
  const db = await getDB();
  const rows = await db.select<{ state: number; count: number }[]>(
    "SELECT state, COUNT(*) as count FROM flashcards GROUP BY state"
  );

  let newCount = 0;
  let learningCount = 0;
  let reviewCount = 0;
  let relearningCount = 0;
  let totalCount = 0;

  for (const r of rows) {
    totalCount += r.count;
    if (r.state === 0) newCount += r.count;
    else if (r.state === 1) learningCount += r.count;
    else if (r.state === 2) reviewCount += r.count;
    else if (r.state === 3) relearningCount += r.count;
    else newCount += r.count; // fallback for unclassified
  }

  return { newCount, learningCount, reviewCount, relearningCount, totalCount };
}

