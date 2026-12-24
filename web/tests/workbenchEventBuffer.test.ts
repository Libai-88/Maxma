import { describe, expect, test } from 'bun:test'

import {
  WorkbenchEventBuffer,
  clearWorkbenchBufferForSession,
  coalescePatchesByRevision,
  coalesceRuntimeHints,
  type WorkbenchEventBatch,
} from '../src/lib/workbenchEventBuffer'

describe('R15 workbenchEventBuffer 事件合并', () => {
  test('runtime hint 同纪元保留最大 seq，跨纪元采用新纪元', () => {
    expect(coalesceRuntimeHints({ eventEpoch: 'e1', seq: 5 }, { eventEpoch: 'e1', seq: 3 })).toEqual({ eventEpoch: 'e1', seq: 5 })
    expect(coalesceRuntimeHints({ eventEpoch: 'e1', seq: 9 }, { eventEpoch: 'e2', seq: 1 })).toEqual({ eventEpoch: 'e2', seq: 1 })
  })

  test('远程 patch 按 key 只保留最高 revision 并按 revision 升序交付', () => {
    const merged = coalescePatchesByRevision([
      { key: 'deck:s', revision: 2, tag: 'a' },
      { key: 'deck:s', revision: 5, tag: 'b' },
      { key: 'canvas:s', revision: 3, tag: 'c' },
      { key: 'deck:s', revision: 4, tag: 'stale' },
    ])
    expect(merged.map((item) => [item.key, item.revision])).toEqual([['canvas:s', 3], ['deck:s', 5]])
  })

  test('同一调度窗口内多个 hint/patch/诊断合并为一次 flush，token 不单独触发 flush', () => {
    const scheduled: Array<{ cb: () => void; token: object }> = []
    const batches: WorkbenchEventBatch[] = []
    const buffer = new WorkbenchEventBuffer({
      schedule: (cb) => {
        const token = {}
        scheduled.push({ cb, token })
        return token
      },
      cancelSchedule: (token) => {
        const index = scheduled.findIndex((item) => item.token === token)
        if (index >= 0) scheduled.splice(index, 1)
      },
      onFlush: (batch) => batches.push(batch),
    })

    try {
      for (let i = 0; i < 40; i++) buffer.pushToken('s-buf')
      expect(scheduled.length).toBe(0) // token 不调度、不写 store
      buffer.flushNow()
      expect(batches.length).toBe(0)

      for (const seq of [1, 4, 2, 7, 3]) buffer.pushHint('s-buf', { eventEpoch: 'ep', seq })
      for (const [revision, base] of [[1, 100], [3, 120], [2, 110]] as const) {
        buffer.pushPatch({ key: 'deck:s-buf', kind: 'deck', sessionId: 's-buf', revision, value: { revision, base_updated_at: base } })
      }
      for (let i = 0; i < 12; i++) {
        buffer.pushDiagnostic('s-buf', { type: 'tool_end', at: 1000 + i, ok: true }, { lastToolMs: i + 1, toolResultCharsDelta: 10 })
      }
      expect(scheduled.length).toBe(1)
      buffer.flushNow()
      expect(scheduled.length).toBe(0)
      expect(batches.length).toBe(1)
      expect(batches[0]!.hints).toEqual([{ sessionId: 's-buf', hint: { eventEpoch: 'ep', seq: 7 } }])
      expect(batches[0]!.patches.map((p) => p.revision)).toEqual([3])
      expect((batches[0]!.patches[0]!.value as { base_updated_at?: number }).base_updated_at).toBe(100)
      expect(batches[0]!.tokenCounts.get('s-buf')).toBe(40)
      const diag = batches[0]!.diagnostics[0]!
      expect(diag.events.length).toBe(12)
      expect(diag.metrics.lastToolMs).toBe(12)
      expect(diag.metrics.toolResultCharsDelta).toBe(120)
    } finally {
      buffer.dispose()
    }
  })

  test('会话清理只移除该会话未 flush 的事件，并可跨实例批量清理', () => {
    const batches: WorkbenchEventBatch[] = []
    const buffer = new WorkbenchEventBuffer({
      schedule: (cb) => ({ handle: setTimeout(cb, 10_000) }),
      cancelSchedule: () => {},
      onFlush: (batch) => batches.push(batch),
    })
    try {
      buffer.pushHint('s-1', { eventEpoch: 'ep', seq: 2 })
      buffer.pushHint('s-2', { eventEpoch: 'ep', seq: 5 })
      buffer.pushDiagnostic('s-1', { type: 'done', at: 1, ok: true }, { requestRunRefresh: true })
      buffer.pushPatch({ key: 'deck:s-1', kind: 'deck', sessionId: 's-1', revision: 4, value: {} })
      clearWorkbenchBufferForSession('s-1')
      buffer.flushNow()
      expect(batches).toHaveLength(1)
      expect(batches[0]!.hints).toEqual([{ sessionId: 's-2', hint: { eventEpoch: 'ep', seq: 5 } }])
      expect(batches[0]!.diagnostics).toHaveLength(0)
      expect(batches[0]!.patches).toHaveLength(0)
    } finally {
      buffer.dispose()
    }
  })
})
