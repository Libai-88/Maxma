/**
 * routes/sessions/register-entries-name.ts — 树条目、队列清空、会话重命名（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 816-866 行整段搬来，路由注册顺序不变。
 */

import { callRpc } from "./shared";
import type { SessionsRouteCtx } from "./context";

export function registerEntriesName(ctx: SessionsRouteCtx): void {
  const { deps } = ctx;
  const app = ctx.app;

  // ── 原始 entries（HIST-ENTRIES-001）──
  /** pi 的 append-only 树条目；含废弃分支/压缩摘要，不是 get_messages 的投影。 */
  app.get("/api/sessions/:sessionId/entries", async (c) => {
    const sid = c.req.param("sessionId");
    const limit = Number(c.req.query("limit")) || undefined;
    // pi 的 entry id 是持久游标：since 只返回该条目之后的增量，跨后端重启
    // 仍有效。空字符串按未传处理；非法 id 由 sidecar 明确报错。
    const since = c.req.query("since")?.trim() || undefined;
    const result = await callRpc<{
      entries: unknown[];
      total: number;
      truncated: boolean;
      since?: string;
      leaf_id: string | null;
    }>(
      deps,
      "get_entries",
      {
        session_id: sid,
        ...(limit ? { limit } : {}),
        ...(since ? { since } : {}),
      },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, ...result.result });
  });

  // ── 清空 steer/followUp 队列（QUEUE-CLEAR-001）──
  app.post("/api/sessions/:sessionId/queue/clear", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ ok: boolean; steering: string[]; follow_up: string[]; cleared: number }>(
      deps,
      "clear_queue",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 503);
    return c.json({ session_id: sid, ...result.result });
  });

  // ── 会话重命名（TREE-004）──
  app.put("/api/sessions/:sessionId/name", async (c) => {
    const sid = c.req.param("sessionId");
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 200) : "";
    const result = await callRpc<{ ok: boolean; name: string | null }>(deps, "set_session_name", {
      session_id: sid,
      name,
    });
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, name: result.result.name });
  });
}

