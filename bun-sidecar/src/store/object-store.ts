import { randomUUID } from "node:crypto";
import { openAgentStoreDb } from "./agent-store";
import type { MaxmaObject, PutObjectInput, ObjectListOptions, MaxmaObjectType } from "../contracts/maxma-object";
import type { ObjectLink, PutObjectLinkInput } from "../contracts/object-link";
import { normalizeSourceRef } from "../contracts/source-ref";
import { sqliteAll, sqliteGet } from "./sqlite-statements";

import { graphMode } from "../runtime/graph-mode";
export { graphMode, graphEnabled } from "../runtime/graph-mode";

const shadowStats = { checks: 0, mismatches: 0, lastMismatchAt: null as number | null };
export function getObjectGraphShadowStats(): { checks: number; mismatches: number; lastMismatchAt: number | null } {
  return { ...shadowStats };
}

function compareShadow(mismatch: boolean): void {
  shadowStats.checks++;
  if (mismatch) { shadowStats.mismatches++; shadowStats.lastMismatchAt = Date.now(); }
}

export function ensureObjectStoreSchema(): void {
  const db = openAgentStoreDb();
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(`CREATE TABLE IF NOT EXISTS objects (
    id TEXT PRIMARY KEY, session_id TEXT, project_id TEXT, type TEXT NOT NULL, kind TEXT NOT NULL,
    title TEXT NOT NULL, summary TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL DEFAULT 'system', status TEXT, source_ref TEXT, metadata TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_objects_session_updated ON objects(session_id, updated_at DESC, id DESC);
    CREATE TABLE IF NOT EXISTS object_links (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, from_object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    from_type TEXT NOT NULL, to_object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    to_type TEXT NOT NULL, kind TEXT NOT NULL, run_id TEXT, metadata TEXT NOT NULL, created_at INTEGER NOT NULL,
    UNIQUE(session_id, from_object_id, to_object_id, kind));
    CREATE INDEX IF NOT EXISTS idx_object_links_session ON object_links(session_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS object_event_dedup(event_id TEXT NOT NULL, session_id TEXT NOT NULL, applied_at INTEGER NOT NULL,
    PRIMARY KEY(session_id, event_id));
    CREATE TABLE IF NOT EXISTS object_tombstones(id TEXT NOT NULL, session_id TEXT NOT NULL, deleted_at INTEGER NOT NULL, PRIMARY KEY(session_id,id));`);
  const columns = sqliteAll<{ name: string }>(db, "PRAGMA table_info(objects)");
  const names = new Set(columns.map((column) => column.name));
  for (const [name, definition] of [["project_id", "TEXT"], ["type", "TEXT"], ["revision", "INTEGER NOT NULL DEFAULT 0"], ["created_by", "TEXT NOT NULL DEFAULT 'system'"], ["status", "TEXT"]] as const) {
    if (!names.has(name)) db.exec(`ALTER TABLE objects ADD COLUMN ${name} ${definition}`);
  }
  const links = sqliteAll<{ name: string }>(db, "PRAGMA table_info(object_links)");
  const linkNames = new Set(links.map((column) => column.name));
  for (const [name, definition] of [["from_type", "TEXT NOT NULL DEFAULT 'file'"], ["to_type", "TEXT NOT NULL DEFAULT 'file'"], ["run_id", "TEXT"]] as const) {
    if (!linkNames.has(name)) db.exec(`ALTER TABLE object_links ADD COLUMN ${name} ${definition}`);
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_object_links_identity ON object_links(session_id,from_object_id,to_object_id,kind)");
  const dedup = sqliteAll<{ name: string; pk: number }>(db, "PRAGMA table_info(object_event_dedup)");
  if (!dedup.some((column) => column.name === "session_id" && column.pk > 0)) {
    const sessionColumn = dedup.some(({ name }) => name === "session_id") ? "COALESCE(session_id,'')" : "''";
    db.transaction(() => {
      db.exec(`ALTER TABLE object_event_dedup RENAME TO object_event_dedup_legacy;
        CREATE TABLE object_event_dedup(event_id TEXT NOT NULL, session_id TEXT NOT NULL, applied_at INTEGER NOT NULL, PRIMARY KEY(session_id,event_id));
        INSERT OR IGNORE INTO object_event_dedup SELECT event_id,${sessionColumn},applied_at FROM object_event_dedup_legacy;
        DROP TABLE object_event_dedup_legacy;`);
    })();
  }
}

function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function parseJson(value: unknown): Record<string, unknown> { try { return typeof value === "string" ? record(JSON.parse(value)) : {}; } catch { return {}; } }
function clip(value: unknown, size: number): string { return typeof value === "string" ? value.trim().slice(0, size) : ""; }
function objectType(type: unknown, kind: unknown): MaxmaObjectType {
  const candidate = typeof type === "string" ? type : kind;
  return ["material", "research", "deck", "canvas", "task", "memory", "file"].includes(String(candidate)) ? candidate as MaxmaObjectType : "file";
}

function rowObject(row: Record<string, unknown> | null): MaxmaObject | null {
  if (!row || typeof row.id !== "string") return null;
  let sourceRef = null;
  try { sourceRef = normalizeSourceRef(typeof row.source_ref === "string" ? JSON.parse(row.source_ref) : null); } catch {}
  return { id: row.id, type: objectType(row.type, row.kind), kind: String(row.kind ?? row.type ?? "file"),
    sessionId: typeof row.session_id === "string" ? row.session_id : null,
    projectId: typeof row.project_id === "string" ? row.project_id : undefined, title: String(row.title ?? ""),
    summary: String(row.summary ?? ""), revision: Number(row.revision ?? 0), createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0), createdBy: row.created_by === "user" || row.created_by === "agent" ? row.created_by : "system",
    status: typeof row.status === "string" ? row.status : undefined, sourceRef, metadata: parseJson(row.metadata) };
}

