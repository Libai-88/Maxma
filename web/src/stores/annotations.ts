/**
 * 工作台批注状态 — zustand store（单例，localStorage 持久化）。
 *
 * 批注是会话级侧车数据，不写回 Office/PDF 原文件。发送批注时记录待回复批次，
 * 回合完成后由 turnEvents 把最终回复写回对应线程，形成持久批注对话。
 */
import { create } from 'zustand'

import {
  MAX_ANNOTATIONS_PER_SESSION,
  appendAnnotationMessage,
  createAnnotation,
  markAnnotationsForFileChange,
  normalizeAnnotation,
  normalizeTarget,
  type AnnotationMessageMeta,
  type AnnotationStatus,
  type AnnotationTarget,
  type WorkbenchAnnotation,
} from '@/context/annotations'

const STORAGE_KEY = 'maxma.annotations.v1'

interface PersistedAnnotations {
  version: 1
  bySession: Record<string, WorkbenchAnnotation[]>
  pendingReply: Record<string, string[]>
}

interface AnnotationState {
  bySession: Record<string, WorkbenchAnnotation[]>
  pendingReply: Record<string, string[]>
  addAnnotation: (sessionId: string | undefined, target: AnnotationTarget, comment: string) => WorkbenchAnnotation | null
  removeAnnotation: (sessionId: string | undefined, id: string) => void
  markAnnotationsSent: (sessionId: string | undefined, ids: string[]) => void
  attachAssistantReply: (sessionId: string | undefined, content: string, meta?: AnnotationMessageMeta) => void
  clearPendingReply: (sessionId: string | undefined) => void
  setAnnotationStatus: (sessionId: string | undefined, id: string, status: AnnotationStatus) => void
  rebindAnnotation: (sessionId: string | undefined, id: string, target: AnnotationTarget) => WorkbenchAnnotation | null
  hydrateSession: (sessionId: string) => Promise<void>
  markFileChanged: (rootId: string | undefined, path: string, fileHash: string | undefined) => void
}

