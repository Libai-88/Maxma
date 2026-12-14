/**
 * routes/sessions.ts — 会话 REST 门面（api/routes/sessions.py 的 Bun 直译，
 * 阶段二 2.2e）。
 *
 * 架构差异（与 Python 版的本质区别）：Python 层通过 pi_bridge 跨进程调
 * sidecar；Bun 后端 **in-process 直调 kernel**（handlePiCreateSession /
 * handlePiSessionRpc），无 JSON-RPC 管道、无 SessionMap 映射层——
 * pi 会话的 JSONL 持久化取代 SessionMap 角色。
 *
 * 契约保持：端点路径与响应形状逐字段对齐 Python 版（含 role 映射
 * user→human / assistant→ai、source:"sidecar" 标记、审计记录）。
 */



import { Hono } from "hono";

import {
  handlePiCreateSession,
  handlePiSessionRpc,
  type PiBridgeIo,
  type PiSessionRecord,
  type PiPendingPlan,
} from "../../../bun-sidecar/src/kernel/bridge-pi";
import { handleImportSessionRpc } from "../../../bun-sidecar/src/kernel/bridge/context-export";
import type { MaxmaPermissionMode } from "../../../bun-sidecar/src/kernel/types";
import { MAXMA_PERMISSION_MODES } from "../../../bun-sidecar/src/kernel/pi-contract";
import { handleDeletePersistedSession, handleListPersistedSessions } from "../../../bun-sidecar/src/kernel/session-catalog-rpc";
import { findPersistedSession, normalizeSessionId } from "../../../bun-sidecar/src/kernel/session-catalog";
import { maxmaDataRoot } from "../../../bun-sidecar/src/kernel/project-paths";
import type { MaxmaModelCatalogEntry } from "../../../bun-sidecar/src/kernel/model";

/** 会话真实创建时间来自 JSONL header；内存会话没有该字段时回退 now。 */
function sessionCreatedAt(sid: string): string {
  return findPersistedSession(sid, maxmaDataRoot())?.created_at ?? new Date().toISOString();
}
import { resolveAgentWorkspaceRoot, withAgentWorkspaceDefaults } from "../services/agent-workspace";
import { ensureLiveSession } from "../services/session-rehydrate";

import { engineSettingsForNewSession, getSettingValue } from "../settings-global";
import { decryptProviderKey, loadProviders } from "./providers";
import { modelTuning } from "../services/magpie";
import { readDisabledExtensions } from "../extensions-config";
import { listWorkspaceRoots } from "../services/workspace-store";
import { listPathAllowlist } from "../services/path-allowlist";

/** Bun 后端的会话注册表（kernel 桥经 deps 注入）。 */
export interface SessionHub {
  io: PiBridgeIo;
  sessions: Map<string, PiSessionRecord>;
  pendingPlans: Map<string, PiPendingPlan>;
}

export interface SessionsDeps {
  hub: SessionHub;
  /** 审计记录回调（对齐 Python _audit_record，写入共享 audit_log.json）。 */
  audit?: (type: string, target: string, targetId: string, detail: string) => void;
  version: string;
}

const ROLE_MAP: Record<string, string> = { user: "human", assistant: "ai", toolResult: "tool" };

/**
 * 会话标题的兜底：第一条用户消息的纯文本（≤60 字）。
 *
 * 为什么后端自己算：前端 header 只有 session_id，用户在没命名的会话里看到
 * 「会话 e941c2cb」——一串 id 既不像成品，也没法在两个会话之间分辨。
 * 首条用户消息是最天然的标题，且不需要让前端为了标题把整段历史拉下来。
 */