export function isObjectTombstoned(id: string, sessionId: string): boolean {
  if (!id || !sessionId) return false;
  ensureObjectStoreSchema();
  return Boolean(sqliteGet(openAgentStoreDb(), "SELECT 1 FROM object_tombstones WHERE id=? AND session_id=?", id, sessionId));
}

export function putObject(input: PutObjectInput): MaxmaObject {
  const kind = clip(input.kind ?? input.type, 120);
  if (!input || !kind) throw new Error("Object type is required");
  ensureObjectStoreSchema();
  const db = openAgentStoreDb();
  const id = clip(input.id, 240) || `obj_${randomUUID()}`;
  const existing = getObject(id);
  const sessionId = input.sessionId === undefined ? existing?.sessionId ?? null : input.sessionId;
  if (existing && existing.sessionId !== sessionId) throw new Error("Object session mismatch");
  const revision = Number.isFinite(input.revision) ? Math.floor(input.revision!) : existing ? existing.revision + (input.updatedAt !== undefined && input.updatedAt > existing.updatedAt ? 1 : 0) : 0;
  if (existing && revision < existing.revision) throw new Error(`Object revision regression: ${existing.revision} -> ${revision}`);
  const now = Date.now();
  const createdAt = existing?.createdAt ?? (Number.isFinite(input.createdAt) ? Math.floor(input.createdAt!) : now);
  const updatedAt = Number.isFinite(input.updatedAt) ? Math.floor(input.updatedAt!) : now;
  const source = input.sourceRef ? normalizeSourceRef(input.sourceRef) : null;
  db.run(`INSERT INTO objects(id,session_id,project_id,type,kind,title,summary,revision,created_by,status,source_ref,metadata,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET session_id=excluded.session_id,project_id=excluded.project_id,
    type=excluded.type,kind=excluded.kind,title=excluded.title,summary=excluded.summary,revision=excluded.revision,created_by=excluded.created_by,
    status=excluded.status,source_ref=excluded.source_ref,metadata=excluded.metadata,updated_at=excluded.updated_at`,
    [id, sessionId, input.projectId ?? existing?.projectId ?? null, objectType(input.type, kind), kind, clip(input.title, 240), clip(input.summary, 1200), revision,
      input.createdBy ?? "system", input.status ?? null, source ? JSON.stringify(source) : null, JSON.stringify(record(input.metadata)), createdAt, updatedAt]);
  db.run("DELETE FROM object_tombstones WHERE session_id IS ? AND id=?", [sessionId, id]);
  return getObject(id)!;
}

export function getObject(id: string): MaxmaObject | null {
  if (!id) return null;
  ensureObjectStoreSchema();
  return rowObject(sqliteGet(openAgentStoreDb(), "SELECT * FROM objects WHERE id=?", id));
}

