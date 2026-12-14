/**
 * routes/chat/turn-state.ts — 回合级可变状态（2.3b 富化层核心）。
 *
 * 从 `routes/chat-ws.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 为什么状态和操作它的函数必须同文件
 *
 * `turnStates` / `taskBriefStates` / `taskReviewStates` / `eventChains` 是模块级
 * 单例。`kernel-events.ts` 读它（token 累积、done 结算），`client-messages.ts`
 * 写它（cancel、task_brief_*、chat 起轮）。若拆成「状态模块 + 操作模块」，
 * 任何一次 import 写错都会造出第二份 Map——线上表现为「cancel 收不到正在跑的
 * 轮次」，而类型系统完全看不见。
 *
 * 所以这里只导出**函数**与**类型**，不导出 Map 本身；需要读写的地方走下面的
 * 访问器。
 */

import type { PiSessionRecord } from "../../../../bun-sidecar/src/kernel/bridge-pi";
import { createTaskBrief, type TaskBriefResult } from "../../plugins/task-brief";
import type { ChatWsHub } from "../chat-ws";

/** 一轮对话的富化状态。 */
export interface TurnState {
  turnId: string;
  userMessage: string;
  clientMsgId: string;
  modelName: string;
  providerId: string;
  maxTokens: number;
  startedAt: number;
  priceStatus: "catalog_estimate" | "unknown";
  cacheStatus: "catalog" | "unknown";
  modelUsageRequests: Array<{ usage: Record<string, unknown> | null; durationMs: number | null; cacheStatus: "catalog" | "observed" | "unknown" }>;
  requestCount: number;
  /** kernel answer 事件捕获的最终回复。 */
  finalAnswer: string;
  /** MEMORY-EVENTS-001：本轮写类记忆工具活动。 */
  memoryActivity: Array<Record<string, unknown>>;
  /** cancel 标记（done 到达时按 cancelled 闭合）。 */
  cancelled: boolean;
  /** 本轮已发出的审批请求数（上限保护，防止模型对同一次调用反复请求）。 */
  approvalCount: number;
  /** 同一 (工具名 + 参数) 的审批次数：模型被拒后原样重试会在这里被计数。 */
  approvalSignatures: Map<string, number>;
  /**
   * MOD-1：本轮发生的模型降级。开轮瞬间的广播可能落在 WS 断线窗口里，
   * done 时再带一次，前端才不会"模型悄悄换了却没人告诉用户"。
   */
  modelFallback?: {
    from: { provider_id: string; model: string; label: string };
    to: { provider_id: string; model: string; label: string };
    reason: string;
  };
}

export interface PendingTaskBrief {
  turnId: string;
  originalRequest: string;
  answers: string[];
  model: NonNullable<PiSessionRecord["session"]["model"]>;
  runtime: PiSessionRecord["session"]["modelRuntime"];
  result: TaskBriefResult | null;
  busy: boolean;
  rounds: number;
  promptOptions: Record<string, unknown>;
}

export interface PendingTaskReview {
  turnId: string;
  answer: string;
}

const turnStates = new Map<string, TurnState>();
const taskBriefStates = new Map<string, PendingTaskBrief>();
const taskReviewStates = new Map<string, PendingTaskReview>();

/** 每会话事件串行链（保证 done 的异步补发不破坏事件顺序）。 */
const eventChains = new Map<string, Promise<void>>();

// ── 回合状态访问器 ────────────────────────────────────────

export function getTurnState(sessionId: string): TurnState | undefined {
  return turnStates.get(sessionId);
}

export function setTurnState(sessionId: string, state: TurnState): void {
  turnStates.set(sessionId, state);
}

export function hasTurnState(sessionId: string): boolean {
  return turnStates.has(sessionId);
}

export function deleteTurnState(sessionId: string): void {
  turnStates.delete(sessionId);
}

/** 遍历全部活跃轮次（看门狗用）。 */
export function forEachTurnState(fn: (state: TurnState, sessionId: string) => void): void {
  for (const [sessionId, state] of turnStates) fn(state, sessionId);
}

// ── 任务简报状态访问器 ────────────────────────────────────

export function getTaskBriefState(sessionId: string): PendingTaskBrief | undefined {
  return taskBriefStates.get(sessionId);
}

export function setTaskBriefState(sessionId: string, pending: PendingTaskBrief): void {
  taskBriefStates.set(sessionId, pending);
}

export function deleteTaskBriefState(sessionId: string): void {
  taskBriefStates.delete(sessionId);
}

// ── 任务复核状态访问器 ────────────────────────────────────

export function getTaskReviewState(sessionId: string): PendingTaskReview | undefined {
  return taskReviewStates.get(sessionId);
}

export function setTaskReviewState(sessionId: string, review: PendingTaskReview): void {
  taskReviewStates.set(sessionId, review);
}

export function deleteTaskReviewState(sessionId: string): void {
  taskReviewStates.delete(sessionId);
}

// ── 事件串行链 ────────────────────────────────────────────

export function getEventChain(sessionId: string): Promise<void> | undefined {
  return eventChains.get(sessionId);
}

export function setEventChain(sessionId: string, chain: Promise<void>): void {
  eventChains.set(sessionId, chain);
}

export function deleteEventChain(sessionId: string): void {
  eventChains.delete(sessionId);
}

// ── 任务简报推进 ──────────────────────────────────────────

export async function updateTaskBrief(hub: ChatWsHub, sessionId: string, pending: PendingTaskBrief): Promise<void> {
  if (pending.busy) return;
  pending.busy = true;
  hub.broadcast(sessionId, { type: "task_brief_update", payload: { turn_id: pending.turnId, status: "thinking" } });
  try {
    pending.result = await createTaskBrief(
      { originalRequest: pending.originalRequest, answers: pending.answers },
      pending.model,
      pending.runtime,
    );
    if (taskBriefStates.get(sessionId) !== pending) return;
    hub.broadcast(sessionId, { type: "task_brief_update", payload: { turn_id: pending.turnId, ...pending.result } });
  } catch (error) {
    pending.result = null;
    if (taskBriefStates.get(sessionId) !== pending) return;
    hub.broadcast(sessionId, {
      type: "task_brief_update",
      payload: {
        turn_id: pending.turnId,
        status: "fallback",
        error: error instanceof Error ? error.message : String(error),
      },
    });
  } finally {
    pending.busy = false;
  }
}
