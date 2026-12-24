import type { Database, SQLQueryBindings } from "bun:sqlite";

// Uncached db.query() statements are not finalized by Database.close().
export function sqliteGet<T = Record<string, unknown>>(db: Database, sql: string, ...params: SQLQueryBindings[]): T | null {
  const stmt = db.prepare<T, SQLQueryBindings[]>(sql);
  try {
    return stmt.get(...params);
  } finally {
    stmt.finalize();
  }
}

export function sqliteAll<T = Record<string, unknown>>(db: Database, sql: string, ...params: SQLQueryBindings[]): T[] {
  const stmt = db.prepare<T, SQLQueryBindings[]>(sql);
  try {
    return stmt.all(...params);
  } finally {
    stmt.finalize();
  }
}
