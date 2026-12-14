/**
 * routes/sessions/register-messages.ts — 消息读取与撤回（messages、message-image、last-assistant-text、undo）（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 455-541 行整段搬来，路由注册顺序不变。
 */

import { callRpc, ROLE_MAP } from "./shared";
import type { SessionsRouteCtx } from "./context";

export function registerMessages(ctx: SessionsRouteCtx): void {
  const { deps } = ctx;
  const app = ctx.app;

  // ── 消息（role 映射 user→human / assistant→ai，契约对齐 Python）──
  app.get("/api/sessions/:sessionId/messages", async (c) => {
    const sid = c.req.param("sessionId");
    const limitRaw = c.req.query("limit");
    const limit = limitRaw !== undefined ? Number(limitRaw) : 50;
    if (!Number.isFinite(limit) || limit < 1 || limit > 500) {
      return c.json({ detail: "limit 必须在 1-500 之间" }, 400);
    }
    // HISTORY-CURSOR-001：`before` 是从尾部数的绝对消息下标（不包含）。
    // 不传时取尾部一页；前端用 start_index/has_more 继续向前翻。
    const beforeRaw = c.req.query("before");
    const before = beforeRaw !== undefined ? Number(beforeRaw) : undefined;
    if (before !== undefined && (!Number.isFinite(before) || !Number.isInteger(before) || before < 0)) {
      return c.json({ detail: "before 必须是大于等于 0 的整数" }, 400);
    }
    const result = await callRpc<{
      messages: Array<Record<string, unknown>>;
      total: number;
      start_index?: number;
      has_more?: boolean;
    }>(
      deps,
      "get_messages",
      { session_id: sid, limit, ...(before !== undefined ? { before } : {}) },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    const normalized = result.result.messages.map((m) => ({
      ...m,
      role: ROLE_MAP[String(m.role ?? "")] ?? String(m.role ?? ""),
    }));
    return c.json({
      session_id: sid,
      messages: normalized,
      total: result.result.total,
      start_index: result.result.start_index ?? 0,
      has_more: result.result.has_more ?? false,
      source: "sidecar", // CACHE-RECONCILE-001：前端据此做缓存校准
    });
  });

  // ── 历史图片按需取回（HISTORY-IMAGE-001）──
  // get_messages 对大图只回 image_ref，避免把整段 base64 塞进每次历史响应。
  app.get("/api/sessions/:sessionId/message-image", async (c) => {
    const sid = c.req.param("sessionId");
    const message = Number(c.req.query("message"));
    const block = Number(c.req.query("block"));
    if (!Number.isInteger(message) || message < 0 || !Number.isInteger(block) || block < 0) {
      return c.json({ detail: "message/block 必须是大于等于 0 的整数" }, 400);
    }
    const result = await callRpc<{ data: string; mimeType: string; bytes: number }>(
      deps,
      "get_message_image",
      { session_id: sid, message, block },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json(result.result);
  });

  // ── 最后一条 assistant 文本（/copy 用；只读）──
  app.get("/api/sessions/:sessionId/last-assistant-text", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ text: string; timestamp: number | null }>(
      deps,
      "get_last_assistant_text",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, ...result.result });
  });

  // ── 撤回（UNDO-BUSY-001：运行中拒绝）──
  app.post("/api/sessions/:sessionId/undo", async (c) => {
    const sid = c.req.param("sessionId");
    const n = Number(c.req.query("n") ?? 1);
    if (!Number.isFinite(n) || n < 1 || n > 100) {
      return c.json({ detail: "n 必须在 1-100 之间" }, 400);
    }
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后撤回" }, 409);
    }
    const result = await callRpc<{ removed: number }>(deps, "undo", { session_id: sid, steps: n });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "undo", sid, `撤回 ${n} 轮`);
    return c.json({ deleted_count: result.result.removed });
  });
}

