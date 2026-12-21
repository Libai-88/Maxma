/**
 * routes/memory.ts — 记忆页 API（三层：persona / project / session）。
 *
 * 原有 persona 读写语义保持不变（同一文件、同一投影）；新增：
 *   - `?scope=persona|project|session|all` 分层读取（默认 all，UI 用 tab 切换）
 *   - `POST /api/memory` 手工写入任意层（project/session 必须带 key）
 *   - `GET /api/memory/export` / `POST /api/memory/import` 打包迁移
 *   - `GET /api/memory/conflicts` 列出裁决记录（合并/冲突处理留痕）
 */

import { Hono } from "hono";

import {
  addMemory,
  appendConflictDecision,
  conflictsLogPath,
  exportMemoryBundle,
  fallbackSessionEventId,
  importMemoryBundle,
  listMemories,
  loadYamlDocument,
  localTimestamp,
  memoryStats as layerStats,
  personaMemoryPath,
  projectsDir,
  safeMemoryKey,
  sessionsDir,
  type MemoryScope,
} from "../services/memory-store";
import * as fs from "node:fs";
import * as path from "node:path";

const PROJECTION_OPERATIONS_KEY = "_maxma_ltm_projection_operations";

/** 这次编辑实际改了哪些字段：变更记录里写出来，用户才知道动过什么。 */
function changedFields(body: { content?: string; category?: string }): string[] {
  const fields: string[] = [];
  if (typeof body.content === "string") fields.push("内容");
  if (typeof body.category === "string") fields.push("分类");
  return fields;
}

export function memoryFilePath(): string {
  return personaMemoryPath();
}

function writeDocument(filePath: string, document: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, Bun.YAML.stringify(document), "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best-effort
    }
    throw err;
  }
}

type MemoryLayer = MemoryScope;

interface MemoryTarget {
  scope: MemoryLayer;
  file: string;
  /** 读取 JSONL 时用于生成缺 id 条目的投影 id（source 文件名）。 */
  source?: string;
}

function resolveMemoryTarget(scopeRaw: unknown, sourceRaw: unknown): MemoryTarget {
  const scope: MemoryLayer = scopeRaw === undefined || scopeRaw === "" || scopeRaw === null
    ? "persona"
    : scopeRaw === "persona" || scopeRaw === "project" || scopeRaw === "session"
      ? scopeRaw
      : (() => { throw new Error("无效 scope，仅支持 persona/project/session") })();
  if (scope === "persona") return { scope, file: memoryFilePath() };
  const source = typeof sourceRaw === "string" ? sourceRaw.trim() : "";
  if (!source) throw new Error(scope === "project" ? "项目层记忆需要 source（项目 key）" : "会话层记忆需要 source（会话 key）");
  const key = safeMemoryKey(source, scope === "project" ? "project key" : "session key");
  return scope === "project"
    ? { scope, file: path.join(projectsDir(), `${key}.yaml`), source: key }
    : { scope, file: path.join(sessionsDir(), `${key}.jsonl`), source: key };
}

function writeTextAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    throw err;
  }
}

const MAX_MEMORY_FILE_BYTES = 8 * 1024 * 1024;

function readSessionLines(filePath: string): string[] {
  if (!fs.existsSync(filePath)) return [];
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size > MAX_MEMORY_FILE_BYTES) throw new Error("会话记忆文件不可读或超过大小上限");
  return fs.readFileSync(filePath, "utf8").split(/\r?\n/);
}

function parseScope(value: string | undefined): MemoryScope | "all" {
  return value === "persona" || value === "project" || value === "session" ? value : "all";
}

/** 记忆统计（total/categories）——capabilities 聚合复用。
 *  不再给 `avg_confidence`：写入方从不设置 confidence，恒为 1.0 的"平均置信度"
 *  是凭空造出的可信度信号。 */
export function memoryStats(): { total: number; categories: Record<string, number> } {
  const stats = layerStats("all");
  return { total: stats.total, categories: stats.categories };
}

export function memoryStatsSummary(): { total: number; categories: Record<string, number> } {
  return memoryStats();
}

