/**
 * kernel/bridge-pi.ts — pi 引擎会话的 RPC 桥（阶段一 §6.2 任务 4）。
 *
 * 职责：create_session(engine="pi") 建会话并装配订阅/审批门；为核心 RPC 子集
 * 提供 pi 实现（prompt/cancel/destroy/get_health/user_response）；其余 RPC
 * 显式 unsupported（逐个迁移中，见 docs/contracts/agent-rpc.md §9）。
 *
 * 与 OMP 路径的关系：两引擎并存于 bridgeState（sessions / piSessions 两个 map），
 * dispatcher 按 session_id 命中分流；OMP 路径零改动。
 */

import { randomUUID } from "node:crypto";
import {
  AgentSessionRuntime,
  SessionManager,
  getAgentDir,
  type AgentSessionRuntimeDiagnostic,
  type AgentSessionServices,
  type ExtensionCommandContextActions,
} from "@earendil-works/pi-coding-agent";
import type { AgentSession as PiAgentSession } from "@earendil-works/pi-coding-agent";

import { MAXMA_DEFAULT_PI_TOOLS, createMaxmaSession } from "./pi-session";
import { ensureBashOnPath, planFallbackTools } from "./shell-availability";
import { powershellFallbackNote, probeBash, probePowerShell } from "./shell-health";
import { createMaxmaApprovalGate, type MaxmaApprovalGate } from "./approval-gate";
import { createExtensionUiBridge, type ExtensionUiBridge } from "./extension-ui";
import { mapPiAgentEventToMaxma, type PiDoneGuard } from "./events";
import { nonEmptyStringList } from "./path-policy";
import { createRequestFingerprintEpoch, createRequestFingerprintSecret } from "./request-telemetry";

import { resolvePiModel, registerMaxmaModelCatalog, resolveMaxmaModelScope, type MaxmaModelCatalogEntry } from "./model";
import { loadPersonaSystemPrompt } from "./persona-prompt";
import { buildSessionCustomTools } from "./tools";
import { createSubagentTool, type SubagentLimits } from "./subagent";
import { normalizeDisabledExtensionIds } from "./extensions";
import { collectSessionDiagnostics } from "./session-diagnostics";
import { createSubmitPlanTool, rejectPendingPiPlansForSession, type PiPendingPlan } from "./plan";
import { emptyGoalState, restoreGoalState } from "./goal";

/**
 * 再导出：bun-backend 的 server.ts / routes/sessions.ts 需要这个类型来构造
 * hubPlans。此前它们直接 `import { type PiPendingPlan } from ".../bridge-pi"`，
 * 而 bridge-pi 只是**内部 import** 了它 —— 后端 tsc 因此报 TS2459（声明了但未导出）。
 */
export type { PiPendingPlan } from "./plan";
import type { MaxmaPermissionMode, MaxmaSessionOptions } from "./types";
import { MAXMA_PERMISSION_MODES } from "./pi-contract";
import { maxmaProjectRoot } from "./project-paths";
import { findPersistedSession, normalizeSessionId } from "./session-catalog";

// ── 共享类型与常量 ────────────────────────────────────────
// 已抽到 kernel/bridge/shared.ts（体量棘轮）。放在独立文件是为了打断类型环：
// bridge/*.ts 需要 PiSessionRecord，若类型留在这里就会形成
// bridge-pi → bridge/x → bridge-pi。
import { MAX_TOOL_CALLS_PER_TURN } from "./bridge/shared";
import type { PiBridgeDeps, PiBridgeIo, PiSessionRecord, RpcContext } from "./bridge/shared";
import {
  rpcModelAuthProviders,
  rpcModelAuthStatus,
  rpcModelLogin,
  rpcModelLogout,
} from "./bridge/model-auth";

export { MAX_TOOL_CALLS_PER_TURN };
export { handlePiPackagesRpc };
export type { PiBridgeDeps, PiBridgeIo, PiSessionRecord, RpcContext };

/**
 * 订阅 pi 会话事件流：镜像 OMP 版 subscribeSession 的安全护栏
 * （TOOL-LOOP-GUARD-001 计数终止），映射走 kernel 事件桥。
 * Blocker（MaxmaBlocker 拒止锚）在 pi 引擎上的落点为官方 tool_call 钩子，
 * 于 §6.2 任务 3 接入；本版本 pi 会话暂无拒止锚拦截。
 */
