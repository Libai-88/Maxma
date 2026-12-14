/**
 * routes/sessions/register-model-controls.ts — 权限档位与模型循环（permission-mode GET/PUT、cycle-model）（R13 体量拆分，纯搬家）。
 *
 * 原 sessions.ts 第 394-453 行整段搬来，路由注册顺序不变。
 */

import { callRpc, permissionModeView } from "./shared";
import type { MaxmaPermissionMode } from "../../../../bun-sidecar/src/kernel/types";
import type { SessionsRouteCtx } from "./context";

export function registerModelControls(ctx: SessionsRouteCtx): void {
  const { deps, buildModelCatalog } = ctx;
  const app = ctx.app;

  // ── 权限模式（4 档，AG-PERM-001）──
  // 响应形状的唯一出口是 permissionModeView()：字段名与 web/src/types/session.ts
  // 的 SessionPermissionModeResponse 由 tests/permission-mode-contract.test.ts 对账。
  app.get("/api/sessions/:sessionId/permission-mode", (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    return c.json(permissionModeView(sid, record.permissionMode));
  });

  app.put("/api/sessions/:sessionId/permission-mode", async (c) => {
    const sid = c.req.param("sessionId");
    // 先按会话存在性判 404，不靠 RPC 错误文案（内核文案改过一次，契约就散了）。
    // 真实应用里 rehydrate 中间件已把磁盘历史会话恢复进 hub，这里不会误伤旧会话。
    if (!deps.hub.sessions.has(sid)) return c.json({ detail: "会话不存在" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { permission_mode?: string };
    const result = await callRpc<{ ok: boolean; permission_mode: string }>(
      deps,
      "set_permission_mode",
      { session_id: sid, permission_mode: body.permission_mode },
    );
    if (!result.ok) return c.json({ detail: result.error }, result.error.includes("Session not found") ? 404 : 422);
    // 回读 hub 记录而不是 RPC 里那个 string：kernel 在应答前已把
    // record.permissionMode 改成新模式（bridge-pi.ts 的 set_permission_mode 分支），
    // 记录本身是类型化的 MaxmaPermissionMode，省掉一次"字符串再当枚举用"的裸转。
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话已不存在" }, 404);
    return c.json(permissionModeView(sid, record.permissionMode));
  });

  // ── 模型循环（R5：enabledModels / scoped models）──
  app.post("/api/sessions/:sessionId/cycle-model", async (c) => {
    const sid = c.req.param("sessionId");
    if (!deps.hub.sessions.has(sid)) return c.json({ detail: "会话不存在" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as {
      direction?: "forward" | "backward";
      patterns?: unknown;
    };
    // 模型页刚保存的 enabledModels 可能还没同步进当前会话的 SettingsManager；
    // 前端显式带上 patterns 时优先用这份最新值。
    const patterns = Array.isArray(body.patterns)
      ? body.patterns.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : undefined;
    // 点击“下一个模型”时一并带上目录：未配置 enabledModels 的会话也要能
    // 在全部可用模型（含同渠道的其它模型）之间循环，而不是只有创建时注册的
    // 那一个。目录只在用户动作时下发，不扩大每个会话的凭据停留面。
    const modelCatalog = buildModelCatalog();
    const result = await callRpc<{
      model: { provider: string; id: string; name?: string; thinking_level?: string } | null;
      is_scoped: boolean;
      diagnostics?: Array<Record<string, unknown>>;
    }>(deps, "cycle_model", {
      session_id: sid,
      ...(body.direction === "backward" ? { direction: "backward" } : {}),
      ...(patterns !== undefined ? { patterns } : {}),
      ...(modelCatalog.length > 0 ? { model_catalog: modelCatalog } : {}),
    });
    if (!result.ok) return c.json({ detail: result.error }, 422);
    return c.json(result.result);
  });
}