export function createMemoryRoutes(): Hono {
  const app = new Hono();

  app.get("/api/memory", (c) => {
    const q = c.req.query("q");
    const category = c.req.query("category");
    const scope = parseScope(c.req.query("scope"));

    let facts = listMemories(scope);
    if (q) {
      const ql = q.toLowerCase();
      facts = facts.filter((f) => f.content.toLowerCase().includes(ql));
    }
    if (category && category !== "all") {
      facts = facts.filter((f) => f.category === category);
    }
    return c.json(facts);
  });

  app.get("/api/memory/stats", (c) => {
    if (c.req.query("scope")) return c.json(layerStats(parseScope(c.req.query("scope"))));
    return c.json(memoryStatsSummary());
  });

  app.post("/api/memory", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      scope?: unknown; content?: unknown; category?: unknown; key?: unknown;
    };
    try {
      const scope = body.scope === "project" || body.scope === "session" ? body.scope : "persona";
      const fact = addMemory({
        scope,
        content: String(body.content ?? ""),
        category: typeof body.category === "string" ? body.category : undefined,
        key: typeof body.key === "string" ? body.key : undefined,
      });
      return c.json(fact, 201);
    } catch (error) {
      return c.json({ detail: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  app.get("/api/memory/export", (c) => {
    return c.json(exportMemoryBundle());
  });

  app.post("/api/memory/import", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { bundle?: unknown; mode?: unknown } | null;
    if (!body || typeof body !== "object") return c.json({ detail: "请求体必须是 JSON" }, 400);
    try {
      const mode = body.mode === "replace" ? "replace" : "merge";
      const result = importMemoryBundle(body.bundle, mode);
      appendConflictDecision({ action: "import", mode, result });
      return c.json({ status: "imported", ...result });
    } catch (error) {
      return c.json({ detail: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  app.get("/api/memory/conflicts", (c) => {
    const file = conflictsLogPath();
    const records: unknown[] = [];
    try {
      const raw = fs.readFileSync(file, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try { records.push(JSON.parse(line)) } catch { /* 跳过坏行 */ }
      }
    } catch {
      // 没有裁决记录
    }
    return c.json(records.slice(-100));
  });

  app.post("/api/memory/conflicts", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { ids?: unknown; kept?: unknown; reason?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    if (ids.length < 2) return c.json({ detail: "至少需要 2 个记忆 id" }, 400);
    const kept = typeof body.kept === "string" && body.kept.trim() ? body.kept.trim() : ids[0]!;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    appendConflictDecision({ action: "resolve", ids, kept, reason });
    return c.json({ status: "recorded", ids, kept, reason });
  });

  app.delete("/api/memory/:memoryId", (c) => {
    const memoryId = c.req.param("memoryId");
    try {
      const target = resolveMemoryTarget(c.req.query("scope"), c.req.query("source") ?? c.req.query("key"));
      if (target.scope === "session") {
        const lines = readSessionLines(target.file);
        let found = false;
        const remaining: string[] = [];
        // 缺 id 的历史行按内容哈希匹配，与列表展示的 id 用同一算法——
        // 否则这类条目看得见、却删不掉（DELETE 永远 404）。
        const seenContent = new Map<string, number>();
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line) as { id?: unknown; content?: unknown };
            if (parsed && typeof parsed === "object") {
              const content = typeof parsed.content === "string" ? parsed.content : "";
              const occurrence = seenContent.get(content) ?? 0;
              seenContent.set(content, occurrence + 1);
              const effectiveId = typeof parsed.id === "string"
                ? parsed.id
                : fallbackSessionEventId(target.source ?? "", content, occurrence);
              if (effectiveId === memoryId) {
                found = true;
                continue;
              }
            }
          } catch { /* 坏行原样保留 */ }
          remaining.push(line);
        }
        if (!found) return c.json({ detail: `未找到 ID 为 ${memoryId} 的记忆` }, 404);
        writeTextAtomic(target.file, remaining.length ? `${remaining.join("\n")}\n` : "");
        appendConflictDecision({
          action: "delete",
          scope: target.scope,
          id: memoryId,
          ...(target.source ? { source: target.source } : {}),
        });
        return c.json({ status: "deleted", id: memoryId, scope: target.scope });
      }
      const document = loadYamlDocument(target.file);
      if (document === null) return c.json({ detail: "记忆存储不可读" }, 503);
      const matchingKey = Object.keys(document).find(
        (key) => key === memoryId && key !== PROJECTION_OPERATIONS_KEY,
      );
      if (matchingKey === undefined) {
        return c.json({ detail: `未找到 ID 为 ${memoryId} 的记忆` }, 404);
      }
      delete document[matchingKey];
      writeDocument(target.file, document);
      appendConflictDecision({
        action: "delete",
        scope: target.scope,
        id: memoryId,
        ...(target.source ? { source: target.source } : {}),
      });
      return c.json({ status: "deleted", id: memoryId, scope: target.scope });
    } catch (error) {
      return c.json({ detail: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  app.put("/api/memory/:memoryId", async (c) => {
    const memoryId = c.req.param("memoryId");
    const body = (await c.req.json().catch(() => ({}))) as {
      content?: string;
      category?: string;
      scope?: unknown;
      source?: unknown;
      key?: unknown;
    };
    // 与 addMemory 的长度约束对齐：同一份记忆，新建时有 4000 上限，
    // 编辑时没有就会写出新建路径拒绝接收的条目。
    if (typeof body.content === "string" && body.content.length > 4_000) {
      return c.json({ detail: "content 超过 4000 字符" }, 400);
    }
    try {
      const target = resolveMemoryTarget(
        c.req.query("scope") ?? body.scope,
        c.req.query("source") ?? body.source ?? body.key ?? c.req.query("key"),
      );
      if (target.scope === "session") {
        const lines = readSessionLines(target.file);
        let matched = false;
        const updatedLines: string[] = [];
        for (const line of lines) {
          if (!line.trim()) continue;
          let output = line;
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            if (parsed && typeof parsed === "object" && parsed.id === memoryId) {
              matched = true;
              if (typeof body.content === "string") parsed.content = body.content;
              if (typeof body.category === "string") parsed.category = body.category;
              parsed.updatedAt = localTimestamp();
              output = JSON.stringify(parsed);
            }
          } catch { /* 坏行原样保留 */ }
          updatedLines.push(output);
        }
        if (!matched) return c.json({ detail: `未找到 ID 为 ${memoryId} 的记忆` }, 404);
        writeTextAtomic(target.file, `${updatedLines.join("\n")}\n`);
        appendConflictDecision({
          action: "update",
          scope: target.scope,
          id: memoryId,
          ...(typeof body.category === "string" ? { category: body.category } : {}),
          ...(target.source ? { source: target.source } : {}),
          ...(changedFields(body).length > 0 ? { fields: changedFields(body) } : {}),
        });
        return c.json({ status: "updated", id: memoryId, scope: target.scope });
      }
      const document = loadYamlDocument(target.file);
      if (document === null) return c.json({ detail: "记忆存储不可读" }, 503);
      const matchingKey = Object.keys(document).find(
        (key) => key === memoryId && key !== PROJECTION_OPERATIONS_KEY,
      );
      if (matchingKey === undefined) {
        return c.json({ detail: `未找到 ID 为 ${memoryId} 的记忆` }, 404);
      }
      const entry = document[matchingKey];
      if (entry === null || typeof entry !== "object") {
        return c.json({ detail: "记忆条目格式异常" }, 400);
      }
      const mutable = entry as Record<string, unknown>;
      if (typeof body.content === "string") mutable.description = body.content;
      if (typeof body.category === "string") mutable.theme = body.category;
      // 更新时间必须跟着改：此前 persona/project 层漏写，界面「更新」列
      // 永远显示首次写入时间，看起来像编辑没生效。
      mutable.latest_update_time = localTimestamp();
      document[matchingKey] = mutable;
      writeDocument(target.file, document);
      // 日常编辑也要留痕：变更记录此前只有导入与裁决两类，
      // 用户改了什么在记录里查不到。
      appendConflictDecision({
        action: "update",
        scope: target.scope,
        id: memoryId,
        ...(typeof body.category === "string" ? { category: body.category } : {}),
        ...(target.source ? { source: target.source } : {}),
        ...(changedFields(body).length > 0 ? { fields: changedFields(body) } : {}),
      });
      return c.json({ status: "updated", id: memoryId, scope: target.scope });
    } catch (error) {
      return c.json({ detail: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  return app;
}
