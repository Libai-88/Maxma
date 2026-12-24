/**
 * 跨面板文档事实源：演示与设计画布共用同一份会话级 SQLite 文档表。
 * 大型图片仍放材料库，文档 payload 只保存 materialId/assetId 引用。
 */
import { loadSessionDeck, openAgentStoreDb, saveDeckSnapshot } from "./agent-store";
import { syncDocumentObject } from "./object-adapters";
import { sqliteAll, sqliteGet } from "./sqlite-statements";
import { deleteObject, graphEnabled, readThroughObjects } from "./object-store";
import type { MaxmaObject, ObjectListOptions } from "../contracts/maxma-object";

export type DocumentKind = "deck" | "canvas";

export interface StoredDocument {
  id: string;
  kind: DocumentKind;
  sessionId: string;
  revision: number;
  updatedAt: number;
  payload: Record<string, unknown>;
}

export interface SaveDocumentInput {
  sessionId: string;
  kind: DocumentKind;
  payload: unknown;
  id?: string;
  baseRevision?: number | null;
  revision?: number;
}

export interface SaveDocumentResult {
  saved: boolean;
  document?: StoredDocument;
  changed?: boolean;
  reason?: "invalid" | "stale_revision" | "conflict" | "disabled";
  currentRevision?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validKind(value: unknown): value is DocumentKind {
  return value === "deck" || value === "canvas";
}

/** 生产默认开启；设置 MAXMA_DOC_STORE=off|false|0 可安全回退到旧影子快照链路。 */
export function docStoreEnabled(): boolean {
  const raw = (process.env.MAXMA_DOC_STORE ?? "on").trim().toLowerCase();
  return raw !== "off" && raw !== "false" && raw !== "0";
}

function ensureSchema(): void {
  const db = openAgentStoreDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS docs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_docs_session_kind ON docs(session_id, kind);
    CREATE INDEX IF NOT EXISTS idx_docs_session_updated ON docs(session_id, updated_at DESC);
  `);
}

function documentId(sessionId: string, kind: DocumentKind): string {
  return `${kind}:${sessionId}`;
}

function rowToDocument(row: Record<string, unknown> | null): StoredDocument | null {
  if (!row || typeof row.id !== "string" || !validKind(row.kind) || typeof row.payload !== "string") return null;
  try {
    const payload = JSON.parse(row.payload) as unknown;
    if (!isRecord(payload)) return null;
    return {
      id: row.id,
      kind: row.kind,
      sessionId: typeof row.session_id === "string" ? row.session_id : "",
      revision: typeof row.revision === "number" ? row.revision : 0,
      updatedAt: typeof row.updated_at === "number" ? row.updated_at : 0,
      payload,
    };
  } catch {
    return null;
  }
}

export function docSourceMode(): 'legacy' | 'dual' | 'unified' {
  const mode = process.env.MAXMA_DOC_SOURCE?.trim().toLowerCase();
  return mode === 'legacy' || mode === 'unified' ? mode : 'dual';
}

function loadLegacyDeckDocument(sessionId: string): StoredDocument | null {
  const legacy = loadSessionDeck(sessionId);
  if (!legacy || legacy.sessionId !== sessionId || !isRecord(legacy.deck)) return null;
  return { id: legacy.id, kind: "deck", sessionId, revision: legacy.revision, updatedAt: legacy.updatedAt, payload: legacy.deck };
}

function loadUnifiedDocument(sessionId: string, kind: DocumentKind): StoredDocument | null {
  if (!sessionId) return null;
  ensureSchema();
  return rowToDocument(sqliteGet(openAgentStoreDb(),
    "SELECT id, session_id, kind, revision, updated_at, payload FROM docs WHERE session_id = ? AND kind = ?", sessionId, kind));
}

export function loadDocument(sessionId: string, kind: DocumentKind): StoredDocument | null {
  if (!docStoreEnabled() || !sessionId || !validKind(kind)) return null;
  // Canvas has no legacy table.
  return kind === "deck" && docSourceMode() === "legacy" ? loadLegacyDeckDocument(sessionId) : loadUnifiedDocument(sessionId, kind);
}

export function loadDeckDocument(sessionId: string): StoredDocument | null {
  if (!docStoreEnabled()) return null;
  const mode = docSourceMode();
  if (mode === "legacy") return loadLegacyDeckDocument(sessionId);
  const current = loadUnifiedDocument(sessionId, "deck");
  if (current || mode === "unified") return current;
  const legacy = loadSessionDeck(sessionId);
  if (!legacy || legacy.sessionId !== sessionId) return null;
  return saveDocument({ sessionId, kind: "deck", payload: legacy.deck, baseRevision: null, revision: legacy.revision }).document
    ?? loadDocument(sessionId, "deck");
}

export function saveDocument(input: SaveDocumentInput): SaveDocumentResult {
  if (!docStoreEnabled()) return { saved: false, reason: "disabled" };
  if (!input.sessionId || !validKind(input.kind) || !isRecord(input.payload)) return { saved: false, reason: "invalid" };
  let payload: string;
  try {
    payload = JSON.stringify(input.payload);
  } catch {
    return { saved: false, reason: "invalid" };
  }
  if (payload.length > (input.kind === "deck" ? 2_500_000 : 768_000)) return { saved: false, reason: "invalid" };

  const body = input.payload;
  const legacy = input.kind === "deck" && docSourceMode() === "legacy";
  if (!legacy) ensureSchema();
  const db = openAgentStoreDb();
  const result = db.transaction((): SaveDocumentResult => {
    const existing = legacy ? loadLegacyDeckDocument(input.sessionId) : loadUnifiedDocument(input.sessionId, input.kind);
    const id = input.id || existing?.id || documentId(input.sessionId, input.kind);
    const byId = sqliteGet<{ session_id: string; kind?: string }>(db, legacy ? "SELECT session_id FROM decks WHERE id=?" : "SELECT session_id, kind FROM docs WHERE id=?", id);
    if (byId && (legacy ? byId.session_id && byId.session_id !== input.sessionId : byId.session_id !== input.sessionId || byId.kind !== input.kind)) return { saved: false, reason: "conflict" };
    if ((existing && existing.id !== id) || (input.baseRevision !== undefined && input.baseRevision !== (existing?.revision ?? null))) {
      return { saved: false, reason: "conflict", currentRevision: existing?.revision };
    }

    const revision = typeof input.revision === "number" && Number.isFinite(input.revision)
      ? Math.max(0, Math.floor(input.revision)) : existing ? existing.revision + 1 : 0;
    if (existing && revision < existing.revision) return { saved: false, reason: "stale_revision", currentRevision: existing.revision };
    const snapshot = { ...body, id, revision };
    if (existing && revision === existing.revision) {
      return JSON.stringify(existing.payload) === (legacy ? JSON.stringify(snapshot) : payload) ? { saved: true, document: existing, changed: false }
        : { saved: false, reason: "conflict", currentRevision: existing.revision };
    }
    if (legacy) {
      const saved = saveDeckSnapshot(input.sessionId, snapshot);
      if (!saved.saved) return { saved: false, reason: saved.reason, currentRevision: saved.revision };
      return { saved: true, changed: true, document: loadLegacyDeckDocument(input.sessionId)! };
    }

    const updatedAt = typeof body.updatedAt === "number" && Number.isFinite(body.updatedAt) ? Math.floor(body.updatedAt) : Date.now();
    db.run("INSERT INTO docs (id, session_id, kind, revision, updated_at, payload) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, updated_at = excluded.updated_at, payload = excluded.payload",
      [id, input.sessionId, input.kind, revision, updatedAt, payload]);
    return { saved: true, changed: true, document: { id, kind: input.kind, sessionId: input.sessionId, revision, updatedAt, payload: body } };
  }).immediate();
  if (legacy) return result;
  try {
    if (result.document) db.transaction(() => {
      const current = loadUnifiedDocument(input.sessionId, input.kind);
      if (current?.revision === result.document?.revision && current) syncDocumentObject(current);
    }).immediate();
  } catch (error) {
    console.warn(`[object-graph] 文档索引写入失败（${input.sessionId.slice(0, 8)}）：${String(error)}`);
  }
  return result;
}

export function listDocumentObjects(sessionId: string, options?: ObjectListOptions): MaxmaObject[] {
  return readThroughObjects(sessionId, options);
}

export interface SessionDocumentSummary {
  id: string;
  kind: DocumentKind;
  title: string;
  revision: number;
  updatedAt: number;
  stage?: string;
  planApproved?: boolean;
  researchCount?: number;
  planCount?: number;
}

/** 只返回 revision 与工作流摘要，不把整份 Deck/Canvas payload 交给模型。 */
export function listSessionDocumentSummaries(sessionId: string): SessionDocumentSummary[] {
  if (!sessionId) return [];
  const out: SessionDocumentSummary[] = [];
  for (const kind of ["deck", "canvas"] as const) {
    const doc = kind === "deck" ? loadDeckDocument(sessionId) : loadDocument(sessionId, kind);
    if (!doc) continue;
    const payload = doc.payload && typeof doc.payload === "object" ? doc.payload as Record<string, unknown> : {};
    const runbook = payload.runbook && typeof payload.runbook === "object" ? payload.runbook as Record<string, unknown> : undefined;
    out.push({
      id: doc.id,
      kind,
      title: typeof payload.title === "string" ? payload.title : typeof payload.name === "string" ? payload.name : kind,
      revision: doc.revision,
      updatedAt: doc.updatedAt,
      ...(typeof runbook?.stage === "string" ? { stage: runbook.stage } : {}),
      ...(typeof runbook?.planApproved === "boolean" ? { planApproved: runbook.planApproved } : {}),
      ...(Array.isArray(runbook?.research) ? { researchCount: runbook.research.length } : {}),
      ...(Array.isArray(runbook?.plan) ? { planCount: runbook.plan.length } : {}),
    });
  }
  return out;
}

export function deleteSessionDocuments(sessionId: string): number {
  if (!sessionId) return 0;
  ensureSchema();
  const db = openAgentStoreDb();
  const docs = sqliteAll<{ id: string }>(db, "SELECT id FROM docs WHERE session_id=?", sessionId);
  const deleted = Number(db.run("DELETE FROM docs WHERE session_id = ?", [sessionId]).changes ?? 0);
  if (graphEnabled()) {
    try {
      for (const { id } of docs) {
        deleteObject(id, sessionId);
        deleteObject(`${id}:runbook`, sessionId);
      }
    } catch (error) { console.warn(`[object-graph] Document cleanup failed: ${String(error)}`); }
  }
  return deleted;
}
