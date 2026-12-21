/**
 * routes/sessions/register-tree.ts — 会话树（读取、打标签、导航、分叉）（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 657-746 行整段搬来，路由注册顺序不变。
 */

import { callRpc } from "./shared";
import type { SessionsRouteCtx } from "./context";

export function registerTree(ctx: SessionsRouteCtx): void {
  const { deps, createSessionViaKernel } = ctx;
  const app = ctx.app;

  // ── 清空（UX-CLEAR-001：官方 resetLeaf 语义，Bun 后端直调 kernel RPC）──
  // ── 会话树（TREE-001）──
  /**
   * 返回整棵会话树。pi 把会话存成 append-only entry 树 + 活动 leaf，
   * 但此前 Maxma 只暴露过"当前分支"（消息列表），用户看不到"这段对话分过哪些支"。
   * 只读，形状由 kernel 投影（不透传原始 entry，见 bridge-pi 的 get_tree）。
   */
  app.get("/api/sessions/:sessionId/tree", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<Record<string, unknown>>(deps, "get_tree", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json(result.result);
  });

  // ── 树节点标签（TREE-004）──
  /** 给 entry 打/清标签（pi 的 appendLabelChange）。空字符串 = 清除。 */
  app.put("/api/sessions/:sessionId/tree/label", async (c) => {
    const sid = c.req.param("sessionId");
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const targetId = typeof body.target_id === "string" ? body.target_id : "";
    if (!targetId) return c.json({ detail: "缺少 target_id" }, 400);
    const label = typeof body.label === "string" ? body.label : "";
    const result = await callRpc<Record<string, unknown>>(deps, "set_tree_label", {
      session_id: sid,
      target_id: targetId,
      label,
    });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "set_tree_label", sid, `标签 ${targetId.slice(0, 8)}`);
    return c.json(result.result);
  });

  // ── 树内导航（TREE-002）──
  /**
   * 把 leaf 移到某个 entry。`summarize=true` 时对离开的分支生成摘要（pi 原生）。
   * **不删除任何条目**——append-only，只是移动活动指针。
   */
  app.post("/api/sessions/:sessionId/tree/navigate", async (c) => {
    const sid = c.req.param("sessionId");
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const targetId = typeof body.target_id === "string" ? body.target_id : "";
    if (!targetId) return c.json({ detail: "缺少 target_id" }, 400);
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后再切换分支" }, 409);
    }
    const result = await callRpc<Record<string, unknown>>(deps, "navigate_tree", {
      session_id: sid,
      target_id: targetId,
      summarize: body.summarize === true,
      ...(typeof body.custom_instructions === "string" ? { custom_instructions: body.custom_instructions } : {}),
    });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "navigate_tree", sid, `切换到 entry ${targetId.slice(0, 8)}`);
    return c.json(result.result);
  });

  // ── 分叉（TREE-003）──
  /**
   * 从某条 entry 分出新会话。kernel 建好磁盘文件后，这里立刻把它 resume 成活会话，
   * 返回新 session_id——前端可以直接切过去。
   */
  app.post("/api/sessions/:sessionId/tree/fork", async (c) => {
    const sid = c.req.param("sessionId");
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const entryId = typeof body.entry_id === "string" ? body.entry_id : "";
    if (!entryId) return c.json({ detail: "缺少 entry_id" }, 400);
    const activeRecord = deps.hub.sessions.get(sid);
    if (activeRecord?.currentGuard != null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后再分叉" }, 409);
    }
    const forked = await callRpc<{ session_id: string; session_file: string | null; entry_count: number }>(
      deps,
      "fork_session",
      { session_id: sid, entry_id: entryId },
    );
    if (!forked.ok) return c.json({ detail: forked.error }, 503);
    if (!forked.result.session_id) return c.json({ detail: "分叉失败：未生成新会话" }, 500);

    // 把新会话文件变成活会话（复用既有恢复路径，不另造一套）。
    const resumed = await createSessionViaKernel({ resume_session_id: forked.result.session_id });
    if (!resumed.ok) {
      return c.json({ detail: `分叉已落盘但恢复失败：${resumed.error}`, session_id: forked.result.session_id }, 500);
    }
    deps.audit?.("session", "fork", sid, `从 entry ${entryId.slice(0, 8)} 分叉 → ${forked.result.session_id}`);
    return c.json({
      session_id: forked.result.session_id,
      source_session_id: sid,
      entry_id: entryId,
      entry_count: forked.result.entry_count,
    });
  });
}

