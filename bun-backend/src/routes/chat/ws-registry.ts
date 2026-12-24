/**
 * routes/chat/ws-registry.ts — WS 连接注册表与每会话限流。
 *
 * 从 `routes/chat-ws.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 两个职责为什么在一个文件
 *
 * 限流桶 `wsBuckets` 的生命周期**绑定在连接上**：最后一个连接断开时要连桶一起
 * 删掉（STABILITY-008）。把限流和注册表拆成两个文件，就必须跨文件共享
 * `wsBuckets`——又回到「两份 Map」的老问题。
 *
 * ## 断开时的清理清单
 *
 * `eventChains` / `wsBuckets` / `seenClientMsgIds` / taskBrief / taskReview /
 * turnState 全部按 sessionId 删除。此前只删了后三个，前三个常驻不删，长进程
 * 下无界增长。
 */

import type { ServerWebSocket } from "bun";

import type { ChatWsHub, WsData } from "../chat-ws";
import { getErrorCollector } from "../../error-collector";
import {
  deleteEventChain,
  deleteTaskBriefState,
  deleteTaskReviewState,
  deleteTurnState,
  getTaskBriefState,
  getTurnState,
} from "./turn-state";

// ── WS per-session 限流（api/middleware/rate_limit.py WsSessionRateLimiter 直译）──

interface WsBucket {
  tokens: number;
  lastRefill: number;
}

const WS_CAPACITY = 60;
const WS_REFILL_RATE = 1.0; // 60 per 60s
const wsBuckets = new Map<string, WsBucket>();

export function wsTryConsume(sessionId: string): { allowed: boolean; errorPayload?: Record<string, unknown> } {
  const now = Date.now() / 1000;
  let bucket = wsBuckets.get(sessionId);
  if (!bucket) {
    bucket = { tokens: WS_CAPACITY, lastRefill: now };
    wsBuckets.set(sessionId, bucket);
  } else {
    const elapsed = now - bucket.lastRefill;
    if (elapsed > 0) {
      bucket.tokens = Math.min(WS_CAPACITY, bucket.tokens + elapsed * WS_REFILL_RATE);
      bucket.lastRefill = now;
    }
  }
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true };
  }
  const remaining = bucket.tokens;
  const retryAfter = remaining < 1 ? Math.max(1, Math.round((1 - remaining) / WS_REFILL_RATE)) : 1;
  return {
    allowed: false,
    errorPayload: {
      code: "RATE_LIMITED",
      message: "消息发送过于频繁，请稍后重试",
      category: "rate_limit",
      details: { retry_after: retryAfter, limit: WS_CAPACITY, remaining: Math.floor(remaining) },
    },
  };
}

/** 清掉该会话的限流桶（连接全断时调用）。 */
export function deleteWsBucket(sessionId: string): void {
  wsBuckets.delete(sessionId);
}

// ── 连接生命周期 ──

/** 注册 WS 连接（server.ts upgrade 成功后调用）。 */
export function registerChatConnection(hub: ChatWsHub, sessionId: string, ws: ServerWebSocket<WsData>): void {
  let set = hub.connections.get(sessionId);
  if (!set) {
    set = new Set();
    hub.connections.set(sessionId, set);
  }
  set.add(ws);
  // server 首帧：协议握手（阶段〇-3 契约）
  ws.send(JSON.stringify({ type: "hello", payload: { protocol_version: 1, runtime_protocol_version: 1 } }));
}

export function clearSessionChatState(hub: ChatWsHub, sessionId: string): void {
  deleteEventChain(sessionId);
  deleteWsBucket(sessionId);
  hub.seenClientMsgIds.delete(sessionId);
  deleteTaskBriefState(sessionId);
  deleteTaskReviewState(sessionId);
  deleteTurnState(sessionId);
}

/** Deletion is a terminal connection notice, not a runtime event for replay. */
export function notifySessionDeleted(hub: ChatWsHub, sessionId: string): void {
  const state = getTurnState(sessionId);
  if (state) state.cancelled = true;
  clearSessionChatState(hub, sessionId);
  const connections = hub.connections.get(sessionId);
  if (!connections?.size) return;
  const frame = JSON.stringify({ type: "session_deleted", payload: { session_id: sessionId } });
  for (const ws of connections) {
    try {
      ws.send(frame);
    } catch { /* The window may already have disconnected. */ }
    try {
      ws.close(1000, "session deleted");
    } catch { /* Continue notifying the other windows. */ }
  }
}

/** 注销连接（AG-CONTEXT-001：不销毁会话；最后一连接断开时取消在途回合）。 */
export function unregisterChatConnection(hub: ChatWsHub, sessionId: string, ws: ServerWebSocket<WsData>): void {
  const set = hub.connections.get(sessionId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) {
    hub.connections.delete(sessionId);
    // STABILITY-008：最后一连接断开时清掉会话级附属表，防按 sessionId 泄漏
    // （此前只删 connections/turnStates/taskBrief/taskReview，eventChains/
    //  wsBuckets/seenClientMsgIds 常驻不删，长进程下无界增长）。
    deleteEventChain(sessionId);
    deleteWsBucket(sessionId);
    hub.seenClientMsgIds.delete(sessionId);
    if (getTaskBriefState(sessionId) !== undefined) {
      deleteTaskBriefState(sessionId);
      deleteTurnState(sessionId);
    }
    deleteTaskReviewState(sessionId);
    // Python finally 语义：WS 断开取消在途 turn（kernel cancel → done{cancelled}）
    const state = getTurnState(sessionId);
    deleteTurnState(sessionId);
    if (state) {
      state.cancelled = true;
      // STABILITY-007：callKernelRpc 永不 reject，`.catch(() => {})` 是死代码；
      // 取消失败意味着断开后回合仍在上游烧 token——必须可观察。
      void hub.callRpc("cancel", { session_id: sessionId }).then((result) => {
        if (!result.ok) {
          getErrorCollector().addError(
            "WARN",
            "turn_cancel",
            `WS 断开后取消在途回合失败（kernel 未确认），回合可能仍在消耗上游：${result.error}`,
            { session_id: sessionId },
          );
        }
      });
    }
  }
}
