/**
 * kernel/types.ts — Maxma Agent 内核接口。
 *
 * 设计纪律：
 *   - 本目录是唯一允许 import `@earendil-works/*` 的地方，
 *     越界 import 必须在 engine-boundary.test.ts 登记理由。
 *   - 全部能力只用 pi 官方 API（官方 SDK 文档 + 已安装版本的类型声明），不自创机制。
 */

/**
 * `Model` 属 **pi-ai**，不由 pi-coding-agent 根面再导出——此前从后者 import 它，
 * 因为它是纯类型（编译期被擦除）所以运行时不报错，`tsc` 却一直红着（TS2305）。
 * 引擎侧"从哪个包拿哪个类型"由 pi-contract.ts 登记，tests/pi-contract.test.ts 对账。
 */
import type { McpServerEntry, ToolDefinition, ModelRuntime, SessionManager, ExtensionCommandContextActions, SessionStartEvent, ScopedModel } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { RequestTelemetry } from "./request-telemetry";
import type { PermissionDecision } from "./permission-decision";

/**
 * Maxma 权限模式 4 档：档位清单与类型都单源在 `pi-contract.ts`
 * （`MAXMA_PERMISSION_MODES`，类型由它派生），这里只做 kernel 面的再导出——
 * 全仓的 `MaxmaPermissionMode` 都指向那一份，改名不可能两处各漂各的。
 * 语义（哪一档审批什么工具）见 `approval-gate.ts` 的 `needsApprovalForMode`
 * 与 dev_docs/permission-modes.md。
 */
import type { MaxmaPermissionMode } from "./pi-contract";

export type { MaxmaPermissionMode };

/** 工具注解（官方 Tool.annotations：readOnlyHint/destructiveHint/openWorldHint）。 */
export type ToolAnnotations = {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
} & Record<string, unknown>;

/**
 * 权限矩阵的三值结果。
 *
 * - allow：直接执行；
 * - ask：进入审批门，等待用户答复（超时拒绝）；
 * - deny：在执行前硬拒绝，不产生审批卡，也不产生任何工具副作用。
 *
 * `read_only` 的写入/执行必须落在 deny，而不是 ask——否则用户仍可逐次
 * 批准，档位承诺的“只读”就不成立。
 */
export type { PermissionDecision } from "./permission-decision";

/** 一次待审批的工具调用（官方 ToolCallEvent 的 Maxma 侧投影）。 */
export interface ApprovalRequest {
  toolName: string;
  toolCallId: string;
  input: Record<string, unknown>;
  annotations?: ToolAnnotations;
}

/** 审批决定。approved=false 时以 block: true + reason 拒绝（官方 ToolCallEventResult）。 */
export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
}

/**
 * 审批门 —— 由 bridge 层实现（对接 ask_user WS 事件 + user_response RPC）。
 * 拆成两个方法：needsApproval 按权限模式与注解判定（同步、无 IO），
 * decide 等待用户应答（异步、可超时，超时默认拒绝——沿用现有 APPROVAL_TIMEOUT_MS 语义）。
 */
export interface ApprovalGate {
  /**
   * 三值权限判定。实现可省略（旧门只提供 needsApproval 时，扩展会回落为
   * ask/allow 两态）；新的 Maxma 门必须提供，才能让 read_only 硬拒绝写入。
   */
  decision?(req: Pick<ApprovalRequest, "toolName" | "annotations" | "input">): PermissionDecision;
  needsApproval(req: Pick<ApprovalRequest, "toolName" | "annotations">): boolean;
  decide(req: ApprovalRequest): Promise<ApprovalDecision>;
}

