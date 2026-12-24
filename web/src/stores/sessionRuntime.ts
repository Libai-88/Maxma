import { create } from 'zustand'

import { api } from '@/api'
import { isMissingRuntimeSession } from '@/api/runtime'
import type { RuntimeEventEnvelope, SessionRuntimeSnapshot } from '@/types/runtime'

interface RuntimeState {
  snapshots: Map<string, SessionRuntimeSnapshot>
  events: Map<string, RuntimeEventEnvelope[]>
  recovering: Set<string>
  recoveryErrors: Map<string, string>
  recover: (sessionId: string) => Promise<void>
  refresh: (sessionId: string) => void
  hint: (sessionId: string, runtime?: { eventEpoch?: string; seq?: number }) => void
  ingest: (sessionId: string, event: RuntimeEventEnvelope) => void
  clear: (sessionId: string) => void
  markDeleted: (sessionId: string) => void
  isDeleted: (sessionId: string) => boolean
}

const deletedSessions = new Set<string>()
const generations = new Map<string, number>()
const requestIds = new Map<string, number>()
const inflight = new Map<string, Promise<void>>()
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pendingRefresh = new Set<string>()
const pendingEpochs = new Map<string, string>()

function generationOf(sessionId: string): number {
  return generations.get(sessionId) ?? 0
}

function nextRequestId(sessionId: string): number {
  const id = (requestIds.get(sessionId) ?? 0) + 1
  requestIds.set(sessionId, id)
  return id
}

function maxSeq(events: RuntimeEventEnvelope[]): number {
  return events.reduce((max, event) => Math.max(max, event.seq), 0)
}

function sameSnapshot(a: SessionRuntimeSnapshot | undefined, b: SessionRuntimeSnapshot): boolean {
  if (!a) return false
  return a.status === b.status
    && a.workerId === b.workerId
    && a.protocolVersion === b.protocolVersion
    && a.revision === b.revision
    && a.eventEpoch === b.eventEpoch
    && a.eventSeq === b.eventSeq
    && a.oldestEventSeq === b.oldestEventSeq
    && a.lastHeartbeatAt === b.lastHeartbeatAt
    && a.activeRunIds.length === b.activeRunIds.length
    && a.lastError?.code === b.lastError?.code
    && a.lastError?.message === b.lastError?.message
}

function mergeEvents(previous: RuntimeEventEnvelope[], incoming: RuntimeEventEnvelope[], reset: boolean): RuntimeEventEnvelope[] {
  if (!reset && incoming.length === 0) return previous
  const merged = [...new Map((reset ? incoming : [...previous, ...incoming]).map(event => [event.eventId, event])).values()]
    .sort((a, b) => a.seq - b.seq)
    .slice(-256)
  if (!reset && merged.length === previous.length && merged.every((item, index) => item.eventId === previous[index]?.eventId)) {
    return previous
  }
  return merged
}