function firstUserText(messages: ReadonlyArray<Record<string, unknown>> | undefined): string {
  for (const m of messages ?? []) {
    const role = String(m.role ?? "");
    if (role !== "user" && role !== "human") continue;
    const content = m.content;
    const text = typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
          .map((part) => (part && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
          .join("")
        : "";
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean) return clean.slice(0, 60);
  }
  return "";
}

/**
 * 档位清单**不在这里声明**：单源是 `bun-sidecar/src/kernel/pi-contract.ts` 的
 * `MAXMA_PERMISSION_MODES`，本路由运行时 import 它（先例：
 * `routes/capabilities.ts:29` 同样跨 workspace 取 kernel 常量，不属
 * `@earendil-works/*`，无需 `engine-boundary.test.ts` 的 allowlist 登记）。
 * 以前这里另抄一份、`bridge-pi.ts` 再抄一份（模块私有未导出，REST 面拿不到），
 * 四处副本靠对账测试兜着；现在 kernel 校验、REST 返回、类型三者同源，
 * "REST 说可用而 kernel 判非法"这类漂移在源码层就不可能出现。
 * 顺序即 UI 展示顺序（限制由强到弱），前端 `web/src/components/chat/PermissionModeControl.tsx` 按它渲染。
 *
 * GET/PUT 共用的响应形状。字段名即前后端契约：`available_permission_modes`
 * 非空 = 该会话可用权限模式，前端据此决定控件是否可交互、并逐项渲染选项。
 * 没有 feature flag——四档在 kernel 里恒生效（见 dev_docs/permission-modes.md），
 * 所以不再返回那个恒为 true 的 `enabled`，也不 reintroduce 布尔开关。
 */
function permissionModeView(sessionId: string, mode: MaxmaPermissionMode) {
  return {
    session_id: sessionId,
    permission_mode: mode,
    // 展开一份：清单本身是模块级 readonly 常量，不许把它的可变副本交给调用方。
    available_permission_modes: [...MAXMA_PERMISSION_MODES],
  };
}

/** RPC 调用 helper：kernel 的 io 回调 → Promise 结果（单请求作用域）。 */
function callRpc<T>(
  deps: SessionsDeps,
  method: string,
  params: Record<string, unknown>,
): Promise<{ ok: true; result: T } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const io: PiBridgeIo = {
      send: (id, result) => resolve({ ok: true, result: result as T }),
      sendError: (_id, message) => resolve({ ok: false, error: message }),
      sendEvent: (sessionId, event) => deps.hub.io.sendEvent(sessionId, event),
    };
    const sid = params.session_id as string | undefined;
    if (method === "list_sessions") {
      handleListPersistedSessions({ io }, params, 0);
      return;
    }
    if (method === "delete_persisted_session") {
      handleDeletePersistedSession({ io }, params, 0);
      return;
    }
    if (method === "create_session") {
      void handlePiCreateSession({ io, sessions: deps.hub.sessions, pendingPlans: deps.hub.pendingPlans }, withAgentWorkspaceDefaults(params), 0);
      return;
    }
    if (method === "import_session") {
      void handleImportSessionRpc(io, params, 0);
      return;
    }
    if (sid) {
      void ensureLiveSession({ sessions: deps.hub.sessions as never, pendingPlans: deps.hub.pendingPlans as never }, sid).then((r) => {
        if (!r.ok) {
          resolve({ ok: false, error: r.error ?? `Session not found: ${sid}` });
          return;
        }
        void handlePiSessionRpc({ io, sessions: deps.hub.sessions, pendingPlans: deps.hub.pendingPlans }, method, sid, params, 0);
      });
      return;
    }
    resolve({ ok: false, error: `Session not found: ${sid ?? "(missing)"}` });
  });
}

