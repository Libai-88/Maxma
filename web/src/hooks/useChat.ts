import type { ChatTurn, ClientMessage, CompactionReason, ServerEvent, TaskBriefMessage } from '@/types'
import { normalizeContextUsage, useChatStore } from '@/stores/chat'
import { useEffect, useRef } from 'react'
import { buildFlatMessage, buildTimestamp } from '@/utils/references'
import type { ParsedRef } from '@/utils/references'
import { api } from '@/api'
import { generateUUID } from '@/utils/env'
import { createLogger } from '@/utils/logger'
import { chatSessionAliveCache } from '@/hooks/sessionAliveCache'
import { handleSessionEvent } from './chat/sessionEvents'
import { handleTurnEvent } from './chat/turnEvents'
import { recapTouch } from './chat/recap'
import { useExtensionUiStore } from '@/stores/extensionUi'
import {
  disconnectSession,
  flushPersistTurns,
  getChatStore,
  getOrCreateChannel,
  hydrateTurnStickers,
  markFailedTurn,
  reconcileTurnsWithBackend,
  refreshSessions,
  saveTurnsToStorage,
  touch,
  turnsCache,
  type SessionChannel,
} from './chat/turnStore'
import { isValidSessionId, backendMessagesToTurns } from '@/hooks/chatTurns'
import { foreignTurnTransition } from '@/lib/foreignTurn'

const log = createLogger('chat')

/**
 * 路由切走不等于任务结束：进行中的回合延迟断 WS，回来就取消；
 * 真正关标签页时 pagehide 立即 flush，避免留孤儿 agent。
 */
const DISCONNECT_GRACE_MS = 60_000
const pendingDisconnects = new Map<string, ReturnType<typeof setTimeout>>()

function cancelPendingDisconnect(sid: string): void {
  const timer = pendingDisconnects.get(sid)
  if (timer) {
    clearTimeout(timer)
    pendingDisconnects.delete(sid)
  }
}

function scheduleDisconnect(sid: string): void {
  cancelPendingDisconnect(sid)
  const ch = getChatStore().channels.get(sid)
  if (!ch?.isStreaming && !ch?.isAwaitingUser) {
    disconnectSession(sid)
    return
  }
  pendingDisconnects.set(sid, setTimeout(() => {
    pendingDisconnects.delete(sid)
    disconnectSession(sid)
  }, DISCONNECT_GRACE_MS))
}

function flushPendingDisconnects(): void {
  for (const sid of pendingDisconnects.keys()) disconnectSession(sid)
  pendingDisconnects.clear()
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPendingDisconnects)
}

/** WS-EVENT-SINK-001：未知入站事件类型的告警去重集合（每种类型只警告一次）。 */
// 事件登记表与未知事件告警已抽到 hooks/chat/eventRegistry.ts（体量棘轮）。
// 这里 re-export，permission-mode-contract.test.ts 对 useChat.ts 的源码断言仍成立。
export {
  SERVER_EVENT_HANDLER_TYPES,
  warnUnknownInboundEvent,
} from './chat/eventRegistry'

/** GAP-A3-001：轮次完成系统通知——仅窗口后台时弹出（前台应用内 UI 已足够）。
 *  预览剥离 markdown 符号后截断，避免系统通知里出现 `#`/`*` 噪音。 */

// ── 会话闲置回顾（GAP-B3-001） ──
// OMP 的 recap 触发器在 TUI 层，Maxma 在应用层实现：
// 轮次完成后开始计时（recap.idleSeconds），期间无任何用户活动（发送/
// 审批/取消）则触发一次回顾（后端 session_recap RPC，基于会话自身上下文），
// 结果以系统消息展示在会话内。任何活动都会重置计时；流式/审批中不触发。
// 闲置回顾已抽到 hooks/chat/recap.ts（体量棘轮）。
// recapTouch 保持 re-export：useChat 的调用方（send/审批/取消）用它重置计时。
export { recapTouch } from './chat/recap'
export { disconnectSession, flushAllTurnsOnPageLeave, invalidateTurnsCache } from './chat/turnStore'

/** 追踪 useChat 实例打开过的会话通道，用于组件卸载时清理孤儿 WS（模块级）。
 *  子会话（sub_session）概念已随 pi 的子 Agent 方案删除，这里只剩普通会话。 */
const _childSessionIds = new Set<string>()

/** 正在从后端加载历史的会话 ID 集合（RACE-002 in-flight 去重）。 */
const _historyLoadingSids = new Set<string>()

// TIME_SUFFIX_RE / migrateLegacyTurn 已抽到 hooks/chatTurns.ts（可单测的纯函数层）

// ── 轮次缓存 / 持久化 / 后端校准 ─────────────────────────
// 已抽到 hooks/chat/turnStore.ts（体量棘轮）。状态与操作它的函数同文件，
// 这里只 import 函数，不导出变量——变量若被两处 import 就是两份缓存。
// 公开面（disconnectSession / invalidateTurnsCache / flushAllTurnsOnPageLeave）
// 在文件头部 re-export，调用方路径不变。

