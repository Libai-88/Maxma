/**
 * routes/sessions/register-introspection.ts — 自省与导出：state、模板、命令、统计、JSONL/HTML 导出、删除与批量删除、清理临时（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 1052-1194 行整段搬来，路由注册顺序不变。
 */

import { callRpc, type SessionsDeps } from "./shared";
import { normalizeSessionId } from "../../../../bun-sidecar/src/kernel/session-catalog";
import { cleanupSessionData } from "../../services/session-cleanup";
import { RuntimeCommandEntry } from "../../services/runtime-entry";
import { sessionHasPersistedArtifacts } from "../docs";
import type { SessionsRouteCtx } from "./context";

type DeleteAudit = (type: string, target: string, targetId: string, detail: string, status?: string) => void;

const stateEntries = new WeakMap<SessionsDeps, RuntimeCommandEntry>();
function createStateEntry(deps: SessionsDeps): RuntimeCommandEntry {
  const entry = new RuntimeCommandEntry({
    sessions: deps.hub.sessions,
    callRpc: (method, params) => callRpc(deps, method, params),
    broadcast: (sid, ev) => deps.hub.io.sendEvent(sid, { type: ev.type, payload: (ev.payload ?? {}) as Record<string, unknown> }),
    runtimeRegistry: deps.hub.runtimeRegistry,
  });
  stateEntries.set(deps, entry);
  return entry;
}

async function deleteSession(deps: SessionsDeps, sessionId: string) {
  const params = { session_id: sessionId };
  const live = deps.hub.sessions.has(sessionId) && (await callRpc(deps, "destroy_session", params)).ok;
  // 销毁活会话不会删除 JSONL；从未落盘的会话则没有文件。
  const persisted = await callRpc<{ deleted: boolean }>(deps, "delete_persisted_session", params);
  if (!live && !(persisted.ok && persisted.result.deleted) && !sessionHasPersistedArtifacts(sessionId)) return null;

  const result = cleanupSessionData(sessionId);
  for (const error of result.errors) console.warn(`[session-cleanup] ${sessionId.slice(0, 8)} ${error}`);
  if (result.errors.length) {
    const audit: DeleteAudit | undefined = deps.audit;
    try { audit?.("session", "delete-cleanup", sessionId, "会话清理部分失败：" + result.errors.join("; "), "error"); }
    catch (error) { console.warn(`[session-cleanup] audit: ${String(error)}`); }
  }
  deps.hub.runtimeRegistry?.clear(sessionId);
  deps.onSessionDeleted?.(sessionId);
  return { live, errors: result.errors };
}

export function registerIntrospection(ctx: SessionsRouteCtx): void {
  const { deps } = ctx;
  const app = ctx.app;

  // ── 会话状态（STATE-001）──
  /**
   * pi 的会话只读状态：选中模型、**虚拟模型路由后的实际模型**、思考档位、是否空闲。
   * `routed_model` 只在虚拟模型被选中且已有成功应答时非空。
   */
  app.get("/api/sessions/:sessionId/state", async (c) => {
    const sid = c.req.param("sessionId");
    const entry = stateEntries.get(deps) ?? createStateEntry(deps);
    const receipt = await entry.execute({ kind: "session_state", sessionId: sid });
    if (!receipt.ok) return c.json({ detail: receipt.error?.message ?? "会话不存在" }, 404);
    return c.json({ session_id: sid, ...(receipt.state ?? {}) });
  });

  // ── Prompt templates（PROMPT-TPL-001）──
  /**
   * 列出 pi 发现的提示词模板（`~/.pi/agent/prompts/*.md` 与 `.pi/prompts/`）。
   * 每个模板的文件名即斜杠命令名，前端据此补全。
   */
  app.get("/api/sessions/:sessionId/prompt-templates", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ templates: Array<Record<string, unknown>> }>(
      deps,
      "list_prompt_templates",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, templates: result.result.templates });
  });

  // ── Extension commands（EXT-CMD-001）──
  /**
   * 列出 pi 扩展 `pi.registerCommand()` 注册的斜杠命令。与 prompt templates
   * 分开：命令由扩展 handler 执行，模板会被展开成提示词；前端两类都进菜单，
   * 但来源标签不同。
   */
  app.get("/api/sessions/:sessionId/commands", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ commands: Array<Record<string, unknown>> }>(
      deps,
      "get_commands",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, commands: result.result.commands });
  });

  // ── 会话统计（TREE-004）──
  // pi 的 getSessionStats 覆盖**全部** entry（含被压缩掉的历史），
  // 所以 token/cost 反映真实计费，而不是当前上下文。
  app.get("/api/sessions/:sessionId/stats", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ stats: Record<string, unknown> }>(deps, "get_session_stats", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, ...result.result.stats });
  });

  // ── 导出 JSONL（EXPORT-002）──
  // 与 HTML 导出的差别：JSONL 是 pi 的**原始会话格式**，可被 /import 读回，
  // 也适合程序处理；HTML 只用于人看。
  app.post("/api/sessions/:sessionId/export/jsonl", async (c) => {
    const sid = c.req.param("sessionId");
    // 导出目标由后端固定策略决定，不接受客户端指定任意写盘路径。
    const result = await callRpc<{ ok: boolean; path: string | null }>(deps, "export_session_jsonl", {
      session_id: sid,
    });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "export_jsonl", sid, result.result.path ?? "");
    return c.json({ session_id: sid, path: result.result.path });
  });

  // ── 导出 HTML（TREE-004）──
  app.post("/api/sessions/:sessionId/export", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ ok: boolean; path: string | null }>(deps, "export_session_html", {
      session_id: sid,
    });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "export", sid, result.result.path ?? "");
    return c.json({ session_id: sid, path: result.result.path });
  });

  app.delete("/api/sessions/:sessionId/messages", async (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后清空" }, 409);
    }
    const result = await callRpc<{ status: string }>(deps, "clear_messages", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "clear", sid, "清空会话消息");
    return c.json({ status: "cleared", cleared_turns: 0 });
  });

  // ── 删除 / 批量删除 / 清理临时 ──
  app.delete("/api/sessions/:sessionId", async (c) => {
    const raw = c.req.param("sessionId");
    const sid = normalizeSessionId(raw) ?? raw;
    const removed = await deleteSession(deps, sid);
    if (!removed) return c.json({ detail: "会话不存在" }, 404);
    deps.audit?.("session", "delete", sid, removed.live ? "会话删除" : "历史会话删除");
    return c.json({ status: "deleted", ...(removed.live ? {} : { persisted: true }),
      ...(removed.errors.length ? { cleanup_errors: removed.errors } : {}) });
  });

  app.post("/api/sessions/batch-delete", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { session_ids?: unknown };
    const requested = Array.isArray(body.session_ids)
      ? body.session_ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    const deleted: string[] = [];
    const seen = new Set<string>();
    for (const raw of requested) {
      const sid = normalizeSessionId(raw) ?? raw;
      if (seen.has(sid)) continue;
      seen.add(sid);
      if (!await deleteSession(deps, sid)) continue;
      deleted.push(sid);
      deps.audit?.("session", "delete", sid, "批量删除会话");
    }
    return c.json({ deleted, count: deleted.length });
  });

  app.post("/api/sessions/clear-temp", async (c) => {
    const deleted: string[] = [];
    for (const sid of [...deps.hub.sessions.keys()]) {
      if (!await deleteSession(deps, sid)) continue;
      deleted.push(sid);
      deps.audit?.("session", "delete", sid, "清理临时会话");
    }
    return c.json({ deleted, count: deleted.length });
  });
}

