import { afterEach, describe, expect, test } from 'bun:test'

import { api } from '../src/api'
import { useRuntimeRunsStore } from '../src/stores/runtimeRuns'
import type { AgentRun } from '../src/types/runtime'

const originalListRuns = api.listRuns
const touchedSessions = new Set<string>()

function run(sessionId: string, id: string, state = 'succeeded'): AgentRun {
  return {
    id,
    runId: `chat:${sessionId}:${id}`,
    sessionId,
    kind: 'task',
    state,
    status: state,
    title: `tool_${id}`,
    summary: 'ok',
    materialIds: [],
    objectIds: [],
    receipt: null,
    createdAt: 100,
    updatedAt: state === 'succeeded' ? 200 : 150,
  }
}

afterEach(() => {
  api.listRuns = originalListRuns
  for (const sid of touchedSessions) useRuntimeRunsStore.getState().clearSession(sid)
  touchedSessions.clear()
})

describe('R15 runtimeRuns store', () => {
  test('refreshRuns 并发去重，响应未变化时保持原数组引用不触发订阅通知', async () => {
    const sid = 'rr-runs-stable'
    touchedSessions.add(sid)
    let calls = 0
    let release!: () => void
    api.listRuns = (async (sessionId: string) => {
      calls++
      if (calls === 1) await new Promise<void>((resolve) => { release = resolve })
      return { session_id: sessionId, runs: [run(sessionId, 'a')] }
    }) as typeof api.listRuns

    let notifications = 0
    const unsub = useRuntimeRunsStore.subscribe((state, prev) => {
      if (state.runs.get(sid) !== prev.runs.get(sid)) notifications++
    })
    try {
      const first = useRuntimeRunsStore.getState().refreshRuns(sid)
      const second = useRuntimeRunsStore.getState().refreshRuns(sid)
      expect(first).toBe(second) // 同一 in-flight Promise 复用
      release()
      await Promise.all([first, second])
      expect(calls).toBe(1)
      const arrRef = useRuntimeRunsStore.getState().runs.get(sid)!
      expect(arrRef).toHaveLength(1)
      const afterFirst = notifications

      await useRuntimeRunsStore.getState().refreshRuns(sid)
      expect(calls).toBe(2)
      expect(useRuntimeRunsStore.getState().runs.get(sid)).toBe(arrRef) // 引用未变
      expect(notifications).toBe(afterFirst) // 同值不通知订阅者
    } finally {
      unsub()
    }
  })

  test('setSyncStatus 同值跳过，不同值只更新对应会话对应面板', () => {
    const sid = 'rr-sync-s'
    touchedSessions.add(sid)
    let notifications = 0
    const unsub = useRuntimeRunsStore.subscribe(() => { notifications++ })
    try {
      useRuntimeRunsStore.getState().setSyncStatus('deck', sid, 'pending')
      const firstSync = useRuntimeRunsStore.getState().sync[sid]!
      useRuntimeRunsStore.getState().setSyncStatus('deck', sid, 'pending')
      expect(useRuntimeRunsStore.getState().sync[sid]).toBe(firstSync)
      expect(notifications).toBe(1)
      useRuntimeRunsStore.getState().setSyncStatus('canvas', sid, 'idle')
      expect(useRuntimeRunsStore.getState().sync[sid]).toMatchObject({ deck: 'pending', canvas: 'idle' })
    } finally {
      unsub()
    }
  })

  test('recordDiagnostics 有界保留最近 30 条事件并累计工具结果字符', () => {
    const sid = 'rr-diag-s'
    touchedSessions.add(sid)
    for (let i = 0; i < 35; i++) {
      useRuntimeRunsStore.getState().recordDiagnostics(sid, [{ type: 'tool_end', at: i, ok: i % 2 === 0 }], {
        lastToolMs: 20 + i,
        toolResultCharsDelta: 5,
      })
    }
    const state = useRuntimeRunsStore.getState()
    expect(state.recentEvents.get(sid)).toHaveLength(30)
    expect(state.recentEvents.get(sid)![0]!.at).toBe(5)
    expect(state.metrics.get(sid)?.toolResultChars).toBe(175)
    expect(state.metrics.get(sid)?.lastToolMs).toBe(54)
  })

  test('requestRunsRefresh 防抖合并多次工具触发，clearSession 丢弃迟到响应', async () => {
    const sid = 'rr-debounce'
    touchedSessions.add(sid)
    let calls = 0
    api.listRuns = (async (sessionId: string) => {
      calls++
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { session_id: sessionId, runs: [run(sessionId, 'late')] }
    }) as typeof api.listRuns

    useRuntimeRunsStore.getState().requestRunsRefresh(sid, 5)
    useRuntimeRunsStore.getState().requestRunsRefresh(sid, 5)
    useRuntimeRunsStore.getState().requestRunsRefresh(sid, 5)
    await Bun.sleep(12)
    expect(calls).toBe(1) // 定时器触发后进入请求，后续三次请求只触发一次 fetch

    const pending = useRuntimeRunsStore.getState().refreshRuns(sid)
    useRuntimeRunsStore.getState().clearSession(sid) // 在 inflight 未完成时清除会话
    await pending
    expect(useRuntimeRunsStore.getState().runs.get(sid)).toBeUndefined()
  })
})