import { getPanel } from "./settings-panels";
export function createSessionsRoutes(deps: SessionsDeps): Hono {
  const app = new Hono();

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
    const pathAllowlist = listPathAllowlist().map((entry) => entry.realpath);
    // R5：只有用户明确配置了 enabledModels 才下发完整模型目录。否则每个会话
    // 都携带全渠道凭据既无必要，也扩大了凭据在 RPC 参数里的停留面。
    const enabledModels = getSettingValue("enabledModels");
    const modelCatalog =
      Array.isArray(enabledModels) && enabledModels.some((p) => typeof p === "string" && p.trim())
        ? buildModelCatalog()
        : undefined;
    return callRpc<{
      session_id: string;
      resumed?: boolean;
      diagnostics?: Array<{ type: "info" | "warning" | "error"; message: string }>;
      model_fallback?: string | null;
    }>(deps, "create_session", {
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
      ...extra,
    });
  }

  // ── 创建 ──
  app.post("/api/sessions", async (c) => {
    // 让 kernel 使用 Maxma 项目根目录；bun-backend 的 cwd 通常是子目录。
    // skills.enabled 走应用层参数（显式覆盖优先，缺省视为开启）；其余"归引擎消费"
    // 的显式改动经 settings 下发，由 kernel 在新会话上 applyOverrides。
    // 见 bun-backend/src/settings-global.ts 头注释——旧实现在这里直接读那个
    // in-memory 单例，所以面板改了也不生效。
    // 子 Agent：pi SDK 的进程内会话（kernel/subagent.ts）。开关与并发/超时来自
    // 设置面板（panel_configs.json 的 sub_agents），在会话创建时随工具一起装配——
    // 面板改完对新会话生效，与「归引擎消费」的设置同一套时序。
    const created = await createSessionViaKernel();
    if (!created.ok) return c.json({ detail: created.error }, 500);
    const record = deps.hub.sessions.get(created.result.session_id);
    return c.json({
      session_id: created.result.session_id,
      created_at: sessionCreatedAt(created.result.session_id),
      engine: record?.engine ?? "pi",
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

  // WS 重连 / 后端重启后内存会话表是空的：磁盘 JSONL 还在就自动接回内存，
  // 否则所有 :sessionId 子路由对旧前端/历史会话一律 404（真机复现：
  // 后端重启后 /messages、/state、/thinking-levels 全 404，聊天发不出）。
  const rehydrateMw = (subroutes: boolean) => async (c: any, next: any) => {
    const raw = c.req.param("sessionId");
    const sid = normalizeSessionId(raw);
    // 非 hex（含 /batch-delete 这类固定路由名）不碰：让原路由自己的校验/逻辑决定。
    if (!sid) return next();
    const r = await ensureLiveSession({ sessions: deps.hub.sessions as never, pendingPlans: deps.hub.pendingPlans as never }, sid);
    if (subroutes && !r.ok) {
      // 用户 shell 是唯一允许在“前端新会话、尚未落盘”时先建会话再执行的子路由；
      // 其余子路由仍严格 404，避免把任意乱填 sid 变成新会话。
      if (c.req.path.endsWith("/shell") && !findPersistedSession(sid, maxmaDataRoot())) return next();
      return c.json({ detail: r.error ?? "会话不存在" }, 404);
    }
    await next();
  };
  app.use("/api/sessions/:sessionId", rehydrateMw(false));
  app.use("/api/sessions/:sessionId/*", rehydrateMw(true));

  // ── 恢复 ──
  /**
   * 把磁盘历史会话接回内核，id 沿用原 id（前端缓存/WS 都以 id 为键）。
   * 已在 hub 中的会话直接返回成功——UI 的"点击历史会话"可能手抖点两次。
   */
  app.post("/api/sessions/:sessionId/resume", async (c) => {
    const sid = normalizeSessionId(c.req.param("sessionId"));
    if (!sid) return c.json({ detail: "会话 id 必须是 32 位十六进制" }, 400);
    if (deps.hub.sessions.has(sid)) {
      return c.json({ session_id: sid, resumed: true, active: true });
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
      // 标题来源：用户设的名字优先，其次首条用户消息；两者都没有时才由前端退回 id。
      name: record.session.sessionName ?? "",
      preview: firstUserText(record.session.messages as unknown as Array<Record<string, unknown>>),
    }));
    return c.json({ sessions });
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
      name: record.session.sessionName ?? "",
      preview: firstUserText(record.session.messages as unknown as Array<Record<string, unknown>>),
    });
  });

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

  // ── 消息（role 映射 user→human / assistant→ai，契约对齐 Python）──
  app.get("/api/sessions/:sessionId/messages", async (c) => {
    const sid = c.req.param("sessionId");
    const limitRaw = c.req.query("limit");
    const limit = limitRaw !== undefined ? Number(limitRaw) : 50;
    if (!Number.isFinite(limit) || limit < 1 || limit > 500) {
      return c.json({ detail: "limit 必须在 1-500 之间" }, 400);
    }
    // HISTORY-CURSOR-001：`before` 是从尾部数的绝对消息下标（不包含）。
    // 不传时取尾部一页；前端用 start_index/has_more 继续向前翻。
    const beforeRaw = c.req.query("before");
    const before = beforeRaw !== undefined ? Number(beforeRaw) : undefined;
    if (before !== undefined && (!Number.isFinite(before) || !Number.isInteger(before) || before < 0)) {
      return c.json({ detail: "before 必须是大于等于 0 的整数" }, 400);
    }
    const result = await callRpc<{
      messages: Array<Record<string, unknown>>;
      total: number;
      start_index?: number;
      has_more?: boolean;
    }>(
      deps,
      "get_messages",
      { session_id: sid, limit, ...(before !== undefined ? { before } : {}) },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    const normalized = result.result.messages.map((m) => ({
      ...m,
      role: ROLE_MAP[String(m.role ?? "")] ?? String(m.role ?? ""),
    }));
    return c.json({
      session_id: sid,
      messages: normalized,
      total: result.result.total,
      start_index: result.result.start_index ?? 0,
      has_more: result.result.has_more ?? false,
      source: "sidecar", // CACHE-RECONCILE-001：前端据此做缓存校准
    });
  });

  // ── 历史图片按需取回（HISTORY-IMAGE-001）──
  // get_messages 对大图只回 image_ref，避免把整段 base64 塞进每次历史响应。
  app.get("/api/sessions/:sessionId/message-image", async (c) => {
    const sid = c.req.param("sessionId");
    const message = Number(c.req.query("message"));
    const block = Number(c.req.query("block"));
    if (!Number.isInteger(message) || message < 0 || !Number.isInteger(block) || block < 0) {
      return c.json({ detail: "message/block 必须是大于等于 0 的整数" }, 400);
    }
    const result = await callRpc<{ data: string; mimeType: string; bytes: number }>(
      deps,
      "get_message_image",
      { session_id: sid, message, block },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json(result.result);
  });

  // ── 最后一条 assistant 文本（/copy 用；只读）──
  app.get("/api/sessions/:sessionId/last-assistant-text", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ text: string; timestamp: number | null }>(
      deps,
      "get_last_assistant_text",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, ...result.result });
  });

  // ── 撤回（UNDO-BUSY-001：运行中拒绝）──
  app.post("/api/sessions/:sessionId/undo", async (c) => {
    const sid = c.req.param("sessionId");
    const n = Number(c.req.query("n") ?? 1);
    if (!Number.isFinite(n) || n < 1 || n > 100) {
      return c.json({ detail: "n 必须在 1-100 之间" }, 400);
    }
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后撤回" }, 409);
    }
    const result = await callRpc<{ removed: number }>(deps, "undo", { session_id: sid, steps: n });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "undo", sid, `撤回 ${n} 轮`);
    return c.json({ deleted_count: result.result.removed });
  });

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

    const workspace = withAgentWorkspaceDefaults({
      ...(typeof body.cwd === "string" && body.cwd.trim() ? { cwd: body.cwd } : {}),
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
      const persisted = findPersistedSession(sid, maxmaDataRoot());
      if (persisted) {
        const ensured = await ensureLiveSession(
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

  // ── 会话状态（STATE-001）──
  /**
   * pi 的会话只读状态：选中模型、**虚拟模型路由后的实际模型**、思考档位、是否空闲。
   * `routed_model` 只在虚拟模型被选中且已有成功应答时非空。
   */
  app.get("/api/sessions/:sessionId/state", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<Record<string, unknown>>(deps, "get_session_state", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, ...result.result });
  });

  // ── Prompt templates（PROMPT-TPL-001）──
  /**
   * 列出 pi 发现的提示词模板（`~/.pi/agent/prompts/*.md` 与 `.pi/prompts/`）。
   * 每个模板的文件名即斜杠命令名，前端据此补全。
   */
  app.get("/api/sessions/:sessionId/prompt-templates", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ templates: Array<Record<string, unknown>> }>(
      deps,
      "list_prompt_templates",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, templates: result.result.templates });
  });

  // ── Extension commands（EXT-CMD-001）──
  /**
   * 列出 pi 扩展 `pi.registerCommand()` 注册的斜杠命令。与 prompt templates
   * 分开：命令由扩展 handler 执行，模板会被展开成提示词；前端两类都进菜单，
   * 但来源标签不同。
   */
  app.get("/api/sessions/:sessionId/commands", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ commands: Array<Record<string, unknown>> }>(
      deps,
      "get_commands",
      { session_id: sid },
    );
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, commands: result.result.commands });
  });

  // ── 会话统计（TREE-004）──
  // pi 的 getSessionStats 覆盖**全部** entry（含被压缩掉的历史），
  // 所以 token/cost 反映真实计费，而不是当前上下文。
  app.get("/api/sessions/:sessionId/stats", async (c) => {
    const sid = c.req.param("sessionId");
    const result = await callRpc<{ stats: Record<string, unknown> }>(deps, "get_session_stats", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 404);
    return c.json({ session_id: sid, ...result.result.stats });
  });

  // ── 导出 JSONL（EXPORT-002）──
  // 与 HTML 导出的差别：JSONL 是 pi 的**原始会话格式**，可被 /import 读回，
  // 也适合程序处理；HTML 只用于人看。
  app.post("/api/sessions/:sessionId/export/jsonl", async (c) => {
    const sid = c.req.param("sessionId");
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const outputPath = typeof body.output_path === "string" ? body.output_path : undefined;
    const result = await callRpc<{ ok: boolean; path: string | null }>(deps, "export_session_jsonl", {
      session_id: sid,
      ...(outputPath !== undefined ? { output_path: outputPath } : {}),
    });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "export_jsonl", sid, result.result.path ?? "");
    return c.json({ session_id: sid, path: result.result.path });
  });

  // ── 导出 HTML（TREE-004）──
  app.post("/api/sessions/:sessionId/export", async (c) => {
    const sid = c.req.param("sessionId");
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const outputPath = typeof body.output_path === "string" ? body.output_path : undefined;
    const result = await callRpc<{ ok: boolean; path: string | null }>(deps, "export_session_html", {
      session_id: sid,
      ...(outputPath !== undefined ? { output_path: outputPath } : {}),
    });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "export", sid, result.result.path ?? "");
    return c.json({ session_id: sid, path: result.result.path });
  });

  app.delete("/api/sessions/:sessionId/messages", async (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);
    if (record.currentGuard !== null) {
      return c.json({ detail: "Agent 正在处理中，请等待本轮完成后清空" }, 409);
    }
    const result = await callRpc<{ status: string }>(deps, "clear_messages", { session_id: sid });
    if (!result.ok) return c.json({ detail: result.error }, 503);
    deps.audit?.("session", "clear", sid, "清空会话消息");
    return c.json({ status: "cleared", cleared_turns: 0 });
  });

  // ── 删除 / 批量删除 / 清理临时 ──
  app.delete("/api/sessions/:sessionId", async (c) => {
    const raw = c.req.param("sessionId");
    const sid = normalizeSessionId(raw) ?? raw;
    const record = deps.hub.sessions.get(sid);
    if (record) {
      await callRpc(deps, "destroy_session", { session_id: sid });
      // 内存会话销毁后，磁盘 JSONL 还在——不删就会在历史列表里"复活"
      // （用户视角：删掉的会话重启后又出现了）。best-effort：从未落盘的会话没有文件。
      await callRpc(deps, "delete_persisted_session", { session_id: sid });
      deps.audit?.("session", "delete", sid, "会话删除");
      return c.json({ status: "deleted" });
    }
    // 磁盘历史会话（重启后、未恢复到 hub）：删文件本身。
    const removed = await callRpc<{ deleted: boolean }>(deps, "delete_persisted_session", { session_id: sid });
    if (!removed.ok) return c.json({ detail: "会话不存在" }, 404);
    deps.audit?.("session", "delete", sid, "历史会话删除");
    return c.json({ status: "deleted", persisted: true });
  });

  app.post("/api/sessions/batch-delete", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { session_ids?: string[] };
    const deleted: string[] = [];
    for (const sid of body.session_ids ?? []) {
      if (deps.hub.sessions.has(sid)) {
        await callRpc(deps, "destroy_session", { session_id: sid });
        deleted.push(sid);
      }
    }
    return c.json({ deleted, count: deleted.length });
  });

  app.post("/api/sessions/clear-temp", async (c) => {
    const deleted: string[] = [];
    for (const sid of [...deps.hub.sessions.keys()]) {
      await callRpc(deps, "destroy_session", { session_id: sid });
      deleted.push(sid);
    }
    return c.json({ deleted, count: deleted.length });
  });

  return app;
}

// 保持 path 引用（供 2.6 合并时定位）
