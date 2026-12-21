import { create } from 'zustand'
import { api, getToken, ensureTokenLoaded } from '@/api'
import { getBackendOrigin } from '@/utils/env'
import { createLogger } from '@/utils/logger'
import type { ActivityRecord, ActivityStatsResponse } from '@/types'

const log = createLogger('activity')

type ActivityStats = ActivityStatsResponse | Record<string, unknown>
type ConnectionState = 'connecting' | 'online' | 'offline'

/**
 * 简易 SSE 行读取器。将 ReadableStream<Uint8Array> 按 \n 分割成行，
 * 通过 onLine 回调逐行返回，完全遵循 SSE 协议（text/event-stream）的行格式。
 * 使用 TextDecoder 处理流式 UTF-8 分片，保证中文等多字节字符不被截断。
 */
function createSSELineReader(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onLine: (line: string) => void,
  onDone: () => void,
  onError: (err: unknown) => void,
) {
  const decoder = new TextDecoder()
  let buffer = ''

  function pump(): Promise<void> {
    return reader.read().then(({ done, value }) => {
      if (done) { onDone(); return }
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      // 最后一个元素可能是不完整的行，保留到下次
      buffer = lines.pop() ?? ''
      for (const line of lines) onLine(line)
      return pump()
    }).catch(onError)
  }

  void pump()
}

/** 实时缓冲上限（SSE 推送与轮询快照的窗口）。 */
const LIVE_LIMIT = 500
/** 叠加了「加载更早」的历史后允许的总条数。 */
const HISTORY_LIMIT = 2500

/** 合并事件缓冲：按时间升序、默认上限 500 条。纯函数便于单测，store 与 SSE 共用。 */
export function mergeActivityRecords(
  prev: ActivityRecord[],
  pending: ActivityRecord[],
  limit: number = LIVE_LIMIT,
): ActivityRecord[] {
  if (pending.length === 0) return prev
  const records = [...prev, ...pending]
  return records.length > limit ? records.slice(-limit) : records
}

interface ActivityState {
  records: ActivityRecord[]
  stats: ActivityStats
  lastEventAt: number | null
  /** 三态连接状态：UI 只读这一个，connected/connecting 是它的内部输入。 */
  connectionState: ConnectionState
  /** 拉取失败的原因。此前失败只写日志，页面显示「还没有记录」，与真实故障无法区分。 */
  loadError: string | null
  /** 「加载更早」失败的原因：与实时拉取的错误分开，才能重试对应的那一个。 */
  historyError: string | null
  /** 是否还有更早的历史可加载（内存缓冲之外的数据库记录）。 */
  hasMoreHistory: boolean
  loadingHistory: boolean
  /** 已从历史加载的条数：决定缓冲上限（有历史时不再按 500 截断）。 */
  historyLoaded: number
  fetchRecent: (limit?: number) => Promise<void>
  fetchStats: () => Promise<void>
  loadOlderHistory: () => Promise<void>
  startStream: () => void
  stopStream: () => void
  clear: () => Promise<void>
}