export function subscribePiSession(
  sessionId: string,
  record: PiSessionRecord,
  io: PiBridgeIo,
): () => void {
  record.io = io;
  return record.session.subscribe((event: unknown) => {
    const out = record.io;
    const incoming = event as {
      type?: string;
      entry?: { type?: string; kind?: string };
      message?: { role?: string };
    };
    const eventType = incoming.type;
    const isAssistantMessage = incoming.message?.role === "assistant";
    const isCustomMessage = incoming.message?.role === "custom";
    const isAssistantEnd = eventType === "message_end" && isAssistantMessage;
    const isVisibleCustomEnd = eventType === "message_end" && isCustomMessage;
    const isCacheWarm = eventType === "entry_appended" && incoming.entry?.type === "usage" && incoming.entry.kind === "cache_warm";

    if (eventType === "message_start" && isAssistantMessage) {
      record.modelRequestStartedAt = performance.now();
      record.latestRequestTelemetry = null;
    }

    // Idle recap calls contribute to usage but must never leak generated content or tool events.
    if (record.suppressEvents) {
      if (!isAssistantEnd && !isCacheWarm) return;
      const durationMs = isAssistantEnd && record.modelRequestStartedAt !== null
        ? Math.max(0, performance.now() - record.modelRequestStartedAt)
        : null;
      const currentModel = record.session.model;
      const entry = incoming.entry as { provider?: string; model?: string } | undefined;
      const usageMetadataMatches = isCacheWarm && entry?.provider === currentModel?.provider && entry?.model === currentModel?.id;
      const mapped = mapPiAgentEventToMaxma(event, record.currentGuard, durationMs, {
        priceStatus: usageMetadataMatches ? record.modelPriceStatus : "unknown",
        cacheStatus: usageMetadataMatches ? record.modelCacheStatus : "unknown",
        requestTelemetry: isAssistantEnd ? record.latestRequestTelemetry : null,
      });
      if (mapped?.type === "answer") {
        out.sendEvent(sessionId, {
          type: "llm_usage",
          payload: {
            kind: "model_request",
            usage_source: "pi_message_end",
            usage: mapped.payload.usage ?? null,
            provider: mapped.payload.provider ?? null,
            model: mapped.payload.model ?? null,
            request_duration_ms: mapped.payload.request_duration_ms ?? null,
            price_status: record.modelPriceStatus,
            cache_status: record.modelCacheStatus,
            request_shape_hash: mapped.payload.request_shape_hash ?? null,
            prefix_fingerprint: mapped.payload.prefix_fingerprint ?? null,
            fingerprint_epoch: mapped.payload.fingerprint_epoch ?? null,
          },
        });
      } else if (mapped?.type === "llm_usage") {
        out.sendEvent(sessionId, mapped);
      }
      if (isAssistantEnd) {
        record.modelRequestStartedAt = null;
        record.latestRequestTelemetry = null;
      }
      return;
    }

    if (eventType === "message_end" && !isAssistantMessage && !isVisibleCustomEnd) return;
    if (eventType === "tool_execution_start") {
      record.toolCallCount += 1;
      if (record.toolCallCount > MAX_TOOL_CALLS_PER_TURN) {
        const guard = record.currentGuard;
        if (guard && !guard.done) {
          guard.done = true;
          out.sendEvent(sessionId, {
            type: "error",
            payload: {
              code: "TOOL_LOOP_LIMIT",
              message: `工具调用次数超过上限（${MAX_TOOL_CALLS_PER_TURN}），已终止本轮`,
            },
          });
          out.sendEvent(sessionId, { type: "done", payload: {} });
          void record.session.abort().catch(() => {});
        }
        return;
      }
    }
    const durationMs = isAssistantEnd && record.modelRequestStartedAt !== null
      ? Math.max(0, performance.now() - record.modelRequestStartedAt)
      : null;
    const currentModel = record.session.model;
    const entry = incoming.entry as { provider?: string; model?: string } | undefined;
    const usageMetadataMatches = isCacheWarm && entry?.provider === currentModel?.provider && entry?.model === currentModel?.id;
    const mapped = mapPiAgentEventToMaxma(event, record.currentGuard, durationMs, {
      priceStatus: usageMetadataMatches ? record.modelPriceStatus : "unknown",
      cacheStatus: usageMetadataMatches ? record.modelCacheStatus : "unknown",
      requestTelemetry: isAssistantEnd ? record.latestRequestTelemetry : null,
    });
    if (mapped) out.sendEvent(sessionId, mapped);
    if (isAssistantEnd) {
      record.modelRequestStartedAt = null;
      record.latestRequestTelemetry = null;
    }
  });
}

/**
 * M1：扩展命令可调用的会话替换入口。
 *
 * 真正的 teardown/create/rebind 全部交给 pi 官方 `AgentSessionRuntime`
 * （与 CLI 的 /new、/resume、/fork 同语义）。本类只负责记录“为什么替换”，
 * 供 bridge 在 rebind 时发 `session_replaced` 事件。
 */
export class MaxmaRuntimeHost {
  currentReason: "new" | "fork" | "resume" = "new";

  constructor(private readonly runtime: AgentSessionRuntime) {}

  async newSession(options?: Parameters<AgentSessionRuntime["newSession"]>[0]) {
    this.currentReason = "new";
    return this.runtime.newSession(options);
  }

  async fork(entryId: string, options?: Parameters<AgentSessionRuntime["fork"]>[1]) {
    this.currentReason = "fork";
    return this.runtime.fork(entryId, options);
  }

  async switchSession(sessionPath: string, options?: Parameters<AgentSessionRuntime["switchSession"]>[1]) {
    this.currentReason = "resume";
    return this.runtime.switchSession(sessionPath, options);
  }

  get session() {
    return this.runtime.session;
  }

  get cwd() {
    return this.runtime.cwd;
  }
}

/**
 * create_session(engine="pi")：建 pi 会话 + 审批门 + 订阅，登记入 deps.sessions。
 * v1 参数面：cwd / system_prompt / append_system_prompt / tools / permission_mode；
 * model/provider 覆写与 MCP 清单在 §6.2 任务 7/6 接入（当前用 pi 默认模型）。
 */
