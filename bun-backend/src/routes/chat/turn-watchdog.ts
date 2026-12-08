/**
 * routes/chat/turn-watchdog.ts — 回合看门狗（STABILITY-006）。
 *
 * 从 `routes/chat-ws.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * kernel 回合挂起（error 事件未跟随 done）时 `turnStates` 常驻，后续每条
 * chat 被 BUSY 拒绝直到重连。这里按「已登记时长」硬超时：超时的回合取消
 * （kernel cancel）+ 广播 error，让客户端与 error-collector 都能看到。
 *
 * 定时器 `turnWatchdogTimer` 是模块级单例——`start`/`stop` 与它同文件，
 * 否则两处各持一个 timer 就会起两个看门狗。
 */

import type { ChatWsHub } from "../chat-ws";
import { getErrorCollector } from "../../error-collector";
import { deleteTurnState, forEachTurnState } from "./turn-state";

const TURN_STALE_MS = 30 * 60_000;
export const TURN_WATCHDOG_INTERVAL_MS = 60_000;

export function sweepStaleTurns(hub: ChatWsHub, now: number = performance.now()): string[] {
  const stale: string[] = [];
  forEachTurnState((state, sessionId) => {
    if (now - state.startedAt < TURN_STALE_MS) return;
    deleteTurnState(sessionId);
    state.cancelled = true;
    stale.push(sessionId);
    void hub.callRpc("cancel", { session_id: sessionId }).then((result) => {
      if (!result.ok) {
        getErrorCollector().addError(
          "WARN",
          "turn_watchdog",
          `看门狗取消超时回合失败：${result.error}`,
          { session_id: sessionId },
        );
      }
    });
    hub.broadcast(sessionId, {
      type: "error",
      payload: {
        code: "turn_timeout",
        message: "本回合超过 30 分钟未见完成，已自动取消（内核可能无响应）。可重试或新建会话。",
        turn_id: state.turnId ?? null,
      },
    });
  });
  if (stale.length > 0) {
    console.warn(`[chat-ws] watchdog swept ${stale.length} stale turn(s): ${stale.map((s) => s.slice(0, 8)).join(",")}`);
  }
  return stale;
}

let turnWatchdogTimer: ReturnType<typeof setInterval> | undefined;

/** 启动回合看门狗（server.ts 装配；测试可直接调 sweepStaleTurns）。 */
export function startTurnWatchdog(hub: ChatWsHub): void {
  if (turnWatchdogTimer) return;
  turnWatchdogTimer = setInterval(() => {
    try {
      sweepStaleTurns(hub);
    } catch (err) {
      console.error(`[chat-ws] watchdog iteration failed: ${String(err)}`);
    }
  }, TURN_WATCHDOG_INTERVAL_MS);
  if (typeof turnWatchdogTimer.unref === "function") turnWatchdogTimer.unref();
}

export function stopTurnWatchdog(): void {
  clearInterval(turnWatchdogTimer);
  turnWatchdogTimer = undefined;
}
