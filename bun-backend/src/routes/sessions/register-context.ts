/**
 * routes/sessions/register-context.ts — 上下文：闲置回顾、压缩、用量粗估（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 543-655 行整段搬来，路由注册顺序不变。
 */

import { callRpc } from "./shared";
import type { SessionsRouteCtx } from "./context";

export function registerContext(ctx: SessionsRouteCtx): void {
  const { deps } = ctx;
  const app = ctx.app;

  // ── 闲置回顾 ──
  app.post("/api/sessions/:sessionId/recap", async (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后再回顾" }, 409);
    }
    const result = await callRpc<{ recap: string }>(deps, "session_recap", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    const answer = String(result.result.recap ?? "").trim();
    return c.json({ answer, status: answer ? "completed" : "empty" });
  });

  // ── 压缩（pi 为摘要式压缩，keep_last 参数在 pi 语义下不适用——契约字段保持）──
  app.post("/api/sessions/:sessionId/compact", async (c) => {
    const sid = c.req.param("sessionId");
    const keepLast = Number(c.req.query("keep_last") ?? 20);
    if (!Number.isFinite(keepLast) || keepLast < 1 || keepLast > 500) {
      return c.json({ detail: "keep_last 必须在 1-500 之间" }, 400);
    }
    // pi 官方 `/compact [instructions]`：自定义要求用于聚焦摘要重点。
    // 旧客户端只发 query 不带 body，这里必须容忍空 body。
    let customInstructions: string | undefined;
    try {
      const body = await c.req.json() as { custom_instructions?: unknown };
      if (typeof body.custom_instructions === "string") {
        const trimmed = body.custom_instructions.trim();
        if (trimmed.length > 4000) {
          return c.json({ detail: "custom_instructions 不能超过 4000 字" }, 400);
        }
        if (trimmed) customInstructions = trimmed;
      }
    } catch {
      // 空 body / 非 JSON：按“没有自定义要求”处理。
    }
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后压缩" }, 409);
    }
    const result = await callRpc<{
      compressed: boolean;
      removed_count: number;
      tokens_before?: number | null;
      tokens_after?: number | null;
      detail: string;
    }>(
      deps,
      "compact",
      {
        session_id: sid,
        keep_last: keepLast,
        ...(customInstructions ? { custom_instructions: customInstructions } : {}),
      },
    );
    if (!result.ok) return c.json({ detail: result.error }, 503);
    return c.json({
      compressed: result.result.compressed,
      removed_count: result.result.removed_count,
      tokens_before: result.result.tokens_before ?? null,
      tokens_after: result.result.tokens_after ?? null,
      detail: result.result.detail,
    });
  });

  // ── 上下文用量（字符粗估，对齐 Python 语义）──
  app.get("/api/sessions/:sessionId/context-usage", async (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);

    // CTX-USAGE-001：优先用引擎权威值（session.getContextUsage()）。
    // 只有引擎说"不可知"（压缩后到下一次 assistant 响应前，官方语义）时，
    // 才回落到字符估算——此前无条件用估算，中文场景偏差很大。
    const engine = await callRpc<{
      usage?: { tokens?: number | null; contextWindow?: number | null; percent?: number | null } | null;
      known?: boolean;
    }>(deps, "get_context_usage", { session_id: sid });
    const u = engine.ok ? engine.result.usage : null;
    if (engine.ok && engine.result.known && u && typeof u.tokens === "number") {
      const window = typeof u.contextWindow === "number" && u.contextWindow > 0 ? u.contextWindow : 256_000;
      return c.json({
        estimated_tokens: Math.round(u.tokens),
        max_tokens: window,
        percentage: Math.min(100, Math.round((u.tokens / window) * 1000) / 10),
        message_count: 0,
        model_name: "",
        session_id: sid,
        source: "engine",
      });
    }

    const result = await callRpc<{ messages: Array<Record<string, unknown>> }>(
      deps,
      "get_messages",
      { session_id: sid, limit: 200 },
    );
    const messages = result.ok ? result.result.messages : [];
    const totalChars = messages.reduce((acc, m) => acc + String(m.content ?? "").length, 0);
    const maxTokens = 256_000;
    const estimatedTokens = Math.floor(totalChars / 2);
    return c.json({
      estimated_tokens: estimatedTokens,
      max_tokens: maxTokens,
      percentage: Math.min(100, Math.floor((estimatedTokens / Math.max(maxTokens, 1)) * 100)),
      message_count: messages.length,
      model_name: "",
      session_id: sid,
      // 让前端/排查者一眼看出这是估算值而不是引擎给的
      source: "estimate",
    });
  });
}

