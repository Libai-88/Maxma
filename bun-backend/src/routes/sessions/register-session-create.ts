/**
 * routes/sessions/register-session-create.ts — 会话创建与磁盘历史列表（POST /api/sessions、GET /api/sessions/history）（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 244-327 行整段搬来，路由注册顺序不变。
 */

import { callRpc, sessionCreatedAt } from "./shared";
import { maxmaDataRoot } from "../../../../bun-sidecar/src/kernel/project-paths";
import { addWorkspaceRoot } from "../../services/workspace-store";
import {
  resolveAgentWorkspaceRoot,
  resolveExplicitWorkspaceRoot,
} from "../../services/agent-workspace";
import type { SessionsRouteCtx } from "./context";

export function registerSessionCreate(ctx: SessionsRouteCtx): void {
  const { deps, createSessionViaKernel } = ctx;
  const app = ctx.app;

  // ── 创建 ──
  app.post("/api/sessions", async (c) => {
    const body = await c.req.json().catch(() => null) as { cwd?: unknown; runtime_mode?: unknown } | null;
    const hasCwdField = Boolean(body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "cwd"));
    let explicitCwd: string | undefined;
    if (hasCwdField) {
      const rawCwd = body?.cwd;
      if (rawCwd === null || rawCwd === "") {
        // 显式选择“应用目录（默认）”时不能被当前 workspace.root 设置带回旧目录。
        explicitCwd = maxmaDataRoot();
      } else {
        const resolved = resolveExplicitWorkspaceRoot(rawCwd);
        if (!resolved.ok) return c.json({ detail: resolved.detail }, 400);
        explicitCwd = resolved.cwd;
        try {
          addWorkspaceRoot(explicitCwd);
        } catch (error) {
          return c.json({
            detail: error instanceof Error ? error.message : "无法添加工作区",
          }, 400);
        }
      }
    }

    // 让 kernel 使用 Maxma 项目根目录；bun-backend 的 cwd 通常是子目录。
    // skills.enabled 走应用层参数（显式覆盖优先，缺省视为开启）；其余"归引擎消费"
    // 的显式改动经 settings 下发，由 kernel 在新会话上 applyOverrides。
    // 见 bun-backend/src/settings-global.ts 头注释——旧实现在这里直接读那个
    // in-memory 单例，所以面板改了也不生效。
    // 子 Agent：pi SDK 的进程内会话（kernel/subagent.ts）。开关与并发/超时来自
    // 设置面板（panel_configs.json 的 sub_agents），在会话创建时随工具一起装配——
    // 面板改完对新会话生效，与「归引擎消费」的设置同一套时序。
    const created = await createSessionViaKernel({
      ...(explicitCwd ? { cwd: explicitCwd } : {}),
      // 语音专用会话走内存态（不写磁盘 JSONL，不进 /sessions/history）并在列表与退出时清理。
      ...(body?.runtime_mode === 'desktop-voice' ? { runtime_mode: 'desktop-voice', in_memory: true } : {}),
    });
    if (!created.ok) return c.json({ detail: created.error }, 500);
    const record = deps.hub.sessions.get(created.result.session_id);
    return c.json({
      session_id: created.result.session_id,
      created_at: sessionCreatedAt(created.result.session_id),
      engine: record?.engine ?? "pi",
      cwd: record?.cwd ?? explicitCwd ?? resolveAgentWorkspaceRoot() ?? maxmaDataRoot(),
      ...(created.result.diagnostics?.length
        ? { diagnostics: created.result.diagnostics }
        : {}),
      ...(created.result.model_fallback
        ? { model_fallback: created.result.model_fallback }
        : {}),
    });
  });

  // ── 历史（磁盘）──
  /**
   * 重启后内存会话表清空，但 pi 的 JSONL 还在磁盘上。这里列出"可见的历史"，
   * 并标记哪些已经在本进程里活着——前端把两份合并成一个列表。
   * 只读、只列 pi 官方 session 目录：不扫任意路径，`file` 字段也不外泄。
   */
  app.get("/api/sessions/history", async (c) => {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw !== undefined ? Number(limitRaw) : 50;
    if (!Number.isFinite(limit) || limit < 1 || limit > 200) {
      return c.json({ detail: "limit 必须在 1-200 之间" }, 400);
    }
    const offsetRaw = c.req.query("offset");
    const offset = offsetRaw !== undefined ? Number(offsetRaw) : 0;
    if (!Number.isFinite(offset) || !Number.isInteger(offset) || offset < 0 || offset > 100_000) {
      return c.json({ detail: "offset 必须是 0-100000 之间的整数" }, 400);
    }
    const query = (c.req.query("query") ?? "").trim().slice(0, 200);
    const result = await callRpc<{
      sessions: Array<{ session_id: string } & Record<string, unknown>>;
      has_more?: boolean;
    }>(
      deps,
      "list_sessions",
      { limit, offset, ...(query ? { query } : {}) },
    );
    if (!result.ok) return c.json({ detail: result.error }, 502);
    const live = deps.hub.sessions;
    return c.json({
      sessions: result.result.sessions.map((session) => ({
        ...session,
        active: live.has(session.session_id),
      })),
      has_more: result.result.has_more === true,
      offset,
      query,
    });
  });

  // 自动接回中间件的实现搬到了 context.ts（它同时需要 deps 与两个路由前缀），
  // 这里只负责按原顺序挂上——中间件必须早于所有 `:sessionId` 子路由注册。
  app.use("/api/sessions/:sessionId", ctx.rehydrateMw(false));
  app.use("/api/sessions/:sessionId/*", ctx.rehydrateMw(true));
}

