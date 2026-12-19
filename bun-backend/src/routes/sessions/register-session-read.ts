/**
 * routes/sessions/register-session-read.ts — 历史恢复与只读视图（resume、GET 列表、GET 详情）（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 329-392 行整段搬来，路由注册顺序不变。
 */

import { sessionCreatedAt, firstUserText } from "./shared";
import { normalizeSessionId } from "../../../../bun-sidecar/src/kernel/session-catalog";
import { maxmaDataRoot } from "../../../../bun-sidecar/src/kernel/project-paths";
import type { SessionsRouteCtx } from "./context";

export function registerSessionRead(ctx: SessionsRouteCtx): void {
  const { deps, createSessionViaKernel } = ctx;
  const app = ctx.app;

  // ── 恢复 ──
  /**
   * 把磁盘历史会话接回内核，id 沿用原 id（前端缓存/WS 都以 id 为键）。
   * 已在 hub 中的会话直接返回成功——UI 的"点击历史会话"可能手抖点两次。
   */
  app.post("/api/sessions/:sessionId/resume", async (c) => {
    const sid = normalizeSessionId(c.req.param("sessionId"));
    if (!sid) return c.json({ detail: "会话 id 必须是 32 位十六进制" }, 400);
    if (deps.hub.sessions.has(sid)) {
      return c.json({
        session_id: sid,
        resumed: true,
        active: true,
        cwd: deps.hub.sessions.get(sid)?.cwd ?? "",
      });
    }
    const result = await createSessionViaKernel({ session_id: sid, resume_session_id: sid });
    if (!result.ok) {
      const notFound = result.error.includes("Persisted session not found");
      return c.json({ detail: "历史会话不存在或已损坏" }, notFound ? 404 : 500);
    }
    deps.audit?.("session", "resume", sid, "恢复历史会话");
    return c.json({
      session_id: result.result.session_id,
      resumed: true,
      active: true,
      cwd: deps.hub.sessions.get(result.result.session_id)?.cwd ?? "",
      ...(result.result.diagnostics?.length
        ? { diagnostics: result.result.diagnostics }
        : {}),
      ...(result.result.model_fallback
        ? { model_fallback: result.result.model_fallback }
        : {}),
    });
  });

  // ── 列表 ──
  app.get("/api/sessions", (c) => {
    const sessions = [...deps.hub.sessions.entries()].map(([sid, record]) => ({
      session_id: sid,
      message_count: record.session.messages.length,
      created_at: sessionCreatedAt(sid),
      has_active_agent: record.currentGuard !== null,
      is_const: false,
      const_name: "",
      engine: record.engine,
      cwd: record.cwd ?? "",
      // 标题来源：用户设的名字优先，其次首条用户消息；两者都没有时才由前端退回 id。
      name: record.session.sessionName ?? "",
      preview: firstUserText(record.session.messages as unknown as Array<Record<string, unknown>>),
    }));
    return c.json({ sessions, default_cwd: maxmaDataRoot() });
  });

  // ── 详情 ──
  app.get("/api/sessions/:sessionId", (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    return c.json({
      session_id: sid,
      message_count: record.session.messages.length,
      created_at: sessionCreatedAt(sid),
      has_active_agent: record.currentGuard !== null,
      is_const: false,
      const_name: "",
      engine: record.engine,
      cwd: record.cwd ?? "",
      name: record.session.sessionName ?? "",
      preview: firstUserText(record.session.messages as unknown as Array<Record<string, unknown>>),
    });
  });
}

