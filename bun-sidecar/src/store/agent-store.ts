/**
 * Agent 侧的持久化：演示文稿快照（供后端在面板不在线时执行工具命令）与会话材料库。
 *
 * 为什么独立成库（同 codeintel）：这是「工具链跑起来要用的东西」，
 * 和业务库 maxma.db 的迁移/备份节奏不同。默认落 `<data>/api/data/agent-store.db`，
 * `MAXMA_AGENT_STORE_DB` 可覆盖（测试用）。
 *
 * 演示快照的定位是**影子副本**：面板在线时由前端把应用后的整份文档推上来
 * （`deck_project_patch`），面板不在时后端改完再推下去。revision 单调递增，
 * 倒退回旧版本的写入一律丢弃。
 *
 * 材料库是会话级的共享工件：图片（data URL）与文字（要点、摘录）存在这里，
 * 演示与画布按 `materialId` 引用，一个面板产出的东西另一个面板直接能用。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { Database } from "bun:sqlite";

import { maxmaDataRoot } from "../kernel/project-paths";
import { syncMaterialObject, syncDocumentObject } from "./object-adapters";
import { deleteObject, graphEnabled, graphMode } from "./object-store";
import { sqliteAll, sqliteGet } from "./sqlite-statements";

export function agentStoreDbPath(): string {
  const explicit = process.env.MAXMA_AGENT_STORE_DB;
  if (explicit && explicit.trim()) return path.resolve(explicit.trim());
  return path.join(maxmaDataRoot(), "api", "data", "agent-store.db");
}

const openDbs = new Map<string, Database>();

export function openAgentStoreDb(dbPath = agentStoreDbPath()): Database {
  const cached = openDbs.get(dbPath);
  if (cached) return cached;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA busy_timeout=5000");
  ensureSchema(db);
  openDbs.set(dbPath, db);
  return db;
}

function ensureSchema(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS decks (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      revision INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_decks_session ON decks(session_id);
    CREATE TABLE IF NOT EXISTS session_decks (
      session_id TEXT PRIMARY KEY,
      deck_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS materials (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      bytes INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_materials_session ON materials(session_id, created_at);
  `);
  db.transaction(() => {
    const columns = sqliteAll<{ name: string }>(db, "PRAGMA table_info(materials)");
    if (!columns.some(({ name }) => name === "source_key")) {
      db.exec("ALTER TABLE materials ADD COLUMN source_key TEXT NOT NULL DEFAULT ''");
      for (const { id, source } of sqliteAll<{ id: string; source: string }>(db, "SELECT id, source FROM materials WHERE source<>''")) {
        const key = materialUrlKey(source);
        if (key) db.run("UPDATE materials SET source_key=? WHERE id=?", [key, id]);
      }
    }
    db.exec("CREATE INDEX IF NOT EXISTS idx_materials_source ON materials(session_id, source_key, kind)");
  }).immediate();
}

/** 测试用：关掉并清空已打开的库（每个用例独立数据目录时必须先调用）。 */
export function closeAgentStoreDbs(): void {
  for (const db of openDbs.values()) {
    try { db.close() } catch { /* 已关闭 */ }
  }
  openDbs.clear();
}

// ── 演示快照 ────────────────────────────────────────────────

export interface StoredDeck {
  id: string;
  sessionId: string | null;
  revision: number;
  updatedAt: number;
  deck: Record<string, unknown>;
}

