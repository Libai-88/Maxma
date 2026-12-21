/**
 * routes/annotations.ts — 工作台批注线程的持久化（按 session 隔离）。
 *
 * 批注是文档/页面侧车数据，不写回原文件。前端仍保留 localStorage 即时缓存，
 * 这里负责跨重启与跨窗口的 SQLite 落盘：按 session 原子替换线程及消息。
 */

import { Database } from "bun:sqlite";
import { Hono } from "hono";
import * as fs from "node:fs";
import * as path from "node:path";

import { getApiDataDir } from "../app-paths";

const MAX_THREADS = 100;
const MAX_MESSAGES = 40;
const MAX_COMMENT = 2_000;
const MAX_QUOTE = 4_000;
const MAX_MESSAGE = 16_000;
const SURFACES = new Set(["office", "pdf", "browser", "canvas", "diff", "plan", "deck"]);
const STATUSES = new Set(["queued", "sent", "review", "resolved"]);

interface ThreadInput {
  id: string;
  target: Record<string, unknown>;
  comment: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  messages: MessageInput[];
}

interface MessageInput {
  id: string;
  role: string;
  content: string;
  createdAt: number;
  meta?: { tools?: string[]; files?: string[] };
}

const databases = new Map<string, Database>();

export function resetAnnotationDbForTest(): void {
  for (const db of databases.values()) {
    try { db.close(); } catch { /* 已关闭 */ }
  }
  databases.clear();
}