function legacyTableExists(db: ReturnType<typeof openAgentStoreDb>, name: string): boolean {
  return Boolean(sqliteGet(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", name));
}

function legacyObjectFromRow(row: Record<string, unknown>, source: "materials" | "decks" | "docs"): MaxmaObject {
  const kind = source === "materials" ? "material" : source === "docs" ? String(row.kind) : "deck";
  const type = kind === "canvas" ? "canvas" : kind === "material" ? "material" : "deck";
  return { id: String(row.id), type, kind, sessionId: String(row.session_id), title: String(row.title ?? (type === "canvas" ? "Canvas document" : type === "deck" ? "Deck document" : "")),
    summary: String(row.summary ?? (source === "decks" ? "Legacy deck snapshot" : source === "docs" ? "Legacy document source" : "")),
    revision: Number(row.revision ?? 0), createdAt: Number(row.created_at ?? row.updated_at ?? 0), updatedAt: Number(row.updated_at ?? row.created_at ?? 0), createdBy: "system", sourceRef: null,
    metadata: { legacy: true, source, ...(source === "materials" ? { materialKind: row.kind, bytes: Number(row.bytes ?? 0) } : {}) } };
}

function sessionTombstones(db: ReturnType<typeof openAgentStoreDb>, sessionId: string): Set<string> {
  return new Set(legacyTableExists(db, "object_tombstones")
    ? sqliteAll<{ id: string }>(db, "SELECT id FROM object_tombstones WHERE session_id=?", sessionId).map((row) => row.id) : []);
}

// Unlike the public graph read-through APIs, legacy sources are readable with the graph off or broken.
// Do not initialize the graph here; honor any existing tombstones without querying objects or links.
export function readThroughLegacyObjectSources(sessionId: string): MaxmaObject[] {
  if (!sessionId) return [];
  const db = openAgentStoreDb();
  const out = new Map<string, { object: MaxmaObject; priority: number }>();
  const tombstones = sessionTombstones(db, sessionId);
  const add = (item: MaxmaObject, priority: number) => {
    if (tombstones.has(item.id)) return;
    const current = out.get(item.id);
    if (!current || priority > current.priority || (priority === current.priority && (item.revision > current.object.revision || (item.revision === current.object.revision && item.updatedAt > current.object.updatedAt)))) out.set(item.id, { object: item, priority });
  };
  if (legacyTableExists(db, "materials")) {
    const rows = sqliteAll(db, "SELECT id,session_id,kind,title,summary,source,bytes,created_at FROM materials WHERE session_id=? ORDER BY created_at DESC LIMIT 50", sessionId);
    for (const row of rows) add({ ...legacyObjectFromRow({ ...row, session_id: sessionId }, "materials"), sourceRef: typeof row.source === "string" && row.source ? { kind: "material", value: row.source, title: String(row.title ?? ""), trust: "unverified" } : null }, 1);
  }
  if (legacyTableExists(db, "decks")) {
    const rows = sqliteAll(db, "SELECT id,session_id,revision,updated_at,json_extract(payload,'$.title') AS title FROM decks WHERE session_id=? ORDER BY updated_at DESC LIMIT 50", sessionId);
    for (const row of rows) add(legacyObjectFromRow({ ...row, session_id: sessionId }, "decks"), 2);
  }
  if (legacyTableExists(db, "docs")) {
    const rows = sqliteAll(db, "SELECT id,session_id,kind,revision,updated_at,json_extract(payload,'$.title') AS title,json_extract(payload,'$.name') AS name FROM docs WHERE session_id=? ORDER BY updated_at DESC LIMIT 50", sessionId);
    for (const row of rows) add(legacyObjectFromRow({ ...row, session_id: sessionId, title: row.title ?? row.name }, "docs"), 3);
  }
  return [...out.values()].map((entry) => entry.object).slice(0, 50);
}

export function readThroughObject(sessionId: string, id: string): MaxmaObject | null {
  const mode = graphMode();
  if (mode === "off" || !sessionId || !id) return null;
  const db = openAgentStoreDb();
  let indexed: MaxmaObject | null;
  try {
    indexed = getObject(id);
  } catch (error) {
    console.warn(`[object-graph] Detail read failed; using legacy sources: ${String(error)}`);
    return readLegacyObject(db, sessionId, id);
  }
  if (sessionTombstones(db, sessionId).has(id) || (indexed && indexed.sessionId !== sessionId)) return null;
  if (mode === "on" && indexed) return indexed;
  const legacy = readLegacyObject(db, sessionId, id);
  if (mode === "shadow") {
    compareShadow(Boolean(indexed) !== Boolean(legacy) || indexed?.revision !== legacy?.revision);
    return legacy ?? indexed;
  }
  // on 模式主读对象图；历史行（有旧源无 objects）按需懒回填，tombstone 已在上方拦截绝不复活。
  if (!indexed && legacy) {
    try {
      return putObject({ id: legacy.id, type: legacy.type, kind: legacy.kind, sessionId: legacy.sessionId,
        title: legacy.title, summary: legacy.summary, revision: legacy.revision, createdAt: legacy.createdAt,
        updatedAt: legacy.updatedAt, sourceRef: legacy.sourceRef, metadata: legacy.metadata });
    } catch (error) {
      console.warn(`[object-graph] Lazy backfill skipped: ${String(error)}`);
    }
  }
  return legacy ?? indexed;
}

function readLegacyObject(db: ReturnType<typeof openAgentStoreDb>, sessionId: string, id: string): MaxmaObject | null {
  if (sessionTombstones(db, sessionId).has(id)) return null;
  const add = (table: string, query: string, params: (string | number | null)[], priority: number): { object: MaxmaObject; priority: number } | null => {
    if (!legacyTableExists(db, table)) return null;
    const row = sqliteGet(db, query, ...params);
    return row ? { object: legacyObjectFromRow({ ...row, session_id: sessionId }, table as "decks" | "docs" | "materials"), priority } : null;
  };
  const candidates = [
    add("docs", "SELECT id,kind,revision,updated_at,json_extract(payload,'$.title') AS title,json_extract(payload,'$.name') AS name FROM docs WHERE id=? AND session_id=?", [id, sessionId], 3),
    add("decks", "SELECT id,revision,updated_at,json_extract(payload,'$.title') AS title FROM decks WHERE id=? AND session_id=?", [id, sessionId], 2),
    add("materials", "SELECT id,kind,title,summary,source,bytes,created_at FROM materials WHERE id=? AND session_id=?", [id, sessionId], 1),
  ].filter((item): item is { object: MaxmaObject; priority: number } => Boolean(item));
  candidates.sort((a, b) => b.priority - a.priority || b.object.revision - a.object.revision || b.object.updatedAt - a.object.updatedAt);
  return candidates[0]?.object ?? null;
}

export function readThroughObjects(sessionId: string, options: ObjectListOptions = {}): MaxmaObject[] {
  const mode = graphMode();
  if (mode === "off" || !sessionId) return [];
  let current: MaxmaObject[] = [];
  let graphRead = false;
  try {
    const indexed = listObjects(sessionId, { ...options, limit: 50 });
    const tombstones = sessionTombstones(openAgentStoreDb(), sessionId);
    current = indexed.filter((item) => !tombstones.has(item.id));
    graphRead = true;
  } catch (error) {
    console.warn(`[object-graph] List read failed; using legacy sources: ${String(error)}`);
  }
  const legacy = readThroughLegacyObjectSources(sessionId);
  const merged = new Map(current.map((item) => [item.id, item]));
  for (const item of legacy) {
    const existing = merged.get(item.id);
    if (!existing || item.revision > existing.revision || (item.revision === existing.revision && item.updatedAt > existing.updatedAt)) merged.set(item.id, item);
  }
  const type = options.type ?? options.kind;
  const before = options.before;
  const result = [...merged.values()].filter((item) => (!type || item.type === type || item.kind === type)
    && (graphRead || !before || item.updatedAt < before.updatedAt || (item.updatedAt === before.updatedAt && item.id < before.id)))
    .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id)).slice(0, Math.max(1, Math.min(50, Math.floor(options.limit ?? 20))));
  if (graphRead && mode === "shadow") compareShadow(current.length !== legacy.length);
  return result;
}

