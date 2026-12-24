/**
 * routes/sessions/context.ts — 会话路由的装配上下文（R13 体量拆分）。
 *
 * 原 sessions.ts 里的三个闭包（`buildModelCatalog` / `createSessionViaKernel` /
 * `rehydrateMw`）需要同时看到 `app` 与 `deps`，所以由这个工厂一次创建，
 * 再传给各个 register-* 模块。业务代码照原样搬，签名只做了显式化。
 */

import type { Hono, MiddlewareHandler } from "hono";

import type { MaxmaModelCatalogEntry } from "../../../../bun-sidecar/src/kernel/model";
import { normalizeSessionId } from "../../../../bun-sidecar/src/kernel/session-catalog";
import {
  locatePersistedSession,
  resolveAgentWorkspaceRoot,
} from "../../services/agent-workspace";
import { ensureLiveSession } from "../../services/session-rehydrate";
import { engineSettingsForNewSession, getSettingValue } from "../../settings-global";
import { modelTuning } from "../../services/magpie";
import { decryptProviderKey, loadProviders } from "../providers";
import { readDisabledExtensions } from "../../extensions-config";
import { listWorkspaceRoots } from "../../services/workspace-store";
import { listPathAllowlist } from "../../services/path-allowlist";
import { getPanel } from "../settings-panels";

import { callRpc, type CreateSessionRpcResult, type RpcResult, type SessionsDeps } from "./shared";

export interface SessionsRouteCtx {
  app: Hono;
  deps: SessionsDeps;
  /** providers.yaml → pi 模型目录（只在配置了 enabledModels 时下发）。 */
  buildModelCatalog: () => MaxmaModelCatalogEntry[];
  /** create_session 的统一出口（新会话与恢复会话共用同一套参数面）。 */
  createSessionViaKernel: (extra?: Record<string, unknown>) => Promise<RpcResult<CreateSessionRpcResult>>;
  /** 旧会话自动接回内存的中间件（`:sessionId` 与子路由两条）。 */
  rehydrateMw: (subroutes: boolean) => MiddlewareHandler;
}