// ── WebSocket 生命周期（每 Session 独立管理） ──────────────

// isValidSessionId / getReconnectDelay 已抽到 hooks/chatTurns.ts

// ── WebSocket 生命周期（每 Session 独立管理） ──────────────

// isValidSessionId / getReconnectDelay 已抽到 hooks/chatTurns.ts

// ── WebSocket 生命周期 ────────────────────────────────────
// 已抽到 hooks/chat/sessionConnection.ts（体量棘轮）。事件处理以 onEvent 注入，
// 连接层不认识事件语义——依赖方向保持单向。

export { connectSession, ensureConnected, sendClientMessage } from './chat/sessionConnection'
import { MAX_RECONNECT_ATTEMPTS, TURN_WATCHDOG_MS, ensureConnected, sendClientMessage } from './chat/sessionConnection'

// ── 事件路由 ──────────────────────────────────────────────



export function handleEventForChannel(sid: string, event: ServerEvent) {
  touch()

  // 会话级事件（心跳/用量/目标/档位/队列/扩展 UI/记忆回执）在这里一次性处理。
  // 它们不依赖 currentTurn——空闲时也必须生效，所以必须在下面的 turn 守卫之前。
  const ch = getChatStore().channels.get(sid)
  if (!ch) return

  // 别的窗口发起的回合：事件会广播到这里，但本地没有 currentTurn。
  // 不标记的话这个窗口看起来完全空闲——用户会在"以为没在跑"时发第二条
  // （后端回 BUSY，旧版还会广播出去把对方那一轮终结）。
  const transition = foreignTurnTransition(event.type, ch.currentTurn != null)
  if (transition === 'start' && !ch.foreignTurnActive) {
    ch.foreignTurnActive = true
    touch()
  } else if (transition === 'stop' && ch.foreignTurnActive) {
    ch.foreignTurnActive = false
    touch()
  }

  if (handleSessionEvent(sid, event, ch)) return

  handleTurnEvent(sid, event, ch)
}

// ── useChat hook ───────────────────────────────────────────

