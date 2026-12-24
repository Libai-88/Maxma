import { describe, expect, test } from 'bun:test'

import { api } from '../src/api'
import { useSessionRuntimeStore } from '../src/stores/sessionRuntime'
import type { RuntimeEventEnvelope, SessionRuntimeSnapshot } from '../src/types/runtime'

function snapshot(sessionId: string, epoch: string, seq: number): SessionRuntimeSnapshot {
  return {
    sessionId,
    status: 'ready',
    workerId: `worker:${sessionId}`,
    cwd: '',
    protocolVersion: 1,
    revision: seq,
    eventEpoch: epoch,
    eventSeq: seq,
    oldestEventSeq: Math.max(1, seq),
    activeRunIds: [],
    lastHeartbeatAt: seq,
  }
}

function event(sessionId: string, epoch: string, seq: number): RuntimeEventEnvelope {
  return {
    protocolVersion: 1,
    eventEpoch: epoch,
    eventId: `${epoch}:${seq}`,
    sessionId,
    seq,
    type: `state_${seq}`,
    emittedAt: seq,
    payload: null,
  }
}

describe('session runtime recovery', () => {
  const original = api.getRuntimeEvents

  test('resets the cursor when the backend reports a new epoch', async () => {
    const calls: Array<{ sid: string; after: number; epoch?: string }> = []
    api.getRuntimeEvents = (async (sid: string, after: number, epoch?: string) => {
      calls.push({ sid, after, epoch })
      return {
        snapshot: snapshot(sid, 'epoch-2', 1),
        reset: true,
        truncated: false,
        events: [event(sid, 'epoch-2', 1)],
      }
    }) as typeof api.getRuntimeEvents

    const store = useSessionRuntimeStore.getState()
    store.clear('sid-reset')
    await store.recover('sid-reset')
    expect(calls).toEqual([{ sid: 'sid-reset', after: 0 }])
    expect(useSessionRuntimeStore.getState().events.get('sid-reset')?.map(item => item.eventId))
      .toEqual(['epoch-2:1'])

    api.getRuntimeEvents = (async (sid: string, after: number, epoch?: string) => {
      calls.push({ sid, after, epoch })
      return {
        snapshot: snapshot(sid, 'epoch-2', 2),
        reset: false,
        truncated: false,
        events: [event(sid, 'epoch-2', 2)],
      }
    }) as typeof api.getRuntimeEvents
    await useSessionRuntimeStore.getState().recover('sid-reset')
    expect(calls[1]).toEqual({ sid: 'sid-reset', after: 1, epoch: 'epoch-2' })
    expect(useSessionRuntimeStore.getState().events.get('sid-reset')?.map(item => item.seq)).toEqual([1, 2])
  })

  test('does not apply a response that arrives after clear', async () => {
    let release!: (value: Awaited<ReturnType<typeof api.getRuntimeEvents>>) => void
    api.getRuntimeEvents = (() => new Promise<Awaited<ReturnType<typeof api.getRuntimeEvents>>>(resolve => { release = resolve })) as typeof api.getRuntimeEvents

    const store = useSessionRuntimeStore.getState()
    store.clear('sid-delete-race')
    const recovery = store.recover('sid-delete-race')
    store.clear('sid-delete-race')
    release({
      snapshot: snapshot('sid-delete-race', 'epoch', 1),
      reset: false,
      truncated: false,
      events: [event('sid-delete-race', 'epoch', 1)],
    })
    await recovery
    expect(useSessionRuntimeStore.getState().snapshots.has('sid-delete-race')).toBe(false)
    expect(useSessionRuntimeStore.getState().events.has('sid-delete-race')).toBe(false)
  })

  test('keeps cursors and events independent for each session', async () => {
    api.getRuntimeEvents = (async (sid: string, after: number) => ({
      snapshot: snapshot(sid, `epoch-${sid}`, after + 1),
      reset: false,
      truncated: false,
      events: [event(sid, `epoch-${sid}`, after + 1)],
    })) as typeof api.getRuntimeEvents

    const store = useSessionRuntimeStore.getState()
    store.clear('sid-a')
    store.clear('sid-b')
    await Promise.all([store.recover('sid-a'), store.recover('sid-b')])
    expect(useSessionRuntimeStore.getState().snapshots.get('sid-a')?.eventSeq).toBe(1)
    expect(useSessionRuntimeStore.getState().snapshots.get('sid-b')?.eventSeq).toBe(1)
    expect(useSessionRuntimeStore.getState().events.get('sid-a')?.[0]?.sessionId).toBe('sid-a')
    expect(useSessionRuntimeStore.getState().events.get('sid-b')?.[0]?.sessionId).toBe('sid-b')
  })

  test('coalesces realtime hints into one refresh request', async () => {
    let calls = 0
    api.getRuntimeEvents = (async (sid: string) => {
      calls++
      return { snapshot: snapshot(sid, 'epoch', 1), reset: false, truncated: false, events: [] }
    }) as typeof api.getRuntimeEvents

    const store = useSessionRuntimeStore.getState()
    store.clear('sid-hints')
    store.hint('sid-hints', { eventEpoch: 'epoch', seq: 1 })
    store.hint('sid-hints', { eventEpoch: 'epoch', seq: 2 })
    store.hint('sid-hints', { eventEpoch: 'epoch', seq: 3 })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(calls).toBe(1)
    api.getRuntimeEvents = original
    for (const sid of ['sid-reset', 'sid-delete-race', 'sid-a', 'sid-b', 'sid-hints']) {
      useSessionRuntimeStore.getState().clear(sid)
    }
  })

  test('records replay failures and clears them after a later successful recovery', async () => {
    api.getRuntimeEvents = (async () => {
      throw new Error('runtime unavailable')
    }) as typeof api.getRuntimeEvents
    const store = useSessionRuntimeStore.getState()
    store.clear('sid-replay-error')
    try {
      await store.recover('sid-replay-error')
    } catch {
      // expected
    }
    expect(useSessionRuntimeStore.getState().recoveryErrors.get('sid-replay-error')).toBe('runtime unavailable')

    api.getRuntimeEvents = (async (sid: string) => ({
      snapshot: snapshot(sid, 'epoch', 1),
      reset: false,
      truncated: false,
      events: [event(sid, 'epoch', 1)],
    })) as typeof api.getRuntimeEvents
    await useSessionRuntimeStore.getState().recover('sid-replay-error')
    expect(useSessionRuntimeStore.getState().recoveryErrors.has('sid-replay-error')).toBe(false)
    api.getRuntimeEvents = original
    useSessionRuntimeStore.getState().clear('sid-replay-error')
  })

  test('R15 重复无变化轮询不替换 snapshots/events 引用也不通知订阅者', async () => {
    const sid = 'sid-noop-poll'
    api.getRuntimeEvents = (async () => ({
      snapshot: snapshot(sid, 'epoch-still', 7),
      reset: false,
      truncated: false,
      events: [event(sid, 'epoch-still', 7)],
    })) as typeof api.getRuntimeEvents
    const store = useSessionRuntimeStore.getState()
    store.clear(sid)
    await store.recover(sid)
    const snapRef = useSessionRuntimeStore.getState().snapshots.get(sid)
    const eventsRef = useSessionRuntimeStore.getState().events.get(sid)
    let notifications = 0
    const unsub = useSessionRuntimeStore.subscribe((state, prev) => {
      if (state.snapshots.get(sid) !== prev.snapshots.get(sid) || state.events.get(sid) !== prev.events.get(sid)) notifications++
    })
    try {
      await useSessionRuntimeStore.getState().recover(sid)
      expect(useSessionRuntimeStore.getState().snapshots.get(sid)).toBe(snapRef)
      expect(useSessionRuntimeStore.getState().events.get(sid)).toBe(eventsRef)
      expect(notifications).toBe(0)
    } finally {
      unsub()
      api.getRuntimeEvents = original
      store.clear(sid)
    }
  })
})
