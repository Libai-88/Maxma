/**
 * hooks/useChat.ts — 对话页的 hook 门面（R13 D4 拆分后）。
 *
 * 实现按域搬进 hooks/chat/：
 *   - chatLifecycle.ts：延迟断连（pagehide flush / 路由切走宽限）
 *   - chatHistory.ts：历史加载、树内重建、向前补齐
 *   - chatCommands.ts：发送/取消/审批/计划/目标/检查点等 WS 命令
 * 本文件只保留：store 订阅与渲染快照、两个 effect（切会话 / 卸载）、
 * 私密与自动批准两个 setter、以及返回对象的组装。对外 API 零变化。
 */

import type { ChatTurn, ServerEvent } from '@/types'
import { normalizeContextUsage, useChatStore } from '@/stores/chat'
import { useEffect, useRef } from 'react'
import { chatSessionAliveCache } from '@/hooks/sessionAliveCache'
import { handleSessionEvent } from './chat/sessionEvents'
import { handleTurnEvent } from './chat/turnEvents'
import { useExtensionUiStore } from '@/stores/extensionUi'
import { useSessionStore } from '@/stores/session'
import {
  flushPersistTurns,
  getChatStore,
  getOrCreateChannel,
  hydrateTurnStickers,
  reconcileTurnsWithBackend,
  touch,
  turnsCache,
} from './chat/turnStore'
import { isValidSessionId } from '@/hooks/chatTurns'
import { ensureConnected as connectChannel, MAX_RECONNECT_ATTEMPTS, sendClientMessage } from './chat/sessionConnection'
import { disconnectSession } from './chat/turnStore'
import { foreignTurnTransition } from '@/lib/foreignTurn'
import { createChatCommands } from './chat/chatCommands'
import { createChatHistory } from './chat/chatHistory'
import { cancelPendingDisconnect, scheduleDisconnect } from './chat/chatLifecycle'

/** WS-EVENT-SINK-001：事件登记表与未知事件告警（实现见 hooks/chat/eventRegistry.ts）。 */
export {
  SERVER_EVENT_HANDLER_TYPES,
  warnUnknownInboundEvent,
} from './chat/eventRegistry'

/** 闲置回顾（GAP-B3-001）：send/审批/取消都要重置计时。 */
export { recapTouch } from './chat/recap'
export { disconnectSession, flushAllTurnsOnPageLeave, invalidateTurnsCache } from './chat/turnStore'
export { connectSession, ensureConnected, sendClientMessage } from './chat/sessionConnection'

/** 追踪 useChat 实例打开过的会话通道，用于组件卸载时清理孤儿 WS（模块级）。
 *  子会话（sub_session）概念已随 pi 的子 Agent 方案删除，这里只剩普通会话。 */
const _childSessionIds = new Set<string>()

/** 正在从后端加载历史的会话 ID 集合（RACE-002 in-flight 去重）。 */
const _historyLoadingSids = new Set<string>()

// ── 事件路由 ──────────────────────────────────────────────

export function handleEventForChannel(sid: string, event: ServerEvent) {
  touch()
  // 事件登记表已抽到 hooks/chat/eventRegistry.ts；这里只做分发。
  const ch = getChatStore().channels.get(sid)
  if (!ch) return

  // 别的窗口发起的回合：事件会广播到这里，但本地没有 currentTurn。
  // 不标记的话这个窗口看起来完全空闲——用户会在"以为没在跑"时发第二条
  // （后端回 BUSY，旧版还会广播出去把对方那一轮终结）。
  const transition = foreignTurnTransition(event.type, ch.currentTurn != null)
  if (transition === 'start' && !ch.foreignTurnActive) {
    ch.foreignTurnActive = true
  } else if (transition === 'stop' && ch.foreignTurnActive) {
    ch.foreignTurnActive = false
  }

  if (handleSessionEvent(sid, event, ch)) return
  handleTurnEvent(sid, event, ch)
}