export function createSessionsRouteContext(app: Hono, deps: SessionsDeps): SessionsRouteCtx {
  /**
   * providers.yaml → pi 模型目录。create_session 只在配置了 enabledModels 时
   * 下发（避免每个会话都携带凭据）；cycle_model 每次点击都会带上，让“下一个
   * 模型”在未配置范围时也能看到同渠道的其它模型，而不是只剩当前一个。
   */
  function buildModelCatalog(): MaxmaModelCatalogEntry[] {
    return loadProviders()
      .filter((provider) => provider.enabled !== false)
      .map((provider): MaxmaModelCatalogEntry | null => {
        const providerId = typeof provider.id === "string" ? provider.id : "";
        const models = Array.isArray(provider.models)
          ? provider.models.filter((model): model is string => typeof model === "string" && model.trim().length > 0)
          : [];
        if (!providerId || models.length === 0) return null;
        const firstModel = models[0];
        if (!firstModel) return null;
        let apiKey: string | undefined;
        try {
          apiKey = typeof provider.api_key === "string" ? decryptProviderKey(provider.api_key) : undefined;
        } catch {
          // 凭据损坏不该阻断建会话：没有 key 的模型会由 scope 诊断报出来。
        }
        return {
          provider: providerId,
          name: typeof provider.label === "string" ? provider.label : providerId,
          ...(typeof provider.base_url === "string" ? { baseUrl: provider.base_url } : {}),
          ...(apiKey ? { apiKey } : {}),
          ...(typeof provider.provider_type === "string" ? { providerType: provider.provider_type } : {}),
          models,
          ...modelTuning(provider, firstModel),
          ...(provider.supports_vision === true ? { supportsVision: true } : {}),
          ...(Array.isArray(provider.vision_models)
            ? { visionModels: provider.vision_models.filter((id): id is string => typeof id === "string" && id.trim().length > 0) }
            : {}),
        };
      })
      .filter((entry): entry is MaxmaModelCatalogEntry => entry !== null);
  }

  /** create_session 的统一出口：新会话与恢复会话的参数面只差 `resume_session_id`，
   * 复制两份必然漂移（skills/subagent/settings 任何一处改动都要记得改两遍）。
   */
  async function createSessionViaKernel(extra: Record<string, unknown> = {}) {
    const skillsEnabled = getSettingValue("skills.enabled") !== false;
    const subagentPanel = getPanel("sub_agents") as Record<string, unknown>;
    // 工作区根是用户在文件面板里显式授权的目录；PathPolicy 把它们作为
    // Agent 文件工具的允许根。只传 realpath，避免把词法链接路径交给内核。
    const allowedRoots = listWorkspaceRoots().map((root) => root.realpath);
    // 用户在设置里选过“工作区”时，Agent 的 cwd 就是它，并确保它在允许根内——
    // 否则相对路径跑在应用目录里，外部项目既读不到、也会被路径策略判越界。
    const workspaceRoot = resolveAgentWorkspaceRoot();
    // 恢复历史会话时必须回到它原来所在的工作区根，不能套用当前默认目录。
    // pi 的会话目录按 cwd 分桶，cwd 不一致会直接找不到 JSONL。
    let effectiveExtra = extra;
    const resumeId = normalizeSessionId(extra.resume_session_id);
    const hasExplicitCwd = typeof extra.cwd === "string" && extra.cwd.trim().length > 0;
    if (resumeId && !hasExplicitCwd) {
      const located = locatePersistedSession(resumeId);
      if (located) effectiveExtra = { ...extra, cwd: located.root };
    }
    const pathAllowlist = listPathAllowlist().map((entry) => entry.realpath);
    // R5：只有用户明确配置了 enabledModels 才下发完整模型目录。否则每个会话
    // 都携带全渠道凭据既无必要，也扩大了凭据在 RPC 参数里的停留面。
    const enabledModels = getSettingValue("enabledModels");
    const modelCatalog =
      Array.isArray(enabledModels) && enabledModels.some((p) => typeof p === "string" && p.trim())
        ? buildModelCatalog()
        : undefined;
    return callRpc<CreateSessionRpcResult>(deps, "create_session", {
      skills_enabled: skillsEnabled,
      ...(modelCatalog ? { model_catalog: modelCatalog } : {}),
      allowed_roots: workspaceRoot && !allowedRoots.includes(workspaceRoot)
        ? [...allowedRoots, workspaceRoot]
        : allowedRoots,
      ...(workspaceRoot ? { cwd: workspaceRoot } : {}),
      path_allowlist: pathAllowlist,
      settings: engineSettingsForNewSession(),
      subagent: {
        enabled: subagentPanel.enabled === true,
        max_concurrent: Number(subagentPanel.max_concurrent ?? 4),
        timeout_seconds: Number(subagentPanel.timeout_seconds ?? 300),
      },
      // EXT-TOGGLE-001：用户扩展禁用清单（相对 `<agentDir>/extensions` 的路径）。
      // 内核只看 scope=user 的扩展，内联安全扩展不受影响。
      disabled_extensions: readDisabledExtensions(),
      ...effectiveExtra,
    });
  }

  // WS 重连 / 后端重启后内存会话表是空的：磁盘 JSONL 还在就自动接回内存，
  // 否则所有 :sessionId 子路由对旧前端/历史会话一律 404（真机复现：
  // 后端重启后 /messages、/state、/thinking-levels 全 404，聊天发不出）。
  const rehydrateMw = (subroutes: boolean): MiddlewareHandler => async (c: any, next: any) => {
    // 删除历史文件不需要启动内核会话；清空消息等子路由仍需恢复。
    if (c.req.method === "DELETE" && /^\/api\/sessions\/[^/]+\/?$/.test(c.req.path)) return next();
    const raw = c.req.param("sessionId");
    const sid = normalizeSessionId(raw);
    // 非 hex（含 /batch-delete 这类固定路由名）不碰：让原路由自己的校验/逻辑决定。
    if (!sid) return next();
    const r = deps.hub.externalEnsureSession
      ? await deps.hub.externalEnsureSession(sid)
      : await ensureLiveSession({ sessions: deps.hub.sessions as never, pendingPlans: deps.hub.pendingPlans as never }, sid);
    if (subroutes && !r.ok) {
      // 用户 shell 是唯一允许在“前端新会话、尚未落盘”时先建会话再执行的子路由；
      // 其余子路由仍严格 404，避免把任意乱填 sid 变成新会话。
      if (c.req.path.endsWith("/shell") && !locatePersistedSession(sid)) return next();
      return c.json({ detail: r.error ?? "会话不存在" }, 404);
    }
    await next();
  };

  return { app, deps, buildModelCatalog, createSessionViaKernel, rehydrateMw };
}