export function listObjects(sessionId?: string | null, options: ObjectListOptions = {}): MaxmaObject[] {
  ensureObjectStoreSchema();
  const clauses: string[] = []; const values: (string | number | null)[] = [];
  if (sessionId !== undefined) { clauses.push("session_id IS ?"); values.push(sessionId); }
  const type = options.type ?? options.kind;
  if (type) { clauses.push("type=?"); values.push(type); }
  if (options.before) { clauses.push("(updated_at,id)<(?,?)"); values.push(options.before.updatedAt, options.before.id); }
  const rows = sqliteAll(openAgentStoreDb(), `SELECT * FROM objects${clauses.length ? ` WHERE ${clauses.join(" AND ")}` : ""} ORDER BY updated_at DESC,id DESC LIMIT ?`,
    ...values, Math.max(1, Math.min(50, Math.floor(options.limit ?? 20))));
  return rows.map(rowObject).filter((item): item is MaxmaObject => Boolean(item));
}

function rowLink(row: Record<string, unknown> | null): ObjectLink | null {
  if (!row || typeof row.id !== "string") return null;
  return { id: row.id, sessionId: String(row.session_id), fromId: String(row.from_object_id), fromType: String(row.from_type),
    toId: String(row.to_object_id), fromObjectId: String(row.from_object_id), toObjectId: String(row.to_object_id), toType: String(row.to_type), relation: String(row.kind), kind: String(row.kind),
    runId: typeof row.run_id === "string" ? row.run_id : undefined, metadata: parseJson(row.metadata), createdAt: Number(row.created_at) };
}

