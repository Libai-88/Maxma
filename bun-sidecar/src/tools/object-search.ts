import type { MaxmaToolDescriptor, MaxmaToolResult } from "./descriptor";
import { clampLimit } from "./descriptor";
import type { AgentRun } from "../contracts/agent-run";
import { getMaterial, listMaterials, searchMaterials } from "../store/agent-store";
import { listSessionDocumentSummaries } from "../store/doc-store";
import { readThroughObjects } from "../store/object-store";
import { getAgentRun, listAgentRuns, toolRunId } from "../store/run-store";
import { runRegistry } from "../runtime/run-registry";
import { failureResult } from "./tool-failure";
import { loadPersistedConversation, searchConversationMessages } from "./conversation-search";

export interface ObjectSearchToolContext {
  sessionId: string;
  /** 会话实时消息（bridge 注入，压缩后只含活跃上下文）；仅作无完整时间线时的后备。 */
  getSessionMessages?: () => unknown[];
  /** 完整会话分支时间线（含压缩点之前全部消息），由 sessionManager 分支 entries 转换。 */
  getSessionTimeline?: () => unknown[];
}

function text(payload: unknown, details?: unknown): MaxmaToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], ...(details ? { details } : {}) };
}

function sessionGuard(context: ObjectSearchToolContext, params: Record<string, unknown>): string | MaxmaToolResult {
  const requested = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
  if (requested && requested !== context.sessionId) {
    return failureResult("invalid_input", "SESSION_MISMATCH", "只能查询当前会话的数据；sessionId 可省略或填当前会话 id。");
  }
  return context.sessionId;
}

function matchesQuery(haystack: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = haystack.toLowerCase();
  if (hay.includes(q)) return true;
  return q.split(/\s+/).filter((t) => t.length >= 2).every((t) => hay.includes(t));
}

const CONVERSATION_SWITCH = "MAXMA_CONVERSATION_SEARCH";

/** 会话历史检索开关：默认 on；设为 off 时返回结构化不可用而不是抛异常。 */
function conversationSearchEnabled(): boolean {
  return (process.env[CONVERSATION_SWITCH] ?? "").trim().toLowerCase() !== "off";
}

function conversationMessages(context: ObjectSearchToolContext, sessionId: string): unknown[] {
  if (context.getSessionTimeline) {
    try {
      const full = context.getSessionTimeline();
      if (Array.isArray(full) && full.length > 0) return full;
    } catch {
      // 继续走后备时间线
    }
  }
  let live: unknown[] | null = null;
  if (context.getSessionMessages) {
    try {
      const value = context.getSessionMessages();
      if (Array.isArray(value)) live = value;
    } catch { /* ignore */ }
  }
  // 压缩后活跃 `session.messages` 只剩摘要与近期消息：磁盘 JSONL 含完整历史且引擎同步落盘，优先取更长的时间线。
  const persisted = loadPersistedConversation(sessionId);
  if (persisted && (!live || persisted.length >= live.length)) return persisted;
  return live ?? persisted ?? [];
}

/** `kind="conversation"`：只搜本会话的历史消息，不跨会话、不写回 session。 */
function conversationSearch(
  context: ObjectSearchToolContext,
  sessionId: string,
  params: Record<string, unknown>,
  query: string,
): MaxmaToolResult {
  if (!conversationSearchEnabled()) {
    return failureResult(
      "unavailable",
      "CONVERSATION_SEARCH_DISABLED",
      "会话历史检索已关闭（MAXMA_CONVERSATION_SEARCH=off）：改用 kind=object 检索材料与对象。",
    );
  }
  const rawCursor = params.cursor;
  const cursor = typeof rawCursor === "number"
    ? rawCursor
    : typeof rawCursor === "string" && rawCursor.trim() ? Number(rawCursor) : Number.NaN;
  const found = searchConversationMessages({
    messages: conversationMessages(context, sessionId),
    query,
    ...(Number.isFinite(cursor) ? { cursor } : {}),
    limit: clampLimit(params.limit, 5, 10),
  });
  const items = found.items.map(({ index, role, snippet, timestamp }) => ({
    index, role, snippet, ...(timestamp !== undefined ? { timestamp } : {}),
  }));
  const hint = found.nextCursor !== null
    ? `还有更早命中：再传 kind=conversation 与 cursor=${found.nextCursor} 继续往前翻页。`
    : (items.length ? undefined : "未命中：缩短关键词，或用空 query 列出最近对话。");
  return text({
    ok: true,
    kind: "conversation",
    sessionId,
    query,
    items,
    nextCursor: found.nextCursor,
    totalScanned: found.totalScanned,
    ...(hint ? { hint } : {}),
  }, {
    ok: true,
    kind: "conversation",
    nextCursor: found.nextCursor,
    totalScanned: found.totalScanned,
    sourceRefs: found.items.map((item) => item.sourceRef),
    indexes: found.items.map((item) => item.index),
  });
}

