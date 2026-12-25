/**
 * kernel/bridge/create-session.ts — create_session(engine=pi) 的装配
 *
 * 从 kernel/bridge-pi.ts（902 行）按域搬出（R13 体量棘轮 D3）。逻辑逐字未改，
 * 只把 import 的相对根从 kernel/ 换成 bridge/；对外导出仍由 bridge-pi.ts 门面转出。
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

import { MAXMA_DEFAULT_PI_TOOLS, createMaxmaSession } from "../pi-session";
import { ensureBashOnPath, planFallbackTools } from "../shell-availability";
import { powershellFallbackNote, probeBash, probePowerShell } from "../shell-health";
import { createMaxmaApprovalGate, type MaxmaApprovalGate } from "../approval-gate";
import { createExtensionUiBridge, type ExtensionUiBridge } from "../extension-ui";
import { mapPiAgentEventToMaxma, type PiDoneGuard } from "../events";
import { PathPolicy, nonEmptyStringList } from "../path-policy";
import { createRequestFingerprintEpoch, createRequestFingerprintSecret } from "../request-telemetry";

import { resolvePiModel, registerMaxmaModelCatalog, resolveMaxmaModelScope, type MaxmaModelCatalogEntry } from "../model";
import { DESKTOP_VOICE_SYSTEM_PROMPT, DESKTOP_VOICE_TOOL_NAMES, loadPersonaSystemPrompt } from "../persona-prompt";
import { createTurnMetrics } from "../turn-metrics";
import { buildSessionCustomTools } from "../tools";
import { isToolDisabledByPlugin } from "../../plugins/plugin-registry";
import { createSubagentTool, type SubagentLimits } from "../subagent";
import { normalizeDisabledExtensionIds } from "../extensions";
import { collectSessionDiagnostics } from "../session-diagnostics";
import { createSubmitPlanTool, rejectPendingPiPlansForSession, type PiPendingPlan } from "../plan";
import { rejectPendingAskUser } from "../../tools/ask-user";
import { conversationTimelineFromEntries } from "../../tools/conversation-search";
import { emptyGoalState, restoreGoalState } from "../goal";

/**
 * 再导出：bun-backend 的 server.ts / routes/sessions.ts 需要这个类型来构造
 * hubPlans。此前它们直接 `import { type PiPendingPlan } from ".../bridge-pi"`，
 * 而 bridge-pi 只是**内部 import** 了它 —— 后端 tsc 因此报 TS2459（声明了但未导出）。
 */
export type { PiPendingPlan } from "../plan";
import type { MaxmaPermissionMode, MaxmaSessionOptions } from "../types";
import { MAXMA_PERMISSION_MODES } from "../pi-contract";
import { maxmaProjectRoot } from "../project-paths";
import { findPersistedSession, normalizeSessionId } from "../session-catalog";

