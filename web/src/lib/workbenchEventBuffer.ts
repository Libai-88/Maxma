/**
 * 工作台统一事件缓冲与同类高频事件合并层（纯 TS，无 React/DOM 依赖）。
 *
 * sessionConnection 只负责把 WS 原始事件投递进来：
 * - runtime hint：同会话按 eventEpoch/最大 seq 合并，一帧最多触发一次 hint；
 * - 诊断事件与指标：聚合成一批一次写 store，避免每个 tool/token 事件各写一次；
 * - 远程 patch：按 kind:sessionId 合并，只保留最高 revision（按 seq/revision 升序交付）；
 * - token 计数：只累加计数，不触发快照 store 写入。
 */

import type { RuntimeDiagnosticsMetrics } from '@/types/runtime'

export interface RuntimeHintLike {
  eventEpoch?: string
  seq?: number
}

export interface BufferedDiagnosticEvent {
  type: string
  at: number
  ok: boolean
}

export interface BufferedDiagnosticMetrics extends Partial<RuntimeDiagnosticsMetrics> {
  toolResultCharsDelta?: number
  requestRunRefresh?: boolean
}

export interface BufferedPatch<T = unknown> {
  key: string
  kind: string
  sessionId: string
  revision: number
  value: T
}

export interface WorkbenchEventBatch {
  hints: Array<{ sessionId: string; hint: RuntimeHintLike }>
  diagnostics: Array<{ sessionId: string; events: BufferedDiagnosticEvent[]; metrics: BufferedDiagnosticMetrics }>
  patches: BufferedPatch[]
  runRefreshSessions: string[]
  tokenCounts: Map<string, number>
}

export function coalesceRuntimeHints(previous: RuntimeHintLike | undefined, next: RuntimeHintLike): RuntimeHintLike {
  if (!previous) return { ...next }
  const prevEpoch = previous.eventEpoch
  const nextEpoch = next.eventEpoch
  if (prevEpoch && nextEpoch && prevEpoch !== nextEpoch) return { ...next }
  const prevSeq = typeof previous.seq === 'number' && Number.isFinite(previous.seq) ? previous.seq : -1
  const nextSeq = typeof next.seq === 'number' && Number.isFinite(next.seq) ? next.seq : -1
  return { eventEpoch: nextEpoch ?? prevEpoch, seq: Math.max(prevSeq, nextSeq) }
}

/** 同 key 只保留最高 revision 的 patch，返回值按 revision 升序；低于已有 revision 的陈旧 patch 直接丢弃。 */
export function coalescePatchesByRevision<T extends { key: string; revision: number }>(items: readonly T[]): T[] {
  const byKey = new Map<string, T>()
  for (const item of items) {
    const current = byKey.get(item.key)
    if (!current || item.revision > current.revision) byKey.set(item.key, item)
  }
  return [...byKey.values()].sort((a, b) => a.revision - b.revision)
}

/** 整包快照合并：内容取高 revision 的一帧，基线 base_updated_at 取链上最早的一帧以衔接当前面板状态。 */
export function mergeCoalescedPatchValue(previousValue: unknown, nextValue: unknown): unknown {
  if (previousValue && typeof previousValue === 'object' && nextValue && typeof nextValue === 'object') {
    const base = (previousValue as Record<string, unknown>).base_updated_at
    return {
      ...(nextValue as Record<string, unknown>),
      ...(typeof base === 'number' ? { base_updated_at: base } : {}),
    }
  }
  return nextValue
}

type ScheduledHandle = unknown

export interface WorkbenchEventBufferOptions {
  windowMs?: number
  maxDiagnosticsPerSession?: number
  schedule?: (callback: () => void, delayMs: number) => ScheduledHandle
  cancelSchedule?: (handle: ScheduledHandle) => void
  onFlush: (batch: WorkbenchEventBatch) => void
}

const activeBuffers = new Set<WorkbenchEventBuffer>()

/** 会话删除时同时丢弃各缓冲实例中该会话尚未 flush 的事件，避免迟到回写。 */
export function clearWorkbenchBufferForSession(sessionId: string): void {
  for (const buffer of activeBuffers) buffer.clearSession(sessionId)
}

export class WorkbenchEventBuffer {
  private readonly windowMs: number
  private readonly maxDiagnostics: number
  private readonly scheduleFn: (callback: () => void, delayMs: number) => ScheduledHandle
  private readonly cancelFn: (handle: ScheduledHandle) => void
  private readonly onFlush: (batch: WorkbenchEventBatch) => void

  private handle: ScheduledHandle | null = null
  private disposed = false
  private hints = new Map<string, RuntimeHintLike>()
  private diagnostics = new Map<string, BufferedDiagnosticEvent[]>()
  private metrics = new Map<string, BufferedDiagnosticMetrics>()
  private runRefresh = new Set<string>()
  private patches = new Map<string, BufferedPatch>()
  private tokens = new Map<string, number>()

