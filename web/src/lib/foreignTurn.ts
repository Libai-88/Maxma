/**
 * foreignTurn — 「这一轮不是这个窗口在跑」。
 *
 * 两个窗口打开同一个会话时，后端把事件广播给所有连接，但**只有发起方的窗口**
 * 建了 `currentTurn`；另一个窗口收到 token/thinking 却无处安放，看起来完全空闲。
 * 于是它以为可以随便发，点发送才被后端以 BUSY 拒绝——而旧版后端把这条 BUSY
 * 广播给了整个会话，正在生成的那个窗口收到后把自己那一轮就地终结（真机复现：
 * 窗口 B 点发送 → 窗口 A 的流式回复被杀）。
 *
 * 这里只做判定：收到流式事件但本地没有 currentTurn = 有别的窗口在生成。
 * 纯函数，便于单测。
 */

/** 这些事件只在生成过程中出现：收到它们却本地没在跑，就说明是别的窗口在跑。 */
const STREAMING_EVENT_TYPES = new Set(['token', 'thinking_start', 'thinking_delta', 'tool_start', 'tool_end', 'tool_update']);

/** 这些事件表示一轮结束，无论谁发起。 */
const TURN_END_EVENT_TYPES = new Set(['done', 'error']);

export type ForeignTurnTransition = 'start' | 'stop' | null;

export function foreignTurnTransition(eventType: string, hasLocalTurn: boolean): ForeignTurnTransition {
  if (TURN_END_EVENT_TYPES.has(eventType)) return hasLocalTurn ? null : 'stop';
  if (STREAMING_EVENT_TYPES.has(eventType)) return hasLocalTurn ? null : 'start';
  return null;
}