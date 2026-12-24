/**
 * R15 运行任务与运行态诊断 store（zustand）。
 *
 * - 只保存轻量运行索引、同步状态、最近事件环和指标摘要；不保存工具全文或对话正文。
 * - 所有写操作都做同值跳过（引用保持稳定），配合组件级 selector 避免整棵工作台重绘。
 * - 拉取 `/api/runs` 支持 in-flight 去重、定时合并和 generation 竞态保护。
 */

import { create } from 'zustand'

import { api } from '@/api'
import type { AgentRun, RuntimeDiagnosticsMetrics, SessionSyncStatus, SyncStatus } from '@/types/runtime'

export type RecentRuntimeEvent = { type: string; at: number; ok: boolean }

interface RuntimeRunsState {
  runs: Map<string, AgentRun[]>
  runsLoading: Set<string>
  runsErrors: Map<string, string>
  sync: Record<string, SessionSyncStatus>
  recentEvents: Map<string, RecentRuntimeEvent[]>
  metrics: Map<string, RuntimeDiagnosticsMetrics>
  setSyncStatus: (surface: keyof SessionSyncStatus, sessionId: string, status: SyncStatus) => void
  recordDiagnostics: (
    sessionId: string,
    events: RecentRuntimeEvent[],
    metrics?: { lastTurnMs?: number; lastToolMs?: number; contextUsage?: number; toolResultCharsDelta?: number },
  ) => void
  refreshRuns: (sessionId: string, limit?: number) => Promise<void>
  requestRunsRefresh: (sessionId: string, delayMs?: number) => void
  clearSession: (sessionId: string) => void
}

const inflight = new Map<string, Promise<void>>()
const generations = new Map<string, number>()
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const MAX_RECENT_EVENTS = 30

function generationOf(sessionId: string): number {
  return generations.get(sessionId) ?? 0
}

function sameRunList(a: readonly AgentRun[] | undefined, b: readonly AgentRun[]): boolean {
  if (!a) return false
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.id !== right.id
      || left.state !== right.state
      || left.updatedAt !== right.updatedAt
      || left.summary !== right.summary
      || left.error !== right.error
      || left.materialIds.length !== right.materialIds.length
      || left.objectIds.length !== right.objectIds.length
    ) return false
  }
  return true
}

export const useRuntimeRunsStore = create<RuntimeRunsState>()((set, get) => ({
  runs: new Map(),
  runsLoading: new Set(),
  runsErrors: new Map(),
  sync: {},
  recentEvents: new Map(),
  metrics: new Map(),

  setSyncStatus(surface, sessionId, status) {
    if (!sessionId) return
    if (get().sync[sessionId]?.[surface] === status) return
    set((state) => ({
      sync: {
        ...state.sync,
        [sessionId]: { ...state.sync[sessionId], [surface]: status },
      },
    }))
  },

  recordDiagnostics(sessionId, events, metrics = {}) {
    if (!sessionId) return
    const hasEvents = events.length > 0
    const hasMetrics = metrics.lastTurnMs !== undefined || metrics.lastToolMs !== undefined
      || metrics.contextUsage !== undefined || Boolean(metrics.toolResultCharsDelta)
    if (!hasEvents && !hasMetrics) return

    set((state) => {
      const next: Partial<RuntimeRunsState> = {}
      if (hasEvents) {
        const merged = [...(state.recentEvents.get(sessionId) ?? []), ...events].slice(-MAX_RECENT_EVENTS)
        const map = new Map(state.recentEvents)
        map.set(sessionId, merged)
        next.recentEvents = map
      }
      if (hasMetrics) {
        const prev = state.metrics.get(sessionId) ?? {}
        const updated: RuntimeDiagnosticsMetrics = {
          ...(prev.toolResultChars !== undefined ? { toolResultChars: prev.toolResultChars } : {}),
          ...prev,
          ...(metrics.lastToolMs !== undefined ? { lastToolMs: metrics.lastToolMs } : {}),
          ...(metrics.lastTurnMs !== undefined ? { lastTurnMs: metrics.lastTurnMs } : {}),
          ...(metrics.contextUsage !== undefined ? { contextUsage: metrics.contextUsage } : {}),
          toolResultChars: (prev.toolResultChars ?? 0) + (metrics.toolResultCharsDelta ?? 0),
        }
        const map = new Map(state.metrics)
        map.set(sessionId, updated)
        next.metrics = map
      }
      return next
    })
  },

  refreshRuns(sessionId, limit = 30) {
    if (!sessionId) return Promise.resolve()
    const existing = inflight.get(sessionId)
    if (existing) return existing
    const generation = generationOf(sessionId)

    if (!get().runsLoading.has(sessionId)) {
      const loading = new Set(get().runsLoading)
      loading.add(sessionId)
      set({ runsLoading: loading })
    }

    const task = api.listRuns(sessionId, limit)
      .then((result) => {
        if (generationOf(sessionId) !== generation) return
        const runs = Array.isArray(result.runs) ? result.runs : []
        set((state) => {
          const next: Partial<RuntimeRunsState> = {}
          if (!sameRunList(state.runs.get(sessionId), runs)) {
            const map = new Map(state.runs)
            map.set(sessionId, runs)
            next.runs = map
          }
          if (state.runsErrors.has(sessionId)) {
            const errors = new Map(state.runsErrors)
            errors.delete(sessionId)
            next.runsErrors = errors
          }
          if (state.runsLoading.has(sessionId)) {
            const loading = new Set(state.runsLoading)
            loading.delete(sessionId)
            next.runsLoading = loading
          }
          return next
        })
      })
      .catch((error) => {
        if (generationOf(sessionId) !== generation) return
        const message = error instanceof Error ? error.message : String(error)
        set((state) => {
          const errors = new Map(state.runsErrors)
          errors.set(sessionId, message)
          const loading = new Set(state.runsLoading)
          loading.delete(sessionId)
          return { runsErrors: errors, runsLoading: loading }
        })
      })
      .finally(() => {
        if (inflight.get(sessionId) === task) inflight.delete(sessionId)
      })

    inflight.set(sessionId, task)
    return task
  },

  requestRunsRefresh(sessionId, delayMs = 250) {
    if (!sessionId) return
    const old = refreshTimers.get(sessionId)
    if (old) clearTimeout(old)
    refreshTimers.set(sessionId, setTimeout(() => {
      refreshTimers.delete(sessionId)
      void get().refreshRuns(sessionId).catch(() => {})
    }, delayMs))
  },

  clearSession(sessionId) {
    generations.set(sessionId, generationOf(sessionId) + 1)
    inflight.delete(sessionId)
    const timer = refreshTimers.get(sessionId)
    if (timer) clearTimeout(timer)
    refreshTimers.delete(sessionId)
    set((state) => {
      const runs = new Map(state.runs)
      const runsLoading = new Set(state.runsLoading)
      const runsErrors = new Map(state.runsErrors)
      const recentEvents = new Map(state.recentEvents)
      const metrics = new Map(state.metrics)
      runs.delete(sessionId)
      runsLoading.delete(sessionId)
      runsErrors.delete(sessionId)
      recentEvents.delete(sessionId)
      metrics.delete(sessionId)
      const sync = { ...state.sync }
      delete sync[sessionId]
      return { runs, runsLoading, runsErrors, recentEvents, metrics, sync }
    })
  },
}))
