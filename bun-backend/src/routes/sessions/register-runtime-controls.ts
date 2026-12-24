/**
 * routes/sessions/register-runtime-controls.ts — 运行期控制：压缩中止、思考档位、用户 shell、重试中止、重载、上下文编辑（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 868-1050 行整段搬来，路由注册顺序不变。
 */

import { callRpc } from "./shared";
import { ensureLiveSession } from "../../services/session-rehydrate";
import { normalizeSessionId } from "../../../../bun-sidecar/src/kernel/session-catalog";
import { locatePersistedSession } from "../../services/agent-workspace";
import type { SessionsRouteCtx } from "./context";

export function registerRuntimeControls(ctx: SessionsRouteCtx): void {
  const { deps, createSessionViaKernel } = ctx;
  const app = ctx.app;

  // ── 取消压缩（ABORT-COMPACT-001）──
  /**
   * 取消正在进行的压缩/分支摘要。压缩要调模型生成摘要，provider 卡住时会长时间
   * 挂着——此前只有「开始压缩」没有「取消」。
   */
  app.post("/api/sessions/:sessionId/compact/abort", async (c) => {
    const sid = c.req.param("sessionId");
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const result = await callRpc<{ ok: boolean; aborted: string; compacting: boolean }>(
      deps,
      "abort_compaction",
      { session_id: sid, ...(body.what === "branch_summary" ? { what: "branch_summary" } : {}) },
    );
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "abort_compaction", sid, result.result.aborted);
    return c.json({ session_id: sid, ...result.result });
  });

  // ── 思考档位能力（THINKING-CAP-001）──
  /**
   * 当前模型**实际支持**的思考档位（pi 按模型裁剪）。界面据此标注不支持的项，
   * 而不是让用户选一个会被静默钳掉的档位。
   */
  app.get("/api/sessions/:sessionId/thinking-levels", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ available: string[]; current: string }>(
      deps,
      "get_thinking_levels",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, ...result.result });
  });

  /**
   * 切到下一个思考档位（pi `cycleThinkingLevel`）。模型不支持思考时返回
   * supported:false + 原档位，不伪装切换成功；持久化交给设置页，这里只在
   * 当前会话生效。
   */
  app.post("/api/sessions/:sessionId/thinking-level/cycle", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{
      ok: boolean;
      supported: boolean;
      level: string;
      available: string[];
    }>(deps, "cycle_thinking_level", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    return c.json({ session_id: sid, ...result.result });
  });

  /**
   * 用户 shell 模式：直接执行 `!` / `!!` 命令，不经过模型。
   * 输出由 pi 记录成 BashExecutionMessage；exclude_from_context=true 等价 `!!`，
   * 只留在会话历史里，下一轮不送模型。
   */
  app.post("/api/sessions/:sessionId/shell", async (c) => {
    const sid = normalizeSessionId(c.req.param("sessionId"));
    if (!sid) return c.json({ detail: "无效的会话 ID" }, 400);
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const command = typeof body.command === "string" ? body.command.trim() : "";
    if (!command) return c.json({ detail: "Missing required parameter: command" }, 400);

    // 新会话在首条消息前只存在于前端：`!` 直接执行时内核还没有这个 sid。
    // 已落盘的会话按正常复活路径恢复；从未落盘的新会话则用前端生成的 id 建会话，
    // 否则用户在新会话里输入 `!ls` 会得到「会话不存在」。
    if (!deps.hub.sessions.has(sid)) {
      const persisted = locatePersistedSession(sid);
      if (persisted) {
        const ensured = deps.hub.externalEnsureSession
          ? await deps.hub.externalEnsureSession(sid)
          : await ensureLiveSession(
            { sessions: deps.hub.sessions as never, pendingPlans: deps.hub.pendingPlans as never },
            sid,
          );
        if (!ensured.ok) return c.json({ detail: ensured.error ?? "会话恢复失败" }, 404);
      } else {
        const created = await createSessionViaKernel({ session_id: sid });
        if (!created.ok) return c.json({ detail: created.error }, 503);
      }
    }

    const result = await callRpc<{
      ok: boolean;
      execution_id: string;
      output: string;
      exit_code: number | null;
      cancelled: boolean;
      truncated: boolean;
      full_output_path?: string;
      full_output_error?: string;
      exclude_from_context: boolean;
    }>(deps, "bash", {
      session_id: sid,
      command,
      execution_id: crypto.randomUUID(),
      exclude_from_context: body.exclude_from_context === true,
    });
    if (!result.ok) return c.json({ detail: result.error }, 422);
    deps.audit?.("session", "run_shell", sid, String(result.result.exit_code ?? "unknown"));
    return c.json({ session_id: sid, ...result.result });
  });

  /**
   * 取消正在执行的用户 shell。pi `AgentSession.abortBash()` 的薄路由；
   * 长命令不再只能等它自己结束。
   */
  app.post("/api/sessions/:sessionId/shell/abort", async (c) => {
    const sid = normalizeSessionId(c.req.param("sessionId"));
    if (!sid) return c.json({ detail: "无效的会话 ID" }, 400);
    const result = await callRpc<{ ok: boolean; aborted: boolean; running: boolean }>(
      deps,
      "abort_bash",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 503);
    return c.json({ session_id: sid, ...result.result });
  });

  /**
   * 取消 pi 的自动重试退避等待。没有在重试时返回 aborted:false，调用方可安全重放。
   */
  app.post("/api/sessions/:sessionId/retry/abort", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ ok: boolean; aborted: boolean; is_retrying: boolean }>(
      deps,
      "abort_retry",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 503);
    return c.json({ session_id: sid, ...result.result });
  });

  // ── 资源热重载（RELOAD-001）──
  /**
   * 重新加载扩展/技能/提示词模板/主题，**不重建会话**（历史与分支都保留）。
   * 用户装了新技能或放了新模板后，不必再新建会话来让它生效。
   */
  app.post("/api/sessions/:sessionId/reload", async (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后再重载" }, 409);
    }
    const result = await callRpc<{ ok: boolean; templates: number; tools: number }>(
      deps,
      "reload_session_resources",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "reload", sid, `templates=${result.result.templates} tools=${result.result.tools}`);
    return c.json({ session_id: sid, ...result.result });
  });

  // ── 上下文编辑（CTX-EDIT-001）──
  /**
   * 把某条 entry 从**未来模型上下文**中移除（pi 的 `appendContextEdit`）。
   * 不删除原始历史、不改界面、不改计费——是"这条别让模型再看到"的正确做法。
   */
  app.post("/api/sessions/:sessionId/context-edit", async (c) => {
    const sid = c.req.param("sessionId");
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const targetId = typeof body.target_id === "string" ? body.target_id : "";
    if (!targetId) return c.json({ detail: "缺少 target_id" }, 400);
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后再改上下文" }, 409);
    }
    const omit = body.omit !== false;
    const result = await callRpc<{ ok: boolean; edit_id: string; target_id: string; omitted: boolean }>(
      deps,
      "context_edit",
      {
        session_id: sid,
        target_id: targetId,
        omit,
        ...(omit ? {} : { replacement: String(body.replacement ?? "") }),
      },
    );
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "context_edit", sid, `${omit ? "移除" : "替换"} entry ${targetId.slice(0, 8)}`);
    return c.json(result.result);
  });
}