export interface MaxmaSessionOptions {
  /** 工作目录（官方 CreateAgentSessionOptions.cwd）。 */
  cwd?: string;
  /** 整体替换系统提示词（官方 DefaultResourceLoader.systemPrompt）。 */
  systemPrompt?: string;
  /** 追加系统提示词（官方 DefaultResourceLoader.appendSystemPrompt）。 */
  appendSystemPrompt?: string[];
  /** 是否加载 Agent Skills；默认启用。 */
  skillsEnabled?: boolean;
  /** 工具白名单（官方 CreateAgentSessionOptions.tools）。 */
  tools?: string[];
  /**
   * `tools` 未提供时，本会话要激活的直接工具名；不传则用 Maxma 默认集。
   * 用于 Windows 无 bash 的 powershell 回退：既不把 `tools` 当 allowlist
   * 掐掉包扩展工具，又能按回退清单收窄活动集。
   */
  activeTools?: string[];
  /** 会话运行模式：'desktop-voice' 时固定挂载桌面双工具并裁剪系统提示词，缺省保持原行为。 */
  runtimeMode?: 'desktop-voice';
  /** 权限模式，默认 "ask"。 */
  permissionMode?: MaxmaPermissionMode;
  /**
   * 本次会话允许 Agent 访问的工作区根（绝对路径、已由用户显式授权）。
   * 缺省时至少使用 cwd；PathPolicy 对所有文件类工具调用做 preflight。
   */
  allowedRoots?: string[];
  /** 用户显式追加的 allowlist 根（与工作区根同一信任级）。 */
  pathAllowlist?: string[];
  /**
   * 独立写入根（Cowork 用）：有值时写类工具只能落在这些根内，
   * 不传时沿用 allowedRoots（保持旧会话读写同根的语义）。
   */
  writeRoots?: string[];
  /** 写根 allowlist；仅在 writeRoots 存在时生效。 */
  writeAllowlist?: string[];
  /** 审批门；不提供时视为全部自动批准（等效 auto）。 */
  approvalGate?: ApprovalGate;
  /** 自定义工具（官方 CreateAgentSessionOptions.customTools，ToolDefinition）。 */
  customTools?: ToolDefinition[];
  /**
   * MCP 服务器清单：直接用官方 `McpServerEntry`，不在我方再造一个
   * `{ config: Record<string, unknown> }` 的松散镜像——官方 config 是**可判别联合**
   * （stdio 必须有 command、http 必须有 url），压成 Record 会丢掉这层约束，
   * 也让 `createMcpExtension({ loadConfig })` 的返回类型对不上（实测 tsc 红）。
   * 由 bridge 从 api/data/mcp_servers.yaml 转换；缺省时不装配 MCP 扩展。
   */
  mcpServers?: McpServerEntry[];
  /** 不落盘会话（官方 SessionManager.inMemory()），测试与临时会话用。 */
  inMemory?: boolean;
  /**
   * 从磁盘恢复会话（官方 `SessionManager.open(file)`）：进程重启后历史会话
   * 仍可续聊。与 `inMemory` 互斥——`inMemory` 优先。缺省等价新建。
   */
  sessionFile?: string;
  /**
   * 直接指定已构造的 SessionManager（运行时替换用）。优先于 `inMemory` /
   * `sessionFile` / `sessionId`：newSession / fork / switchSession 已经选好了
   * 目标会话文件，不能再让 createMaxmaSession 自己建一个。
   */
  sessionManager?: SessionManager;
  /**
   * 官方 session_start 事件（reason: startup/new/resume/fork）。运行时替换时由
   * AgentSessionRuntime 传入；MCP/扩展据此重新连接或刷新上下文。
   */
  sessionStartEvent?: SessionStartEvent;
  /**
   * 新建会话时写入 pi 会话 header 的 id（`NewSessionOptions.id`）。
   * Maxma 的 hub id 与 pi 文件 id 必须是同一个：否则重启后按 id
   * 恢复会对不上（历史文件里的 id 是 pi 自己生成的）。
   */
  sessionId?: string;
  /** 官方 auth/model 运行时（kernel/model.ts resolvePiModel 产物）。 */
  modelRuntime?: ModelRuntime;
  /** 官方 Model 对象（registry 查找或自定义 provider 注册结果）。 */
  model?: Model<Api>;
  /**
   * R5：pi 官方的 scoped models（`--models` / `enabledModels`）。
   * 有值时 `cycleModel()` 只在这组模型里轮换；空数组表示不限制。
   */
  scopedModels?: ScopedModel[];
  /** 思考级别（官方 ThinkingLevel，pi-ai types）。 */
  thinkingLevel?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  /** Provider 请求前的无正文结构摘要与短期前缀指纹。 */
  requestFingerprintSecret?: Uint8Array;
  requestFingerprintEpoch?: string;
  onRequestTelemetry?: (telemetry: RequestTelemetry) => void;
  /**
   * 扩展 UI 上下文（EXT-UI-001）。不提供时 pi 会回落到 `noOpUIContext`，
   * 而它的 `confirm` 恒返回 false——扩展的安全确认会静默拒绝一切操作。
   * 由 bridge 用 `createExtensionUiBridge({ emit })` 构造后传入。
   */
  uiContext?: import("./extension-ui").ExtensionUiBridge["uiContext"];
  /**
   * 扩展命令的 ctx.* 动作（官方 ExtensionCommandContextActions）。缺省时
   * pi-session 会装一组保守动作：会话替换显式报错，waitForIdle/navigateTree/
   * reload 直接落到当前会话。bridge 的 runtime host 会覆盖它，让扩展命令能
   * 真正 newSession / fork / switchSession。
   */
  commandContextActions?: ExtensionCommandContextActions;
  /**
   * 被禁用的用户扩展 id 列表（相对 `<agentDir>/extensions` 的 posix 路径）。
   * 由后端从 `api/data/disabled_extensions.json` 读出后随 create_session 下发。
   * 只对 `sourceInfo.scope === "user"` 的扩展生效；Maxma 内联安全扩展不受影响。
   */
  disabledExtensions?: string[];
  /**
   * 覆盖 pi 的 agent 目录（`getAgentDir()` 产物）。仅测试与多实例隔离使用：
   * 用户扩展发现、设置读取都基于这个目录。
   */
  agentDir?: string;
}