export async function handlePiCreateSession(
  deps: PiBridgeDeps,
  params: Record<string, any>,
  id: number | null,
): Promise<void> {
  const io = deps.io;
  const cwd: string = params?.cwd ?? maxmaProjectRoot();
  const systemPrompt: string | undefined = params?.system_prompt;
  const appendSystemPrompt: string | undefined = params?.append_system_prompt;
  const tools: string[] | undefined = Array.isArray(params?.tools) ? params.tools : undefined;
  const allowedRoots = [...new Set([...nonEmptyStringList(params?.allowed_roots), cwd])];
  const pathAllowlist = nonEmptyStringList(params?.path_allowlist);
  // Cowork 的写根是独立契约：显式 `[]` 表示 fail-closed，没传则沿用 allowedRoots。
  const writeRoots = Array.isArray(params?.write_roots) ? nonEmptyStringList(params?.write_roots) : undefined;
  const writeAllowlist = writeRoots === undefined ? undefined : nonEmptyStringList(params?.write_allowlist);
  const rawMode = params?.permission_mode as string | undefined;
  const permissionMode: MaxmaPermissionMode =
    MAXMA_PERMISSION_MODES.includes(rawMode as MaxmaPermissionMode)
      ? (rawMode as MaxmaPermissionMode)
      : "ask";

  // session_id 必须是 32 位 hex（前端据此建 WS）；恢复沿用原 id，已在 hub 的会话直接回 resumed。
  const requestedSessionId = normalizeSessionId(params?.session_id);
  const resumeSessionId = normalizeSessionId(params?.resume_session_id);
  if ((resumeSessionId ?? requestedSessionId) && deps.sessions.has((resumeSessionId ?? requestedSessionId)!)) {
    io.send(id, { session_id: resumeSessionId ?? requestedSessionId, resumed: true });
    return;
  }
  const resume = resumeSessionId ? findPersistedSession(resumeSessionId, cwd) : null;
  if (resumeSessionId && !resume) {
    io.sendError(id, `Persisted session not found: ${resumeSessionId}`);
    return;
  }
  const sessionId = resumeSessionId ?? requestedSessionId ?? randomUUID().replace(/-/g, "");
  // record 先行占位（gate 经闭包读 record.permissionMode，set_auto_approve 运行时切换）
  const record = {
    engine: "pi",
    cwd,
    agentDir: getAgentDir(),
    skillsEnabled: params?.skills_enabled !== false,
    session: undefined as unknown as PiAgentSession,
    unsubscribe: () => {},
    promptQueue: Promise.resolve(),
    currentGuard: null,
    toolCallCount: 0,
    permissionMode,
    approvalGate: undefined as unknown as MaxmaApprovalGate,
    planMode: false,
    goalState: emptyGoalState(),
    suppressEvents: false,
    modelRequestStartedAt: null,
    modelPriceStatus: "unknown",
    modelCacheStatus: "unknown",
    latestRequestTelemetry: null,
    requestFingerprintSecret: createRequestFingerprintSecret(),
    requestFingerprintEpoch: createRequestFingerprintEpoch(),
    extensionUi: undefined as unknown as ExtensionUiBridge,
  } as PiSessionRecord;
  // 扩展在 session_start 就可能通过 ui.notify 出事件；此时还没走到
  // subscribePiSession，先把 io 挂上，避免 buildSessionFor 的闭包拿到 undefined。
  record.io = io;

  // runtime host 在首次 createMaxmaSession 之后才有（它需要初始 AgentSession），
  // 但扩展在 bindExtensions 时已经能拿到 ctx.* 动作。动作里用闭包变量延迟取 host；
  // 初始绑定阶段（扩展加载）若真的调用 newSession，会得到明确的“尚未就绪”错误。
  let runtimeHost: MaxmaRuntimeHost | null = null;
  const commandContextActions: ExtensionCommandContextActions = {
    waitForIdle: () => record.session.waitForIdle(),
    navigateTree: (targetId, opts) => record.session.navigateTree(targetId, opts),
    reload: () => record.session.reload(),
    newSession: async (options) => {
      if (!runtimeHost) throw new Error("Maxma runtime host 尚未就绪，不能新建会话");
      return runtimeHost.newSession(options);
    },
    fork: async (entryId, options) => {
      if (!runtimeHost) throw new Error("Maxma runtime host 尚未就绪，不能分叉会话");
      return runtimeHost.fork(entryId, options);
    },
    switchSession: async (sessionPath, options) => {
      if (!runtimeHost) throw new Error("Maxma runtime host 尚未就绪，不能切换会话");
      return runtimeHost.switchSession(sessionPath, options);
    },
  };

  // MCP 配置由 createMaxmaSession 内的原生 `mcp.json` + YAML 合并视图装配；
  // 这里不再提前加载 YAML，否则会覆盖 pi 的原生发现。

  // 模型与凭据（官方 ModelRuntime：示例 09 setRuntimeApiKey / registerProvider）
  const resolved = await resolvePiModel({
    model: params?.model ?? "openai/gpt-4o",
    provider: params?.provider || undefined,
    baseUrl: params?.base_url || undefined,
    apiKey: params?.api_key || undefined,
    providerType: params?.provider_type || undefined,
    contextWindow: Number.isFinite(Number(params?.context_window))
      ? Number(params.context_window)
      : undefined,
    // MAXTOKENS-END2END-001：用户输出上限（与 OMP 路径同参数同上限）
    maxTokens: Number.isFinite(Number(params?.max_tokens)) && Number(params.max_tokens) > 0
      ? Math.min(Number(params.max_tokens), 262_144)
      : undefined,
  });
  record.modelPriceStatus = resolved.priceStatus;
  record.modelCacheStatus = resolved.cacheStatus;

  // R5：enabledModels 里的同渠道其它模型必须先进入 ModelRuntime，否则 scope
  // resolver 只能看见当前选中的一个，cycleModel 永远原地打转。catalog 由后端
  // 仅在配置了模型范围时下发；未下发时保持旧行为。
  const modelCatalog = Array.isArray(params?.model_catalog)
    ? params.model_catalog as MaxmaModelCatalogEntry[]
    : undefined;
  await registerMaxmaModelCatalog(resolved.modelRuntime, modelCatalog);

  const configuredModelScope = (params?.settings as Record<string, unknown> | undefined)?.enabledModels;
  const modelScope = await resolveMaxmaModelScope(
    Array.isArray(configuredModelScope) ? configuredModelScope : undefined,
    resolved.modelRuntime,
  );
  const scopeDiagnostics = modelScope.diagnostics.map((diagnostic) => ({
    type: "warning" as const,
    message: `模型范围 ${diagnostic.pattern}：${diagnostic.message}`,
  }));

  const thinkingLevel = params?.thinking_level as MaxmaSessionOptions["thinkingLevel"] | undefined;

  // 子 Agent 工具的装配条件与面板契约：
  //   - 后端在 create_session 里传 `subagent: { enabled, max_concurrent, timeout_seconds }`
  //   - 未传视为不启用（老客户端/测试不受影响）
  const subagentCfg = params?.subagent as
    | { enabled?: boolean; max_concurrent?: number; timeout_seconds?: number }
    | undefined;
  const subagentTool = subagentCfg?.enabled === true
    ? createSubagentTool({
        cwd,
        ...(resolved.modelRuntime ? { modelRuntime: resolved.modelRuntime } : {}),
        ...(resolved.model ? { model: resolved.model } : {}),
        // 每轮开始时前端可通过 payload 切模型；子 Agent 必须跟父会话当前模型走。
        getModel: () => record.session.model,
        limits: {
          ...(Number.isFinite(Number(subagentCfg.max_concurrent)) ? { maxConcurrent: Number(subagentCfg.max_concurrent) } : {}),
          ...(Number.isFinite(Number(subagentCfg.timeout_seconds)) ? { timeoutMs: Number(subagentCfg.timeout_seconds) * 1000 } : {}),
        } satisfies Partial<SubagentLimits>,
        ...(params?.model ? { parentModel: String(params.model) } : {}),
      })
    : undefined;

  // 有些机器装了 Git for Windows 但 bash 不在 PATH 里：先把它的 bin 目录补进 PATH
  // 再探测，能救回一批「装过 Git 却一直报找不到 bash」的用户（幂等，只动 PATH）。
  ensureBashOnPath();

  // 只用来推导工具白名单：真正的 customTools 在 buildSessionFor 里按目标
  // session_id / cwd 重建。这里借用初始 sessionId 生成一次名字即可。
  const customToolNames = [
    ...buildSessionCustomTools(cwd, subagentTool, { sessionId, cwd, sendEvent: io.sendEvent }, params, writeRoots)
      .map((tool) => tool.name),
    "submit_plan",
  ];

  // Windows 上 bash 可能因目录/ACL 直接起不来（P2）。探测一次：失败时把官方
  // powershell 工具顶替 bash，并把原因写进系统提示，模型不必撞墙后猜。
  let effectiveTools = tools;
  const fallbackPrompts: string[] = [];
  if (process.platform === "win32") {
    const bash = probeBash();
    if (!bash.ok) {
      const ps = probePowerShell();
      console.warn(
        `[shell] bash 无法启动（${bash.shell || "未找到"}）：${bash.detail.slice(0, 160)}；` +
        `powershell ${ps.ok ? "可用 → 本会话启用回退" : `不可用（${ps.detail.slice(0, 120)}）`}`,
      );
      if (ps.ok) {
        // 只加 powershell 不删 bash 等于没修：白名单里仍留着 bash，模型会一直撞。
        // customTools 的名字必须一起带上（pi 的白名单是精确名匹配）。
        effectiveTools = planFallbackTools({
          baseTools: tools ?? MAXMA_DEFAULT_PI_TOOLS,
          customToolNames,
          powershellAvailable: true,
        });
        fallbackPrompts.push(powershellFallbackNote(bash));
      }
    }
  }

  // 全局设置的引擎侧生效：create_session 带入"用户显式改过、且归引擎消费"的键。
  // 会话的 SettingsManager 由 pi 自行装配，与后端那个全局单例不是同一个对象，
  // 所以必须在这里显式下发——否则设置面板改完对实际运行毫无影响（见
  // bun-backend/src/settings-global.ts 的头注释）。失败不阻断建会话：会话退回
  // 引擎默认值，并由后端把原因记进日志。
  const sessionSettings = params?.settings as Record<string, unknown> | undefined;

  // 不含 per-session 对象的稳定选项。newSession / fork / switchSession 复用同一组
  // 静态输入，只替换 cwd、SessionManager、审批门和扩展 UI 的 session-id 绑定。
  const baseOptions: Omit<
    MaxmaSessionOptions,
    "cwd" | "allowedRoots" | "approvalGate" | "uiContext" | "customTools" | "sessionManager" | "sessionFile" | "inMemory" | "sessionId"
  > = {
    permissionMode,
    pathAllowlist,
    ...(writeRoots !== undefined ? { writeRoots } : {}),
    ...(writeAllowlist !== undefined ? { writeAllowlist } : {}),
    modelRuntime: resolved.modelRuntime,
    model: resolved.model,
    ...(modelScope.scopedModels.length > 0 ? { scopedModels: modelScope.scopedModels } : {}),
    requestFingerprintSecret: record.requestFingerprintSecret,
    requestFingerprintEpoch: record.requestFingerprintEpoch,
    onRequestTelemetry: (telemetry) => {
      if (record.modelRequestStartedAt !== null) record.latestRequestTelemetry = telemetry;
    },
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    skillsEnabled: params?.skills_enabled !== false,
    appendSystemPrompt: [
      ...(appendSystemPrompt !== undefined ? [appendSystemPrompt] : []),
      loadPersonaSystemPrompt(),
      ...fallbackPrompts,
    ],
    ...(tools !== undefined ? { tools: effectiveTools } : {}),
    // Windows 无 bash 时 effectiveTools 是回退后的活动清单（powershell 顶替
    // bash，且含 customTools）。此时不能把它塞进 `tools`——那会把包扩展工具
    // 当 allowlist 外的东西过滤掉；改为只作为活动集，扩展工具仍由 pi 默认
    // 注册，并在 bindExtensions 后并入活动集。
    ...(tools === undefined && effectiveTools !== undefined ? { activeTools: effectiveTools } : {}),
    commandContextActions,
    disabledExtensions: normalizeDisabledExtensionIds(params?.disabled_extensions),
  };

  interface SessionTarget {
    sessionId: string;
    cwd: string;
    sessionManager?: SessionManager;
    sessionFile?: string;
    inMemory?: boolean;
    sessionStartEvent?: MaxmaSessionOptions["sessionStartEvent"];
  }

  const builtBySessionId = new Map<string, { approvalGate: MaxmaApprovalGate; extensionUi: ExtensionUiBridge }>();

  const buildSessionFor = async (target: SessionTarget) => {
    // 审批门/扩展 UI/自定义工具都带 session_id 闭包。会话替换后 id 变了，
    // 必须整套重建，不能只换 record.session（否则审批与计划事件会发到旧 id）。
    const targetApprovalGate = createMaxmaApprovalGate({
      emit: (event) => record.io.sendEvent(target.sessionId, event),
      mode: () => record.permissionMode,
    });
    const targetExtensionUi = createExtensionUiBridge({
      emit: (event) => record.io.sendEvent(target.sessionId, event),
    });
    const targetSubagentTool = subagentCfg?.enabled === true
      ? createSubagentTool({
          cwd: target.cwd,
          ...(resolved.modelRuntime ? { modelRuntime: resolved.modelRuntime } : {}),
          ...(resolved.model ? { model: resolved.model } : {}),
          getModel: () => record.session.model,
          limits: {
            ...(Number.isFinite(Number(subagentCfg.max_concurrent)) ? { maxConcurrent: Number(subagentCfg.max_concurrent) } : {}),
            ...(Number.isFinite(Number(subagentCfg.timeout_seconds)) ? { timeoutMs: Number(subagentCfg.timeout_seconds) * 1000 } : {}),
          } satisfies Partial<SubagentLimits>,
          ...(params?.model ? { parentModel: String(params.model) } : {}),
        })
      : undefined;
    const targetSubmitPlanTool = createSubmitPlanTool({
      sessionId: target.sessionId,
      isPlanMode: () => record.planMode,
      onApproved: () => {
        record.planMode = false;
      },
      emit: (event) => record.io.sendEvent(target.sessionId, event),
      pendingPlans: deps.pendingPlans,
    });
    const targetCustomTools = [
      ...buildSessionCustomTools(
        target.cwd,
        targetSubagentTool,
        { sessionId: target.sessionId, cwd: target.cwd, sendEvent: record.io.sendEvent },
        params,
        writeRoots,
      ),
      targetSubmitPlanTool,
    ];

    const targetOptions: MaxmaSessionOptions = {
      ...baseOptions,
      cwd: target.cwd,
      allowedRoots: [...new Set([...allowedRoots, target.cwd])],
      approvalGate: targetApprovalGate,
      uiContext: targetExtensionUi.uiContext,
      customTools: targetCustomTools,
      ...(target.sessionManager
        ? { sessionManager: target.sessionManager }
        : {
            inMemory: target.inMemory === true,
            sessionId: target.sessionId,
            ...(target.sessionFile ? { sessionFile: target.sessionFile } : {}),
          }),
      ...(target.sessionStartEvent ? { sessionStartEvent: target.sessionStartEvent } : {}),
    };

    const targetSession = await createMaxmaSession(targetOptions);
    if (sessionSettings && typeof sessionSettings === "object" && Object.keys(sessionSettings).length > 0) {
      try {
        targetSession.settingsManager.applyOverrides(sessionSettings as never);
        await targetSession.settingsManager.flush();
      } catch (error) {
        console.warn(`[kernel] create_session 应用全局设置失败（本会话按引擎默认值运行）: ${String(error)}`);
      }
    }
    builtBySessionId.set(target.sessionId, {
      approvalGate: targetApprovalGate,
      extensionUi: targetExtensionUi,
    });
    return { session: targetSession, approvalGate: targetApprovalGate, extensionUi: targetExtensionUi };
  };

  let initial: Awaited<ReturnType<typeof buildSessionFor>>;
  try {
    initial = await buildSessionFor({
      sessionId,
      cwd,
      inMemory: params?.in_memory === true,
      ...(resume ? { sessionFile: resume.file } : {}),
    });
  } catch (error) {
    io.sendError(id, `pi create_session failed: ${String(error)}`);
    return;
  }
  const session = initial.session;
  record.session = session;
  record.approvalGate = initial.approvalGate;
  record.extensionUi = initial.extensionUi;

  const initialDiagnostics = collectSessionDiagnostics(session);

  // 官方 runtime：扩展命令的 /new、/fork、/resume 与 CLI 走同一套
  // teardown → createRuntime → rebind 语义。runtime 的 services 只用于读
  // cwd/agentDir；会话真正需要的 loader/settings/model 仍在 createMaxmaSession
  // 内部构造，因此这里用会话自身的对象拼一个最小 services 视图。
  const servicesFor = (
    targetSession: PiAgentSession,
    targetCwd: string,
    diagnostics: AgentSessionRuntimeDiagnostic[] = [],
  ): AgentSessionServices => ({
    cwd: targetCwd,
    agentDir: getAgentDir(),
    modelRuntime: resolved.modelRuntime as never,
    settingsManager: targetSession.settingsManager,
    resourceLoader: targetSession.resourceLoader,
    diagnostics,
  });
  const runtime = new AgentSessionRuntime(
    session,
    servicesFor(session, cwd, initialDiagnostics),
    async (target) => {
      // pi runtime 的 /new 用 SessionManager.create()/inMemory() 生成的 id 是
      // UUID（带连字符）；Maxma 前端/WS 契约只认 32 位 hex。这里在边界归一，
      // 否则 session_replaced 的 id 会被 isValidSessionId 拒掉，界面永远切不过去。
      const targetId = normalizeSessionId(target.sessionManager.getSessionId())
        ?? target.sessionManager.getSessionId();
      const built = await buildSessionFor({
        sessionId: targetId,
        cwd: target.cwd,
        sessionManager: target.sessionManager,
        ...(target.sessionStartEvent ? { sessionStartEvent: target.sessionStartEvent } : {}),
      });
      const diagnostics = collectSessionDiagnostics(built.session);
      return {
        session: built.session,
        services: servicesFor(built.session, target.cwd, diagnostics),
        diagnostics,
        // AgentSessionRuntime.apply 只消费 session/services/diagnostics/modelFallbackMessage；
        // 扩展快照已由 createMaxmaSession 内部记录（recordExtensionsSnapshot）。
        extensionsResult: undefined as never,
      };
    },
    initialDiagnostics,
  );

  /**
   * 会话替换后把 runtime 新收集的诊断送到旧会话订阅者。
   * 必须在 session_replaced 之前发：前端收到替换后会切到新 id，旧 id 上的
   * toast 就晚了。
   */
  const reportRuntimeDiagnostics = (targetId: string): void => {
    const diagnostics = runtime.takeUnreportedDiagnostics();
    const modelFallback = runtime.modelFallbackMessage;
    if (diagnostics.length === 0 && !modelFallback) return;
    record.io.sendEvent(targetId, {
      type: "session_diagnostics",
      payload: {
        diagnostics,
        model_fallback: modelFallback ?? null,
      },
    });
  };

  let currentSessionId = sessionId;
  runtime.setBeforeSessionInvalidate(() => {
    record.unsubscribe();
    record.unsubscribe = () => {};
    record.approvalGate.rejectAll("session replaced");
    record.extensionUi.rejectAll();
    rejectPendingPiPlansForSession(deps.pendingPlans, currentSessionId);
  });
  runtime.setRebindSession(async (replacement) => {
    const rawNextId = replacement.sessionManager.getSessionId();
    // 与 buildSessionFor 的 targetId 同一归一规则，否则 builtBySessionId 查不到，
    // 审批门/扩展 UI 会留在旧 id 上。
    const nextId = normalizeSessionId(rawNextId) ?? rawNextId;
    const previousId = currentSessionId;
    const built = builtBySessionId.get(nextId);
    builtBySessionId.delete(nextId);
    record.session = replacement;
    record.cwd = replacement.sessionManager.getCwd();
    if (built) {
      record.approvalGate = built.approvalGate;
      record.extensionUi = built.extensionUi;
    }
    record.currentGuard = null;
    record.toolCallCount = 0;
    record.planMode = false;
    record.promptQueue = Promise.resolve();
    record.suppressEvents = false;
    record.modelRequestStartedAt = null;
    record.latestRequestTelemetry = null;
    record.goalState = restoreGoalState(
      replacement.sessionManager.getEntries() as Array<{ type?: string; customType?: string; data?: unknown }>,
    );
    record.unsubscribe = subscribePiSession(nextId, record, record.io);
    deps.sessions.delete(previousId);
    deps.sessions.set(nextId, record);
    currentSessionId = nextId;
    // 先发诊断，再发 session_replaced：前端收到替换后会切到新 id。
    reportRuntimeDiagnostics(previousId);
    // 必须发到旧 id：前端此刻还订阅在旧会话上；新 id 要等它切换后再订阅。
    record.io.sendEvent(previousId, {
      type: "session_replaced",
      payload: {
        previous_session_id: previousId,
        session_id: nextId,
        reason: runtimeHost?.currentReason ?? "new",
        session_file: replacement.sessionFile ?? null,
      },
    });
  });
  runtimeHost = new MaxmaRuntimeHost(runtime);

  record.goalState = restoreGoalState(
    session.sessionManager.getEntries() as Array<{ type?: string; customType?: string; data?: unknown }>,
  );
  record.unsubscribe = subscribePiSession(sessionId, record, io);
  deps.sessions.set(sessionId, record);

  const initialDiagnosticsForResponse = [
    ...runtime.takeUnreportedDiagnostics(),
    ...scopeDiagnostics,
  ];
  const initialModelFallback = runtime.modelFallbackMessage;
  io.send(id, {
    session_id: sessionId,
    resumed: resume !== null,
    // 固定带上字段（可能为空数组）：前端不需要区分“旧内核没有诊断能力”和
    // “本次没有诊断”，RPC 形状也保持稳定。
    diagnostics: initialDiagnosticsForResponse,
    model_fallback: initialModelFallback ?? null,
  });
}

