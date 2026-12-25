/**
 * routes/sessions/register-session-read.ts — 历史恢复与只读视图（resume、GET 列表、GET 详情）（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 329-392 行整段搬来，路由注册顺序不变。
 */

import { sessionCreatedAt, firstUserText } from "./shared";
import { normalizeSessionId } from "../../../../bun-sidecar/src/kernel/session-catalog";
import { maxmaDataRoot } from "../../../../bun-sidecar/src/kernel/project-paths";
import type { SessionsRouteCtx } from "./context";
import { isWorkerSessionProxy, workerProxyMirror } from "../../services/session-worker-proxy";
import type { PiSessionRecord } from "../../../../bun-sidecar/src/kernel/bridge-pi";

function sessionListRow(record: PiSessionRecord, sid: string) {
  const proxyMirror = isWorkerSessionProxy(record) ? workerProxyMirror(record) : undefined;
  const liveMessages = record.session.messages as unknown as Array<Record<string, unknown>>;
  return {
    session_id: sid,
    message_count: proxyMirror?.messageCount ?? (Array.isArray(liveMessages) ? liveMessages.length : 0),
    created_at: sessionCreatedAt(sid),
    has_active_agent: record.currentGuard !== null,
    is_const: false,
    const_name: "",
    engine: record.engine,
    cwd: record.cwd ?? "",
    name: proxyMirror?.sessionName ?? record.session.sessionName ?? "",
    preview: proxyMirror?.preview ?? firstUserText(Array.isArray(liveMessages) ? liveMessages : []),
  };
}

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
    // 语音专用 desktop-voice 会话属于内部临时会话，不混入用户侧边栏会话列表。
    const sessions = [...deps.hub.sessions.entries()]
      .filter(([, record]) => (record as { runtimeMode?: string }).runtimeMode !== 'desktop-voice')
      .map(([sid, record]) => sessionListRow(record, sid));
    return c.json({ sessions, default_cwd: maxmaDataRoot() });
  });

  // ── 详情 ──
  app.get("/api/sessions/:sessionId", (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    return c.json(sessionListRow(record, sid));
  });
}