function openDb(): Database {
  const file = path.join(getApiDataDir(), "annotations.db");
  const cached = databases.get(file);
  if (cached) return cached;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.run("PRAGMA journal_mode = WAL");
  db.run(`
    CREATE TABLE IF NOT EXISTS annotation_threads (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      root_id TEXT,
      path TEXT,
      url TEXT,
      surface TEXT NOT NULL,
      status TEXT NOT NULL,
      file_hash TEXT,
      target_json TEXT NOT NULL,
      comment TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  db.run("CREATE INDEX IF NOT EXISTS idx_annotation_threads_session ON annotation_threads(session_id)");
  db.run(`
    CREATE TABLE IF NOT EXISTS annotation_messages (
      thread_id TEXT NOT NULL,
      id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      meta_json TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (thread_id, id)
    )
  `);
  databases.set(file, db);
  return db;
}

function textField(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function optionalString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function numberField(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function sanitizeTarget(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const surface = typeof record.surface === "string" ? record.surface : "";
  if (!SURFACES.has(surface)) return null;
  const label = textField(record.label, 160);
  if (!label) return null;
  const quote = optionalString(record.quote, MAX_QUOTE);
  const pathValue = optionalString(record.path, 1_024);
  const url = optionalString(record.url, 4_096);
  if (!pathValue && !url && !quote) return null;
  const target: Record<string, unknown> = { surface, label };
  if (pathValue) target.path = pathValue;
  if (url) target.url = url;
  if (quote) target.quote = quote;
  const formatValue = optionalString(record.format, 40);
  if (formatValue) target.format = formatValue;
  const rootId = optionalString(record.rootId, 120);
  if (rootId) target.rootId = rootId;
  const fileHash = optionalString(record.fileHash, 128);
  if (fileHash) target.fileHash = fileHash;
  if (record.meta && typeof record.meta === "object" && !Array.isArray(record.meta)) {
    const meta: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(record.meta as Record<string, unknown>)) {
      if (Object.keys(meta).length >= 24) break;
      if (typeof value === "string" && value.trim()) meta[key.slice(0, 40)] = value.slice(0, 500);
      else if (typeof value === "number" && Number.isFinite(value)) meta[key.slice(0, 40)] = value;
    }
    if (Object.keys(meta).length > 0) target.meta = meta;
  }
  return target;
}

function sanitizeMessageMeta(raw: unknown): MessageInput["meta"] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const clean = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const list = [...new Set(
      value
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 200)),
    )].slice(0, 20);
    return list.length > 0 ? list : undefined;
  };
  const tools = clean(record.tools);
  const files = clean(record.files);
  if (!tools && !files) return undefined;
  return { ...(tools ? { tools } : {}), ...(files ? { files } : {}) };
}

function sanitizeMessages(raw: unknown): MessageInput[] {
  if (!Array.isArray(raw)) return [];
  const messages: MessageInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (record.role !== "user" && record.role !== "assistant") continue;
    const content = textField(record.content, MAX_MESSAGE);
    if (!content) continue;
    const createdAt = numberField(record.createdAt, Date.now());
    const id = textField(record.id, 80) ?? `msg_${createdAt}`;
    const meta = sanitizeMessageMeta(record.meta);
    messages.push({
      id,
      role: record.role,
      content,
      createdAt,
      ...(meta ? { meta } : {}),
    });
  }
  return messages.slice(-MAX_MESSAGES);
}

function sanitizeThread(raw: unknown, sessionId: string): ThreadInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = textField(record.id, 80);
  if (!id) return null;
  const target = sanitizeTarget(record.target);
  if (!target) return null;
  const comment = textField(record.comment, MAX_COMMENT);
  if (!comment) return null;
  const status = typeof record.status === "string" && STATUSES.has(record.status) ? record.status : "queued";
  const createdAt = numberField(record.createdAt, Date.now());
  const updatedAt = numberField(record.updatedAt, createdAt);
  const messages = sanitizeMessages(record.messages);
  if (record.sessionId !== undefined && record.sessionId !== sessionId) return null;
  return { id, target, comment, status, createdAt, updatedAt, messages };
}

function loadThreads(db: Database, sessionId: string): Array<Record<string, unknown>> {
  const rows = db.query(
    "SELECT id, target_json, comment, status, created_at, updated_at FROM annotation_threads WHERE session_id = ? ORDER BY created_at ASC, id ASC",
  ).all(sessionId) as Array<Record<string, unknown>>;
  const messageQuery = db.query(
    "SELECT id, role, content, meta_json, created_at FROM annotation_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC",
  );
  return rows.flatMap((row) => {
    try {
      const target = JSON.parse(String(row.target_json));
      const messages = (messageQuery.all(String(row.id)) as Array<Record<string, unknown>>).flatMap((message) => {
        let meta: unknown;
        if (message.meta_json) {
          try { meta = JSON.parse(String(message.meta_json)); } catch { meta = undefined; }
        }
        return [{
          id: String(message.id),
          role: String(message.role),
          content: String(message.content),
          createdAt: Number(message.created_at),
          ...(meta ? { meta } : {}),
        }];
      });
      return [{
        id: String(row.id),
        sessionId,
        target,
        comment: String(row.comment),
        status: String(row.status),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
        messages,
      }];
    } catch {
      return [];
    }
  });
}

function replaceThreads(db: Database, sessionId: string, threads: ThreadInput[]): void {
  const removeMessages = db.query(
    "DELETE FROM annotation_messages WHERE thread_id IN (SELECT id FROM annotation_threads WHERE session_id = ?)",
  );
  const removeThreads = db.query("DELETE FROM annotation_threads WHERE session_id = ?");
  const insertThread = db.query(
    "INSERT INTO annotation_threads (id, session_id, root_id, path, url, surface, status, file_hash, target_json, comment, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const insertMessage = db.query(
    "INSERT INTO annotation_messages (thread_id, id, role, content, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  db.transaction(() => {
    removeMessages.run(sessionId);
    removeThreads.run(sessionId);
    for (const thread of threads) {
      const target = thread.target;
      insertThread.run(
        thread.id,
        sessionId,
        typeof target.rootId === "string" ? target.rootId : null,
        typeof target.path === "string" ? target.path : null,
        typeof target.url === "string" ? target.url : null,
        String(target.surface),
        thread.status,
        typeof target.fileHash === "string" ? target.fileHash : null,
        JSON.stringify(target),
        thread.comment,
        thread.createdAt,
        thread.updatedAt,
      );
      for (const message of thread.messages) {
        insertMessage.run(
          thread.id,
          message.id,
          message.role,
          message.content,
          message.meta ? JSON.stringify(message.meta) : null,
          message.createdAt,
        );
      }
    }
  })();
}

export function createAnnotationRoutes(): Hono {
  const app = new Hono();

  app.get("/api/annotations", (c) => {
    const sessionId = c.req.query("session_id")?.trim();
    if (!sessionId) {
      return c.json({ error: { code: "ANNOTATIONS_INVALID", message: "缺少 session_id" } }, 400);
    }
    const db = openDb();
    return c.json({ threads: loadThreads(db, sessionId.slice(0, 200)) });
  });

  app.put("/api/annotations/sync", async (c) => {
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: { code: "ANNOTATIONS_INVALID", message: "请求体必须是 JSON 对象" } }, 400);
    }
    const sessionId = textField(body.session_id, 200);
    if (!sessionId) {
      return c.json({ error: { code: "ANNOTATIONS_INVALID", message: "缺少 session_id" } }, 400);
    }
    if (!Array.isArray(body.threads)) {
      return c.json({ error: { code: "ANNOTATIONS_INVALID", message: "threads 必须是数组" } }, 400);
    }
    const threads = body.threads
      .slice(0, MAX_THREADS)
      .map((raw) => sanitizeThread(raw, sessionId))
      .filter((thread): thread is ThreadInput => Boolean(thread));
    const db = openDb();
    replaceThreads(db, sessionId, threads);
    return c.json({ ok: true, count: threads.length });
  });

  return app;
}