/** 只读跨源聚合：材料全文 + 对象索引/旧源映射 + 当前会话 Deck/Canvas 文档摘要。 */
export function searchSessionObjects(sessionId: string, query: string, types: string[], limit: number) {
  const typeSet = new Set(types.map((t) => t.trim().toLowerCase()).filter(Boolean));
  const typeOk = (type: string, kind?: string) => !typeSet.size || typeSet.has(type.toLowerCase()) || Boolean(kind && typeSet.has(kind.toLowerCase()));
  const out: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  const kindFilter = typeSet.has("image") && !typeSet.has("text") ? "image" as const
    : typeSet.has("text") && !typeSet.has("image") ? "text" as const : undefined;
  const materialWanted = !typeSet.size || typeSet.has("material") || typeSet.has("text") || typeSet.has("image");
  if (materialWanted) {
    const materials = query.trim()
      ? searchMaterials(sessionId, { query, ...(kindFilter ? { kind: kindFilter } : {}), limit: 20 })
      : listMaterials(sessionId, { ...(kindFilter ? { kind: kindFilter } : {}), limit: 20 });
    for (const m of materials) {
      if (seen.has(m.id) || !typeOk("material", m.kind)) continue;
      const hay = `${m.title} ${m.summary} ${m.source}`;
      // searchMaterials 已命中正文关键词；query 为空时直接通过
      if (query.trim() && !matchesQuery(hay, query)) {
        const row = getMaterial(m.id, sessionId);
        if (!row || row.kind !== "text" || !matchesQuery(`${hay} ${row.content}`, query)) continue;
      }
      seen.add(m.id);
      out.push({ id: m.id, type: "material", kind: m.kind, title: m.title, summary: m.summary.slice(0, 200),
        ...(m.source ? { source: m.source.slice(0, 300) } : {}), bytes: m.bytes, updatedAt: m.createdAt });
    }
  }

  for (const obj of readThroughObjects(sessionId, { limit: 50 })) {
    if (seen.has(obj.id) || !typeOk(obj.type, obj.kind)) continue;
    if (!matchesQuery(`${obj.id} ${obj.title} ${obj.summary} ${obj.kind}`, query)) continue;
    seen.add(obj.id);
    out.push({ id: obj.id, type: obj.type, kind: obj.kind, title: obj.title, summary: obj.summary.slice(0, 200),
      revision: obj.revision, ...(obj.status ? { status: obj.status } : {}), updatedAt: obj.updatedAt });
  }

  for (const doc of listSessionDocumentSummaries(sessionId)) {
    if (seen.has(doc.id) || !typeOk(doc.kind, doc.kind)) continue;
    if (!matchesQuery(`${doc.id} ${doc.title} ${doc.kind} ${doc.stage ?? ""}`, query)) continue;
    seen.add(doc.id);
    out.push({ id: doc.id, type: doc.kind, kind: doc.kind, title: doc.title,
      summary: `revision ${doc.revision}${doc.stage ? ` stage ${doc.stage}` : ""} research ${doc.researchCount ?? 0}`,
      revision: doc.revision, updatedAt: doc.updatedAt });
  }

  return out.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0)).slice(0, limit);
}

function compactRun(run: AgentRun, detailed: boolean): Record<string, unknown> {
  const receipt = run.receipt && typeof run.receipt === "object" ? run.receipt : null;
  const failureKind = receipt && typeof receipt.failureKind === "string" ? receipt.failureKind : undefined;
  return {
    runId: run.runId || run.id,
    id: run.id,
    kind: run.kind,
    state: run.state,
    title: run.title,
    summary: run.summary.slice(0, 240),
    ...(run.error ? { error: run.error.slice(0, 400) } : {}),
    ...(failureKind ? { failureKind } : {}),
    materialIds: run.materialIds.slice(0, 12),
    objectIds: run.objectIds.slice(0, 12),
    ...(detailed && receipt ? {
      receipt: {
        ...(typeof receipt.researchId === "string" ? { researchId: receipt.researchId } : {}),
        ...(typeof receipt.toolName === "string" ? { toolName: receipt.toolName } : {}),
        ...(typeof receipt.changed === "boolean" ? { changed: receipt.changed } : {}),
        ...(typeof receipt.revision === "number" ? { revision: receipt.revision } : {}),
      },
    } : {}),
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    ...(run.startedAt !== null ? { startedAt: run.startedAt } : {}),
    ...(run.finishedAt !== null ? { finishedAt: run.finishedAt } : {}),
  };
}