// ── 权限模式写入 ──────────────────────────────────────────
// 已抽到 kernel/bridge/permission-write.ts（体量棘轮）。set_auto_approve 与
// set_permission_mode 都要写它，留在任一主题文件里都要跨主题 import。
import { writePermissionMode } from "./bridge/permission-write";
import { rpcUserResponse, rpcExtensionUiResponse, rpcSetAutoApprove, rpcReloadMcpForSession } from "./bridge/interaction";
import { rpcGetSettings, rpcSetSettings, rpcSetPermissionMode } from "./bridge/settings-permission";
import { rpcPrompt, rpcSteer, rpcCancel, rpcDestroySession, rpcGetHealth, rpcGetSessionState, rpcSetThinkingLevel, rpcCycleThinkingLevel, rpcAbortRetry, rpcBash, rpcAbortBash, rpcClearQueue } from "./bridge/session-lifecycle";
import { rpcCheckpointAction, rpcSetPlanMode, rpcPlanAction, rpcGoalAction, rpcGetGoalState } from "./bridge/plan-goal";
import {
  rpcAbortCompaction, rpcGetThinkingLevels, rpcGetContextUsage, rpcReloadSessionResources,
  rpcContextEdit, rpcSetSessionName, rpcListPromptTemplates, rpcGetCommands, rpcGetSessionStats,
  rpcGetEntries,
  rpcImportSession,
  rpcExportSessionJsonl, rpcExportSessionHtml, rpcClearMessages, rpcGetMessages, rpcGetMessageImage, rpcGetLastAssistantText,
  rpcCompact, rpcSessionRecap,
} from "./bridge/context-export";
import { rpcUndo, rpcGetTree, rpcSetTreeLabel, rpcNavigateTree, rpcForkSession, rpcCloneSession } from "./bridge/session-tree";
import { rpcCycleModel } from "./bridge/model-scope";
import { handlePiPackagesRpc } from "./bridge/packages";