export const useSessionRuntimeStore = create<RuntimeState>()((set, get) => {
  const recover = (sessionId: string): Promise<void> => {
    if (!sessionId) return Promise.resolve()
    const existing = inflight.get(sessionId)
    if (existing) return existing

    const requestId = nextRequestId(sessionId)
    const generation = generationOf(sessionId)
    const previous = get().events.get(sessionId) ?? []
    const snapshot = get().snapshots.get(sessionId)
    const hintedEpoch = pendingEpochs.get(sessionId)
    const epochChanged = !!hintedEpoch && hintedEpoch !== snapshot?.eventEpoch
    const after = epochChanged ? 0 : snapshot?.eventSeq ?? maxSeq(previous)
    const epoch = epochChanged ? hintedEpoch : snapshot?.eventEpoch ?? previous[previous.length - 1]?.eventEpoch

    const task = (async () => {
      const result = await api.getRuntimeEvents(sessionId, after, epoch)
      if (generationOf(sessionId) !== generation || requestIds.get(sessionId) !== requestId) return

      const currentEvents = get().events.get(sessionId) ?? []
      const epochChanged = !!epoch && result.snapshot.eventEpoch !== epoch
      const reset = result.reset || result.truncated || epochChanged
      const nextList = mergeEvents(currentEvents, result.events, reset)
      const prevSnapshot = get().snapshots.get(sessionId)
      const snapshotUnchanged = sameSnapshot(prevSnapshot, result.snapshot)
      const eventsUnchanged = nextList === currentEvents || currentEvents.length === 0 && nextList.length === 0
      if (pendingEpochs.get(sessionId) === result.snapshot.eventEpoch) pendingEpochs.delete(sessionId)
      if (snapshotUnchanged && eventsUnchanged) return
      const events = new Map(get().events)
      events.set(sessionId, nextList)
      const snapshots = new Map(get().snapshots)
      snapshots.set(sessionId, result.snapshot)
      set({ snapshots, events })
    })()

    const settled = task.finally(() => {
      if (inflight.get(sessionId) !== settled) return
      inflight.delete(sessionId)
      if (pendingRefresh.delete(sessionId)) get().refresh(sessionId)
    })
    inflight.set(sessionId, settled)
    return settled
  }

  const recoverPublic = async (sessionId: string): Promise<void> => {
    if (!sessionId || deletedSessions.has(sessionId)) return
    const generation = generationOf(sessionId)
    const promise = recover(sessionId)
    const recovering = new Set(get().recovering)
    recovering.add(sessionId)
    set({ recovering })
    try {
      await promise
      if (generationOf(sessionId) !== generation) return
      const recoveryErrors = new Map(get().recoveryErrors)
      recoveryErrors.delete(sessionId)
      set({ recoveryErrors })
    } catch (error) {
      if (deletedSessions.has(sessionId) && isMissingRuntimeSession(sessionId, error)) return
      if (generationOf(sessionId) === generation) {
        const recoveryErrors = new Map(get().recoveryErrors)
        recoveryErrors.set(sessionId, error instanceof Error ? error.message : String(error))
        set({ recoveryErrors })
      }
      throw error
    } finally {
      if (generationOf(sessionId) === generation) {
        const next = new Set(get().recovering)
        next.delete(sessionId)
        set({ recovering: next })
      }
    }
  }

  const refresh = (sessionId: string): void => {
    if (!sessionId || deletedSessions.has(sessionId)) return
    if (inflight.has(sessionId)) {
      pendingRefresh.add(sessionId)
      return
    }
    const oldTimer = refreshTimers.get(sessionId)
    if (oldTimer) clearTimeout(oldTimer)
    const timer = setTimeout(() => {
      refreshTimers.delete(sessionId)
      void recoverPublic(sessionId).catch(() => {})
    }, 0)
    refreshTimers.set(sessionId, timer)
  }

  return {
    snapshots: new Map(),
    events: new Map(),
    recovering: new Set(),
    recoveryErrors: new Map(),
    recover: recoverPublic,
    refresh,
    hint(sessionId, runtime) {
      if (deletedSessions.has(sessionId)) return
      const snapshot = get().snapshots.get(sessionId)
      if (runtime?.eventEpoch && snapshot?.eventEpoch && snapshot.eventEpoch !== runtime.eventEpoch) {
        pendingEpochs.set(sessionId, runtime.eventEpoch)
      }
      if (runtime?.eventEpoch && snapshot?.eventEpoch === runtime.eventEpoch
        && typeof runtime.seq === 'number' && runtime.seq <= snapshot.eventSeq) return
      refresh(sessionId)
    },
    ingest(sessionId, event) {
      if (event.sessionId !== sessionId || deletedSessions.has(sessionId)) return
      const events = new Map(get().events)
      const previous = events.get(sessionId) ?? []
      if (previous.some(item => item.eventId === event.eventId)) return
      events.set(sessionId, mergeEvents(previous, [event], false))
      const snapshots = new Map(get().snapshots)
      const snapshot = snapshots.get(sessionId)
      if (snapshot && snapshot.eventEpoch === event.eventEpoch) {
        snapshots.set(sessionId, {
          ...snapshot,
          revision: Math.max(snapshot.revision, event.seq),
          eventSeq: Math.max(snapshot.eventSeq, event.seq),
          lastHeartbeatAt: event.emittedAt,
          status: ['done', 'error', 'turn_end', 'turn_cancelled'].includes(event.type) ? 'ready' : snapshot.status,
        })
      }
      set({ snapshots, events })
    },
    isDeleted: (sessionId) => deletedSessions.has(sessionId),
    markDeleted(sessionId) {
      if (deletedSessions.has(sessionId)) return
      deletedSessions.add(sessionId)
      get().clear(sessionId)
    },
    clear(sessionId) {
      generations.set(sessionId, generationOf(sessionId) + 1)
      nextRequestId(sessionId)
      inflight.delete(sessionId)
      pendingRefresh.delete(sessionId)
      pendingEpochs.delete(sessionId)
      const timer = refreshTimers.get(sessionId)
      if (timer) clearTimeout(timer)
      refreshTimers.delete(sessionId)
      const snapshots = new Map(get().snapshots)
      const events = new Map(get().events)
      const recovering = new Set(get().recovering)
      const recoveryErrors = new Map(get().recoveryErrors)
      snapshots.delete(sessionId)
      events.delete(sessionId)
      recovering.delete(sessionId)
      recoveryErrors.delete(sessionId)
      set({ snapshots, events, recovering, recoveryErrors })
    },
  }
})