function annotationId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `ann_${crypto.randomUUID()}`
    }
  } catch { /* fall through */ }
  return `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function loadPersisted(): Pick<AnnotationState, 'bySession' | 'pendingReply'> {
  const empty = { bySession: {}, pendingReply: {} }
  if (typeof localStorage === 'undefined') return empty
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return empty
    const parsed = JSON.parse(raw) as Partial<PersistedAnnotations>
    if (parsed.version !== 1) return empty
    const bySession: Record<string, WorkbenchAnnotation[]> = {}
    for (const [sessionId, items] of Object.entries(parsed.bySession ?? {})) {
      if (!Array.isArray(items)) continue
      const normalized = items
        .map((item) => normalizeAnnotation(item, sessionId))
        .filter((item): item is WorkbenchAnnotation => Boolean(item))
        .slice(-MAX_ANNOTATIONS_PER_SESSION)
      if (normalized.length > 0) bySession[sessionId] = normalized
    }
    const pendingReply: Record<string, string[]> = {}
    for (const [sessionId, ids] of Object.entries(parsed.pendingReply ?? {})) {
      if (Array.isArray(ids)) pendingReply[sessionId] = ids.filter((id): id is string => typeof id === 'string')
    }
    return { bySession, pendingReply }
  } catch {
    return empty
  }
}

function persist(state: Pick<AnnotationState, 'bySession' | 'pendingReply'>): void {
  if (typeof localStorage === 'undefined') return
  try {
    const snapshot: PersistedAnnotations = {
      version: 1,
      bySession: state.bySession,
      pendingReply: state.pendingReply,
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    // 配额满或隐私模式：只丢持久化，不影响当前会话内批注。
  }
}

export function markContextAnnotationsSent(sessionId: string | undefined, items: Array<{ annotation?: { id: string } }>): void {
  const ids = items.map((item) => item.annotation?.id).filter((id): id is string => Boolean(id))
  if (ids.length > 0) useAnnotationStore.getState().markAnnotationsSent(sessionId ?? '', ids)
}

const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()
const hydratedSessions = new Set<string>()
const hydrateTasks = new Map<string, Promise<void>>()

function scheduleRemoteSync(sessionId: string | undefined): void {
  if (!sessionId || typeof window === 'undefined') return
  const existing = syncTimers.get(sessionId)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    syncTimers.delete(sessionId)
    if (typeof window === 'undefined') return
    const threads = useAnnotationStore.getState().bySession[sessionId] ?? []
    void import('@/api')
      .then(({ api }) => api.syncAnnotationThreads(sessionId, threads))
      .catch(() => { /* 离线或后端未就绪：localStorage 已保存，下次水合会再合并 */ })
  }, 600)
  syncTimers.set(sessionId, timer)
}

export const useAnnotationStore = create<AnnotationState>()((set, get) => {
  const restored = loadPersisted()
  const commit = (
    nextBySession: Record<string, WorkbenchAnnotation[]>,
    nextPending = get().pendingReply,
    syncSessions?: string | string[],
  ) => {
    set({ bySession: nextBySession, pendingReply: nextPending })
    persist({ bySession: nextBySession, pendingReply: nextPending })
    if (!syncSessions) return
    for (const sid of Array.isArray(syncSessions) ? syncSessions : [syncSessions]) scheduleRemoteSync(sid)
  }

  return {
    bySession: restored.bySession,
    pendingReply: restored.pendingReply,

    addAnnotation(sessionId, target, comment) {
      const sid = sessionId ?? ''
      const annotation = createAnnotation({
        id: annotationId(),
        sessionId: sid,
        target,
        comment,
      })
      if (!annotation) return null
      const current = get().bySession[sid] ?? []
      const next = [...current, annotation].slice(-MAX_ANNOTATIONS_PER_SESSION)
      commit({ ...get().bySession, [sid]: next }, undefined, sid)
      return annotation
    },

    removeAnnotation(sessionId, id) {
      const sid = sessionId ?? ''
      const current = get().bySession[sid] ?? []
      const next = current.filter((item) => item.id !== id)
      if (next.length === current.length) return
      const bySession = { ...get().bySession }
      if (next.length > 0) bySession[sid] = next
      else delete bySession[sid]
      commit(bySession, undefined, sid)
    },

    markAnnotationsSent(sessionId, ids) {
      const sid = sessionId ?? ''
      const wanted = new Set(ids)
      if (wanted.size === 0) return
      const current = get().bySession[sid] ?? []
      const now = Date.now()
      const next = current.map((item) => (
        wanted.has(item.id) && item.status !== 'resolved'
          ? { ...item, status: 'sent' as const, updatedAt: now }
          : item
      ))
      const pending = { ...get().pendingReply }
      pending[sid] = [...new Set([...(pending[sid] ?? []), ...ids])]
      commit({ ...get().bySession, [sid]: next }, pending, sid)
    },

    attachAssistantReply(sessionId, content, meta) {
      const sid = sessionId ?? ''
      const trimmed = content.trim()
      const pendingIds = get().pendingReply[sid] ?? []
      if (!trimmed || pendingIds.length === 0) return
      const wanted = new Set(pendingIds)
      const now = Date.now()
      const current = get().bySession[sid] ?? []
      let changed = false
      const next = current.map((annotation) => {
        if (!wanted.has(annotation.id)) return annotation
        changed = true
        return appendAnnotationMessage(annotation, { role: 'assistant', content: trimmed, ...(meta ? { meta } : {}) }, now)
      })
      const pending = { ...get().pendingReply }
      delete pending[sid]
      if (changed) commit({ ...get().bySession, [sid]: next }, pending, sid)
      else commit(get().bySession, pending)
    },

    clearPendingReply(sessionId) {
      const sid = sessionId ?? ''
      if (!get().pendingReply[sid]) return
      const pending = { ...get().pendingReply }
      delete pending[sid]
      commit(get().bySession, pending)
    },

    setAnnotationStatus(sessionId, id, status) {
      const sid = sessionId ?? ''
      const current = get().bySession[sid] ?? []
      const now = Date.now()
      let changed = false
      const next = current.map((item) => {
        if (item.id !== id || item.status === status) return item
        changed = true
        return { ...item, status, updatedAt: now }
      })
      if (!changed) return
      const pending = { ...get().pendingReply }
      if (status === 'resolved' || status === 'queued') {
        delete pending[sid]
      }
      commit({ ...get().bySession, [sid]: next }, pending, sid)
    },

    rebindAnnotation(sessionId, id, target) {
      const sid = sessionId ?? ''
      const normalized = normalizeTarget(target)
      if (!normalized) return null
      const current = get().bySession[sid] ?? []
      const now = Date.now()
      let updated: WorkbenchAnnotation | null = null
      const next = current.map((item) => {
        if (item.id !== id) return item
        updated = { ...item, target: normalized, status: 'queued', updatedAt: now }
        return updated
      })
      if (!updated) return null
      commit({ ...get().bySession, [sid]: next }, undefined, sid)
      return updated
    },

    async hydrateSession(sessionId) {
      const sid = sessionId.trim()
      if (!sid || typeof window === 'undefined' || hydratedSessions.has(sid)) return
      const running = hydrateTasks.get(sid)
      if (running) return running
      const task = (async () => {
        try {
          const { api } = await import('@/api')
          const response = await api.annotationThreads(sid)
          const remote = (Array.isArray(response.threads) ? response.threads : [])
            .map((item) => normalizeAnnotation(item, sid))
            .filter((item): item is WorkbenchAnnotation => Boolean(item))
          const remoteById = new Map(remote.map((item) => [item.id, item]))
          const local = get().bySession[sid] ?? []
          let localNeedsPush = false
          for (const item of local) {
            const existing = remoteById.get(item.id)
            if (!existing) {
              localNeedsPush = true
              remoteById.set(item.id, item)
            } else if (existing.updatedAt > item.updatedAt) {
              remoteById.set(item.id, existing)
            } else if (item.updatedAt > existing.updatedAt) {
              localNeedsPush = true
              remoteById.set(item.id, item)
            }
          }
          const merged = [...remoteById.values()]
            .sort((a, b) => a.createdAt - b.createdAt)
            .slice(-MAX_ANNOTATIONS_PER_SESSION)
          const bySession = { ...get().bySession }
          if (merged.length > 0) bySession[sid] = merged
          else delete bySession[sid]
          hydratedSessions.add(sid)
          commit(bySession, get().pendingReply, localNeedsPush ? sid : undefined)
        } catch {
          // 后端离线或未授权：保留 localStorage 状态，下次打开工作台再水合。
        }
      })()
      hydrateTasks.set(sid, task)
      try {
        await task
      } finally {
        hydrateTasks.delete(sid)
      }
    },

    markFileChanged(rootId, path, fileHash) {
      if (!path || !fileHash) return
      const source = get().bySession
      const bySession: Record<string, WorkbenchAnnotation[]> = {}
      const changedSessions: string[] = []
      let changed = false
      for (const [sid, annotations] of Object.entries(source)) {
        const filtered = annotations.filter((item) => (
          !rootId || !item.target.rootId || item.target.rootId === rootId
        ))
        const next = markAnnotationsForFileChange(filtered, path, fileHash)
        if (next !== filtered) {
          changed = true
          changedSessions.push(sid)
        }
        bySession[sid] = next
      }
      if (changed) commit(bySession, undefined, changedSessions)
    },
  }
})

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    const restored = loadPersisted()
    useAnnotationStore.setState({ bySession: restored.bySession, pendingReply: restored.pendingReply })
  })
}
