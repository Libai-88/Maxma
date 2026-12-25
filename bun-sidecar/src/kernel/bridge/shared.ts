/**
 * kernel/bridge/shared.ts — pi 引擎桥的共享类型与常量。
 *
 * 从 `kernel/bridge-pi.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 单独成文件是为了打断类型环：`bridge/*.ts` 的每个方法都需要 `PiSessionRecord`
 * 与 `PiBridgeDeps`，若这些类型留在 `bridge-pi.ts`，则 `bridge-pi` → `bridge/x`
 * → `bridge-pi` 形成环。放在这里后依赖方向是单向的：
 *
 * ```text
 * types.ts ← bridge/*.ts ← bridge-pi.ts
 * ```
 */

import type { AgentSession as PiAgentSession } from "@earendil-works/pi-coding-agent";

import type { MaxmaApprovalGate } from "../approval-gate";
import type { ExtensionUiBridge } from "../extension-ui";
import type { PiDoneGuard } from "../events";
import type { TurnMetricsCursor } from "../turn-metrics";
import type { RequestTelemetry } from "../request-telemetry";
import type { PiPendingPlan } from "../plan";
import type { PiGoalState } from "../goal";
import type { MaxmaPermissionMode } from "../types";

/** 单回合工具调用上限（引擎隔离各自持镜像）。 */
export const MAX_TOOL_CALLS_PER_TURN = 80;

/**
 * 创作类回合（演示 / 画布）的上限。
 *
 * 一份 10 页演示按引导流程走完（对齐 → 研究 → 大纲 → 逐页制作 → 视觉审阅 → 导出）
 * 轻松超过普通回合的量级；上限按同一口径把人掐在半路，等于白做。
 */
export const MAX_TOOL_CALLS_PER_TURN_CREATION = 160;

/** 这些工具一旦在本回合出现过，就按创作回合的额度算。 */
const CREATION_TOOL_PREFIXES = ["deck_", "canvas_"] as const;

export function isCreationToolName(name: string): boolean {
  return CREATION_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** 本回合的额度：开始时按普通回合，出现创作工具后自动抬到创作额度。 */
export function turnToolBudget(toolNames: Record<string, number>): number {
  return Object.keys(toolNames).some(isCreationToolName)
    ? MAX_TOOL_CALLS_PER_TURN_CREATION
    : MAX_TOOL_CALLS_PER_TURN;
}

/** pi 引擎会话记录（与 OMP SessionRecord 平行，不混用）。 */
export interface PiSessionRecord {
  /** 事件出口：每次 RPC 换绑到当前通道；重连/复活后旧 io 不再收事件。 */
  io: PiBridgeIo;
  engine: "pi";
  session: PiAgentSession;
  /** 会话工作目录与 pi agent 目录：项目信任重载（W0b）需要按同一 realpath 重新判定。 */
  cwd?: string;
  agentDir?: string;
  /** create_session 的 skills_enabled；M4 信任后热追加项目技能时据此跳过禁用会话。 */
  skillsEnabled?: boolean;
  /** 会话运行模式（如 'desktop-voice' 语音专用内部会话：不展示在普通会话列表、不落盘）。 */
  runtimeMode?: string;
  unsubscribe: () => void;
  promptQueue: Promise<void>;
  /** 取消/会话替换时递增，用于跳过尚未开始的排队 prompt。 */
  promptGeneration: number;
  currentGuard: PiDoneGuard | null;
  toolCallCount: number;
  /** 本回合度量（往返数、工具结果字符数…）；每次开轮重置。 */
  turnMetrics: TurnMetricsCursor;
  permissionMode: MaxmaPermissionMode;
  approvalGate: MaxmaApprovalGate;
  /** 计划模式（§6.2 任务 4 自建：submit_plan 工具 + followUp 指令） */
  planMode: boolean;
  /** 目标模式状态（§6.2 任务 4 自建：官方 custom entry 持久化） */
  goalState: PiGoalState;
  /** 闲置回顾等旁路 prompt 进行中：订阅层丢弃事件（RECAP-SILENT-001） */
  suppressEvents: boolean;
  modelRequestStartedAt: number | null;
  modelPriceStatus: "catalog_estimate" | "unknown";
  modelCacheStatus: "catalog" | "unknown";
  latestRequestTelemetry: RequestTelemetry | null;
  requestFingerprintSecret: Uint8Array;
  requestFingerprintEpoch: string;
  /** 扩展 UI 桥（EXT-UI-001）：扩展的 select/confirm/input 经它转成前端对话框。 */
  extensionUi: ExtensionUiBridge;
}

export interface PiBridgeIo {
  send: (id: number | null, result: unknown) => void;
  sendError: (id: number | null, message: string) => void;
  sendEvent: (sessionId: string, event: { type: string; payload: Record<string, unknown> }) => void;
}

export interface PiBridgeDeps {
  io: PiBridgeIo;
  sessions: Map<string, PiSessionRecord>;
  /** 在途计划审批（与 OMP 路径共用 bridgeState.pendingPlans；形状结构等价）。 */
  pendingPlans: Map<string, PiPendingPlan>;
}

/**
 * 单个 RPC 方法的执行上下文。
 *
 * 36 个方法共享「取 record → 操作 session → io.send」这套前置，所以把它们
 * 需要的一切打包成一个对象传下去，方法体本身可以原样复制。
 */
export interface RpcContext {
  deps: PiBridgeDeps;
  io: PiBridgeIo;
  record: PiSessionRecord;
  /** 原始 RPC 方法名（steer / follow_up 共用 rpcSteer，靠它区分）。 */
  method: string;
  sessionId: string;
  params: Record<string, any>;
  id: number | null;
}

/** 从官方 Settings 对象解析点路径（如 "compaction.thresholdPercent"）。 */
export function readDottedPath(root: unknown, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((acc, key) => {
    if (acc === null || acc === undefined || typeof acc !== "object") return undefined;
    return (acc as Record<string, unknown>)[key];
  }, root);
}

/** 点路径 → 嵌套覆盖对象（官方 applyOverrides 需要 Partial<Settings> 形状）。 */
export function buildNestedOverride(dotted: string, value: unknown): Record<string, unknown> {
  const keys = dotted.split(".").filter((k) => k.length > 0);
  let node: Record<string, unknown> = { [keys[keys.length - 1]!]: value };
  for (let i = keys.length - 2; i >= 0; i--) {
    node = { [keys[i]!]: node };
  }
  return node;
}