  constructor(options: WorkbenchEventBufferOptions) {
    this.windowMs = options.windowMs ?? 32
    this.maxDiagnostics = options.maxDiagnosticsPerSession ?? 20
    this.scheduleFn = options.schedule ?? ((callback, delayMs) => {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        return { raf: window.requestAnimationFrame(callback), timer: null }
      }
      return { raf: null, timer: setTimeout(callback, delayMs) }
    })
    this.cancelFn = options.cancelSchedule ?? ((handle) => {
      const h = handle as { raf?: number | null; timer?: ReturnType<typeof setTimeout> | null } | null
      if (h?.raf != null && typeof window !== 'undefined') window.cancelAnimationFrame(h.raf)
      if (h?.timer != null) clearTimeout(h.timer)
    })
    this.onFlush = options.onFlush
    activeBuffers.add(this)
  }

  private ensureScheduled(): void {
    if (this.disposed || this.handle !== null) return
    this.handle = this.scheduleFn(() => {
      this.handle = null
      this.flushNow()
    }, this.windowMs)
  }

  pushHint(sessionId: string, hint: RuntimeHintLike): void {
    if (this.disposed || !sessionId) return
    this.hints.set(sessionId, coalesceRuntimeHints(this.hints.get(sessionId), hint))
    this.ensureScheduled()
  }

  pushDiagnostic(sessionId: string, event: BufferedDiagnosticEvent | null, metrics: BufferedDiagnosticMetrics = {}): void {
    if (this.disposed || !sessionId) return
    if (event) {
      const list = this.diagnostics.get(sessionId) ?? []
      list.push({ type: event.type, at: event.at, ok: event.ok })
      this.diagnostics.set(sessionId, list.slice(-this.maxDiagnostics))
    }

    const prevMetrics = this.metrics.get(sessionId) ?? {}
    const nextMetrics: BufferedDiagnosticMetrics = {
      ...prevMetrics,
      ...(metrics.lastToolMs !== undefined ? { lastToolMs: metrics.lastToolMs } : {}),
      ...(metrics.lastTurnMs !== undefined ? { lastTurnMs: metrics.lastTurnMs } : {}),
      ...(metrics.contextUsage !== undefined ? { contextUsage: metrics.contextUsage } : {}),
      toolResultCharsDelta: (prevMetrics.toolResultCharsDelta ?? 0) + (metrics.toolResultCharsDelta ?? 0),
      ...(metrics.requestRunRefresh || prevMetrics.requestRunRefresh ? { requestRunRefresh: true } : {}),
    }
    this.metrics.set(sessionId, nextMetrics)
    if (metrics.requestRunRefresh) this.runRefresh.add(sessionId)
    this.ensureScheduled()
  }

  pushPatch(patch: BufferedPatch): void {
    if (this.disposed || !patch.sessionId) return
    const prev = this.patches.get(patch.key)
    if (prev && prev.revision >= patch.revision) return // 乱序或重复旧 revision 直接丢弃
    const value = prev ? mergeCoalescedPatchValue(prev.value, patch.value) : patch.value
    this.patches.set(patch.key, { ...patch, value })
    this.ensureScheduled()
  }

  pushToken(sessionId: string): void {
    if (this.disposed || !sessionId) return
    this.tokens.set(sessionId, (this.tokens.get(sessionId) ?? 0) + 1)
    // token 本身不调度 flush，也不触发任何快照 store 写入。
  }

  pendingSize(): number {
    return this.hints.size + this.diagnostics.size + this.patches.size + this.tokens.size
  }

  flushNow(): void {
    if (this.handle !== null) {
      this.cancelFn(this.handle)
      this.handle = null
    }
    if (this.disposed) return
    const hasFlushable = this.hints.size > 0 || this.diagnostics.size > 0 || this.metrics.size > 0 || this.patches.size > 0
    if (!hasFlushable) return

    const hintEntries = [...this.hints.entries()].map(([sessionId, hint]) => ({ sessionId, hint }))
    const diagSessions = new Set<string>([...this.diagnostics.keys(), ...this.metrics.keys()])
    const diagEntries = [...diagSessions].map((sessionId) => ({
      sessionId,
      events: this.diagnostics.get(sessionId) ?? [],
      metrics: this.metrics.get(sessionId) ?? {},
    }))
    const patchEntries = [...this.patches.values()]
    const runSessions = [...this.runRefresh]
    const tokenCounts = new Map(this.tokens)

    this.hints = new Map()
    this.diagnostics = new Map()
    this.metrics = new Map()
    this.patches = new Map()
    this.runRefresh = new Set()
    this.tokens = new Map()

    this.onFlush({
      hints: hintEntries,
      diagnostics: diagEntries,
      patches: patchEntries,
      runRefreshSessions: runSessions,
      tokenCounts,
    })
  }

  clearSession(sessionId: string): void {
    this.hints.delete(sessionId)
    this.diagnostics.delete(sessionId)
    this.metrics.delete(sessionId)
    this.runRefresh.delete(sessionId)
    for (const key of [...this.patches.keys()]) {
      if (this.patches.get(key)?.sessionId === sessionId) this.patches.delete(key)
    }
    this.tokens.delete(sessionId)
  }

  dispose(): void {
    this.flushNow()
    this.disposed = true
    activeBuffers.delete(this)
    if (this.handle !== null) {
      this.cancelFn(this.handle)
      this.handle = null
    }
  }
}