function rowToDeck(row: { id?: unknown; session_id?: unknown; revision?: unknown; updated_at?: unknown; payload?: unknown } | null): StoredDeck | null {
  if (!row || typeof row.payload !== "string") return null;
  try {
    const deck = JSON.parse(row.payload) as unknown;
    if (!deck || typeof deck !== "object" || Array.isArray(deck)) return null;
    return {
      id: String(row.id ?? ""),
      sessionId: typeof row.session_id === "string" ? row.session_id : null,
      revision: typeof row.revision === "number" ? row.revision : 0,
      updatedAt: typeof row.updated_at === "number" ? row.updated_at : 0,
      deck: deck as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

export interface SaveDeckResult {
  saved: boolean;
  reason?: "stale_revision" | "invalid";
  revision?: number;
}

/**
 * 写入演示快照。
 *
 * 只接受 revision 不倒退的写入：两个窗口 + 后端 headless 可能同时写同一份文档，
 * 倒退回旧版本等于把别人的修改悄悄抹掉。
 */
export function saveDeckSnapshot(sessionId: string, deck: unknown): SaveDeckResult {
  const record = deck && typeof deck === "object" && !Array.isArray(deck) ? deck as Record<string, unknown> : null;
  if (!record || typeof record.id !== "string" || !record.id) return { saved: false, reason: "invalid" };
  const revision = typeof record.revision === "number" && Number.isFinite(record.revision) ? Math.floor(record.revision) : 0;
  const updatedAt = typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) ? Math.floor(record.updatedAt) : Date.now();
  try {
    const db = openAgentStoreDb();
    const existing = sqliteGet<{ revision?: number; session_id?: string }>(db, "SELECT revision, session_id FROM decks WHERE id = ?", record.id);
    if (existing && existing.session_id && existing.session_id !== sessionId) return { saved: false, reason: "invalid" };
    const indexed = !graphEnabled() ? null : (() => {
      try { return sqliteGet<{ revision?: number; session_id?: string }>(db, "SELECT revision, session_id FROM objects WHERE id=?", record.id); } catch { return null; }
    })();
    if (indexed && indexed.session_id && indexed.session_id !== sessionId) return { saved: false, reason: "invalid" };
    if (existing && typeof existing.revision === "number" && existing.revision > revision) {
      return { saved: false, reason: "stale_revision", revision: existing.revision };
    }
    const payload = JSON.stringify(record);
    const deckId = record.id;
    const project = (): void => {
      const hasDocs = sqliteGet<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='docs'");
      const authoritative = hasDocs ? sqliteGet<{ revision: number }>(db, "SELECT revision FROM docs WHERE session_id=? AND kind='deck'", sessionId) : null;
      if (!authoritative) syncDocumentObject({ id: deckId, kind: "deck", sessionId, revision, updatedAt, payload: record });
    };
    db.transaction(() => {
      db.run(
        "INSERT INTO decks (id, session_id, revision, updated_at, payload) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id, revision = excluded.revision, " +
        "updated_at = excluded.updated_at, payload = excluded.payload",
        [deckId, sessionId, revision, updatedAt, payload],
      );
      db.run(
        "INSERT INTO session_decks (session_id, deck_id, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(session_id) DO UPDATE SET deck_id = excluded.deck_id, updated_at = excluded.updated_at",
        [sessionId, deckId, Date.now()],
      );
      if (graphMode() === "on") project();
    }).immediate();
    if (graphEnabled() && graphMode() !== "on") {
      try { project(); } catch (error) { console.warn(`[object-graph] Deck snapshot index failed: ${String(error)}`); }
    }
    return { saved: true, revision };
  } catch (error) {
    // 快照是影子副本：写不进去不能影响面板与聊天流本身。
    console.warn(`[deck-store] 快照写入失败：${String(error)}`);
    return { saved: false, reason: "invalid" };
  }
}

export function deleteSessionDeckSnapshots(sessionId: string, db: Database = openAgentStoreDb()): number {
  if (!sessionId) return 0;
  ensureSchema(db);
  const snapshotIds = sqliteAll<{ id: string }>(db, "SELECT id FROM decks WHERE session_id=?", sessionId);
  return db.transaction(() => {
    const deleted = Number(db.run("DELETE FROM decks WHERE session_id=?", [sessionId]).changes ?? 0);
    db.run("DELETE FROM session_decks WHERE session_id=?", [sessionId]);
    if (graphEnabled()) {
      try { for (const { id } of snapshotIds) deleteObject(id, sessionId); }
      catch (error) { console.warn(`[object-graph] Deck cleanup failed: ${String(error)}`); }
    }
    return deleted;
  })();
}

export function loadDeckSnapshot(deckId: string): StoredDeck | null {
  if (!deckId) return null;
  const db = openAgentStoreDb();
  const row = sqliteGet(db, "SELECT id, session_id, revision, updated_at, payload FROM decks WHERE id = ?", deckId);
  return rowToDeck(row);
}

/** 该会话最近活跃的那份演示（前端每次改动都会把它指向最新的 deck）。 */
export function loadSessionDeck(sessionId: string): StoredDeck | null {
  if (!sessionId) return null;
  const db = openAgentStoreDb();
  const pointer = sqliteGet<{ deck_id?: string }>(db, "SELECT deck_id FROM session_decks WHERE session_id = ?", sessionId);
  if (pointer?.deck_id) {
    const stored = loadDeckSnapshot(pointer.deck_id);
    if (stored) return stored;
  }
  const row = sqliteGet(db, "SELECT id, session_id, revision, updated_at, payload FROM decks WHERE session_id = ? ORDER BY updated_at DESC LIMIT 1", sessionId);
  return rowToDeck(row);
}

// ── 会话材料库 ──────────────────────────────────────────────

export type MaterialKind = "image" | "text";

/** 文字材料上限：够放一份长文摘录，又不至于把工具回执撑爆。 */
export const MATERIAL_TEXT_MAX_CHARS = 200_000;
/** 图片（data URL）上限：5MB 原图 base64 后约 6.7MB。 */
export const MATERIAL_MAX_BYTES = 8 * 1024 * 1024;

export interface MaterialRow {
  id: string;
  sessionId: string;
  kind: MaterialKind;
  title: string;
  summary: string;
  source: string;
  content: string;
  bytes: number;
  createdAt: number;
}

/** 清单只回索引（不含 content）：模型先看清单，再按 id 取内容。 */
export type MaterialIndex = Omit<MaterialRow, "content">;

export interface AddMaterialInput {
  sessionId: string;
  kind: MaterialKind;
  title: string;
  summary?: string;
  source?: string;
  content: string;
}

function clipText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function materialUrlKey(source: string): string {
  try {
    const url = new URL(source);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_.+|fbclid|gclid|msclkid)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return `${url.host.toLowerCase().replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "") || "/"}${url.search}`;
  } catch { return ""; }
}

export function addMaterial(input: AddMaterialInput): MaterialRow {
  const content = input.content ?? "";
  if (!content.trim()) throw new Error("材料内容为空");
  if (input.kind === "text" && content.length > MATERIAL_TEXT_MAX_CHARS) {
    throw new Error(`文字材料超过 ${MATERIAL_TEXT_MAX_CHARS} 字符上限，请分段保存或先用 material_add 存摘要`);
  }
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MATERIAL_MAX_BYTES) throw new Error(`材料超过 ${MATERIAL_MAX_BYTES / 1024 / 1024}MB 上限`);
  const row: MaterialRow = {
    id: `mat_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    sessionId: input.sessionId,
    kind: input.kind,
    title: clipText(input.title, 160) || "未命名材料",
    summary: clipText(input.summary, 400),
    source: clipText(input.source, 500),
    content,
    bytes,
    createdAt: Date.now(),
  };
  const db = openAgentStoreDb();
  const sourceKey = materialUrlKey(row.source);
  const stored = db.transaction(() => {
    const existing = sourceKey && findMaterialBySource(row.sessionId, row.source, row.kind);
    if (existing) return getMaterial(existing.id, row.sessionId)!;
    db.run(
      "INSERT INTO materials (id, session_id, kind, title, summary, source, content, bytes, created_at, source_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [row.id, row.sessionId, row.kind, row.title, row.summary, row.source, row.content, row.bytes, row.createdAt, sourceKey],
    );
    if (graphMode() === "on") syncMaterialObject(row);
    return row;
  }).immediate();
  if (graphMode() !== "on") {
    try { syncMaterialObject(stored); } catch (error) { console.warn(`[object-graph] Material index failed: ${String(error)}`); }
  }
  return stored;
}

function rowToMaterial(row: Record<string, unknown> | null): MaterialRow | null {
  if (!row || typeof row.content !== "string" || typeof row.id !== "string") return null;
  return {
    id: row.id,
    sessionId: typeof row.session_id === "string" ? row.session_id : "",
    kind: row.kind === "image" ? "image" : "text",
    title: typeof row.title === "string" ? row.title : "",
    summary: typeof row.summary === "string" ? row.summary : "",
    source: typeof row.source === "string" ? row.source : "",
    content: row.content,
    bytes: typeof row.bytes === "number" ? row.bytes : 0,
    createdAt: typeof row.created_at === "number" ? row.created_at : 0,
  };
}

const INDEX_COLUMNS = "id, session_id, kind, title, summary, source, bytes, created_at, '' AS content";

interface MaterialListOptions {
  kind?: MaterialKind;
  limit?: number;
  before?: { createdAt: number; id: string };
}

function queryMaterialIndexes(sessionId: string, limit: number, options?: MaterialListOptions): MaterialIndex[] {
  if (!sessionId) return [];
  const clauses = ["session_id = ?"];
  const values: (string | number)[] = [sessionId];
  if (options?.kind) {
    clauses.push("kind = ?");
    values.push(options.kind);
  }
  if (options?.before) {
    clauses.push("(created_at, id) < (?, ?)");
    values.push(options.before.createdAt, options.before.id);
  }
  const rows = sqliteAll(openAgentStoreDb(), `SELECT ${INDEX_COLUMNS} FROM materials WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`, ...values, limit);
  const out: MaterialIndex[] = [];
  for (const row of rows) {
    const item = rowToMaterial(row);
    if (!item) continue;
    const { content: _content, ...index } = item;
    out.push(index);
  }
  return out;
}

function materialListLimit(limit = 20): number {
  return Math.min(50, Math.max(1, Math.floor(limit)));
}

export function listMaterials(sessionId: string, options?: MaterialListOptions): MaterialIndex[] {
  return queryMaterialIndexes(sessionId, materialListLimit(options?.limit), options);
}

export interface MaterialSearchOptions {
  query: string;
  kind?: MaterialKind;
  limit?: number;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/** 按标题、摘要、来源和文字正文检索当前会话材料；仍只返回索引，不泄漏正文。 */
export function searchMaterials(sessionId: string, options: MaterialSearchOptions): MaterialIndex[] {
  const query = clipText(options.query, 240);
  if (!sessionId || !query) return [];
  const clauses = ["session_id = ?"];
  const values: (string | number)[] = [sessionId];
  if (options.kind) {
    clauses.push("kind = ?");
    values.push(options.kind);
  }
  const pattern = `%${escapeLike(query)}%`;
  clauses.push("(title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\' OR (kind = 'text' AND content LIKE ? ESCAPE '\\'))");
  values.push(pattern, pattern, pattern, pattern);
  const rows = sqliteAll(openAgentStoreDb(), `SELECT ${INDEX_COLUMNS} FROM materials WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`, ...values, materialListLimit(options.limit));
  const out: MaterialIndex[] = [];
  for (const row of rows) {
    const item = rowToMaterial(row);
    if (!item) continue;
    const { content: _content, ...index } = item;
    out.push(index);
  }
  return out;
}

/** 同一会话中按来源去重，避免反复研究把同一网页写成多份材料。 */
export function findMaterialBySource(sessionId: string, source: string, kind?: MaterialKind): MaterialIndex | null {
  const normalized = clipText(source, 500);
  if (!sessionId || !normalized) return null;
  const key = materialUrlKey(normalized);
  const clauses = ["session_id = ?", key ? "source_key = ?" : "source = ?"];
  const values: (string | number)[] = [sessionId, key || normalized];
  if (kind) {
    clauses.push("kind = ?");
    values.push(kind);
  }
  const row = sqliteGet(openAgentStoreDb(), `SELECT ${INDEX_COLUMNS} FROM materials WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT 1`, ...values);
  const item = rowToMaterial(row);
  if (!item) return null;
  const { content: _content, ...index } = item;
  return index;
}

export function listMaterialPage(sessionId: string, options?: MaterialListOptions) {
  const limit = materialListLimit(options?.limit);
  const materials = queryMaterialIndexes(sessionId, limit + 1, options);
  const last = materials.length > limit ? materials[limit - 1] : undefined;
  if (last) materials.pop();
  return { materials, nextCursor: last ? `${last.createdAt}:${last.id}` : null };
}

/** 取一条材料；`sessionId` 给了就只认该会话的材料（不跨会话串用）。 */
export function getMaterial(id: string, sessionId?: string): MaterialRow | null {
  if (!id) return null;
  const db = openAgentStoreDb();
  const row = sessionId
    ? sqliteGet(db, "SELECT * FROM materials WHERE id = ? AND session_id = ?", id, sessionId)
    : sqliteGet(db, "SELECT * FROM materials WHERE id = ?", id);
  return rowToMaterial(row);
}

/** 删一条材料；给了 `sessionId` 就只删该会话的那条。返回是否真的删掉了。 */
export function deleteMaterial(id: string, sessionId?: string): boolean {
  if (!id) return false;
  const db = openAgentStoreDb();
  const result = sessionId
    ? db.run("DELETE FROM materials WHERE id = ? AND session_id = ?", [id, sessionId])
    : db.run("DELETE FROM materials WHERE id = ?", [id]);
  const deleted = Number(result.changes ?? 0) > 0;
  if (deleted && graphEnabled()) {
    try { deleteObject(id, sessionId); } catch (error) { console.warn(`[object-graph] Material deletion failed: ${String(error)}`); }
  }
  return deleted;
}

/** 会话删除时清掉它的材料。返回删掉的行数。 */
export function deleteSessionMaterials(sessionId: string): number {
  if (!sessionId) return 0;
  const dbPath = agentStoreDbPath();
  if (!fs.existsSync(dbPath)) return 0;
  const db = openAgentStoreDb(dbPath);
  const ids = sqliteAll<{ id: string }>(db, "SELECT id FROM materials WHERE session_id=?", sessionId);
  const result = db.run("DELETE FROM materials WHERE session_id = ?", [sessionId]);
  if (graphEnabled()) {
    try { for (const { id } of ids) deleteObject(id, sessionId); } catch (error) { console.warn(`[object-graph] Material cleanup failed: ${String(error)}`); }
  }
  return Number(result.changes ?? 0);
}