export const useActivityStore = create<ActivityState>()((set, get) => {
  let abortController: AbortController | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let _intentionalClose = false
  // 修复 RACE-001：连接代数。每次 _connect 递增；旧连接被清理 abort 后，
  // 其 catch 若发现代数已落后（startStream 已发起新连接），直接静默放弃。
  let _connectGeneration = 0
  // 重连退避间隔（ms）。必须是 store 级变量：连接成功时重置。
  let reconnectDelay = 1000

  function setConn(connected: boolean, connecting: boolean) {
    set({ connectionState: connected ? 'online' : connecting ? 'connecting' : 'offline' })
  }

  async function fetchRecent(limit = 100) {
    try {
      const data = await api.getActivityRecent(limit)
      _flushActivity() // 快照到达前先并入缓冲，避免覆盖未落库事件
      const snapshot = data.records || []
      const stamps = snapshot.map((r) => r.timestamp ?? 0)
      // ACTIVITY-MERGE-001：快照全量替换会覆盖 SSE push 的新记录——
      // 合并策略：保留本地时间戳晚于快照最新时间的记录，与快照按时间升序合并去重。
      const snapshotLatest = stamps.length > 0 ? Math.max(...stamps) : 0
      const snapshotEarliest = stamps.length > 0 ? Math.min(...stamps) : Number.POSITIVE_INFINITY
      const prev = get().records
      const localNewer = prev.filter((r) => (r.timestamp ?? 0) > snapshotLatest)
      // 早于快照窗口的记录是用户点「加载更早」取回来的历史：
      // 此前这里只保留 localNewer，轮询一次就把历史全抹掉。
      const older = prev.filter((r) => (r.timestamp ?? 0) < snapshotEarliest)
      const seen = new Set<string>()
      const merged = [...older, ...localNewer, ...snapshot].filter((r) => {
        const key = `${r.timestamp}-${r.category}-${r.event_type}-${r.session_id}-${r.tool_name}-${r.message}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      const cap = Math.min(HISTORY_LIMIT, LIVE_LIMIT + older.length)
      set({ records: merged.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0)).slice(-cap), loadError: null })
    } catch (e) {
      // 失败要能被用户看见：此前只 log.error，页面显示「还没有活动记录」，
      // 用户无法区分「真的没有」和「读取失败」。
      log.error('Failed to fetch activity:', e)
      set({ loadError: e instanceof Error ? e.message : String(e) })
    }
  }

  /**
   * 加载更早的历史记录（从数据库读）。
   *
   * 内存缓冲只有 500/1000 条，想看更早的必须走 /activity/history。
   * 用当前最早一条的时间戳作游标，避免重复或漏读。
   */
  async function loadOlderHistory() {
    const state = get()
    if (state.loadingHistory || !state.hasMoreHistory) return
    const oldest = state.records.length > 0
      ? Math.min(...state.records.map((r) => r.timestamp ?? 0))
      : undefined
    set({ loadingHistory: true, historyError: null })
    try {
      const data = await api.getActivityHistory({
        limit: 100,
        ...(oldest !== undefined && oldest > 0 ? { before: oldest } : {}),
      })
      // await 之后重新取当前记录：请求在途时 SSE 或轮询可能已经写入新记录，
      // 用发起前的快照合并会把它们覆盖掉。
      const current = get().records
      const seen = new Set(current.map((r) => `${r.timestamp}-${r.category}-${r.event_type}-${r.session_id}-${r.tool_name}-${r.message}`))
      const fresh = (data.records ?? []).filter((r) => {
        const key = `${r.timestamp}-${r.category}-${r.event_type}-${r.session_id}-${r.tool_name}-${r.message}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      const merged = [...fresh, ...current]
        .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
        .slice(-HISTORY_LIMIT)
      set({
        records: merged,
        hasMoreHistory: data.hasMore ?? false,
        loadingHistory: false,
        historyLoaded: get().historyLoaded + fresh.length,
        historyError: null,
      })
    } catch (e) {
      log.error('Failed to load activity history:', e)
      set({
        loadingHistory: false,
        historyError: e instanceof Error ? e.message : String(e),
      })
    }
  }

  async function fetchStats() {
    try {
      set({ stats: await api.getActivityStats() })
    } catch (e) {
      log.error('Failed to fetch activity stats:', e)
    }
  }

  /** SSE 事件缓冲区：当前正在累积的 event 行和 data 行 */
  let _currentEventType = ''
  let _currentData = ''

  /** 事件批量缓冲：密集 SSE 时逐条 set 会逐条重渲染，合并到 100ms 一次。 */
  let _pendingRecords: ActivityRecord[] = []
  let _flushTimer: ReturnType<typeof setTimeout> | null = null

  function _flushActivity() {
    if (_flushTimer) {
      clearTimeout(_flushTimer)
      _flushTimer = null
    }
    if (_pendingRecords.length === 0) return
    const pending = _pendingRecords
    _pendingRecords = []
    set((s) => ({
      records: mergeActivityRecords(s.records, pending, s.historyLoaded > 0 ? HISTORY_LIMIT : LIVE_LIMIT),
      lastEventAt: Date.now(),
    }))
  }

  function _scheduleActivityFlush() {
    if (_flushTimer) return
    _flushTimer = setTimeout(_flushActivity, 100)
  }

  function _resetSSEBuffer() {
    _currentEventType = ''
    _currentData = ''
  }

  /** 处理一行 SSE 协议文本 */
  function _processSSELine(line: string) {
    if (line.startsWith('event: ')) {
      _currentEventType = line.slice(7).trim()
    } else if (line.startsWith('data: ')) {
      _currentData += line.slice(6)
    } else if (line === '' && _currentData) {
      // 空行 = 事件分隔符 → 派发
      if (_currentEventType === 'activity') {
        try {
          const record = JSON.parse(_currentData) as ActivityRecord
          _pendingRecords.push(record)
          _scheduleActivityFlush()
        } catch { /* noop */ }
      }
      _resetSSEBuffer()
    }
    // 以 ':' 开头的行是注释，SSE 规范要求忽略
  }

  async function _connect() {
    if (_intentionalClose) return
    const gen = ++_connectGeneration
    setConn(false, true)
    // 本次连接专用的控制器与超时器：定时器回调读共享的 abortController 会打到
    // 之后新建的连接（旧定时器没在 fetch 失败时清掉，15s 后把新连接掐断）。
    const controller = new AbortController()
    let timeoutId: ReturnType<typeof setTimeout> | null = null

    try {
      const base = getBackendOrigin()
      abortController = controller

      // 15s 超时：覆盖 ensureTokenLoaded + fetch 全过程
      timeoutId = setTimeout(() => controller.abort(), 15000)

      // 确保 Token 已加载
      await ensureTokenLoaded()

      // 再次读取 token（ensureTokenLoaded 可能更新了它）
      const tokenToUse = getToken()

      // 同源页面（后端托管 web/dist / Electron 加载后端 origin），原生 fetch 即可；
      // getBackendOrigin() 恒为空串，拼接结果是页面 origin 下的相对路径。
      const response = await fetch(`${base}/api/activity/stream`, {
        headers: tokenToUse ? { 'X-Maxma-Token': tokenToUse } : undefined,
        signal: controller.signal,
      })
      if (timeoutId) clearTimeout(timeoutId)

      if (!response.ok) {
        throw new Error(`SSE connection failed: ${response.status}`)
      }

      const body = response.body
      if (!body) {
        throw new Error('SSE response body is null — browser may not support ReadableStream')
      }

      _resetSSEBuffer()
      const reader = body.getReader()

      // 硬超时兜底：20s 内未收到任何 SSE 事件行，主动断开降级到轮询。
      let _streamActive = false
      const streamTimeoutId = setTimeout(() => {
        if (!_streamActive) {
          log.warn('[activity] stream idle timeout (20s) — falling back to polling')
          reader.cancel().catch(() => {})
          _onDisconnect()
        }
      }, 20000)

      setConn(true, false)
      reconnectDelay = 1000 // 连接成功，重置退避间隔
      // 修复 RACE-001：成功路径必须清理挂起的重连定时器。
      clearInterval(pollTimer!)
      pollTimer = null
      clearTimeout(reconnectTimer!)
      reconnectTimer = null

      const wrappedOnLine = (line: string) => {
        if (!_streamActive) _streamActive = true // 收到首行数据，取消 idle 超时
        _processSSELine(line)
      }

      createSSELineReader(
        reader,
        (line) => wrappedOnLine(line),
        () => { clearTimeout(streamTimeoutId); /* stream ended */ _onDisconnect(); },
        (err) => {
          clearTimeout(streamTimeoutId)
          if (err instanceof DOMException && err.name === 'AbortError') return
          _onDisconnect()
        },
      )
    } catch (err) {
      // 无论成功失败都清掉连接超时器：fetch 失败时它若留着，15 秒后会
      // abort 掉之后新建的连接。
      if (timeoutId) clearTimeout(timeoutId)
      // 超时 abort = 连接失败，走降级轮询；主动 stopStream/startStream 清理的
      // abort 静默忽略。判断依据：代数落后（已有新连接接管）或主动关闭标志。
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (_intentionalClose || gen !== _connectGeneration) return
        _onDisconnect()
        return
      }
      if (_intentionalClose || gen !== _connectGeneration) return
      _onDisconnect()
    }
  }

  function _onDisconnect() {
    if (_intentionalClose) return
    setConn(false, false)

    // 进入降级轮询
    if (!pollTimer) {
      pollTimer = setInterval(() => void fetchRecent(100), 5000)
    }

    // 尝试重连（指数退避：1s → 2s → 4s → 8s，最长 30s）。
    function tryReconnect() {
      if (_intentionalClose) return
      clearTimeout(reconnectTimer!)
      reconnectTimer = setTimeout(() => {
        if (_intentionalClose) return
        // 如果轮询还在运行，先清理
        clearInterval(pollTimer!)
        pollTimer = null
        void _connect()
      }, reconnectDelay)
      reconnectDelay = Math.min(reconnectDelay * 2, 30000)
    }
    tryReconnect()
  }

  function startStream() {
    // 清理旧连接
    _intentionalClose = false
    if (abortController) {
      abortController.abort()
      abortController = null
    }
    clearTimeout(reconnectTimer!)
    reconnectTimer = null
    clearInterval(pollTimer!)
    pollTimer = null
    void _connect()
  }

  function stopStream() {
    _intentionalClose = true
    _flushActivity() // 离开页面前把缓冲落进状态，别丢最后 100ms 的事件
    if (abortController) {
      abortController.abort()
      abortController = null
    }
    clearTimeout(reconnectTimer!)
    reconnectTimer = null
    clearInterval(pollTimer!)
    pollTimer = null
    setConn(false, false)
  }

  async function clear() {
    _flushActivity()
    try {
      await api.clearActivity()
      set({
        records: [],
        lastEventAt: null,
        historyLoaded: 0,
        hasMoreHistory: true,
        historyError: null,
      })
    } catch (e) {
      // 清空失败（例如库被占用）要显示出来：此前只写日志，内存已清但库里还在，
      // 刷新后记录全回来，用户不知道发生了什么。
      log.error('Failed to clear activity:', e)
      set({ loadError: e instanceof Error ? e.message : String(e) })
    }
  }

  return {
    records: [],
    stats: {},
    lastEventAt: null,
    // 三态视觉反馈：初始 connecting 让首屏 UI 不显示「离线」误导 Novice。
    connectionState: 'connecting',
    loadError: null,
    historyError: null,
    hasMoreHistory: true,
    loadingHistory: false,
    historyLoaded: 0,
    fetchRecent,
    fetchStats,
    loadOlderHistory,
    startStream,
    stopStream,
    clear,
  }
})
