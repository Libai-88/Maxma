import { create } from 'zustand'
import { api } from '@/api'
import { useChatStore } from '@/stores/chat'
import { useExtensionUiStore } from '@/stores/extensionUi'
import { useSessionTabs } from '@/stores/sessionTabs'
import { safeGetItem, safeKeys, safeRemoveItem, safeSetItem } from '@/lib/storage'
import { showToast } from '@/lib/toast'
import { createLogger } from '@/utils/logger'
import type { SessionInfo } from '@/types'
import { useSessionRuntimeStore } from '@/stores/sessionRuntime'

const log = createLogger('session')

export interface WorkspaceBindResult {
  sessionId: string
  cwd: string
  replacedEmpty: boolean
  previousSessionId: string
}

const STORAGE_KEY = 'maxma_session_id'
// 与 chat store 的 turns 缓存键前缀保持一致（用于孤儿缓存清理）。
const TURNS_KEY_PREFIX = 'maxma_turns_'

/** 会话时间字段既可能是毫秒数（活会话）也可能是 ISO（磁盘历史），统一成毫秒。 */
function toMillis(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Date.parse(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : 0
}

/** @/lib/toast 在旧工程里的全局反馈通道：派发语义正确的 toast 事件。 */
function showError(message: string): void {
  window.dispatchEvent(new CustomEvent('maxma:toast', {
    detail: { message, level: 'error' },
  }))
}

/** 会话创建/恢复响应里携带的引擎诊断与模型回退提示。 */
function reportSessionDiagnostics(result: {
  diagnostics?: Array<{ type: 'info' | 'warning' | 'error'; message: string }>
  model_fallback?: string | null
}): void {
  for (const diagnostic of result.diagnostics ?? []) {
    const level = diagnostic.type === 'error'
      ? 'error'
      : diagnostic.type === 'warning' ? 'warning' : 'info'
    const message = diagnostic.message.length > 240
      ? `${diagnostic.message.slice(0, 240)}…`
      : diagnostic.message
    showToast(`[引擎] ${message}`, level)
  }
  if (result.model_fallback) {
    showToast(`[模型回退] ${result.model_fallback}`, 'warning')
  }
}

/**
 * 会话删除时断开被删会话的 WS、移除其本地 turns 缓存，并通知内存缓存失效。
 * 通过 `useChatStore.getState()`（而非 hook 调用）在非组件环境访问 store；
 * 以防御式可选调用解耦 chat store 的具体方法名。
 */
function invalidateChatSession(sid: string): void {
  try {
    const chat = useChatStore.getState() as unknown as Record<string, unknown>
    const disconnect = chat.disconnectChannel
    const remove = chat.removeTurnsFromStorage
    if (typeof disconnect === 'function') (disconnect as (id: string) => void)(sid)
    if (typeof remove === 'function') (remove as (id: string) => void)(sid)
  } catch {
    /* chat store 未就绪时静默，不阻断会话删除 */
  }
  // EXT-UI-002：扩展状态/挂件/编辑器预填按会话存储，删除会话时一并回收。
  useExtensionUiStore.getState().clearSession(sid)
  useSessionRuntimeStore.getState().clear(sid)
  // PERF-CACHE-LEAK-001：释放内存 turnsCache（通过事件通知，避免循环依赖）
  window.dispatchEvent(new CustomEvent('maxma:turnscache-invalidate', { detail: { sid } }))
}

interface SessionState {
  sessionId: string
  sessions: SessionInfo[]
  /** 后端未显式选择工作区时使用的默认目录。 */
  defaultCwd: string
  /** 历史抽屉当前的服务端搜索词（空串 = 不过滤）。 */
  historyQuery: string
  /** 后端还有更早的磁盘会话可分页（S3）。 */
  historyHasMore: boolean
  historyLoading: boolean
  initIfNeeded: (retries?: number, delayMs?: number) => Promise<boolean>
  refreshSessions: (query?: string) => Promise<void>
  setHistoryQuery: (query: string) => Promise<void>
  loadMoreHistory: () => Promise<void>
  createSession: (cwd?: string | null) => Promise<void>
  /**
   * 在指定工作区开启对话：当前会话为空时原地替换，已有内容时保留原会话并新建。
   * cwd=null 明确使用应用默认目录；省略/undefined 不由该入口使用。
   */
  bindWorkspace: (cwd: string | null) => Promise<WorkspaceBindResult | null>
  switchSession: (id: string, onError?: (reason: string) => void) => Promise<void>
  deleteSession: (id: string) => Promise<void>
  batchDelete: (ids: string[]) => Promise<void>
  clearTempSessions: () => Promise<void>
}

export const useSessionStore = create<SessionState>()((set, get) => {
  let _initialized = false
  let _initPromise: Promise<boolean> | null = null

  async function initIfNeeded(retries = 5, delayMs = 1000): Promise<boolean> {
    if (_initialized) return true
    if (_initPromise) return _initPromise

    const promise = (async () => {
      for (let attempt = 1; attempt <= retries; attempt++) {
        try {
          // 先拉取会话列表判断本地存储的会话是否仍存在，
          // 避免用 getSession 探针——会话被 TTL 清理后探针会 404，
          // 在控制台留下红色报错噪音。refreshSessions 失败会抛错，由外层 catch 重试。
          await refreshSessions()
          const stored = safeGetItem(STORAGE_KEY)
          const storedEntry = stored ? get().sessions.find(s => s.session_id === stored) : undefined
          if (stored && storedEntry) {
            // 重启后的历史会话：先接回内核，WS 才有东西可连。
            if (storedEntry.persisted) {
              try {
                await api.resumeSession(stored)
                await refreshSessions()
              } catch (err) {
                log.warn('resume stored session failed, starting a new one:', err)
                await _createSession()
                await refreshSessions()
                cleanupOrphanedCaches()
                _initialized = true
                return true
              }
            }
            set({ sessionId: stored })
          } else if (get().sessions.length > 0) {
            // 没有可用的本地记录（首次启动 / 桌面端每次随机端口导致 origin 变化
            // → localStorage 失效）：默认续上最近一次对话，而不是新建空会话。
            // 用户想要新会话点「新建」即可；这样重启至少看得见上次聊到哪。
            const latest = get().sessions[0]!
            if (latest.persisted) {
              try {
                await api.resumeSession(latest.session_id)
                await refreshSessions()
              } catch (err) {
                log.warn('resume latest persisted session failed:', err)
              }
            }
            set({ sessionId: latest.session_id })
            safeSetItem(STORAGE_KEY, latest.session_id)
          } else {
            await _createSession()
            await refreshSessions()
          }
          cleanupOrphanedCaches()
          _initialized = true
          return true
        } catch (e) {
          log.error(`init failed (attempt ${attempt}/${retries}), retrying in ${delayMs}ms:`, e)
          _initialized = false
          if (attempt < retries) {
            await new Promise(r => setTimeout(r, delayMs))
            delayMs *= 1.5 // 指数退避
          } else {
            log.error('init failed after all retries')
          }
        }
      }
      return false
    })()

    _initPromise = promise
    try {
      return await promise
    } finally {
      if (_initPromise === promise) _initPromise = null
    }
  }

  const _refreshInFlight = new Map<string, Promise<void>>()
  /** 当前搜索词下，已经拉取的历史条目原始条数（用于 offset）。 */
  let _historyOffset = 0

  async function refreshSessions(query?: string): Promise<void> {
    const q = (query ?? get().historyQuery).trim()
    // SESSION-REFRESH-RACE-001：同关键词 in-flight 去重；不同关键词各自请求，
    // 旧请求回来后若搜索词已变则丢弃，避免搜索结果被慢请求覆盖。
    const existing = _refreshInFlight.get(q)
    if (existing) return existing
    set({ historyLoading: true })
    const promise = (async () => {
      try {
        // 活会话来自内核内存表，历史会话来自磁盘——两边合并成一个列表。
        // 历史请求失败不阻断：至少把本进程里活着的会话显示出来。
        const [live, history] = await Promise.all([
          api.listSessions(),
          api.listSessionHistory(50, 0, q).catch((err) => {
            log.warn('listSessionHistory failed, showing live sessions only:', err)
            return null
          }),
        ])
        if (get().historyQuery.trim() !== q) return
        const liveIds = new Set(live.sessions.map((s) => s.session_id))
        const persisted = (history?.sessions ?? [])
          .filter((h) => !liveIds.has(h.session_id))
          .map((h) => ({
            session_id: h.session_id,
            message_count: h.message_count,
            created_at: h.created_at,
            last_active: toMillis(h.updated_at),
            preview: h.preview,
            name: h.name,
            cwd: h.cwd,
            persisted: true,
            active: false,
            is_subagent: false,
          } satisfies SessionInfo))
          .sort((a, b) => (b.last_active ?? 0) - (a.last_active ?? 0))
        _historyOffset = history?.sessions.length ?? 0
        set({
          sessions: [
            ...live.sessions.map((s) => ({ ...s, active: true })),
            ...persisted,
          ],
          defaultCwd: live.default_cwd ?? get().defaultCwd,
          historyHasMore: history?.has_more === true,
          historyLoading: false,
        })
      } catch (e) {
        if (get().historyQuery.trim() === q) set({ historyLoading: false })
        throw e
      } finally {
        _refreshInFlight.delete(q)
      }
    })()
    _refreshInFlight.set(q, promise)
    return promise
  }

  async function setHistoryQuery(query: string): Promise<void> {
    const next = query.trim()
    if (next === get().historyQuery) return
    set({ historyQuery: next, historyHasMore: false })
    await refreshSessions(next)
  }

  async function loadMoreHistory(): Promise<void> {
    const { historyQuery, historyHasMore, historyLoading } = get()
    if (!historyHasMore || historyLoading) return
    const q = historyQuery.trim()
    const offset = _historyOffset
    set({ historyLoading: true })
    try {
      const history = await api.listSessionHistory(50, offset, q)
      if (get().historyQuery.trim() !== q) return
      const existingIds = new Set(get().sessions.map((s) => s.session_id))
      const newItems = history.sessions
        .filter((h) => !existingIds.has(h.session_id))
        .map((h) => ({
          session_id: h.session_id,
          message_count: h.message_count,
          created_at: h.created_at,
          last_active: toMillis(h.updated_at),
          preview: h.preview,
          name: h.name,
          cwd: h.cwd,
          persisted: true,
          active: false,
          is_subagent: false,
        } satisfies SessionInfo))
      _historyOffset = offset + history.sessions.length
      set({
        sessions: [...get().sessions, ...newItems],
        historyHasMore: history.has_more === true && history.sessions.length > 0,
        historyLoading: false,
      })
    } catch (e) {
      log.warn('loadMoreHistory failed:', e)
      if (get().historyQuery.trim() === q) set({ historyLoading: false })
    }
  }

  async function _createSession(cwd?: string | null) {
    const res = await api.createSession(cwd)
    reportSessionDiagnostics(res)
    set({ sessionId: res.session_id })
    // COMPAT-STORAGE-001：存储不可用时静默降级
    safeSetItem(STORAGE_KEY, res.session_id)
    return res
  }

  // UX-CREATE-DEDUP-001：创建请求在途标记（防连点）
  let _createInFlight = false

  async function createSession(cwd?: string | null) {
    // UX-CREATE-DEDUP-001：新建会话防连点（快速双击会创建一串空会话）
    if (_createInFlight) return
    _createInFlight = true
    try {
      await _createSession(cwd)
      await refreshSessions().catch((err) => log.warn('refreshSessions after create failed:', err))
    } finally {
      _createInFlight = false
    }
  }

  async function bindWorkspace(cwd: string | null): Promise<WorkspaceBindResult | null> {
    if (_createInFlight) return null
    _createInFlight = true
    const previousSessionId = get().sessionId
    const previous = get().sessions.find((session) => session.session_id === previousSessionId)
    const channel = previousSessionId ? useChatStore.getState().channels.get(previousSessionId) : undefined
    const streaming = Boolean(channel?.isStreaming || channel?.currentTurn)
    const hasMessages = (previous?.message_count ?? 0) > 0
      || Boolean(channel?.turns.length)
      || Boolean(channel?.currentTurn)
    const replacedEmpty = Boolean(previousSessionId && !hasMessages && !streaming)
    try {
      const replacingEmpty = Boolean(previousSessionId && replacedEmpty)
      const res = replacingEmpty ? await api.createSession(cwd) : await _createSession(cwd)
      if (replacingEmpty && previousSessionId) {
        // 先原地替换空会话的标签再切 sessionId：否则标签栏会把新会话当成第 4 个，
        // 把另一个标签挤掉并弹出与本次切换无关的「已收起」提示。
        reportSessionDiagnostics(res)
        useSessionTabs.getState().replace(previousSessionId, res.session_id)
        set({ sessionId: res.session_id })
        safeSetItem(STORAGE_KEY, res.session_id)
      } else {
        useSessionTabs.getState().open(res.session_id)
      }
      // 先刷新一次，让输入框下方的选择器立即读到新会话的真实 cwd。
      await refreshSessions().catch((err) => log.warn('refreshSessions after workspace bind failed:', err))
      if (previousSessionId && previousSessionId !== res.session_id && replacedEmpty) {
        try {
          await api.deleteSession(previousSessionId)
          invalidateChatSession(previousSessionId)
          useSessionTabs.getState().closeMany([previousSessionId])
          await refreshSessions().catch((err) => log.warn('refreshSessions after empty session cleanup failed:', err))
        } catch (err) {
          log.warn('delete replaced empty session failed:', err)
        }
      }
      return {
        sessionId: res.session_id,
        cwd: res.cwd ?? '',
        replacedEmpty,
        previousSessionId,
      }
    } finally {
      _createInFlight = false
    }
  }

  async function switchSession(id: string, onError?: (reason: string) => void) {
    const target = get().sessions.find(s => s.session_id === id)
    if (target?.persisted) {
      try {
        const resumed = await api.resumeSession(id)
        reportSessionDiagnostics(resumed)
        await refreshSessions()
      } catch (e) {
        log.warn('resumeSession failed:', e)
        const reason = e instanceof Error ? e.message : String(e)
        if (onError) onError(reason)
        else showError('恢复历史会话失败: ' + reason)
        return
      }
    }
    set({ sessionId: id })
    safeSetItem(STORAGE_KEY, id)
  }

  async function deleteSession(id: string) {
    try {
      await api.deleteSession(id)
    } catch (e) {
      log.warn('deleteSession failed:', e)
      // UX-FEEDBACK-001：删除失败必须可见
      showError('删除会话失败: ' + (e instanceof Error ? e.message : String(e)))
      return
    }
    // 修复 DELETE-SESSION-001：先断开被删会话的 WS（终止后台 agent 任务、
    // 防止事件继续到达把已删缓存重新写回），再删缓存。
    invalidateChatSession(id)
    // 标签栏只认 id：不在这里收掉，删完会留一条点上去只得到空白的死标签。
    useSessionTabs.getState().closeMany([id])
    if (get().sessionId === id) {
      await refreshSessions().catch((err) => log.warn('refreshSessions after delete failed:', err))
      // 兜底优先选主会话——subagent 会话是只读的，不应被自动切入
      const fallback = get().sessions.find((s) => !s.is_subagent) ?? get().sessions[0]
      if (fallback) {
        await switchSession(fallback.session_id)
      } else {
        await createSession()
      }
    } else {
      await refreshSessions().catch((err) => log.warn('refreshSessions after delete failed:', err))
    }
  }

  async function batchDelete(ids: string[]) {
    if (!ids.length) return
    try {
      await api.batchDeleteSessions(ids)
    } catch (e) {
      log.warn('batchDelete failed:', e)
      // UX-FEEDBACK-001：批量删除失败给出可见反馈
      showError('批量删除失败: ' + (e instanceof Error ? e.message : String(e)))
      return
    }
    ids.forEach((id) => {
      // 修复 DELETE-SESSION-001：批量删除同样先断开再删缓存
      invalidateChatSession(id)
    })
    useSessionTabs.getState().closeMany(ids)
    // 若当前会话被删，切到剩余第一个主会话（subagent 只读，不自动切入）
    if (get().sessionId && ids.includes(get().sessionId)) {
      await refreshSessions().catch((err) => log.warn('refreshSessions after batchDelete failed:', err))
      const fallback = get().sessions.find((s) => !s.is_subagent) ?? get().sessions[0]
      if (fallback) {
        await switchSession(fallback.session_id)
      } else {
        await createSession()
      }
    } else {
      await refreshSessions().catch((err) => log.warn('refreshSessions after batchDelete failed:', err))
    }
  }

  async function clearTempSessions() {
    try {
      await api.clearTempSessions()
    } catch (e) {
      log.warn('clearTempSessions failed:', e)
      return
    }
    await refreshSessions().catch((err) => log.warn('refreshSessions after clearTemp failed:', err))
    // 临时会话被清掉了，标签栏里对应的那几条也一样不能留。
    useSessionTabs.getState().closeMissing(get().sessions.map((s) => s.session_id))
    if (get().sessionId && !get().sessions.some((s) => s.session_id === get().sessionId)) {
      const fallback = get().sessions.find((s) => !s.is_subagent) ?? get().sessions[0]
      if (fallback) {
        await switchSession(fallback.session_id)
      } else {
        await createSession()
      }
    }
  }

  function cleanupOrphanedCaches() {
    const validIds = new Set(get().sessions.map((s) => s.session_id))
    // 防御：sessions 为空时（可能是后端不可用或 refreshSessions 失败），
    // 不清空缓存，避免后端短暂不可用时丢失所有会话历史
    if (validIds.size === 0) {
      log.warn('cleanupOrphanedCaches: sessions 列表为空，跳过清理（可能是后端不可用）')
      return
    }
    // 先收集要删除的 key，再统一删除。直接在遍历中 removeItem 会导致
    // localStorage 索引位移，连续的孤儿缓存会被跳过（每隔一个漏删一个）。
    const keysToRemove: string[] = []
    for (const key of safeKeys()) {
      if (key.startsWith(TURNS_KEY_PREFIX)) {
        const sid = key.slice(TURNS_KEY_PREFIX.length)
        if (sid && !validIds.has(sid)) keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      safeRemoveItem(key)
    }
  }

  return {
    sessionId: '',
    sessions: [],
    defaultCwd: '',
    historyQuery: '',
    historyHasMore: false,
    historyLoading: false,
    initIfNeeded,
    refreshSessions,
    setHistoryQuery,
    loadMoreHistory,
    createSession,
    bindWorkspace,
    switchSession,
    deleteSession,
    batchDelete,
    clearTempSessions,
  }
})

// MULTI-WINDOW-001：跨窗口会话同步。storage 事件只由"其他窗口"的写入触发
// （本窗口写入不会收到自身事件），窗口 B 切换会话后，窗口 A 的 sessionId
// 随之切换。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return
    const current = useSessionStore.getState()
    if (event.newValue !== current.sessionId) {
      log.debug(`另一窗口切换会话: "${current.sessionId}" → "${event.newValue}"`)
      useSessionStore.setState({ sessionId: event.newValue })
    }
  })
}
