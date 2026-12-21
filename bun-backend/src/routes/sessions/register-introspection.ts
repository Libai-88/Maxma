/**
 * routes/sessions/register-introspection.ts — 自省与导出：state、模板、命令、统计、JSONL/HTML 导出、删除与批量删除、清理临时（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 1052-1194 行整段搬来，路由注册顺序不变。
 */

import { callRpc } from "./shared";
import { normalizeSessionId } from "../../../../bun-sidecar/src/kernel/session-catalog";
import type { SessionsRouteCtx } from "./context";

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
    const result = await callRpc<Record<string, unknown>>(deps, "get_session_state", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, ...result.result });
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
    const record = deps.hub.sessions.get(sid);
    if (record) {
      await callRpc(deps, "destroy_session", { session_id: sid });
      // 内存会话销毁后，磁盘 JSONL 还在——不删就会在历史列表里"复活"
      // （用户视角：删掉的会话重启后又出现了）。best-effort：从未落盘的会话没有文件。
      await callRpc(deps, "delete_persisted_session", { session_id: sid });
      deps.audit?.("session", "delete", sid, "会话删除");
      return c.json({ status: "deleted" });
    }
    // 磁盘历史会话（重启后、未恢复到 hub）：删文件本身。
    const removed = await callRpc<{ deleted: boolean }>(deps, "delete_persisted_session", { session_id: sid });
    if (!removed.ok) return c.json({ detail: "会话不存在" }, 404);
    deps.audit?.("session", "delete", sid, "历史会话删除");
    return c.json({ status: "deleted", persisted: true });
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
      let removed = false;
      if (deps.hub.sessions.has(sid)) {
        await callRpc(deps, "destroy_session", { session_id: sid });
        removed = true;
      }
      // 内存销毁不等于磁盘删除：批量路径也必须清理持久化 JSONL，否则重启后会话复活。
      const persisted = await callRpc<{ deleted: boolean }>(deps, "delete_persisted_session", { session_id: sid });
      if (persisted.ok && persisted.result.deleted) removed = true;
      if (removed) {
        deleted.push(sid);
        deps.audit?.("session", "delete", sid, "批量删除会话");
      }
    }
    return c.json({ deleted, count: deleted.length });
  });

  app.post("/api/sessions/clear-temp", async (c) => {
    const deleted: string[] = [];
    for (const sid of [...deps.hub.sessions.keys()]) {
      await callRpc(deps, "destroy_session", { session_id: sid });
      await callRpc(deps, "delete_persisted_session", { session_id: sid });
      deleted.push(sid);
      deps.audit?.("session", "delete", sid, "清理临时会话");
    }
    return c.json({ deleted, count: deleted.length });
  });
}

