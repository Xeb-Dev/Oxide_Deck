import Database from "@tauri-apps/plugin-sql";
import { logger } from "../logger";

let dbPromise: Promise<Database> | null = null;

export async function getDB(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await Database.load("sqlite:oxide_deck.db");
      logger.info("Database", "SQLite database connection loaded successfully");
      try {
        await db.execute("PRAGMA journal_mode = WAL;");
        await db.execute("PRAGMA busy_timeout = 5000;");
        await db.execute("PRAGMA synchronous = NORMAL;");
        await db.execute("PRAGMA foreign_keys = ON;");
        await db.execute("PRAGMA recursive_triggers = ON;");
        logger.info("Database", "Configured SQLite pragmas (WAL mode, busy_timeout=5000ms, foreign_keys=ON, recursive_triggers=ON)");
      } catch (e) {
        logger.warn("Database", "Could not set SQLite pragmas", e);
      }

      // Idempotently ensure diagram columns exist on brand-new or existing DBs
      try {
        const deckCols = await db.select<{ name: string }[]>("PRAGMA table_info(decks)");
        if (!deckCols.some((c) => c.name === "deck_type")) {
          await db.execute("ALTER TABLE decks ADD COLUMN deck_type TEXT NOT NULL DEFAULT 'standard'");
        }
        const cardCols = await db.select<{ name: string }[]>("PRAGMA table_info(flashcards)");
        if (!cardCols.some((c) => c.name === "diagram_data")) {
          await db.execute("ALTER TABLE flashcards ADD COLUMN diagram_data TEXT");
        }
        if (!cardCols.some((c) => c.name === "memorize_data")) {
          await db.execute("ALTER TABLE flashcards ADD COLUMN memorize_data TEXT");
        }
      } catch (e) {
        logger.warn("Database", "Could not verify diagram schema columns", e);
      }
      return db;
    })();
  }
  return dbPromise;
}

export function generateUUID(): string {
  return crypto.randomUUID();
}

export async function resetDatabase(): Promise<void> {
  const db = await getDB();
  await db.execute("DELETE FROM revision_history");
  await db.execute("DELETE FROM flashcards");
  await db.execute("DELETE FROM decks");
  await db.execute("DELETE FROM folders");
}
