/**
 * kernel/bridge-pi.ts — pi 引擎会话的 RPC 桥门面（阶段一 §6.2 任务 4）。
 *
 * 职责：create_session(engine="pi") 建会话并装配订阅/审批门；为核心 RPC 子集
 * 提供 pi 实现（prompt/cancel/destroy/get_health/user_response）；其余 RPC
 * 显式 unsupported（逐个迁移中，见 docs/contracts/agent-rpc.md §9）。
 *
 * 与 OMP 路径的关系：两引擎并存于 bridgeState（sessions / piSessions 两个 map），
 * dispatcher 按 session_id 命中分流；OMP 路径零改动。
 *
 * R13 D3：实现已按域搬进 kernel/bridge/（subscribe / runtime-host /
 * create-session / session-rpc），本文件只留导出面——18 个 import 点的路径不变。
 */

export {
  MAX_TOOL_CALLS_PER_TURN,
  MAX_TOOL_CALLS_PER_TURN_CREATION,
  isCreationToolName,
  turnToolBudget,
} from "./bridge/shared";
export type { PiBridgeDeps, PiBridgeIo, PiSessionRecord, RpcContext } from "./bridge/shared";
/**
 * 再导出：bun-backend 的 server.ts / routes/sessions.ts 需要这个类型来构造
 * hubPlans。此前它们直接 `import { type PiPendingPlan } from ".../bridge-pi"`，
 * 而 bridge-pi 只是**内部 import** 了它 —— 后端 tsc 因此报 TS2459（声明了但未导出）。
 */
export type { PiPendingPlan } from "./plan";
export { handlePiPackagesRpc } from "./bridge/packages";

export { subscribePiSession } from "./bridge/subscribe";
export { MaxmaRuntimeHost } from "./bridge/runtime-host";
export { handlePiCreateSession } from "./bridge/create-session";
export { handlePiSessionRpc } from "./bridge/session-rpc";