/** 分镜接入分支的实时通道，无需切换主窗口的活动会话。 */
export function useStoryboardChat(sessionId: string) {
  const sidRef = useRef(sessionId)
  useChatStore((s) => s.version)
  const channel = useChatStore.getState().getChannel(sessionId)
  const activeChannel = { get value() { return getOrCreateChannel(sessionId) } }
  const commands = createChatCommands({ sidRef, activeChannel, touch, onEvent: handleEventForChannel })

  useEffect(() => {
    cancelPendingDisconnect(sessionId)
    connectChannel(sessionId, handleEventForChannel)
    return () => {
      if (useSessionStore.getState().sessionId !== sessionId) scheduleDisconnect(sessionId)
    }
  }, [sessionId])

  return {
    currentTurn: channel?.currentTurn ?? null,
    connected: channel?.connected ?? false,
    streaming: channel?.isStreaming ?? false,
    awaitingUser: channel?.isAwaitingUser ?? false,
    error: channel?.error ?? null,
    send: commands.send,
    cancel: commands.cancel,
    reconnect: commands.reconnect,
  }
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

  // 命令面与历史面共用同一份实例状态（sidRef / 通道 / touch）。
  // touch 用 turnStore 的 rAF 节流版：每 token 都立即 bump 会把渲染打爆。
  const cmd = createChatCommands({ sidRef, activeChannel, touch, onEvent: handleEventForChannel })
  const hist = createChatHistory({ sidRef, activeChannel, touch })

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
      connectChannel(newId, handleEventForChannel)
      const ch = getOrCreateChannel(newId)
      const cached = turnsCache.get(newId)
      if (cached && cached.length > 0) {
        if (ch.turns.length === 0) {
          ch.turns.push(...cached)
          void hydrateTurnStickers(newId, cached)
        }
        void reconcileTurnsWithBackend(newId, ch)
      } else if (ch.turns.length === 0 && !_historyLoadingSids.has(newId)) {
        // 无缓存或空数组缓存：切到该会话时直接同步拉一次后端历史，不依赖 reconcile 的空闲瞬时状态。
        _historyLoadingSids.add(newId)
        try {
          await hist.loadHistoryFromBackend(newId, ch)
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

  /** GAP-B1-001：当前会话目标模式状态（goal_updated 事件驱动） */
  const goalState = chView.goalState ?? null

  // 修复 RECONNECT-STATE-001：重连状态暴露。
  // reconnectExhausted：20 次退避重连全部失败（连接已放弃）；
  // reconnect()：手动重连（重置退避计数并重新连接）。
  const reconnectExhausted = !!chView && !chView.connected && chView.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS
  // 断开起始时间由连接层记录（只记第一次），界面据此显示「已等 N 秒」。
  const disconnectedAt = chView?._disconnectedAt ?? null
  const foreignTurnActive = chView?.foreignTurnActive ?? false
  const reconnectAttempts = chView?.reconnectAttempts ?? 0

  return {
    connected, isStreaming, turns, currentTurn, error, errorCategory, errorTraceId, errorDiagnostic,
    failedTurnIndex,
    contextUsage, taskTrackerData,
    // QUEUE-001：排队中的 steering / followUp 消息（运行中连发时可见）
    queuedMessages: activeChannel.value?.queue ?? { steering: [], followUp: [] },
    shellRunning: activeChannel.value?.shellRunning ?? null,
    clearQueuedMessages: cmd.clearQueuedMessages,
    reconnectExhausted, reconnect: cmd.reconnect, reconnectAttempts, disconnectedAt, foreignTurnActive,
    send: cmd.send, cancel: cmd.cancel, answerTaskBrief: cmd.answerTaskBrief, executeTaskBrief: cmd.executeTaskBrief,
    cancelTaskBrief: cmd.cancelTaskBrief, sendCollaborationMessage: cmd.sendCollaborationMessage,
    sendTaskReview: cmd.sendTaskReview, sendUserResponse: cmd.sendUserResponse,
    sendExtensionUiResponse: cmd.sendExtensionUiResponse, sendArtifactAction: cmd.sendArtifactAction,
    sendPlanResponse: cmd.sendPlanResponse, sendPlanMode: cmd.sendPlanMode,
    sendCheckpointAction: cmd.sendCheckpointAction, removeTurns: cmd.removeTurns,
    reloadTurnsFromBackend: hist.reloadTurnsFromBackend,
    historyHasMore: activeChannel.value.historyHasMore,
    historyLoading: activeChannel.value.historyLoading,
    loadEarlierHistory: hist.loadEarlierHistory,
    dismissError: cmd.dismissError,
    privateMode, setPrivateMode,
    autoApprove, setAutoApprove,
    goalState, sendGoalAction: cmd.sendGoalAction,
  }
}



