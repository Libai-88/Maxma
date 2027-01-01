/**
 * session-bridge.ts — Maxma sidecar 进程入口（pi 内核，引擎迁移完成态）。
 *
 * stdin 逐行收 JSON-RPC 请求，分发到 kernel（@earendil-works/pi-coding-agent
 * 官方 API）；事件以 JSON-RPC notifications（method: "event"）推送 stdout。
 *
 * 旧内核（OMP 系列包）依赖已完全移除（§6.3.1）：
 *   - 全部 RPC 由 src/kernel/* 承载（bridge-pi.ts 分发 + 各官方机制实现）
 *   - MAXMA_AGENT_ENGINE 回退开关与 OMP 引擎代码一并删除；如需回滚用 git
 *
 * 契约：docs/contracts/agent-rpc.md / ws-events.md；快照 tests/__snapshots__/。
 */

import { createInterface } from "node:readline";

import { send, sendError, sendEvent } from "./rpc";
import { handlePiCreateSession, handlePiPackagesRpc, handlePiSessionRpc, type PiSessionRecord } from "./kernel/bridge-pi";
import { handleImportSessionRpc } from "./kernel/bridge/context-export";
import { handleDeletePersistedSession, handleListPersistedSessions } from "./kernel/session-catalog-rpc";
import { PI_RPC_METHODS } from "./kernel/pi-contract";
import { rejectPendingPiPlansForSession, type PiPendingPlan } from "./kernel/plan";
import type { RpcRequest } from "./rpc-types";
import { deckCommandBroker } from "./tools/deck-broker";
import { canvasCommandBroker } from "./tools/canvas-broker";
import { rejectPendingAskUser } from "./tools/ask-user";
import { checkWorkerSessionScope, isWorkerSessionScopedMethod, startParentWatchdog, workerScopeSessionId, withWorkerSessionScopeParams } from "./worker/worker-scope";
import { ensureScopedWorkerSession, ensureWorkerMirror, handleWorkerLocalRpc, stopWorkerMirrors } from "./worker/worker-local-rpc";

/** 会话表与在途计划审批（kernel 桥经 deps 注入；测试可经 handleRpcRequest 覆盖）。 */
const piSessions = new Map<string, PiSessionRecord>();
const pendingPlans = new Map<string, PiPendingPlan>();

function bridgeDeps() {
  return {
    io: { send, sendError, sendEvent },
    sessions: piSessions,
    pendingPlans,
  };
}

export async function handleRpcRequest(req: RpcRequest): Promise<void> {
  const { method, id } = req;
  let params = (req.params ?? {}) as Record<string, any>;
  const scopedSid = workerScopeSessionId();

  if (scopedSid) {
    const guard = checkWorkerSessionScope(method, params, scopedSid);
    if (!guard.ok) {
      sendError(id, `${guard.code}: ${guard.message}`);
      return;
    }
    if (method === "worker_configure") {
      await handleWorkerLocalRpc(bridgeDeps(), method, params, id);
      return;
    }
    if (method === "worker_shutdown") {
      send(id, { ok: true });
      setTimeout(shutdown, 25);
      return;
    }
    if (method !== "create_session" && isWorkerSessionScopedMethod(method)) {
      params = withWorkerSessionScopeParams(params, scopedSid);
      if (!piSessions.has(scopedSid)) {
        const loaded = await ensureScopedWorkerSession(bridgeDeps(), scopedSid, undefined, method === "prompt");
        if (!loaded.ok) {
          sendError(id, loaded.error ?? `Session not found: ${scopedSid}`);
          return;
        }
      }
    }
    if (await handleWorkerLocalRpc(bridgeDeps(), method, params, id)) return;
  }

  if (method === "create_session") {
    // 引擎：pi（唯一）。MAXMA_AGENT_ENGINE 回退开关已随 OMP 移除；如需
    // 回滚旧内核请使用 git 历史中的双引擎版本。
    await handlePiCreateSession(bridgeDeps(), params, id);
    if (scopedSid && piSessions.has(scopedSid)) ensureWorkerMirror(bridgeDeps(), scopedSid, piSessions.get(scopedSid)!);
    return;
  }

  // 全局方法（不依赖会话上下文）：历史会话发现。
  if (method === "list_sessions") {
    await handleListPersistedSessions(bridgeDeps(), params, id);
    return;
  }
  if (method === "delete_persisted_session") {
    handleDeletePersistedSession(bridgeDeps(), params, id);
    return;
  }
  if (method === "import_session") {
    await handleImportSessionRpc(bridgeDeps().io, params, id);
    return;
  }
  // R6：包管理是全局能力，不要求会话存在。
  if (method.startsWith("packages_")) {
    await handlePiPackagesRpc(bridgeDeps(), method, params, id);
    return;
  }

  const sessionId = params?.session_id as string | undefined;
  if (sessionId && piSessions.has(sessionId)) {
    await handlePiSessionRpc(bridgeDeps(), method, sessionId, params, id);
    return;
  }

  // 已知但需要"会话存在"的方法：统一回 Session not found。
  // 清单来自 kernel/pi-contract.ts（与 bridge-pi.ts 的实际分支由
  // tests/engine-boundary.test.ts 双向校验），此前这里手抄，抄漏的
  // session_recap / clear_messages / set_permission_mode 会被报成
  // Unknown method，把一个"会话不存在"的问题说成"方法不存在"。
  if ((PI_RPC_METHODS as readonly string[]).includes(method)) {
    sendError(id, `Session not found: ${sessionId ?? "(missing)"}`);
    return;
  }

  sendError(id, `Unknown method: ${method}`);
}

export function __registerBridgeRecordForTest(sessionId: string, record: PiSessionRecord): void {
  piSessions.set(sessionId, record);
}

export function cleanupBridgeSessions(reason = "shutdown"): void {
  stopWorkerMirrors();
  for (const [sid, record] of piSessions) {
    try {
      record.unsubscribe();
      record.approvalGate.rejectAll(reason);
      rejectPendingPiPlansForSession(pendingPlans, sid);
      deckCommandBroker.cancelSession(sid);
      canvasCommandBroker.cancelSession(sid);
      rejectPendingAskUser(sid, reason);
      record.session.dispose();
    } catch {
      // best-effort cleanup
    }
  }
  piSessions.clear();
}

let shutdownStarted = false;
function shutdown() {
  if (shutdownStarted) return;
  shutdownStarted = true;
  cleanupBridgeSessions("shutdown");
  rl.close();
  process.exit(0);
}

const rl = createInterface({ input: process.stdin });

// bun build --compile 下 import.meta.main 恒为 false(入口被模块图间接引用)。
// 开发模式(bun run)仍以 import.meta.main 判定;编译模式由 MAXMA_SIDECAR_COMPILED 注入。
if (import.meta.main || process.env.MAXMA_SIDECAR_COMPILED === "1") {
  rl.on("line", async (line: string) => {
    let req: RpcRequest;
    try {
      req = JSON.parse(line) as RpcRequest;
    } catch {
      sendError(null, "Parse error");
      return;
    }
    try {
      await handleRpcRequest(req);
    } catch (err) {
      sendError(req?.id ?? null, String(err));
    }
  });

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  const parentPid = Number(process.env.MAXMA_WORKER_PARENT_PID);
  if (workerScopeSessionId() && Number.isInteger(parentPid) && parentPid > 0) {
    const checkMs = Number(process.env.MAXMA_WORKER_PARENT_CHECK_MS);
    startParentWatchdog(parentPid, () => shutdown(), Number.isFinite(checkMs) && checkMs >= 50 ? { intervalMs: checkMs } : {});
  }
}
