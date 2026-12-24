/**
 * 按需 selector 订阅 Runtime 快照与运行诊断数据。
 *
 * 组件只用窄 selector 订阅自己关心的切片，Runtime 刷新或事件写入不会重绘
 * WorkbenchHost 或聊天区。诊断快照组装为纯函数，方便无 DOM 单测。
 */

import { useEffect, useMemo, useState } from 'react'

import { useChatStore } from '@/stores/chat'
import { useSessionRuntimeStore } from '@/stores/sessionRuntime'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import type {
  AgentRun,
  RuntimeDiagnostics,
  SessionRuntimeSnapshot,
  SessionSyncStatus,
} from '@/types/runtime'
import { runtimeStatusView, type RuntimeStatusView } from './runtimeStatus'

const EMPTY_RUNS: AgentRun[] = []
const EMPTY_EVENTS: Array<{ type: string; at: number; ok: boolean }> = []
const EMPTY_SYNC: SessionSyncStatus = {}

export function useRuntimeSnapshot(sessionId?: string, options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true
  const snapshot = useSessionRuntimeStore((state) => (sessionId ? state.snapshots.get(sessionId) : undefined))
  const recovering = useSessionRuntimeStore((state) => (sessionId ? state.recovering.has(sessionId) : false))
  const recoveryError = useSessionRuntimeStore((state) => (sessionId ? state.recoveryErrors.get(sessionId) : undefined))
  const recoverRuntime = useSessionRuntimeStore((state) => state.recover)
  const connected = useChatStore((state) => (sessionId ? Boolean(state.channels.get(sessionId)?.connected) : false))
  const reconnectAttempts = useChatStore((state) => (sessionId ? state.channels.get(sessionId)?.reconnectAttempts ?? 0 : 0))
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setLoadFailed(false)
  }, [sessionId])

  useEffect(() => {
    if (!enabled || !sessionId || snapshot || recovering || recoveryError || loadFailed) return
    let active = true
    void recoverRuntime(sessionId).catch(() => {
      if (active) setLoadFailed(true)
    })
    return () => {
      active = false
    }
  }, [enabled, sessionId, snapshot, recovering, recoveryError, loadFailed, recoverRuntime])

  const runtimeView: RuntimeStatusView = useMemo(() => runtimeStatusView({
    snapshot,
    recovering,
    connected,
    reconnectAttempts,
    reconnectExhausted: reconnectAttempts >= 20,
    loadFailed,
    recoveryError,
  }), [snapshot, recovering, connected, reconnectAttempts, loadFailed, recoveryError])

  return { snapshot, recovering, recoveryError, connected, reconnectAttempts, loadFailed, runtimeView, recoverRuntime }
}

export function buildRuntimeDiagnostics(input: {
  sessionId: string
  runtime?: SessionRuntimeSnapshot
  runs?: AgentRun[]
  recentEvents?: Array<{ type: string; at: number; ok: boolean }>
  sync?: SessionSyncStatus
  metrics?: RuntimeDiagnostics['metrics']
}): RuntimeDiagnostics | null {
  if (!input.sessionId || !input.runtime) return null
  return {
    sessionId: input.sessionId,
    runtime: input.runtime,
    runs: input.runs ?? EMPTY_RUNS,
    recentEvents: input.recentEvents ?? EMPTY_EVENTS,
    sync: input.sync ?? EMPTY_SYNC,
    ...(input.metrics ? { metrics: input.metrics } : {}),
  }
}

export function useRuntimeDiagnostics(sessionId?: string): RuntimeDiagnostics | null {
  const runtime = useSessionRuntimeStore((state) => (sessionId ? state.snapshots.get(sessionId) : undefined))
  const runs = useRuntimeRunsStore((state) => (sessionId ? state.runs.get(sessionId) : undefined))
  const recentEvents = useRuntimeRunsStore((state) => (sessionId ? state.recentEvents.get(sessionId) : undefined))
  const sync = useRuntimeRunsStore((state) => (sessionId ? state.sync[sessionId] : undefined))
  const metrics = useRuntimeRunsStore((state) => (sessionId ? state.metrics.get(sessionId) : undefined))
  const chatContextUsage = useChatStore((state) => {
    if (!sessionId) return undefined
    const raw = state.channels.get(sessionId)?.contextUsage as { percentage?: number } | undefined
    return typeof raw?.percentage === 'number' ? raw.percentage : undefined
  })

  return useMemo(() => buildRuntimeDiagnostics({
    sessionId: sessionId ?? '',
    runtime,
    runs,
    recentEvents,
    sync,
    metrics: metrics || chatContextUsage !== undefined ? { ...metrics, ...(chatContextUsage !== undefined ? { contextUsage: chatContextUsage } : {}) } : undefined,
  }), [sessionId, runtime, runs, recentEvents, sync, metrics, chatContextUsage])
}
