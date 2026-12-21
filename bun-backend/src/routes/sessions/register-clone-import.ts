/**
 * routes/sessions/register-clone-import.ts — 克隆与 pi JSONL 导入（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 748-814 行整段搬来，路由注册顺序不变。
 */

import { callRpc } from "./shared";
import { withAgentWorkspaceDefaults, resolveExplicitWorkspaceRoot } from "../../services/agent-workspace";
import { addWorkspaceRoot } from "../../services/workspace-store";
import type { SessionsRouteCtx } from "./context";

export function registerCloneImport(ctx: SessionsRouteCtx): void {
  const { deps, createSessionViaKernel } = ctx;
  const app = ctx.app;

  // ── 克隆会话（HIST-CLONE-001）──
  /** 复制当前叶为止的完整历史，不改变源会话。 */
  app.post("/api/sessions/:sessionId/clone", async (c) => {
    const sid = c.req.param("sessionId");
    const cloned = await callRpc<{ session_id: string; session_file: string | null; entry_count: number }>(
      deps,
      "clone_session",
      { session_id: sid },
    );
    if (!cloned.ok) return c.json({ detail: cloned.error }, 503);
    if (!cloned.result.session_id) return c.json({ detail: "克隆失败：未生成新会话" }, 500);
    const resumed = await createSessionViaKernel({ resume_session_id: cloned.result.session_id });
    if (!resumed.ok) {
      return c.json({ detail: `克隆已落盘但恢复失败：${resumed.error}`, session_id: cloned.result.session_id }, 500);
    }
    deps.audit?.("session", "clone", sid, `克隆 → ${cloned.result.session_id}`);
    return c.json({
      session_id: cloned.result.session_id,
      source_session_id: sid,
      entry_count: cloned.result.entry_count,
    });
  });

  // ── 导入会话（HIST-IMPORT-001）──
  /**
   * 接收 pi 导出的 JSONL（或裸 entries），落成**新会话**后立即 resume。
   * 不覆盖当前会话；`import_session` 由 kernel 用 forkFrom 复制完整树。
   */
  app.post("/api/sessions/import", async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const content = typeof body.content === "string" ? body.content : "";
    if (!content.trim()) return c.json({ detail: "缺少 content（pi 会话 JSONL）" }, 400);

    let explicitCwd: string | undefined;
    if (body.cwd !== undefined && body.cwd !== null) {
      if (typeof body.cwd !== "string") return c.json({ detail: "cwd 必须是字符串" }, 400);
      if (body.cwd.trim()) {
        const resolved = resolveExplicitWorkspaceRoot(body.cwd);
        if (!resolved.ok) return c.json({ detail: resolved.detail }, 400);
        explicitCwd = resolved.cwd;
        try {
          addWorkspaceRoot(explicitCwd);
        } catch (error) {
          return c.json({ detail: error instanceof Error ? error.message : "无法添加工作区" }, 400);
        }
      }
    }
    const workspace = withAgentWorkspaceDefaults({
      ...(explicitCwd ? { cwd: explicitCwd } : {}),
    }) as { cwd?: string };
    // 导入与 resume 必须用同一个 cwd：pi 的会话目录按 cwd 编码，两处不一致会
    // 出现“文件已落盘但 Persisted session not found”。
    const importCwd = workspace.cwd ?? process.cwd();

    const imported = await callRpc<{ session_id: string; session_file: string; entry_count: number }>(
      deps,
      "import_session",
      {
        content,
        cwd: importCwd,
        ...(typeof body.name === "string" ? { name: body.name } : {}),
      },
    );
    if (!imported.ok) return c.json({ detail: imported.error }, 400);
    if (!imported.result.session_id) return c.json({ detail: "导入失败：未生成新会话" }, 500);

    const resumed = await createSessionViaKernel({
      resume_session_id: imported.result.session_id,
      cwd: importCwd,
    });
    if (!resumed.ok) {
      return c.json({ detail: `导入已落盘但恢复失败：${resumed.error}`, session_id: imported.result.session_id }, 500);
    }
    deps.audit?.("session", "import", imported.result.session_id, `导入 ${imported.result.entry_count} 条 entry`);
    return c.json({
      session_id: resumed.result.session_id || imported.result.session_id,
      session_file: imported.result.session_file,
      entry_count: imported.result.entry_count,
      active: true,
    });
  });
}