export function putObjectLink(input: PutObjectLinkInput): ObjectLink {
  ensureObjectStoreSchema();
  const fromId = input.fromId ?? input.fromObjectId ?? ""; const toId = input.toId ?? input.toObjectId ?? "";
  const relation = input.relation ?? input.kind ?? "related_to"; const from = getObject(fromId); const to = getObject(toId);
  if (!from || !to || !input.sessionId || from.sessionId !== input.sessionId || to.sessionId !== input.sessionId) throw new Error("Linked objects must belong to the link session");
  const id = clip(input.id, 240) || `lnk_${randomUUID()}`;
  openAgentStoreDb().run(`INSERT INTO object_links(id,session_id,from_object_id,from_type,to_object_id,to_type,kind,run_id,metadata,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(session_id,from_object_id,to_object_id,kind) DO UPDATE SET run_id=excluded.run_id,metadata=excluded.metadata`,
      [id, input.sessionId, fromId, input.fromType ?? from.type, toId, input.toType ?? to.type, relation, input.runId ?? null, JSON.stringify(record(input.metadata)), Date.now()]);
  return getObjectLinkByPair(input.sessionId, fromId, toId, relation)!;
}

function getObjectLinkByPair(sessionId: string, fromId: string, toId: string, relation: string): ObjectLink | null {
  return rowLink(sqliteGet(openAgentStoreDb(), "SELECT * FROM object_links WHERE session_id=? AND from_object_id=? AND to_object_id=? AND kind=?", sessionId, fromId, toId, relation));
}
export function getObjectLink(id: string): ObjectLink | null {
  ensureObjectStoreSchema(); return rowLink(sqliteGet(openAgentStoreDb(), "SELECT * FROM object_links WHERE id=?", id));
}
export function listObjectLinks(objectId: string, sessionId: string, limit = 20): ObjectLink[] {
  if (!sessionId) return [];
  ensureObjectStoreSchema();
  const rows = sqliteAll(openAgentStoreDb(), "SELECT * FROM object_links WHERE session_id=? AND (from_object_id=? OR to_object_id=?) ORDER BY created_at DESC LIMIT ?", sessionId, objectId, objectId, Math.max(1, Math.min(50, Math.floor(limit))));
  return rows.map(rowLink).filter((item): item is ObjectLink => Boolean(item));
}
export function deleteObject(id: string, sessionId?: string): boolean {
  ensureObjectStoreSchema();
  const db = openAgentStoreDb();
  const existing = sessionId === undefined ? getObject(id) : (sqliteGet(db, "SELECT * FROM objects WHERE id=? AND session_id=?", id, sessionId) ? getObject(id) : null);
  if (!existing) return false;
  const result = sessionId === undefined ? db.run("DELETE FROM objects WHERE id=?", [id]) : db.run("DELETE FROM objects WHERE id=? AND session_id=?", [id, sessionId]);
  db.run("INSERT OR REPLACE INTO object_tombstones(id,session_id,deleted_at) VALUES(?,?,?)", [id, existing.sessionId ?? "", Date.now()]);
  return Number(result.changes ?? 0) > 0;
}
export function deleteSessionObjects(sessionId: string): number {
  ensureObjectStoreSchema();
  const db = openAgentStoreDb();
  const rows = sqliteAll<{ id: string }>(db, "SELECT id FROM objects WHERE session_id=?", sessionId);
  for (const row of rows) db.run("INSERT OR REPLACE INTO object_tombstones(id,session_id,deleted_at) VALUES(?,?,?)", [row.id, sessionId, Date.now()]);
  const deleted = Number(db.run("DELETE FROM objects WHERE session_id=?", [sessionId]).changes ?? 0);
  db.run("DELETE FROM object_tombstones WHERE session_id=?", [sessionId]);
  return deleted;
}
export function claimEvent(eventId: string, sessionId: string): boolean {
  ensureObjectStoreSchema();
  return Number(openAgentStoreDb().run("INSERT OR IGNORE INTO object_event_dedup(event_id,session_id,applied_at) VALUES(?,?,?)", [eventId, sessionId, Date.now()]).changes ?? 0) > 0;
}
export function forgetSessionEvents(sessionId: string): number {
  ensureObjectStoreSchema(); return Number(openAgentStoreDb().run("DELETE FROM object_event_dedup WHERE session_id=?", [sessionId]).changes ?? 0);
}