/**
 * pi 会话的 RPC 分发（dispatcher 检测到 piSessions 命中后进入）。
 * 支持：prompt / cancel / destroy_session / get_health / user_response /
 * set_auto_approve / reload_mcp_for_session（重建会话语义）。
 * 其余方法显式 unsupported——不允许静默黑洞。
 */
export async function handlePiSessionRpc(
  deps: PiBridgeDeps,
  method: string,
  sessionId: string,
  params: Record<string, any>,
  id: number | null,
): Promise<void> {
  const io = deps.io;
  const record = deps.sessions.get(sessionId);
  // 复活/重连后的会话由别的通道创建：事件出口换绑到当前 RPC 的 io。
  if (record) record.io = io;
  if (!record) {
    io.sendError(id, `pi session not found: ${sessionId}`);
    return;
  }
  const ctx: RpcContext = { deps, io, record, method, sessionId, params, id };

  if (method === "prompt") { return rpcPrompt(ctx); }

  if (method === "steer" || method === "follow_up") { return rpcSteer(ctx); }

  if (method === "cancel") { return rpcCancel(ctx); }

  // 用户 shell 模式：pi CLI 的 `!` / `!!`。不经过模型，但结果进上下文（或
  // exclude_from_context 时只留在会话历史里）。
  if (method === "bash") { return rpcBash(ctx); }
  if (method === "abort_bash") { return rpcAbortBash(ctx); }

  if (method === "destroy_session") { return rpcDestroySession(ctx); }

  if (method === "get_health") { return rpcGetHealth(ctx); }

  // M3：pi 原生模型 OAuth 登录面（不代理 token，只驱动官方 ModelRuntime）。
  if (method === "model_auth_providers") { return rpcModelAuthProviders(ctx); }
  if (method === "model_auth_status") { return rpcModelAuthStatus(ctx); }
  if (method === "model_login") { return rpcModelLogin(ctx); }
  if (method === "model_logout") { return rpcModelLogout(ctx); }

  // ── 会话状态（STATE-001）──
  //
  // pi 的 `AgentSession` 暴露了一组"当前是什么状态"的只读视图：选中模型、
  // **虚拟模型路由后的实际模型**（`routedModel`）、思考档位、是否空闲、是否在压缩。
  // 此前 Maxma 一个都没读——界面上「模型」显示的是它自己记的那个 id，
  // 引擎实际用谁回的话完全不可见。
  //
  // `routedModel` 尤其重要：选中虚拟模型时（扩展通过 `pi.registerVirtualModel`
  // 注册），`model` 是虚拟选择，`routedModel` 才是**最近一次真正应答的物理模型**。
  // 不暴露它，用户就永远不知道自动路由把他发给了谁。
  if (method === "get_session_state") { return rpcGetSessionState(ctx); }

  // R5：scoped models 的“下一个/上一个模型”。只驱动官方 cycleModel，
  // 不把模型选择写进全局默认（persist:false 由 bridge/model-scope 控制）。
  if (method === "cycle_model") { return rpcCycleModel(ctx); }

  if (method === "user_response") { return rpcUserResponse(ctx); }

  // EXT-UI-001：扩展对话框的应答（select/confirm/input/editor）。
  // 与 user_response 分开：那条走审批门（超时默认拒绝），这条走扩展 UI 桥
  // （超时按官方默认值回填）。混用会让两类超时语义互相污染。
  if (method === "extension_ui_response") { return rpcExtensionUiResponse(ctx); }

  if (method === "set_auto_approve") { return rpcSetAutoApprove(ctx); }

  if (method === "reload_mcp_for_session") { return rpcReloadMcpForSession(ctx); }

  if (method === "undo") { return rpcUndo(ctx); }

  if (method === "get_settings") { return rpcGetSettings(ctx); }

  if (method === "set_settings") { return rpcSetSettings(ctx); }

  if (method === "checkpoint_action") { return rpcCheckpointAction(ctx); }

  if (method === "set_plan_mode") { return rpcSetPlanMode(ctx); }

  if (method === "plan_action") { return rpcPlanAction(ctx); }

  if (method === "goal_action") { return rpcGoalAction(ctx); }

  if (method === "get_goal_state") { return rpcGetGoalState(ctx); }

  // ── 会话树（TREE-001）──
  //
  // pi 把会话存成**树**（append-only entry + 活动 leaf），但此前 Maxma 只用过
  // `getBranch()` 与 `getLeafId()`，整棵树从未暴露，用户看不到"分过哪些支"。
  // 这里只做**只读投影**：把官方 SessionTreeNode 压成前端能直接渲染的形状，
  // 不透传原始 entry——它含前端不消费的字段且随 pi 版本变化（前端只认 Maxma 契约）。
  if (method === "get_tree") { return rpcGetTree(ctx); }
  if (method === "set_tree_label") { return rpcSetTreeLabel(ctx); }

  // ── 树内导航（TREE-002）──
  //
  // 官方 `navigateTree(targetId, {summarize})`：把 leaf 移到某个 entry，
  // 可选对离开的分支生成 LLM 摘要。**不删除任何条目**（append-only）。
  if (method === "navigate_tree") { return rpcNavigateTree(ctx); }

  // ── 分叉（TREE-003）──
  //
  // 从某条 entry 分出新会话。实现路径**实测选定**（见 pi-shell-capability-plan.md §二.3）：
  //   `SessionManager.forkFrom(src, cwd)` 复制整个会话 → `branch(targetId)` 收窄到分叉点。
  // 不走 `AgentSessionRuntime.fork`：那需要改 `record` 的会话持有结构与生命周期，风险高。
  //
  // 注意：fork 出的是**磁盘上的新会话文件**，调用方（后端）负责用它的路径走
  // `create_session(resume_session_id)` 把它变成活会话。这里只建文件、返回 id。
  if (method === "fork_session") { return rpcForkSession(ctx); }
  if (method === "clone_session") { return rpcCloneSession(ctx); }

  // ── 会话重命名 / 统计 / 导出（TREE-004）──
  //
  // 都是 pi 的 AgentSession 直接能力，此前一个都没接。
  // ── 取消压缩 / 分支摘要（ABORT-COMPACT-001）──
  //
  // 压缩要调用模型生成摘要。provider 挂了或网络卡住时，压缩会长时间挂着，
  // 而此前 Maxma 只有一个「开始压缩」没有「取消」——用户只能干等或杀进程。
  // pi 有 `abortCompaction()` / `abortBranchSummary()`，接上即可。
  if (method === "abort_compaction") { return rpcAbortCompaction(ctx); }

  // ── 思考档位能力（THINKING-CAP-001）──
  //
  // pi 按**当前模型**裁剪可用思考档位（`getAvailableThinkingLevels()`），
  // 不支持的档位会被静默钳到最接近的值。此前 Maxma 的档位选择器无条件列出
  // 全部 7 档——用户选 `max`、实际跑的是 `medium`，界面上没有任何提示。
  if (method === "get_thinking_levels") { return rpcGetThinkingLevels(ctx); }
  if (method === "set_thinking_level") { return rpcSetThinkingLevel(ctx); }
  if (method === "cycle_thinking_level") { return rpcCycleThinkingLevel(ctx); }

  // 自动重试可能卡在退避等待；pi CLI 有 abort_retry，RPC 也要有对应入口。
  if (method === "abort_retry") { return rpcAbortRetry(ctx); }

  // ── 上下文用量（CTX-USAGE-001）──
  //
  // pi 有**权威**的 `getContextUsage()`，返回 `{tokens, contextWindow, percent}`
  // （压缩后到下一次 assistant 响应前 tokens/percent 为 null，这是官方语义）。
  //
  // 此前 Maxma 没用它：后端拿 `get_messages` 自己按"字符数/2"估——
  // 中文场景下这个比例与真实分词差得很远，用户看到的上下文环（与"快满了会压缩"
  // 的提示）其实不是引擎认为的数字。这条 RPC 把权威值透出来，后端优先用它。
  if (method === "get_context_usage") { return rpcGetContextUsage(ctx); }

  // ── 资源热重载（RELOAD-001）──
  //
  // `session.reload()` 重新加载扩展、技能、提示词模板、主题与上下文文件，
  // **不重建会话**（历史与活动分支都保留）。此前 Maxma 只能靠"新建会话"让
  // 新装的技能/模板生效——而新建会话意味着丢上下文。
  //
  // 与既有的 `reload_mcp_for_session` 不是一回事：那条只针对 MCP 且恒 noop
  // （MCP 清单由后端在 create_session 时装配），这条是引擎级的全量资源重载。
  if (method === "reload_session_resources") { return rpcReloadSessionResources(ctx); }

  // ── 上下文编辑（CTX-EDIT-001）──
  //
  // pi 的 `appendContextEdit(targetId, replacement)` 是**只影响未来模型上下文**的
  // 附录式修改：`replacement: null` 让该条 entry 从此不进入模型上下文，
  // 但不删除原始历史、不改界面、不改计费。这是"这条别让模型再看到了"的正确做法，
  // 比真删消息安全得多。
  if (method === "context_edit") { return rpcContextEdit(ctx); }

  if (method === "set_session_name") { return rpcSetSessionName(ctx); }

  // ── Prompt templates（PROMPT-TPL-001）──
  //
  // pi 的 ResourceLoader 本来就会扫 `~/.pi/agent/prompts/*.md` 与 `.pi/prompts/`，
  // `session.promptTemplates` 直接可读。此前 Maxma 既没暴露清单，前端斜杠补全
  // 也只认 10 条硬编码命令——用户放进去的模板等于不存在。
  if (method === "list_prompt_templates") { return rpcListPromptTemplates(ctx); }
  if (method === "get_commands") { return rpcGetCommands(ctx); }

  if (method === "get_session_stats") { return rpcGetSessionStats(ctx); }

  if (method === "export_session_jsonl") { return rpcExportSessionJsonl(ctx); }

  if (method === "export_session_html") { return rpcExportSessionHtml(ctx); }

  if (method === "set_permission_mode") { return rpcSetPermissionMode(ctx); }

  if (method === "clear_messages") { return rpcClearMessages(ctx); }

  if (method === "get_messages") { return rpcGetMessages(ctx); }
  if (method === "get_message_image") { return rpcGetMessageImage(ctx); }
  if (method === "get_last_assistant_text") { return rpcGetLastAssistantText(ctx); }
  if (method === "get_entries") { return rpcGetEntries(ctx); }
  if (method === "import_session") { return rpcImportSession(ctx); }
  if (method === "clear_queue") { return rpcClearQueue(ctx); }

  if (method === "compact") { return rpcCompact(ctx); }

  if (method === "session_recap") { return rpcSessionRecap(ctx); }

  io.sendError(id, `pi engine: method "${method}" not yet migrated (see docs/contracts/agent-rpc.md §8)`);
}