export function useChat(sessionId: string) {
  const sidRef = useRef(sessionId || '__pending__')
  sidRef.current = sessionId || '__pending__'
  // 并行会话期间同一 hook 实例可能连过多个 session；卸载时要全部断开，
  // 否则离开对话页后后台会话的 WS 会泄漏。
  const seenSessionsRef = useRef(new Set<string>())
  // 与旧实现同名同形：getter 形态让下方所有 `activeChannel.value` 引用零改动。
  const activeChannel = { get value() { return getOrCreateChannel(sidRef.current) } }
  // 订阅版本号：通道对象可变，任何 bump()（WS 事件/发送/重连后调用）触发本 hook 重渲染，
  // 渲染时再从通道读最新值 —— 等价于旧 Vue computed 的响应式语义。
  useChatStore((s) => s.version)

  // 暴露给 ChatView 的属性（渲染时读当前通道快照）
  const chView = activeChannel.value
  const connected = chView.connected
  const isStreaming = chView.isStreaming
  /** 追踪当前会话的已完成轮次列表。
   *  通过访问 .length 追踪数组变更（push/splice），并返回新数组引用
   *  确保 ChatWindow 的 mergedTurns computed 和 DynamicScroller 能检测到变化。
   *  注：arr.slice() 内部经响应式代理读取 length 已触发追踪，
   *  无需显式访问（此前冗余的 arr.length 表达式触发 lint error，已移除）。 */
  // 稳定 turns 引用：原来每次渲染都 slice() 产生新数组，WorkbenchHost 的 paneProps
  // useMemo 因此每 token 失效，所有访问过的面板跟着重渲染。只有长度或末尾轮次
  // 引用变化时才重建数组（轮次对象原地突变由 turnStore 的 touch 负责触发 UI）。
  const renderTurnsRef = useRef<{ sid: string; source: ChatTurn[]; value: ChatTurn[] } | null>(null)
  const renderTurnsCache = renderTurnsRef.current
  if (!renderTurnsCache || renderTurnsCache.sid !== sessionId || renderTurnsCache.source !== chView.turns ||
      renderTurnsCache.value.length !== chView.turns.length ||
      renderTurnsCache.value[renderTurnsCache.value.length - 1] !== chView.turns[chView.turns.length - 1]) {
    const value = chView.turns.slice()
    renderTurnsRef.current = { sid: sessionId ?? '', source: chView.turns, value }
  }
  const turns = renderTurnsRef.current!.value
  const currentTurn = chView.currentTurn
  const error = chView.error
  const errorCategory = chView.errorCategory
  const errorTraceId = chView.errorTraceId
  const errorDiagnostic = chView.errorDiagnostic
  /** CHAT-UX-012：最近一次失败轮次的索引。索引越界/该轮无用户消息时视为失效，
   *  返回 null → handleRetryLast 回退到「取最后一轮」的现行为。 */
  const failedTurnIndexRaw = chView.failedTurnIndex
  const failedTurnIndex: number | null =
    failedTurnIndexRaw != null && failedTurnIndexRaw >= 0 && failedTurnIndexRaw < chView.turns.length
      ? (chView.turns[failedTurnIndexRaw]?.userMessage ? failedTurnIndexRaw : null)
      : null
  const contextUsage = chView.contextUsage
  const taskTrackerData = chView.taskTrackerData

  const privateMode = chView.privateMode
  const autoApprove = chView.autoApprove

  function setPrivateMode(val: boolean) {
  touch()
    activeChannel.value.privateMode = val
  }

  function setAutoApprove(val: boolean) {
  touch()
    activeChannel.value.autoApprove = val
    const ch = activeChannel.value
    if (ch.ws && ch.ws.readyState === WebSocket.OPEN) {
      sendClientMessage(ch.ws, { type: 'update_auto_approve', payload: { auto_approve: val } })
    }
  }

  // 从后端加载历史消息并转换为 ChatTurn[]（localStorage 无缓存时的回退方案）
  // const 会话从 YAML 文件读取，普通会话从 checkpointer 读取
  async function loadHistoryFromBackend(sid: string, ch: SessionChannel) {
    // 防御：空 sessionId 或占位符 sessionId 不加载
    if (!sid || sid === '__pending__') {
      log.debug(`跳过空/占位 sessionId: "${sid}"`)
      return
    }
    try {
      const res = await api.getMessages(sid, 500)
      const hasMore = res.has_more === true
        || (typeof res.total === 'number' && res.total > res.messages.length)
      ch.historyHasMore = hasMore
      ch.historyBefore = typeof res.start_index === 'number'
        ? res.start_index
        : (hasMore ? Math.max(0, (res.total ?? 0) - res.messages.length) : null)
      if (!res.messages || res.messages.length === 0) {
        log.debug(`会话 ${sid} 后端无历史消息`)
        return
      }
      const turns = backendMessagesToTurns(sid, res.messages, res.start_index ?? 0)
      if (turns.length > 0) {
        log.debug(`从后端加载会话 ${sid}: ${turns.length} 条 turn`)
        ch.turns.push(...turns)
        turnsCache.set(sid, turns)
        saveTurnsToStorage(sid, turns)
        void hydrateTurnStickers(sid, turns)
      }
    } catch (e) {
      log.warn(`加载会话 ${sid} 历史失败:`, e)
    }
  }

  /**
   * CACHE-RECONCILE-001：本地 turns 缓存与后端真相校准（实现见模块级
   * reconcileTurnsWithBackend——模块级 connectSession 的 onopen 也要调用）。
   */

  /**
   * TREE-002：树内导航后**强制**从后端重建 turns。
   *
   * 与 reconcileTurnsWithBackend 的区别：那条是"空闲时校准"，有
   * `turns.length === 0` 与"内容一致就跳过"两道守卫——切到另一条分支后
   * 轮次数可能恰好相同（都是 N 轮），于是它判定"无需校准"，界面还停在旧分支。
   * 这里不做一致性比较，直接以后端为准重建。
   */
  async function reloadTurnsFromBackend(): Promise<void> {
    const sid = sidRef.current
    if (!sid || sid === '__pending__') return
    const ch = activeChannel.value
    if (!ch) return
    try {
      const res = await api.getMessages(sid, 500)
      const rebuilt = res.messages && res.messages.length > 0
        ? backendMessagesToTurns(sid, res.messages, res.start_index ?? 0)
        : []
      ch.turns.length = 0
      ch.turns.push(...rebuilt)
      ch.currentTurn = null
      const hasMore = res.has_more === true
        || (typeof res.total === 'number' && res.total > res.messages.length)
      ch.historyHasMore = hasMore
      ch.historyBefore = typeof res.start_index === 'number'
        ? res.start_index
        : (hasMore ? Math.max(0, (res.total ?? 0) - res.messages.length) : null)
      turnsCache.set(sid, rebuilt)
      saveTurnsToStorage(sid, rebuilt)
      if (rebuilt.length > 0) void hydrateTurnStickers(sid, rebuilt)
      touch()
    } catch (e) {
      log.warn('树内导航后重载消息失败:', e)
    }
  }

  /**
   * HISTORY-CURSOR-001：把当前尾部窗口之前的历史一次性补齐。
   *
   * 不采用“每点一次取一页、直接 prepend”的做法：本地 turns 缓存可能来自旧版本，
   * 其 `history-<sid>-<i>` id 是按窗口内下标生成的，直接 prepend 会产生重复轮次。
   * 这里从游标一路翻到 0，按**完整消息数组**重建一次，ID 与顺序都稳定；代价只在
   * 用户明确点“加载更早”时发生，不影响正常打开会话。
   */
  async function loadEarlierHistory(): Promise<void> {
    const sid = sidRef.current
    if (!sid || sid === '__pending__') return
    const ch = activeChannel.value
    if (!ch || ch.historyLoading || !ch.historyHasMore) return
    if (ch.isStreaming || ch.isAwaitingUser || ch.currentTurn) return
    if (ch.historyBefore !== null && ch.historyBefore <= 0) {
      ch.historyHasMore = false
      touch()
      return
    }
    ch.historyLoading = true
    touch()
    try {
      // 先重新取一次尾部窗口：`historyBefore` 只是尾部窗口的起点，不能代表
      // 当前已经加载的尾部消息本身。重建完整历史必须从“尾部一页 + 更早各页”拼起。
      const first = await api.getMessages(sid, 500)
      if (first.messages.length === 0) {
        ch.historyHasMore = false
        return
      }
      let all = first.messages
      let before = typeof first.start_index === 'number'
        ? first.start_index
        : Math.max(0, (first.total ?? all.length) - all.length)
      let hasMore = first.has_more === true || before > 0
      let pages = 1
      // 安全上限：20 万条消息。正常会话远达不到；避免异常游标造成死循环。
      while (hasMore && before > 0 && pages < 400) {
        const page = await api.getMessages(sid, 500, before)
        if (page.messages.length === 0) {
          before = 0
          hasMore = false
          break
        }
        all = [...page.messages, ...all]
        before = typeof page.start_index === 'number'
          ? page.start_index
          : Math.max(0, before - page.messages.length)
        hasMore = page.has_more === true || before > 0
        pages += 1
      }
      if (before > 0) {
        // 没有翻到根：不要用部分历史覆盖已有缓存，保留按钮让用户重试。
        log.warn(`会话 ${sid} 历史未补齐（仍有 ${before} 条更早消息）`)
        ch.historyHasMore = true
        return
      }
      const rebuilt = backendMessagesToTurns(sid, all)
      ch.turns.splice(0, ch.turns.length, ...rebuilt)
      ch.historyHasMore = false
      ch.historyBefore = null
      turnsCache.set(sid, rebuilt)
      saveTurnsToStorage(sid, rebuilt)
      if (rebuilt.length > 0) void hydrateTurnStickers(sid, rebuilt)
      touch()
    } catch (e) {
      log.warn(`会话 ${sid} 加载更早历史失败:`, e)
    } finally {
      ch.historyLoading = false
      touch()
    }
  }

  // Keep at most five inactive sessions alive. Streaming and approval-waiting
  // sessions are protected so a cache eviction never cancels user-visible work.
  // React 移植：watch(sessionId) → useEffect（切会话：持久化旧会话/缓存驱逐/
  // 连接新会话/恢复缓存或后端加载历史）。onUnmounted → cleanup。
  useEffect(() => {
    // 扩展对话框是全局模态：切会话时旧队列必须清掉，否则上一会话残留的
    // 提问会弹在新会话上（clear 的语义此前只写在注释里，从未被调用）。
    useExtensionUiStore.getState().clear()
    const newId = sidRef.current
    if (newId && newId !== '__pending__' && isValidSessionId(newId)) seenSessionsRef.current.add(newId)
    void (async () => {
      if (newId) {
        const targetCh = getChatStore().channels.get(newId)
        if (targetCh?.contextUsage) {
          getChatStore().updateContextUsage(normalizeContextUsage(targetCh.contextUsage, getChatStore().contextUsage))
        }
      }
      const evictedSessionId = newId
        ? chatSessionAliveCache.touch(newId, { scrollTop: 0 }, (candidateId) => {
            const candidate = getChatStore().channels.get(candidateId)
            return !candidate?.isStreaming && !candidate?.isAwaitingUser
          })
        : null
      if (evictedSessionId) {
        flushPersistTurns(evictedSessionId)
        disconnectSession(evictedSessionId)
      }
      cancelPendingDisconnect(newId)
      ensureConnected(newId, handleEventForChannel)
      const ch = getOrCreateChannel(newId)
      const cached = turnsCache.get(newId)
      if (cached) {
        if (ch.turns.length === 0) {
          ch.turns.push(...cached)
          void hydrateTurnStickers(newId, cached)
        }
        void reconcileTurnsWithBackend(newId, ch)
      } else if (ch.turns.length === 0 && !_historyLoadingSids.has(newId)) {
        _historyLoadingSids.add(newId)
        try {
          await loadHistoryFromBackend(newId, ch)
        } finally {
          _historyLoadingSids.delete(newId)
        }
      }
      getChatStore().bump()
    })()
    return () => {
      // 并行会话：切走时不主动断 WS，交给 chatSessionAliveCache 驱逐
      // （流式/等待审批的会话受保护）。真正的断开在组件卸载 effect 里做。
      _childSessionIds.clear()
    }
  }, [sessionId])

  // 组件卸载才断开当前/子会话；切会话不能让后台流式输出断线。
  useEffect(() => {
    const seen = seenSessionsRef.current
    return () => {
      for (const seenId of seen) scheduleDisconnect(seenId)
      const sid = sidRef.current
      if (sid && !seen.has(sid)) scheduleDisconnect(sid)
      for (const childId of _childSessionIds) {
        if (childId !== sid) scheduleDisconnect(childId)
      }
      seen.clear()
      _childSessionIds.clear()
      chatSessionAliveCache.clear()
    }
  }, [])

  function send(text: string, refs: ParsedRef[] = [], providerId?: string, modelName?: string, clientMsgId?: string): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
      log.warn(`WebSocket 未就绪, readyState=${ch.ws?.readyState}, session=${sidRef.current}`)
      return false
    }
    // GAP-B3-001：用户发送消息 = 活跃，重置闲置回顾计时
    recapTouch(sidRef.current)
    // 修复 F-001：流式输出期间禁止发送新消息。此前无守卫时 Enter 会覆盖
    // currentTurn，导致正在生成的回复丢失（events 留在被覆盖的 turn 上，
    // 从未 push 进 turns）且新消息的 token 事件被静默丢弃。
    if (ch.isStreaming) {
      log.warn(`流式输出进行中，拒绝发送 (session=${sidRef.current})`)
      return false
    }
    ch.isStreaming = true
    ch.taskReview = null
    ch.streamPhase = 'streaming'
    ch.streamStartedAt = Date.now()
    ch.lastActivityAt = ch.streamStartedAt
    ch.unreadEvents = 0
    ch.error = null
    ch.errorCategory = null
    ch.errorTraceId = null
    ch.errorDiagnostic = null
    // 修复 PRIVATE-SWITCH-001：记录发送时的私密模式，done 时按此判定
    // 持久化——流式中切换私密开关不改变本轮的落盘归属
    ch._privateAtSend = ch.privateMode

    // 修复 TURN-WATCHDOG-001：轮次看门狗。后端 agent 挂起（LLM/工具调用
    // 无响应但 WS 连接健康）时，done/error 永不到达，isStreaming 永久为
    // true → 发送守卫拒绝新消息、骨架屏/打字指示器永久显示、UI 卡死。
    // 发送后启动 10 分钟定时器（与后端 600s turn 超时对齐），超时强制
    // 复位流式状态并提示，用户可重新发送。
    if (ch._turnWatchdog) clearTimeout(ch._turnWatchdog)
    ch._turnWatchdog = setTimeout(() => {
      const c = getChatStore().channels.get(sidRef.current)
      if (!c || !c.isStreaming) return
      log.warn(`轮次看门狗超时：强制复位 isStreaming (session=${sidRef.current})`)
      c.isStreaming = false
      c.streamPhase = 'error'
      c.streamStartedAt = null
      if (c.currentTurn) {
        const stalled = c.currentTurn
        if (!stalled.finalAnswer) {
          stalled.finalAnswer = '（任务超时，回复未完成）'
        }
        c.turns.push(stalled)
        // CHAT-UX-012：超时轮落库 → 绑定失败轮索引供重试定位
        markFailedTurn(c)
        c.currentTurn = null
        c.isAwaitingUser = false
        c._awaitingToolName = null
        if (!c.privateMode) flushPersistTurns(sidRef.current)
      }
      c.error = '任务执行超时，请重试'
      c.errorCategory = 'system_error'
    }, TURN_WATCHDOG_MS)

    const timestamp = buildTimestamp()
    const flatMsg = buildFlatMessage(text, timestamp, refs)
    // 图片引用走 pi 原生多模态：只传上传后的本地路径，sidecar 负责读盘。
    // `local:` 是 /api/upload 的返回格式，sidecar 会校验它位于 uploads 目录内。
    const imagePaths = refs.flatMap((ref) => (ref.type === 'image' && ref.path ? [ref.path] : []))

    // 修复 IDEMPOTENCY-001：客户端消息幂等 id。
    // 网络抖动/重连后用户重发同一消息（文本保留）时复用同一 id，
    // 后端据此去重，避免写文件/bash 等副作用工具重复执行。
    const msgId = clientMsgId ?? generateUUID()

    const imagePreviews = refs.flatMap((ref) =>
      ref.type === 'image' && ref.preview ? [ref.preview] : [],
    )
    const turn: ChatTurn = {
      id: generateUUID(),
      userMessage: text || (imagePreviews.length > 0 ? '（图片）' : ''),
      refs,
      events: [],
      memoryEvents: [],
      finalAnswer: null,
      ...(imagePreviews.length > 0 ? { images: imagePreviews } : {}),
    }
    ch.currentTurn = turn

    // 回放 currentTurn 为 null 时缓存的 pendingCompaction
    if (ch.pendingCompaction) {
      const reasonLabels: Record<CompactionReason, string> = {
        manual: '手动压缩',
        threshold: '上下文触达阈值',
        overflow: '上下文溢出',
        idle: '空闲超时',
        incomplete: '不完整状态',
      }
      turn.events.push({
        kind: 'system',
        detail: 'context_compressing',
        content: `压缩中：${reasonLabels[ch.pendingCompaction.reason]}（${ch.pendingCompaction.action}）`,
        timestamp: Date.now(),
      })
      ch.pendingCompaction = undefined
    }

    const cs = getChatStore()
    const msg: ClientMessage = {
      type: 'chat',
      payload: {
        message: flatMsg,
        ...(imagePaths.length > 0 ? { images: imagePaths } : {}),
        turn_id: turn.id,
        client_msg_id: msgId,
        private: ch.privateMode,
        auto_approve: ch.autoApprove,
        provider_id: providerId,
        model_name: modelName,
        // 思考档位走 pi 的 session.setThinkingLevel；temperature/max_tokens
        // 不是 pi PromptOptions 的字段，已不再发送（避免假参数）。
        thinking: cs.thinkingLevel,
        ...(cs.taskBriefEnabled ? { task_brief: true } : {}),
      },
    }
    sendClientMessage(ch.ws, msg)
    return true
  }

  function sendTaskBriefMessage(msg: TaskBriefMessage): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) return false
    sendClientMessage(ch.ws, msg)
    const type = msg.type
    if (type === 'task_brief_answer' && ch.taskBrief) ch.taskBrief = { ...ch.taskBrief, status: 'thinking' }
    if (type === 'task_brief_execute' && ch.taskBrief) {
      ch.taskBrief = { ...ch.taskBrief, status: 'thinking' }
      ch.isStreaming = true
      ch.streamPhase = 'streaming'
      ch.streamStartedAt = Date.now()
      ch.lastActivityAt = ch.streamStartedAt
      if (ch._turnWatchdog) clearTimeout(ch._turnWatchdog)
      ch._turnWatchdog = setTimeout(() => {
        const active = getChatStore().channels.get(sidRef.current)
        if (!active || !active.isStreaming) return
        active.isStreaming = false
        active.streamPhase = 'error'
        active.streamStartedAt = null
        active.taskBrief = null
        active.error = '任务执行超时，请重试'
        active.errorCategory = 'system_error'
      }, TURN_WATCHDOG_MS)
    }
    if (type === 'task_brief_cancel') ch.taskBrief = null
    return true
  }

  function answerTaskBrief(answer: string): boolean {
    return sendTaskBriefMessage({ type: 'task_brief_answer', payload: { answer } })
  }
  function executeTaskBrief(executionPrompt?: string, useOriginal = false): boolean {
    return sendTaskBriefMessage({
      type: 'task_brief_execute',
      payload: { execution_prompt: executionPrompt, use_original: useOriginal },
    })
  }
  function cancelTaskBrief(): boolean {
    return sendTaskBriefMessage({ type: 'task_brief_cancel' })
  }

  function sendCollaborationMessage(mode: 'steer' | 'follow_up', message: string): boolean {
  touch()
    const ch = activeChannel.value
    const text = message.trim().slice(0, 4000)
    if (!text || !ch.ws || ch.ws.readyState !== WebSocket.OPEN || !ch.isStreaming) return false
    // mode 是判别式联合，必须分支后才能让 TS 认定具体成员
    const msg: ClientMessage = mode === 'steer'
      ? { type: 'steer', payload: { message: text } }
      : { type: 'follow_up', payload: { message: text } }
    sendClientMessage(ch.ws, msg)
    return true
  }

  function sendTaskReview(action: 'accept' | 'revise', feedback = ''): boolean {
  touch()
    const ch = activeChannel.value
    const review = ch.taskReview
    if (!review || !ch.ws || ch.ws.readyState !== WebSocket.OPEN) return false
    if (action === 'revise' && !feedback.trim()) return false
    sendClientMessage(ch.ws, { type: 'task_review', payload: { action, feedback: feedback.trim().slice(0, 4000) } })
    if (action === 'accept') ch.taskReview = null
    return true
  }

  /**
   * 清空 pi 的 steer/followUp 队列，并把被清掉的文本还给输入框。
   * pi CLI 的 Esc 语义：清队列 + abort + 文本回到编辑器；这里是其中“清队列”
   * 与“回填”两段，cancel() 负责 abort。
   */
  async function clearQueuedMessages(): Promise<number> {
  touch()
    const ch = activeChannel.value
    const sid = sidRef.current
    if (!ch || !sid) return 0
    if (ch.queue.steering.length === 0 && ch.queue.followUp.length === 0) return 0
    try {
      const cleared = await api.clearQueue(sid)
      ch.queue = { steering: [], followUp: [] }
      const text = [...cleared.steering, ...cleared.follow_up].filter(Boolean).join('\n')
      if (text) {
        // 复用输入框已有的外部桥：它会校验 sessionId，并把文本接到当前草稿末尾。
        window.dispatchEvent(new CustomEvent('maxma:append-composer', { detail: { text, sessionId: sid } }))
      }
      useChatStore.getState().bump()
      return cleared.cleared
    } catch (error) {
      log.warn(`清空排队消息失败: ${String(error)}`)
      return 0
    }
  }

  async function cancel(): Promise<boolean> {
  touch()
    const ch = activeChannel.value
    const sid = sidRef.current
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
      // 修复 CANCEL-FEEDBACK-001：断线时停止操作静默失败，返回 false
      // 供调用方提示（此前按钮无任何反应，agent 继续运行）
      return false
    }
    // 用户 shell 不是模型流：cancel RPC 的 session.abort() 管不到 executeBash，
    // 必须走 pi 的 abortBash()。
    if (ch.shellRunning) {
      try {
        await api.abortShell(sid)
        return true
      } catch (error) {
        log.warn(`取消 shell 失败: ${String(error)}`)
        return false
      }
    }
    // 与 pi 的 Esc 语义对齐：先清掉排队中的 steer/followUp，再 abort 当前轮。
    // 队列文本回填输入框，用户不会因为“点了停止”而丢掉刚写的内容。
    if (ch.queue.steering.length > 0 || ch.queue.followUp.length > 0) {
      await clearQueuedMessages()
    }
    if (ch.ws.readyState !== WebSocket.OPEN) return false
    sendClientMessage(ch.ws, { type: 'cancel', payload: {} })
    return true
  }

  function sendUserResponse(interactionId: string, response: string | string[]): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
      // 修复 APPROVAL-LOSS-001：WS 断开时不再静默丢弃——调用方据此
      // 不置 responded 状态并提示用户（此前 UI 乐观显示"已批准"，
      // 后端从未收到，Agent 一直等到超时）
      log.warn(`sendUserResponse 失败：WS 未就绪 (interaction=${interactionId})`)
      return false
    }
    const msg: ClientMessage = {
      type: 'user_response',
      payload: { interaction_id: interactionId, response },
    }
    sendClientMessage(ch.ws, msg)
    return true
  }

  /**
   * EXT-UI-001：回扩展对话框的应答。
   * 与 sendUserResponse 分开——那条走审批门（超时默认拒绝），这条走扩展 UI 桥。
   * 未命中时后端返回 matched:false，属正常竞争（对话框可能已超时），不报错。
   */
  function sendExtensionUiResponse(
    id: string,
    reply: { value?: string; confirmed?: boolean; cancelled?: boolean },
  ): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
      log.warn(`sendExtensionUiResponse 失败：WS 未就绪 (id=${id})`)
      return false
    }
    const msg: ClientMessage = {
      type: 'extension_ui_response',
      payload: { id, ...reply },
    }
    sendClientMessage(ch.ws, msg)
    return true
  }

  function sendArtifactAction(artifactId: string, actionId: string, token: string): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) return false
    const msg: ClientMessage = {
      type: 'artifact_action',
      payload: { artifact_id: artifactId, action_id: actionId, token },
    }
    sendClientMessage(ch.ws, msg)
    return true
  }

  function sendPlanResponse(planId: string, action: 'approve' | 'modify' | 'reject', modifiedPlan?: string): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
      // 修复 APPROVAL-LOSS-001：与 sendUserResponse 一致，失败返回 false
      log.warn(`sendPlanResponse 失败：WS 未就绪 (plan=${planId})`)
      return false
    }
    // 更新 planCard 状态 — 必须用 currentTurn（plan_proposed 也写在这里）
    const currentTurn = ch.currentTurn
    if (currentTurn?.planCard && currentTurn.planCard.planId === planId) {
      currentTurn.planCard.status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'modified'
    }
    const msg: ClientMessage = {
      type: 'plan_response',
      payload: {
        plan_id: planId,
        action,
        ...(modifiedPlan ? { modified_plan: modifiedPlan } : {}),
      },
    }
    sendClientMessage(ch.ws, msg)
    return true
  }

  // GAP-A6-001：计划模式开关——会话菜单切换 → WS set_plan_mode →
  // 后端转发 sidecar set_plan_mode RPC（session.setPlanModeState）。
  function sendPlanMode(enabled: boolean): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
      log.warn(`sendPlanMode 失败：WS 未就绪 (enabled=${enabled})`)
      return false
    }
    sendClientMessage(ch.ws, { type: 'set_plan_mode', payload: { enabled } })
    return true
  }

  // GAP-A7-001：检查点/回退——会话菜单 → WS checkpoint_action →
  // 后端转发 sidecar checkpoint_action RPC（追加指令消息，下一轮执行）。
  function sendCheckpointAction(action: 'save' | 'restore', goal?: string): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
      log.warn(`sendCheckpointAction 失败：WS 未就绪 (action=${action})`)
      return false
    }
    const msg: ClientMessage = {
      type: 'checkpoint_action',
      payload: { action, ...(goal ? { goal } : {}) },
    }
    sendClientMessage(ch.ws, msg)
    return true
  }

  // GAP-B1-001：目标模式（set/replace/pause/resume/drop）→ WS goal_action →
  // 后端转发 sidecar goal_action RPC。回执的 goal_updated 事件会更新 goalState。
  function sendGoalAction(action: 'set' | 'replace' | 'pause' | 'resume' | 'drop', objective?: string, tokenBudget?: number): boolean {
  touch()
    const ch = activeChannel.value
    if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
      log.warn(`sendGoalAction 失败：WS 未就绪 (action=${action})`)
      return false
    }
    const msg: ClientMessage = {
      type: 'goal_action',
      payload: {
        action,
        ...(objective ? { objective } : {}),
        ...(tokenBudget !== undefined && Number.isFinite(tokenBudget) ? { token_budget: tokenBudget } : {}),
      },
    }
    sendClientMessage(ch.ws, msg)
    return true
  }

  /** GAP-B1-001：当前会话目标模式状态（goal_updated 事件驱动） */
  const goalState = chView.goalState ?? null

  /** 从当前会话的 turns 列表中移除最后 count 条轮次（撤回后的前端同步）。 */
  function removeTurns(count: number) {
  touch()
    const ch = getOrCreateChannel(sidRef.current)
    if (ch.turns.length === 0) return
    const actual = Math.min(count, ch.turns.length)
    ch.turns.splice(ch.turns.length - actual, actual)
    if (!ch.privateMode) {
      // 撤回是即时可见操作，同步落盘避免刷新后撤回被回滚（PERF-002）
      flushPersistTurns(sidRef.current)
    }
    void refreshSessions()
  }

  // 修复 RECONNECT-STATE-001：重连状态暴露。
  // reconnectExhausted：20 次退避重连全部失败（连接已放弃）；
  // reconnect()：手动重连（重置退避计数并重新连接）。
  const reconnectExhausted = !!chView && !chView.connected && chView.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS
  // 断开起始时间由连接层记录（只记第一次），界面据此显示「已等 N 秒」。
  const disconnectedAt = chView?._disconnectedAt ?? null
  const foreignTurnActive = chView?.foreignTurnActive ?? false
  const reconnectAttempts = chView?.reconnectAttempts ?? 0

  function reconnect() {
  touch()
    const ch = activeChannel.value
    if (!ch) return
    ch.reconnectAttempts = 0
    // 手动重连必须绕过 initialized 短路。该标记表示“已开始初始化”，
    // 连接失败后仍会保持为 true，若不复位，ensureConnected 会直接返回。
    ch.initialized = false
    if (ch.reconnectTimer) {
      clearTimeout(ch.reconnectTimer)
      ch.reconnectTimer = null
    }
    // onclose 已负责清理已断开的 socket；保留 CLOSED 引用不会阻止
    // connectSession，它只会跳过 OPEN/CONNECTING 的连接。
    ch.connected = false
    ch.error = null
    ch.errorCategory = null
    ch.errorTraceId = null
    ch.errorDiagnostic = null
    log.info(`手动重连 (session=${sidRef.current})`)
    ensureConnected(sidRef.current, handleEventForChannel)
  }

  // UX-ERROR-ACTION-001：关闭错误横幅（本地消隐，状态保留——
  // 下次错误出现时横幅重新展示）
  function dismissError() {
  touch()
    const ch = activeChannel.value
    if (!ch) return
    ch.error = null
    ch.errorCategory = null
    ch.errorTraceId = null
    ch.errorDiagnostic = null
  }

  return {
    connected, isStreaming, turns, currentTurn, error, errorCategory, errorTraceId, errorDiagnostic,
    failedTurnIndex,
    contextUsage, taskTrackerData,
    // QUEUE-001：排队中的 steering / followUp 消息（运行中连发时可见）
    queuedMessages: activeChannel.value?.queue ?? { steering: [], followUp: [] },
    shellRunning: activeChannel.value?.shellRunning ?? null,
    clearQueuedMessages,
    reconnectExhausted, reconnect, reconnectAttempts, disconnectedAt, foreignTurnActive,
    send, cancel, answerTaskBrief, executeTaskBrief, cancelTaskBrief, sendCollaborationMessage, sendTaskReview, sendUserResponse, sendExtensionUiResponse, sendArtifactAction, sendPlanResponse, sendPlanMode, sendCheckpointAction, removeTurns,
    reloadTurnsFromBackend,
    historyHasMore: activeChannel.value.historyHasMore,
    historyLoading: activeChannel.value.historyLoading,
    loadEarlierHistory,
    dismissError,
    privateMode, setPrivateMode,
    autoApprove, setAutoApprove,
    goalState, sendGoalAction,
  }
}
// 事件扫描 finders 已抽到 hooks/chatTurns.ts（findLastThinking / findLastPureThinking / findRunningTool /
// findToolCallByCallId / toolBufferKey / findTurnByBackendId / findRunningMemoryTool）
