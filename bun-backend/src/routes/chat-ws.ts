/**
 * routes/chat-ws.ts — 对话 WebSocket 层（api/routes/chat.py websocket_chat +
 * _stream_turn_sidecar + _handle_turn_result 的 Bun 直译，阶段二 2.3a/2.3b）。
 *
 * 架构：Bun.serve websocket handler（upgrade 鉴权在 server.ts，X-Maxma-Token
 * 或 WS subprotocol）+ kernel in-process 直调。事件流：kernel io.sendEvent →
 * onKernelEvent（回合富化）→ wsRegistry 广播（session → Set<ServerWebSocket>，
 * MULTI-WS-001 多窗口同播）。
 *
 * ## 本文件是门面
 *
 * 原先 1431 行的实现已按职责拆到 `routes/chat/`，这里只保留**对外契约**
 * （`ChatWsHub` / `WsData` / `KernelRpcResult`）与 re-export，让 `server.ts`
 * 与 4 个测试文件的 import 路径保持不变。
 *
 * | 模块 | 职责 |
 * | --- | --- |
 * | `chat/turn-state.ts` | 回合/简报/复核状态 + 事件串行链 |
 * | `chat/kernel-events.ts` | kernel 事件富化（onKernelEvent → processKernelEvent → finishTurn） |
 * | `chat/ws-registry.ts` | 连接注册表 + 每会话限流 |
 * | `chat/turn-watchdog.ts` | 30 分钟硬超时看门狗 |
 * | `chat/client-messages.ts` | 客户端消息分发（白名单 + 16 个分支 + chat 起轮） |
 *
 * ## 契约（api/ws_protocol.py + docs/contracts/ws-events.md）
 *
 *   - server 首帧 hello {protocol_version:1}
 *   - client 消息白名单（ping/chat/cancel/user_response/plan_response/
 *     update_auto_approve/set_plan_mode/checkpoint_action/goal_action/
 *     artifact_action），未知类型静默丢弃
 *   - IDEMPOTENCY-001 client_msg_id 幂等去重（turn 成功后登记）
 *   - CONN-MUTEX-001 同会话单连接持有 turn（其他连接发 chat → BUSY error）
 *   - AG-CONTEXT-001 断开不销毁会话（重连复用）
 *   - role/事件形状逐字段对齐（kernel mapPiAgentEventToMaxma 已产出 Maxma 事件）
 *
 * ## 2.3b 回合富化层
 *
 *   - TURN-OWNERSHIP-001：token / tool 系列 / error / answer / done 携带本轮
 *     turn_id（每轮生成一次；前端据此丢弃已终结轮次的迟到事件）
 *   - answer/done 由 kernel 吞流、done 到达时重合成（done 附 context_usage+empty）
 *   - PERF-TOOL-OUTPUT-001：tool_end 输出 >100KB / tool_error >20KB 截断
 *   - Phase 2.2 artifact 合成（写类工具输出 → InteractiveArtifact 事件）
 *   - MEMORY-EVENTS-001：remember_memory 工具活动收集，done 后合成 memory_* 事件流
 *   - METRICS-WIRE-001：工具/LLM 调用指标接线
 *   - 活动埋点（turn_start / turn_end / turn_cancelled / turn_error / tool 事件）
 *   - WS per-session 限流（capacity 60/60s，错误形状对齐 make_error RATE_LIMITED）
 *   - AG-IDEMPOTENCY-001：cancel 后已产出回复补发 answer(partial)+登记幂等 id
 */

import type { ServerWebSocket } from "bun";

import type { PiPendingPlan, PiSessionRecord } from "../../../bun-sidecar/src/kernel/bridge-pi";
import { CLIENT_MESSAGE_TYPES } from "./client-message-types";

export { CLIENT_MESSAGE_TYPES };

/**
 * Kernel RPC 的统一结果形态：**永不 reject**——失败解析为 `{ ok: false, error }`
 * （见 server.ts 的 callKernelRpc）。消费方必须显式处理 `ok:false` 分支，
 * 不许用 `.catch()` 兜底冒充错误处理（ACTION-FAIL-001）。
 */
export type KernelRpcResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string };

export interface ChatWsHub {
  sessions: Map<string, PiSessionRecord>;
  pendingPlans: Map<string, PiPendingPlan>;
  /** sessionId → 活跃连接集合（MULTI-WS-001）。 */
  connections: Map<string, Set<ServerWebSocket<WsData>>>;
  /** sessionId → 已成功执行的 client_msg_id（IDEMPOTENCY-001，内存级）。 */
  seenClientMsgIds: Map<string, string[]>;
  /** RPC 调用（kernel in-process，server.ts 注入——与 sessions.ts 的 callRpc 同实现）。 */
  callRpc: (
    method: string,
    params: Record<string, unknown>,
  ) => Promise<KernelRpcResult>;
  /** 向指定会话广播事件（原始出口，不经富化）。 */
  broadcast: (sessionId: string, event: { type: string; payload?: unknown }) => void;
  /** R11 Runtime 事件注册表（可选，供统一运行时入口记录命令回执与读取快照）。 */
  runtimeRegistry?: import("../services/session-runtime").SessionRuntimeRegistry;
}

export interface WsData {
  sessionId: string;
  principal?: import("../middleware/auth-principal").Principal;
}

// ── 实现分片（re-export 保持外部 import 路径不变）────────────

export {
  deleteEventChain,
  deleteTaskBriefState,
  deleteTaskReviewState,
  deleteTurnState,
  forEachTurnState,
  getEventChain,
  getTaskBriefState,
  getTaskReviewState,
  getTurnState,
  hasTurnState,
  setEventChain,
  setTaskBriefState,
  setTaskReviewState,
  setTurnState,
  updateTaskBrief,
  type PendingTaskBrief,
  type PendingTaskReview,
  type TurnState,
} from "./chat/turn-state";

export { onKernelEvent } from "./chat/kernel-events";

export {
  notifySessionDeleted,
  registerChatConnection,
  unregisterChatConnection,
  wsTryConsume,
} from "./chat/ws-registry";

export {
  startTurnWatchdog,
  stopTurnWatchdog,
  sweepStaleTurns,
  TURN_WATCHDOG_INTERVAL_MS,
} from "./chat/turn-watchdog";

export { handleChatMessage } from "./chat/client-messages";