// ── 共享类型与常量 ────────────────────────────────────────
// 已抽到 kernel/bridge/shared.ts（体量棘轮）。放在独立文件是为了打断类型环：
// bridge/*.ts 需要 PiSessionRecord，若类型留在这里就会形成
// bridge-pi → bridge/x → bridge-pi。
import { MAX_TOOL_CALLS_PER_TURN } from "./shared";
import type { PiBridgeDeps, PiBridgeIo, PiSessionRecord, RpcContext } from "./shared";
import {
  rpcModelAuthProviders,
  rpcModelAuthStatus,
  rpcModelLogin,
  rpcModelLogout,
} from "./model-auth";
import { subscribePiSession } from "./subscribe";
import { MaxmaRuntimeHost } from "./runtime-host";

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
  const voiceDesktopMode = params?.runtime_mode === 'desktop-voice';
  const systemPrompt: string | undefined = voiceDesktopMode
    ? (typeof params?.system_prompt === 'string' && params.system_prompt.trim() ? params.system_prompt : DESKTOP_VOICE_SYSTEM_PROMPT)
    : params?.system_prompt;
  const appendSystemPrompt: string | undefined = params?.append_system_prompt;
  const tools: string[] | undefined = Array.isArray(params?.tools)
    ? params.tools.filter((name: unknown) => typeof name !== "string" || !isToolDisabledByPlugin(name))
    : undefined;
  const allowedRoots = [...new Set([...nonEmptyStringList(params?.allowed_roots), cwd])];
  const pathAllowlist = nonEmptyStringList(params?.path_allowlist);
  // Cowork 的写根是独立契约：显式 `[]` 表示 fail-closed，没传则沿用 allowedRoots。
  const writeRoots = Array.isArray(params?.write_roots) ? nonEmptyStringList(params?.write_roots) : undefined;
  const writeAllowlist = writeRoots === undefined ? undefined : nonEmptyStringList(params?.write_allowlist);
  const createCanvasPolicy = (targetCwd: string) => new PathPolicy({
    cwd: targetCwd,
    roots: [...new Set([...allowedRoots, targetCwd])],
    allowlist: pathAllowlist,
    ...(writeRoots !== undefined ? { writeRoots } : {}),
    ...(writeAllowlist !== undefined ? { writeAllowlist } : {}),
    readRoots: [
      ...new Set([
        ...allowedRoots,
        targetCwd,
        ...pathAllowlist,
        ...(writeRoots ?? []),
        ...(writeAllowlist ?? []),
      ]),
    ],
  });
  const rawMode = params?.permission_mode as string | undefined;
  const permissionMode: MaxmaPermissionMode =
    MAXMA_PERMISSION_MODES.includes(rawMode as MaxmaPermissionMode)
      ? (rawMode as MaxmaPermissionMode)
      : (voiceDesktopMode ? "auto" : "ask");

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
    ...(params?.runtime_mode === "desktop-voice" ? { runtimeMode: "desktop-voice" } : {}),
    session: undefined as unknown as PiAgentSession,
    unsubscribe: () => {},
    promptQueue: Promise.resolve(),
    promptGeneration: 0,
    currentGuard: null,
    toolCallCount: 0,
    turnMetrics: createTurnMetrics(),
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
    ...buildSessionCustomTools(
      cwd,
      subagentTool,
      { sessionId, cwd, sendEvent: io.sendEvent, pathPolicy: createCanvasPolicy(cwd) },
      params,
      writeRoots,
    )
      .map((tool) => tool.name),
    "submit_plan",
  ];

  // Windows 上 bash 可能因目录/ACL 直接起不来（P2）。探测一次：失败时把官方
  // powershell 工具顶替 bash，并把原因写进系统提示，模型不必撞墙后猜。
  let effectiveTools = tools;
  const fallbackPrompts: string[] = [];
  if (!voiceDesktopMode && process.platform === "win32") {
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
    skillsEnabled: voiceDesktopMode ? false : params?.skills_enabled !== false,
    appendSystemPrompt: voiceDesktopMode ? [] : [
      ...(appendSystemPrompt !== undefined ? [appendSystemPrompt] : []),
      loadPersonaSystemPrompt(),
      ...fallbackPrompts,
    ],
    ...(voiceDesktopMode
      ? { runtimeMode: 'desktop-voice' as const, tools: [...DESKTOP_VOICE_TOOL_NAMES] }
      : tools !== undefined ? { tools: effectiveTools } : {}),
    // Windows 无 bash 时 effectiveTools 是回退后的活动清单（powershell 顶替
    // bash，且含 customTools）。此时不能把它塞进 `tools`——那会把包扩展工具
    // 当 allowlist 外的东西过滤掉；改为只作为活动集，扩展工具仍由 pi 默认
    // 注册，并在 bindExtensions 后并入活动集。
    ...(!voiceDesktopMode && tools === undefined && effectiveTools !== undefined ? { activeTools: effectiveTools } : {}),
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
        { sessionId: target.sessionId, cwd: target.cwd, sendEvent: record.io.sendEvent, pathPolicy: createCanvasPolicy(target.cwd), getPermissionMode: () => record.permissionMode, getSessionMessages: () => record.session.messages, getSessionTimeline: () => { const sm = record.session.sessionManager as unknown as { getBranch?: () => unknown[]; getEntries?: () => unknown[] } | undefined; return conversationTimelineFromEntries(sm?.getBranch?.() ?? sm?.getEntries?.() ?? []); } },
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
    rejectPendingAskUser(currentSessionId, "session replaced");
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
    record.promptGeneration += 1;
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
