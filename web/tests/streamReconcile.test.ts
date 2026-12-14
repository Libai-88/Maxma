/**
 * streamReconcile.test.ts — 流式对账判定（STREAM-RECONCILE-001）。
 *
 * 真机里"终态事件全丢"不好造，所以判定条件单独抽成纯函数在这里钉住：
 * 少任何一条都会误收或漏收。
 */
import { describe, expect, test } from 'bun:test'

import {
  LOST_STREAM_PLACEHOLDER,
  STREAM_PROBE_SILENCE_MS,
  shouldFinalizeLostStream,
} from '@/lib/streamReconcile'

describe('shouldFinalizeLostStream', () => {
  test('服务端说结束、本地还在转、安静够久 → 收尾', () => {
    expect(shouldFinalizeLostStream({
      isStreaming: true,
      quietMs: STREAM_PROBE_SILENCE_MS,
      serverIsStreaming: false,
    })).toBe(true)
  })

  test('服务端还在跑就不动它', () => {
    expect(shouldFinalizeLostStream({
      isStreaming: true,
      quietMs: STREAM_PROBE_SILENCE_MS * 3,
      serverIsStreaming: true,
    })).toBe(false)
  })

  test('刚开轮还安静不够，先等着（避免把正常开轮误杀）', () => {
    expect(shouldFinalizeLostStream({
      isStreaming: true,
      quietMs: STREAM_PROBE_SILENCE_MS - 1,
      serverIsStreaming: false,
    })).toBe(false)
  })

  test('本地已经收敛就什么都不做', () => {
    expect(shouldFinalizeLostStream({
      isStreaming: false,
      quietMs: STREAM_PROBE_SILENCE_MS * 10,
      serverIsStreaming: false,
    })).toBe(false)
  })

  test('占位文案非空，界面与对账器共用同一份', () => {
    expect(LOST_STREAM_PLACEHOLDER.length).toBeGreaterThan(10)
    expect(LOST_STREAM_PLACEHOLDER.startsWith('（')).toBe(true)
  })
})