function findSessionRun(sessionId: string, rawRunId: string): AgentRun | null {
  const candidates = [...new Set([rawRunId, toolRunId(sessionId, rawRunId)])];
  const merged = new Map<string, AgentRun>();
  for (const id of candidates) {
    for (const candidate of [getAgentRun(id), runRegistry.get(id)]) {
      if (!candidate || candidate.sessionId !== sessionId) continue;
      const prev = merged.get(candidate.id);
      if (!prev || candidate.updatedAt >= prev.updatedAt) merged.set(candidate.id, candidate);
    }
  }
  return [...merged.values()][0] ?? null;
}

export function objectSearchTool(context: ObjectSearchToolContext): MaxmaToolDescriptor {
  return {
    name: "object_search",
    label: "搜索会话对象",
    description: "搜本会话材料/对象，或 kind=conversation 搜对话。",
    parameters: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        query: { type: "string" },
        types: { type: "array", items: { type: "string" } },
        kind: { type: "string" },
        cursor: { type: "number" },
        limit: { type: "number" },
      },
      required: ["query"],
    },
    approval: "read",
    resultBudget: { maxChars: 6_000, minArrayItems: 3 },
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = rawParams && typeof rawParams === "object" ? rawParams as Record<string, unknown> : {};
      const sessionId = sessionGuard(context, params);
      if (typeof sessionId !== "string") return sessionId;
      if (typeof params.query !== "string") return failureResult("invalid_input", "INVALID_INPUT", "query 必须是字符串（空字符串列出最近对象）。");
      const kind = typeof params.kind === "string" ? params.kind.trim().toLowerCase() : "";
      if (kind === "conversation") return conversationSearch(context, sessionId, params, params.query);
      if (kind && kind !== "object") {
        return failureResult("invalid_input", "UNKNOWN_KIND", `kind 只支持 object（默认）或 conversation：${kind.slice(0, 40)}`);
      }
      const types = Array.isArray(params.types) ? params.types.filter((t): t is string => typeof t === "string").slice(0, 8) : [];
      const limit = clampLimit(params.limit, 15, 30);
      const results = searchSessionObjects(sessionId, params.query.slice(0, 240), types, limit);
      return text({
        ok: true,
        sessionId,
        count: results.length,
        results,
        ...(!results.length ? { hint: "未命中可缩短关键词、去掉 types 限制，或用 run_status 查看文档 revision。" } : {}),
      }, { ok: true, count: results.length });
    },
  };
}

export function runStatusTool(context: ObjectSearchToolContext): MaxmaToolDescriptor {
  return {
    name: "run_status",
    label: "查询运行状态",
    description: "查本会话运行任务与文档 revision、阶段。",
    parameters: {
      type: "object",
      properties: { sessionId: { type: "string" }, runId: { type: "string" } },
      additionalProperties: false,
    },
    approval: "read",
    resultBudget: { maxChars: 6_000, minArrayItems: 3 },
    async execute(_toolCallId, rawParams): Promise<MaxmaToolResult> {
      const params = rawParams && typeof rawParams === "object" ? rawParams as Record<string, unknown> : {};
      const sessionId = sessionGuard(context, params);
      if (typeof sessionId !== "string") return sessionId;
      const runId = typeof params.runId === "string" ? params.runId.trim() : "";
      const documents = listSessionDocumentSummaries(sessionId);
      if (runId) {
        const run = findSessionRun(sessionId, runId);
        if (!run) {
          return failureResult("invalid_input", "RUN_NOT_FOUND", `当前会话没有这条运行记录：${runId}`, {
            hint: "先用 object_search 查对象/研究 id，或不传 runId 调用 run_status 查看最近任务。",
          });
        }
        return text({ ok: true, sessionId, run: compactRun(run, true), documents }, { ok: true, runId: run.id, materialIds: run.materialIds });
      }

      const merged = new Map<string, AgentRun>();
      for (const run of [...listAgentRuns(sessionId, 25), ...runRegistry.list(sessionId, 25)]) {
        if (run.sessionId !== sessionId) continue;
        const prev = merged.get(run.id);
        if (!prev || run.updatedAt >= prev.updatedAt) merged.set(run.id, run);
      }
      const sorted = [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      const activeCount = sorted.filter((r) => !["succeeded", "failed", "cancelled"].includes(r.state)).length;
      const runs = sorted.slice(0, 12).map((r) => compactRun(r, false));
      return text({
        ok: true,
        sessionId,
        activeCount,
        runs,
        documents,
        note: "仅 state=succeeded 代表工具成功；failed/cancelled 需先查看 error 与 failureKind。文档 revision 用于后续 CAS 写入。",
      }, { ok: true, runIds: runs.map((r) => String(r.id)) });
    },
  };
}
