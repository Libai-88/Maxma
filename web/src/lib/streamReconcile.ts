/**
 * lib/streamReconcile.ts — 「服务端已结束、本地还在转」的判定。
 *
 * 从 `chatCommands` 的流式对账器里抽出来的纯逻辑：为什么需要它见那边注释
 *（实测出现过终态事件一条都没到、界面永久"正在生成"）。
 *
 * 判定条件三条缺一不可：
 * 1. 本地还在流式 —— 否则没什么可收的；
 * 2. 服务端 `is_streaming === false` —— 这是唯一的权威判据；
 * 3. 已经安静够久 —— 刚开轮时服务端可能还没开始跑，别误杀。
 */

/** 静默多久才敢信"服务端说结束"（避免开轮瞬间的时序抖动误收尾）。 */
export const STREAM_PROBE_SILENCE_MS = 4000

export interface StreamReconcileInput {
  /** 本地通道是否仍标记为流式。 */
  isStreaming: boolean
  /** 距离最后一次事件/开轮的毫秒数。 */
  quietMs: number
  /** `/api/sessions/{id}/state` 返回的 is_streaming。 */
  serverIsStreaming: boolean
}

export function shouldFinalizeLostStream(input: StreamReconcileInput): boolean {
  if (!input.isStreaming) return false
  if (input.serverIsStreaming) return false
  return input.quietMs >= STREAM_PROBE_SILENCE_MS
}

/** 收尾时写进这一轮的占位文案（也用于判断"这一轮其实是系统写的"）。 */
export const LOST_STREAM_PLACEHOLDER =
  '（服务端已结束这一轮，但界面没收到结束信号。回复可能已写入历史，若历史里也没有请重试）'