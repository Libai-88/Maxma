/**
 * kernel/pi-session.ts — Maxma 会话内核的 pi 实现（阶段一 §6.2 任务 1）。
 *
 * 全部使用 pi 官方 API（0.99.0 类型声明，spike 实测通过，见方案 §6.0）：
 *   - createAgentSession(CreateAgentSessionOptions)          ← core/sdk.ts
 *   - SessionManager.create / inMemory                       ← 官方两种会话承载
 *   - DefaultResourceLoader({ extensionFactories })          ← 官方内联扩展注入点
 *   - createMcpExtension({ loadConfig })                     ← 官方 MCP 扩展 + 配置注入钩子
 *   - systemPrompt / appendSystemPrompt / tools              ← 官方会话选项直映 RPC 参数
 *
 * 会话创建后必须 bindExtensions()（官方文档：MCP 扩展在 session_start 连接服务器，
 * 需 bindExtensions 触发；ExtensionBindings 字段全可选，v1 传 {}）。
 */

import {
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  getAgentDir,
  type AgentSession,
  type InlineExtension,
  type LoadExtensionsResult,
  type McpServerEntry,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";

import { createMaxmaApprovalExtension } from "./extensions/maxma-approval";
import { MAXMA_ENABLED_DEFAULT_TOOLS } from "./pi-contract";
import { createMaxmaBlockerExtension } from "./extensions/maxma-blocker";
import { createMaxmaPathPolicyExtension } from "./extensions/maxma-path-policy";
import { createMaxmaAuditExtension } from "./extensions/maxma-audit";
import { createMaxmaHooksExtension } from "./extensions/maxma-hooks";
import { loadHooksConfig } from "./hooks/config";
import { PathPolicy } from "./path-policy";
import { resolveProjectTrust, type ProjectTrustDecision } from "./project-trust";
import {
  buildExtensionsSnapshot,
  filterDisabledExtensions,
  recordExtensionsSnapshot,
  type ExtensionsSnapshot,
} from "./extensions";
import { bundledSkillsRoot, maxmaSkillPaths } from "./skills";
import { createRequestTelemetryExtension } from "./request-telemetry";
import type { ApprovalGate, MaxmaPermissionMode, MaxmaSessionOptions } from "./types";

export type { MaxmaPermissionMode } from "./types";

/**
 * 默认给会话启用的工具集。清单的**唯一来源是 `pi-contract.ts`**（那里还登记了
 * 引擎实际提供的全部内置工具，含本表未启用的 powershell）——此前两处各写各的，
 * 引擎改工具名时会静默没有工具。
 */
export const MAXMA_DEFAULT_PI_TOOLS = MAXMA_ENABLED_DEFAULT_TOOLS;

/** 判定是否需要装配审批扩展：模式非 auto 且提供了门。 */
export function approvalExtensionFor(
  mode: MaxmaPermissionMode,
  gate?: ApprovalGate,
  sessionId = "unknown",
): InlineExtension | undefined {
  if (!gate || mode === "auto") return undefined;
  return createMaxmaApprovalExtension(gate, sessionId);
}

/**
 * 内联扩展清单（官方 DefaultResourceLoaderOptions.extensionFactories）：
 *   1) MaxmaBlocker 拒止锚（与权限无关，恒装配；官方 tool_call 钩子执行前 block）
 *   2) PathPolicy（工作区根 / allowlist 内的路径 preflight，恒装配）
 *   3) 审批扩展（read_only/ask/operate 三档需要；auto 不装）
 *   4) 审计扩展（tool_execution_start/end 写入 JSONL + 写入前快照，恒装配）
 *   5) 遥测扩展（提供指纹 secret + epoch + 回调时）
 *   6) MCP 扩展（官方 createMcpExtension，loadConfig 注入 Maxma 的 mcp_servers.yaml
 *      清单；未提供清单时不装配——SDK 会话默认不加载任何内置扩展，官方文档明示）
 *
 * 这几项**不接受禁用**：路径/审批/拒止是安全机制，关掉等于静默降级；遥测只在显式
 * 配置指纹时装配。禁用接口在 `kernel/extensions.ts` 里按 scope 硬拒。
 */
export function buildExtensionFactories(opts: MaxmaSessionOptions): InlineExtension[] {
  const extensionFactories: InlineExtension[] = [];
  const cwd = opts.cwd ?? process.cwd();
  // A4：用户钩子最先跑（可改写工具入参），之后 blocker/path-policy 再校验一次。
  // 未签名/签名不匹配的配置整份不加载；没有配置时不装扩展，零开销。
  const hooksConfig = loadHooksConfig();
  if (hooksConfig.status === "invalid") {
    console.warn("[hooks] 配置未加载:", hooksConfig.errors.join("；"));
  }
  if (hooksConfig.hooks.length > 0) {
    extensionFactories.push(createMaxmaHooksExtension({
      sessionId: opts.sessionId ?? "unknown",
      cwd,
      hooks: hooksConfig.hooks,
    }));
  }
  extensionFactories.push(createMaxmaBlockerExtension());
  const rootPaths = opts.allowedRoots && opts.allowedRoots.length > 0 ? opts.allowedRoots : [cwd];
  const pathPolicy = new PathPolicy({
    cwd,
    roots: rootPaths,
    allowlist: opts.pathAllowlist,
    ...(opts.writeRoots !== undefined ? { writeRoots: opts.writeRoots } : {}),
    // Bundled skills are read-only: read access is required or the model sees a
    // skill name in the prompt but gets PATH_OUTSIDE_ROOT when reading SKILL.md.
    readRoots: [...rootPaths, ...(opts.writeRoots ?? []), bundledSkillsRoot()],
    ...(opts.writeAllowlist !== undefined ? { writeAllowlist: opts.writeAllowlist } : {}),
  });
  extensionFactories.push(createMaxmaPathPolicyExtension(pathPolicy, cwd, opts.sessionId));
  if (opts.requestFingerprintSecret && opts.requestFingerprintEpoch && opts.onRequestTelemetry) {
    extensionFactories.push(createRequestTelemetryExtension(
      opts.requestFingerprintSecret,
      opts.requestFingerprintEpoch,
      opts.onRequestTelemetry,
    ));
  }
  const approval = approvalExtensionFor(opts.permissionMode ?? "ask", opts.approvalGate, opts.sessionId);
  if (approval) extensionFactories.push(approval);
  // 审计在审批之后：只有获准执行的调用才进入 tool_execution_start；拒绝由
  // path/approval 扩展直接记 denied。auto 模式没有审批门，审计仍恒装配。
  extensionFactories.push(createMaxmaAuditExtension({ sessionId: opts.sessionId ?? "unknown", cwd }));
  if (opts.mcpServers && opts.mcpServers.length > 0) {
    const servers: McpServerEntry[] = opts.mcpServers.map((s) => ({
      name: s.name,
      config: s.config,
      source: s.source,
      scope: "extension" as const,
    }));
    extensionFactories.push(createCodemodeExtension());
    extensionFactories.push(
      createMcpExtension({
        // 官方 McpExtensionOptions.loadConfig：覆盖默认 mcp.json 发现，
        // 返回官方 LoadedMcpConfig 形状（servers/errors 必填）。
        loadConfig: () => ({ servers, errors: [] }),
      }),
    );
  }
  return extensionFactories;
}

/** 归一禁用列表：只认非空字符串，去重（后端已做过白名单校验，这里不做二次裁决）。 */
function normalizeDisabledIds(ids: string[] | undefined): string[] {
  return [...new Set((ids ?? []).filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/**
 * 构建资源加载器。`onDiscovered` 拿到过滤前的官方结果——那是"用户装了但被禁用"
 * 的唯一证据（`extensionsOverride` 之后再无痕迹）。
 */
function buildResourceLoader(
  opts: MaxmaSessionOptions,
  agentDir: string,
  onDiscovered: (base: LoadExtensionsResult) => void,
  settingsManager: SettingsManager,
  projectTrusted: boolean,
): DefaultResourceLoader {
  const cwd = opts.cwd ?? process.cwd();
  const disabledIds = normalizeDisabledIds(opts.disabledExtensions);
  const loaderOptions: ConstructorParameters<typeof DefaultResourceLoader>[0] = {
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: buildExtensionFactories(opts),
    // 项目 `.agents/skills` 是项目资源：只有信任后才交给 pi。用户级技能与
    // 随包技能不受影响；这里必须和上面的 resolveProjectTrust 使用同一个结果。
    additionalSkillPaths: maxmaSkillPaths(cwd, opts.skillsEnabled !== false, projectTrusted),
    ...(opts.skillsEnabled === false ? { noSkills: true } : {}),
    // 官方选项：整体替换 / 追加系统提示词（直映 create_session RPC 的
    // system_prompt / append_system_prompt 参数）。
    ...(opts.systemPrompt !== undefined ? { systemPrompt: opts.systemPrompt } : {}),
    ...(opts.appendSystemPrompt !== undefined && opts.appendSystemPrompt.length > 0
      ? { appendSystemPromptOverride: (base: string[]) => [...base, ...opts.appendSystemPrompt!] }
      : {}),
  };
  if (disabledIds.length > 0) {
    // EXT-TOGGLE-001：唯一的禁用挂点。官方在 load 完成后调用它，
    // 被过滤掉的扩展不进入 bindExtensions，handler/tool 一律不注册。
    loaderOptions.extensionsOverride = (base) => {
      onDiscovered(base);
      return filterDisabledExtensions(base, disabledIds, agentDir);
    };
  }
  return new DefaultResourceLoader(loaderOptions);
}

export interface MaxmaSessionResult {
  session: AgentSession;
  /** 本次加载的扩展快照（清单 + 错误 + 警告），同时写入进程内缓存。 */
  extensions: ExtensionsSnapshot;
  /** 本次项目信任判定；能力页/日志用它解释为什么项目资源没加载。 */
  projectTrust: ProjectTrustDecision;
}

/**
 * 创建 Maxma 会话（pi 承载），并同时返回扩展加载结果。
 * `createMaxmaSession` 是它的窄化包装（老调用方只要 session）。
 */
export async function createMaxmaSessionWithExtensions(
  opts: MaxmaSessionOptions,
): Promise<MaxmaSessionResult> {
  const cwd = opts.cwd ?? process.cwd();
  const agentDir = opts.agentDir ?? getAgentDir();
  const disabledIds = normalizeDisabledIds(opts.disabledExtensions);

  // 信任必须在 loader 构造前解析：`additionalSkillPaths` 是宿主显式路径，
  // pi 不会对它们再做项目信任判断。若先构造 loader 再 reload，项目
  // `.agents/skills` 已经先注入了（审计里的 trust-probe 就是这么漏的）。
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const projectTrust = await resolveProjectTrust(cwd, agentDir, settingsManager);
  settingsManager.setProjectTrusted(projectTrust.trusted);
  await settingsManager.reload();

  // 会话承载：官方三态——内存（inMemory）/ 从磁盘恢复（sessionFile）/ 新建持久化。
  // 恢复时传 cwd 覆盖：便携包可能被整体搬目录，跟着旧 header 的绝对路径会指向
  // 不存在的位置；以当前 cwd 为准，历史消息本身不受影响。
  const sessionManager = opts.inMemory
    ? SessionManager.inMemory()
    : opts.sessionFile
      ? SessionManager.open(opts.sessionFile, undefined, cwd)
      : SessionManager.create(cwd, undefined, opts.sessionId ? { id: opts.sessionId } : undefined);

  let discovered: LoadExtensionsResult | undefined;
  const resourceLoader = buildResourceLoader(opts, agentDir, (base) => {
    discovered = base;
  }, settingsManager, projectTrust.trusted);
  // 回调是 pi 的正式信任入口：reload 会先跑一遍“强制不信任”的 bootstrap，
  // 再按这里的返回值加载项目扩展/settings。返回预先解析的结果，避免第二次
  // 读文件时和 loadProjectTrustExtensions 的临时 false 状态打架。
  await resourceLoader.reload({ resolveProjectTrust: async () => projectTrust.trusted });

  const defaultTools = [
    ...MAXMA_DEFAULT_PI_TOOLS,
    ...(opts.customTools ?? []).map((tool) => tool.name),
  ];

  const { session, extensionsResult } = await createAgentSession({
    cwd,
    agentDir,
    settingsManager,
    sessionManager,
    resourceLoader,
    // 官方选项：auth/model 运行时（kernel/model.ts resolvePiModel 产物——
    // 含 setRuntimeApiKey / registerProvider 注册的自定义 provider）
    ...(opts.modelRuntime !== undefined ? { modelRuntime: opts.modelRuntime } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.thinkingLevel !== undefined ? { thinkingLevel: opts.thinkingLevel } : {}),
    // 官方选项：工具白名单（未提供时启用 Maxma 的默认文件与代码工具集）
    tools: opts.tools ?? defaultTools,
    ...(opts.customTools !== undefined && opts.customTools.length > 0
      ? { customTools: opts.customTools }
      : {}),
  });

  // 官方文档要求：MCP 扩展在 session_start 时连接服务器，需 bindExtensions 触发。
  //
  // EXT-UI-001：**必须传 uiContext**。此前传的是空对象，ExtensionRunner 于是回落到
  // `noOpUIContext`——它的 `confirm` 恒返回 false（dist/core/extensions/runner.js），
  // 任何用 ctx.ui 的扩展都会静默失效：pi 官方示例 confirm-destructive（删除前确认）
  // 在 Maxma 里会静默拒绝一切操作，不报错也不留痕。
  // mode 用 "rpc"：官方文档说该模式下 hasUI=true、对话框可用，TUI 专属方法降级为 no-op。
  await session.bindExtensions({
    ...(opts.uiContext ? { uiContext: opts.uiContext, mode: "rpc" as const } : {}),
  });
  if (opts.tools === undefined) {
    session.setActiveToolsByName(session.getAllTools().map((tool) => tool.name));
  }

  // EXT-VISIBLE-001：官方返回的 extensionsResult 此前被整个丢掉——用户扩展
  // "在跑但看不见"、加载失败"零提示"。现在归一成快照写入进程内缓存，
  // 由 GET /api/extensions 暴露给界面。
  const loaded = extensionsResult ?? resourceLoader.getExtensions();
  const snapshot = buildExtensionsSnapshot({
    loaded,
    ...(discovered !== undefined ? { discovered } : {}),
    agentDir,
    disabledIds,
  });
  recordExtensionsSnapshot(snapshot);

  return { session, extensions: snapshot, projectTrust };
}

/**
 * 创建 Maxma 会话（pi 承载）。
 * 返回原始 AgentSession——迁移期内 bridge 仍需会话细节（messages/undo 等），
 * 逐 handler 迁移完成后收敛为更窄的 MaxmaSession 门面。
 */
export async function createMaxmaSession(opts: MaxmaSessionOptions): Promise<AgentSession> {
  const { session } = await createMaxmaSessionWithExtensions(opts);
  return session;
}

/**
 * 只加载扩展、不建会话：供 `POST /api/extensions/refresh` 显式探测用。
 * 装配面刻意收窄（只有拒止锚 + 用户扩展，不含审批/遥测/MCP），
 * 结果会标记为 probe，避免界面把"探测清单"误当成某个活会话的状态。
 */
export async function probeExtensionsSnapshot(opts: MaxmaSessionOptions = {}): Promise<ExtensionsSnapshot> {
  const cwd = opts.cwd ?? process.cwd();
  const agentDir = opts.agentDir ?? getAgentDir();
  const disabledIds = normalizeDisabledIds(opts.disabledExtensions);
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const projectTrust = await resolveProjectTrust(cwd, agentDir, settingsManager);
  settingsManager.setProjectTrusted(projectTrust.trusted);
  await settingsManager.reload();
  let discovered: LoadExtensionsResult | undefined;
  const resourceLoader = buildResourceLoader(
    { ...opts, mcpServers: undefined, permissionMode: "auto", requestFingerprintSecret: undefined },
    agentDir,
    (base) => {
      discovered = base;
    },
    settingsManager,
    projectTrust.trusted,
  );
  await resourceLoader.reload({ resolveProjectTrust: async () => projectTrust.trusted });
  const loaded = resourceLoader.getExtensions();
  const snapshot = buildExtensionsSnapshot({
    loaded,
    ...(discovered !== undefined ? { discovered } : {}),
    agentDir,
    disabledIds,
  });
  recordExtensionsSnapshot(snapshot);
  return snapshot;
}
