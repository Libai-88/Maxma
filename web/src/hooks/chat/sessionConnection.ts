/**
 * hooks/chat/sessionConnection.ts — 单会话 WebSocket 的连接、心跳与重连。
 *
 * 从 `hooks/useChat.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 为什么事件处理是注入的
 *
 * 连接层只负责「把帧送到」，不认识事件语义。`onEvent` 由调用方（`useChat.ts`）
 * 注入，指向 `handleEventForChannel`。这样 `sessionConnection` 不 import 事件层，
 * 依赖方向是单向的：`turnStore` ← `sessionEvents`/`turnEvents` ← `useChat`
 * ← `sessionConnection`（注入）。
 *
 * ## 心跳与重连的边界
 *
 * - 30s 一次 `ping`；超过 35s 未收到 `pong` 主动 `close(4000)` 触发重连
 * - 指数退避，上限 `MAX_RECONNECT_ATTEMPTS`
 * - `code 1000` = 有意断开，不重连；`code 4001` = 认证失败，先刷新 Token
 * - 断线时把卡住的 `currentTurn` 落库并标记失败轮（数据不丢）
 */

import type { AskUserEvent, ServerEvent } from '@/types'
import type { SessionChannel } from '@/stores/chat'
import { getToken, ensureTokenLoaded, resetToken } from '@/api'
import { applySessionDeletion } from '@/api/sessions'
import { waitForBackend, getWsBase } from '@/utils/env'
import { getReconnectDelay, interruptedFinalAnswer, isValidSessionId } from '@/hooks/chatTurns'
import { notifyChatAttention } from '@/lib/chatAttention'
import { reconnectHealthBudget } from '@/lib/connectionNotice'
import { createLogger } from '@/utils/logger'
import { useSessionRuntimeStore } from '@/stores/sessionRuntime'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import { WorkbenchEventBuffer } from '@/lib/workbenchEventBuffer'
import {
  disconnectSession,
  flushPersistTurns,
  getChatStore,
  getOrCreateChannel,
  markFailedTurn,
  persistTurns,
  reconcileTurnsWithBackend,
  touch,
} from './turnStore'

const log = createLogger('chat')

/** 轮次看门狗超时（TURN-WATCHDOG-001）：与后端 600s turn 超时对齐 */
export const TURN_WATCHDOG_MS = 10 * 60 * 1000

/** 最大重连次数，超过后停止重连 */
export const MAX_RECONNECT_ATTEMPTS = 20

/** 事件出口：连接层收到合法帧后交给它。 */
export type EventSink = (sid: string, event: ServerEvent) => void

// R15：sessionConnection 只接收和路由。高频 hint、诊断事件与远程 patch 统一进入缓冲层合并。
const turnStartedAtBySession = new Map<string, number>()

// 画布/演示桥及其模板、图标渲染器只在真正收到对应 WS 消息时才加载；
// 串行队列保证首次加载 chunk 期间到达的多个补丁仍按到达顺序落盘，不打乱 revision。
let canvasPatchChain: Promise<unknown> = Promise.resolve()
let deckPatchChain: Promise<unknown> = Promise.resolve()

function applyCanvasPatchBuffered(sid: string, payload: unknown): void {
  canvasPatchChain = canvasPatchChain
    .then(async () => {
      const { applyRemoteCanvasPatch } = await import('@/components/workbench/design/designCanvasAgentBridge')
      applyRemoteCanvasPatch(sid, payload)
    })
    .catch((error) => log.warn('Canvas patch apply failed:', error))
}

function applyDeckPatchBuffered(sid: string, payload: unknown): void {
  deckPatchChain = deckPatchChain
    .then(async () => {
      const { applyRemoteDeckPatch } = await import('@/components/workbench/deck/deckAgentBridge')
      applyRemoteDeckPatch(sid, payload)
    })
    .catch((error) => log.warn('Deck patch apply failed:', error))
}

const workbenchEventBuffer = new WorkbenchEventBuffer({
  windowMs: 32,
  onFlush: (batch) => {
    for (const { sessionId, hint } of batch.hints) {
      useSessionRuntimeStore.getState().hint(sessionId, hint)
    }
    for (const item of batch.diagnostics) {
      useRuntimeRunsStore.getState().recordDiagnostics(item.sessionId, item.events, item.metrics)
      if (item.metrics.requestRunRefresh) useRuntimeRunsStore.getState().requestRunsRefresh(item.sessionId)
    }
    for (const sessionId of batch.runRefreshSessions) {
      useRuntimeRunsStore.getState().requestRunsRefresh(sessionId)
    }
    for (const patch of batch.patches) {
      if (patch.kind === 'deck') applyDeckPatchBuffered(patch.sessionId, patch.value)
      else if (patch.kind === 'canvas') applyCanvasPatchBuffered(patch.sessionId, patch.value)
      useRuntimeRunsStore.getState().recordDiagnostics(
        patch.sessionId,
        [{ type: patch.kind === 'deck' ? 'deck_project_patch' : 'canvas_project_patch', at: Date.now(), ok: true }],
      )
    }
  },
})

function patchRevisionOf(payload: unknown, innerKey: 'deck' | 'project'): number {
  if (!payload || typeof payload !== 'object') return 0
  const record = payload as Record<string, unknown>
  if (typeof record.revision === 'number' && Number.isFinite(record.revision)) return record.revision
  const inner = record[innerKey] as { revision?: unknown } | undefined
  return typeof inner?.revision === 'number' && Number.isFinite(inner.revision) ? inner.revision : 0
}

function observeChatStreamEvent(sid: string, rawType: string | undefined, payload: unknown): void {
  const now = Date.now()
  const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  if (rawType === 'turn_start' || rawType === 'token' || rawType === 'thinking_start') {
    if (!turnStartedAtBySession.has(sid)) turnStartedAtBySession.set(sid, now)
  }
  if (rawType === 'token') {
    workbenchEventBuffer.pushToken(sid)
  } else if (rawType === 'tool_start') {
    workbenchEventBuffer.pushDiagnostic(sid, { type: 'tool_start', at: now, ok: true })
  } else if (rawType === 'tool_end') {
    const toolData = p.tool_data as { ok?: unknown } | undefined
    const ok = toolData?.ok !== false
    const elapsed = typeof p.elapsed === 'number' && Number.isFinite(p.elapsed) ? Math.round(p.elapsed * 1000) : undefined
    const chars = typeof p.output === 'string' ? p.output.length : 0
    workbenchEventBuffer.pushDiagnostic(sid, { type: 'tool_end', at: now, ok }, {
      ...(elapsed !== undefined ? { lastToolMs: elapsed } : {}),
      toolResultCharsDelta: chars,
      requestRunRefresh: true,
    })
  } else if (rawType === 'tool_error') {
    workbenchEventBuffer.pushDiagnostic(sid, { type: 'tool_error', at: now, ok: false }, { requestRunRefresh: true })
  } else if (rawType === 'done') {
    const started = turnStartedAtBySession.get(sid)
    turnStartedAtBySession.delete(sid)
    workbenchEventBuffer.pushDiagnostic(sid, { type: 'done', at: now, ok: p.cancelled !== true }, {
      ...(started !== undefined ? { lastTurnMs: Math.max(0, now - started) } : {}),
      requestRunRefresh: true,
    })
  } else if (rawType === 'context_usage') {
    const pct = p.percentage ?? (p.context_usage as { percentage?: unknown } | undefined)?.percentage
    if (typeof pct === 'number' && Number.isFinite(pct)) {
      workbenchEventBuffer.pushDiagnostic(sid, null, { contextUsage: pct })
    }
  }
}

/** 浏览器→服务端 WS 帧的唯一出口（与后端 CLIENT_MESSAGE_TYPES 白名单对账）。 */
export function sendClientMessage(ws: WebSocket, message: unknown): void {
  ws.send(JSON.stringify(message))
}

/** 检查通道是否仍有效（未被关闭/移除），防止 await 间隙操作失效。 */
function isSessionDeleted(sid: string): boolean {
  return useSessionRuntimeStore.getState().isDeleted(sid)
}

function isChannelStillValid(sid: string): boolean {
  const ch = getChatStore().channels.get(sid)
  return !!ch && ch.initialized && !isSessionDeleted(sid)
}

/**
 * 把被连接中断打断的轮次收尾：保留已流出的答案、标记未完成、记下可重试位置。
 *
 * 抽出前 `onopen` 与 `onclose` 各有一份几乎相同的 20 行，区别只在落盘方式
 * （persist 还是 flush）。两份都只看 `turn.finalAnswer`，而流式答案在 done 之前
 * 根本不在那儿——所以中断时用户已经读到的半句会消失。
 */
function finalizeInterruptedTurn(
  sid: string,
  ch: SessionChannel,
  persist: (sid: string) => void,
  warnUser = true,
): void {
  const interrupted = ch.currentTurn
  if (!interrupted) return
  if (warnUser && !ch._cancelWatchdog) {
    notifyChatAttention('interrupted', `${sid}:${interrupted.turnId || interrupted.id}`,
      ch._privateAtSend ?? ch.privateMode, '连接中断了，打开 Maxma 可以重试这条回复。')
  }
  interrupted.finalAnswer = interruptedFinalAnswer(interrupted)
  ch.turns.push(interrupted)
  // CANCEL-CONVERGE-001：断线已经收尾过一轮，停止看门狗不必再补一刀
  if (ch._cancelWatchdog) { clearTimeout(ch._cancelWatchdog); ch._cancelWatchdog = null }
  // CHAT-UX-012：中断轮落库 → 绑定失败轮索引供重试定位
  markFailedTurn(ch)
  ch.currentTurn = null
  ch.isStreaming = false
  ch.streamPhase = 'error'
  ch.streamStartedAt = null
  ch.isAwaitingUser = false
  ch._awaitingToolName = null
  if (!ch.privateMode) persist(sid)
}

export async function connectSession(sid: string, onEvent: EventSink, receiveOnly = false) {
  if (isSessionDeleted(sid)) return
  if (!isValidSessionId(sid)) {
    log.error(`拒绝连接：非法的 sessionId "${sid}"`)
    return
  }
  const ch = getOrCreateChannel(sid)
  // 防止重复连接：如果已有 OPEN 或 CONNECTING 的 WS，跳过
  if (ch.ws && (ch.ws.readyState === WebSocket.OPEN || ch.ws.readyState === WebSocket.CONNECTING)) {
    return
  }

  // 等待后端就绪（PyInstaller onefile 启动可能需要数秒，孤儿 sidecar 被清理后
  // 新 sidecar 需要时间启动）。waitForBackend 在后端已就绪时立即返回，仅在后端
  // 未启动时重试等待，避免前端在后端启动期间反复失败。
  // 修复 R-003：检查 waitForBackend 返回值，后端未就绪时放弃本次连接并调度重连。
  // 重连不走 90 秒的长等：外层已有指数退避，内层再长等会让
  // reconnectAttempts 90 秒不前进（用户看不到进度，也到不了"放弃"）。
  const healthBudget = reconnectHealthBudget(ch.reconnectAttempts)
  const backendReady = await waitForBackend(healthBudget.maxAttempts, healthBudget.intervalMs)
  if (!isChannelStillValid(sid)) return
  if (!backendReady) {
    log.warn(`后端未就绪 (sid=${sid}), 延迟重连`)
    const ch = getOrCreateChannel(sid)
    ch.error = '连接失败：后端服务未就绪'
    ch.connected = false
    if (ch.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
      const delay = getReconnectDelay(ch.reconnectAttempts)
      ch.reconnectAttempts++
      ch.reconnectTimer = setTimeout(() => {
        connectSession(sid, onEvent, receiveOnly).catch(err => {
          log.error(`重连失败 (sid=${sid}):`, err)
        })
      }, delay)
    }
    return
  }

  // 确保 Token 已加载（桌面应用运行时获取）
  await ensureTokenLoaded()
  if (!isChannelStillValid(sid)) return

  const token = getToken()
  if (!token) {
    const ch = getChatStore().channels.get(sid)
    if (!ch) return
    ch.connected = false
    ch.error = '连接失败：未能获取认证令牌'
    if (ch.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      return
    }
    const delay = getReconnectDelay(ch.reconnectAttempts)
    ch.reconnectAttempts++
    ch.reconnectTimer = setTimeout(() => {
      connectSession(sid, onEvent, receiveOnly).catch(err => {
        log.error(`重连失败 (sid=${sid}):`, err)
        const chInner = getChatStore().channels.get(sid)
        if (chInner && !chInner.error) {
          chInner.error = `重连失败：${err instanceof Error ? err.message : String(err)}`
        }
      })
    }, delay)
    return
  }
  // 最终校验：通道在 await 后可能已被移除
  if (!isChannelStillValid(sid)) return
  const chFinal = getOrCreateChannel(sid)
  // 防止 await 间隙其它调用已创建 WS
  if (chFinal.ws && (chFinal.ws.readyState === WebSocket.OPEN || chFinal.ws.readyState === WebSocket.CONNECTING)) {
    return
  }
  const url = `${getWsBase()}/ws/chat/${sid}`
  chFinal.ws = new WebSocket(url, [token])
  const ws = chFinal.ws  // 本地引用，避免后续代码重复解引用

    ws.onopen = () => {
      if (isSessionDeleted(sid)) return
      touch()
      chFinal.connected = true
      chFinal._disconnectedAt = null
      chFinal.reconnectAttempts = 0  // 连接成功，重置退避计数
      chFinal.error = null  // 清除连接错误状态
      chFinal.errorCategory = null
      chFinal.errorTraceId = null
      chFinal.errorDiagnostic = null
      if (chFinal.reconnectTimer) {
        clearTimeout(chFinal.reconnectTimer)
        chFinal.reconnectTimer = null
      }
      log.debug(`WS connected: session=${sid}`)
      // 修复 R-005：初始化 pong 时间戳，启动心跳 ping 定时器，每 30s 发送 ping 检测静默断开。
      chFinal._lastPongAt = Date.now()
      // 浏览器 TCP keepalive 默认超时过长（可达 2h+），靠 close 事件触发重连
      // 在网络异常断开时无法及时恢复。应用层心跳确保 in-flight 连接
      // 在 30s + RTT 内被检测到失效并发起重连。
      if (chFinal._pingTimer) clearInterval(chFinal._pingTimer)
      // PONG_TIMEOUT_GRACE：pong 响应的最大允许静默时间（ms）。
      // 在 PING_INTERVAL (30s) 基础上附加 5s 余量，即超过 35s 未收到 pong 则认为连接已失效。
      const PONG_TIMEOUT_GRACE = 5000
      const sendPing = () => {
        const ch = getChatStore().channels.get(sid)
        if (!ch?.ws || ch.ws.readyState !== WebSocket.OPEN) {
          // 连接已断开，清除定时器
          const chInner2 = getChatStore().channels.get(sid)
          if (chInner2?._pingTimer) {
            clearInterval(chInner2._pingTimer)
            chInner2._pingTimer = null
          }
          return
        }
        // 检查 pong 是否超时（检测单向丢包、后端死锁等无法通过 ws.send 感知的故障）
        if (Date.now() - ch._lastPongAt > 30000 + PONG_TIMEOUT_GRACE) {
          log.warn(`pong 超时 (sid=${sid}), 主动关闭 WebSocket 触发重连`)
          // 用自定义异常码(4000)关闭：onclose 不会把 code===1000 判为"有意断开"
          // 而不重连，从而让心跳检测到的死连接真正触发重连。
          ch.ws.close(4000, 'pong timeout')
          return
        }
        sendClientMessage(ch.ws, { type: 'ping' })
      }
      // 连接后立即发送首次 ping，确保健康检测立即生效
      sendPing()
      chFinal._pingTimer = setInterval(sendPing, 30000)
    if (receiveOnly) return
    // 修复：重连后若上一轮 currentTurn 仍卡住（WS 中断时未收到 done/error），
    // 必须清理否则 isStreaming 永久为 true，且中断的轮次数据会因下次 send 被覆盖而丢失。
    // 后端 WS 断开时已 cancel agent_task，所以这个 currentTurn 永远等不到 done 事件。
    if (chFinal.isStreaming && chFinal.currentTurn) {
      log.warn(`重连检测到中断的轮次 (turn.id=${chFinal.currentTurn.id}), 推入 turns 并重置状态`)
      finalizeInterruptedTurn(sid, chFinal, persistTurns)
    }
    // CACHE-RECONCILE-001：重连成功后与后端校准本地缓存——
    // 断线期间其他窗口/其他路径可能已撤回或完成轮次
    void reconcileTurnsWithBackend(sid, chFinal)
    // R11：Runtime 快照与有界事件回放独立于聊天回合状态机，重连后恢复
    // 运行态，供工作台其它面板读取同一会话的健康和序列进度。
    void useSessionRuntimeStore.getState().recover(sid).catch((error) => {
      log.debug(`Runtime recovery failed (sid=${sid}):`, error)
    })
    void import('@/components/workbench/design/designCanvasStorage')
      .then(({ retryPendingCanvasWrites }) => retryPendingCanvasWrites(sid))
      .catch((error) => log.warn('Canvas offline write retry failed:', error))
    useRuntimeRunsStore.getState().requestRunsRefresh(sid, 120)
  }

  ws.onclose = (event) => {
    touch()
    if (chFinal._turnWatchdog) { clearTimeout(chFinal._turnWatchdog); chFinal._turnWatchdog = null }
    chFinal.connected = false
    // 只记第一次断开的时间：后续重试失败不应把「已等 N 秒」重置回 0。
    if (!chFinal._disconnectedAt) chFinal._disconnectedAt = Date.now()
    // 清理心跳 ping 定时器（修复 R-005）
    if (chFinal._pingTimer) {
      clearInterval(chFinal._pingTimer)
      chFinal._pingTimer = null
    }
    if (isSessionDeleted(sid)) return
    // 认证失败（Token 过期/轮换）— 刷新 Token 后重连
    if (event.code === 4001) {
      log.debug(`WS auth failure (4001), refreshing token...`)
      resetToken()  // 强制下次请求重新获取 Token
    }
    // 修复：WS 断开时立即清理中断的轮次，无需等待重连。
    // 如果不清理，isStreaming 永久为 true，currentTurn 卡住，后续 send() 行为异常。
    if (chFinal.isStreaming && chFinal.currentTurn) {
      log.warn(`WS 断开检测到中断的轮次 (turn.id=${chFinal.currentTurn.id}), 立即推入 turns 并重置状态`)
      // WS 断开是数据可能丢失的边界，同步落盘（PERF-002）
      finalizeInterruptedTurn(sid, chFinal, flushPersistTurns, event.code !== 1000 && !receiveOnly)
    }
    // 正常关闭（code 1000）— 不重连，视为有意断开
    if (event.code === 1000) {
      useSessionRuntimeStore.getState().clear(sid)
      log.debug(`WS normal close (1000), session=${sid}, not reconnecting`)
      return
    }
    // 超过最大重连次数，停止重连
    if (chFinal.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      log.error(`WS 已达最大重连次数 (${MAX_RECONNECT_ATTEMPTS})，停止重连`)
      chFinal.error = '连接失败：已达最大重连次数，请刷新页面重试'
      return
    }
    // 指数退避重连
    const delay = getReconnectDelay(chFinal.reconnectAttempts)
    chFinal.reconnectAttempts++
    // 握手失败（code 1006 异常关闭，未收到任何 close frame）降级为 debug，
    // 避免在 sidecar 未启动时污染控制台（浏览器自身仍会打印资源加载 error，无法抑制）
    log.debug(`WS closed: session=${sid}, code=${event.code}, reconnecting in ${delay}ms (attempt ${chFinal.reconnectAttempts})`)
    // 修复 R-002：捕获重连 timer 中 connectSession 的未处理 rejection
    chFinal.reconnectTimer = setTimeout(() => {
      connectSession(sid, onEvent, receiveOnly).catch(err => {
        log.error(`重连失败 (sid=${sid}):`, err)
        const ch = getChatStore().channels.get(sid)
        if (ch && !ch.error) {
          ch.error = `重连失败：${err instanceof Error ? err.message : String(err)}`
        }
      })
    }, delay)
  }

  ws.onerror = () => {
    touch()
    // onerror 后通常会触发 onclose，退避重连在 onclose 中处理
    // 握手阶段失败（readyState 仍为 CONNECTING）降级为 debug，避免 sidecar 未启动时噪声
    if (ws.readyState === WebSocket.CONNECTING) {
      log.debug(`WS handshake error (CONNECTING): session=${sid}`)
    } else {
      log.warn(`WS error: session=${sid}`)
    }
  }

  ws.onmessage = (event: MessageEvent) => {
    try {
      const msg: ServerEvent = JSON.parse(event.data)
      // 阶段〇-3 协议握手帧（docs/contracts/ws-events.md）：记录版本后不进事件
      // 路由。hello 不在 ServerEvent 联合中，经宽化类型识别，后续版本协商在此扩展。
      const rawType = (msg as { type?: string }).type
      if (rawType === 'session_deleted') {
        const payload = (msg as { payload?: { session_id?: string } }).payload
        if (payload?.session_id === sid) {
          turnStartedAtBySession.delete(sid)
          void applySessionDeletion(sid).catch((error) => {
            log.error(`Session cache cleanup failed (sid=${sid}):`, error)
          })
          disconnectSession(sid)
        }
        return
      }
      if (isSessionDeleted(sid)) return
      if (receiveOnly && rawType !== 'deck_sync_conflict' && rawType !== 'deck_project_patch') {
        if (rawType === 'pong') chFinal._lastPongAt = Date.now()
        return
      }
      if (rawType === 'hello') {
        const payload = (msg as { payload?: { protocol_version?: number; runtime_protocol_version?: number } }).payload
        log.info('WS hello: protocol_version =', payload?.protocol_version ?? 'unknown', 'session:', sid)
        if (payload?.runtime_protocol_version === 1) {
          void useSessionRuntimeStore.getState().recover(sid).catch((error) => {
            log.debug(`Runtime recovery failed (sid=${sid}):`, error)
          })
        }
        return
      }
      const runtimeHint = (msg as { runtime?: { eventEpoch?: string; seq?: number } }).runtime
      if (runtimeHint && !receiveOnly) workbenchEventBuffer.pushHint(sid, runtimeHint)
      if (rawType === 'runtime_state') {
        if (!receiveOnly) workbenchEventBuffer.pushHint(sid, {})
        return
      }
      // 设计画布 Agent 命令走真实 renderer 画布执行，结果用同一会话 WS 回传；
      // 它不属于 ServerEvent 事件流，避免进入聊天 turn 状态机。
      if (rawType === 'canvas_project_patch') {
        // 别的窗口把画布改了：按 revision 合并后只应用最新补丁，不回执（不回执才不会触发二次广播）。
        const payload = (msg as { payload?: unknown }).payload
        workbenchEventBuffer.pushPatch({
          key: `canvas:${sid}`,
          kind: 'canvas',
          sessionId: sid,
          revision: patchRevisionOf(payload, 'project'),
          value: payload,
        })
        return
      }
      if (rawType === 'canvas_command') {
        const payload = (msg as { payload?: unknown }).payload
        const commandPayload = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
        void import('@/components/workbench/design/designCanvasAgentBridge')
          .then(({ handleCanvasAgentCommand }) => handleCanvasAgentCommand(
            sid,
            commandPayload,
            (result) => sendClientMessage(ws, { type: 'canvas_agent_result', payload: result }),
            (patch) => sendClientMessage(ws, { type: 'canvas_project_patch', payload: patch }),
          ))
          .catch((error) => {
            log.error('Canvas command failed to load/run:', error)
            const requestId = typeof commandPayload.request_id === 'string' ? commandPayload.request_id : ''
            if (requestId && getChatStore().channels.get(sid)?.ws === ws && ws.readyState === 1) {
              sendClientMessage(ws, { type: 'canvas_agent_result', payload: { request_id: requestId, error: '画布执行模块暂不可用，请重试' } })
            }
          })
        return
      }
      if (rawType === 'deck_sync_conflict') {
        if (getChatStore().channels.get(sid)?.ws === ws) {
          void import('@/components/workbench/deck/deckSync')
            .then(({ notifyDeckSyncConflict }) => notifyDeckSyncConflict(sid))
            .catch((error) => log.warn('Deck conflict notice failed:', error))
          useRuntimeRunsStore.getState().setSyncStatus('deck', sid, 'conflict')
        }
        return
      }
      if (rawType === 'deck_project_patch') {
        const payload = (msg as { payload?: unknown }).payload
        workbenchEventBuffer.pushPatch({
          key: `deck:${sid}`,
          kind: 'deck',
          sessionId: sid,
          revision: patchRevisionOf(payload, 'deck'),
          value: payload,
        })
        return
      }
      if (rawType === 'deck_command') {
        const payload = (msg as { payload?: unknown }).payload
        const commandPayload = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
        void import('@/components/workbench/deck/deckAgentBridge')
          .then(({ handleDeckAgentCommand }) => handleDeckAgentCommand(
            sid,
            commandPayload,
            (result) => {
              if (getChatStore().channels.get(sid)?.ws === ws && ws.readyState === 1) {
                sendClientMessage(ws, { type: 'deck_agent_result', payload: result })
              }
            },
          ))
          .catch((error) => {
            log.error('Deck command failed to load/run:', error)
            const requestId = typeof commandPayload.request_id === 'string' ? commandPayload.request_id : ''
            if (requestId && getChatStore().channels.get(sid)?.ws === ws && ws.readyState === 1) {
              sendClientMessage(ws, { type: 'deck_agent_result', payload: { request_id: requestId, error: '演示执行模块暂不可用，请重试' } })
            }
          })
        return
      }
      if (!receiveOnly) observeChatStreamEvent(sid, rawType, (msg as { payload?: unknown }).payload)
      log.debug('WS event received:', msg.type, 'session:', sid, msg.type === 'ask_user' ? {
        tool_name: (msg as AskUserEvent).payload?.tool_name,
        interaction_id: (msg as AskUserEvent).payload?.interaction_id,
      } : '')
      onEvent(sid, msg)
    } catch (e) {
      log.error('WS message parse/handle error:', e)
    }
  }
}

export function ensureConnected(sid: string, onEvent: EventSink, receiveOnly = false) {
  if (isSessionDeleted(sid)) return
  touch()
  if (!sid) {
    log.warn(`跳过空 sid`)
    return
  }
  // 会话尚未初始化时 useChat 用 '__pending__' 占位；等真实 sessionId 到达再连，
  // 这里不是错误（首屏每次都会走到），用 debug 避免误导性报错噪音。
  if (sid === '__pending__') {
    log.debug('会话尚未初始化，等待真实 sessionId 后再连接')
    return
  }
  if (!isValidSessionId(sid)) {
    log.error(`拒绝连接：非法的 sessionId "${sid}"`)
    return
  }
  const ch = getOrCreateChannel(sid)
  if (ch.initialized) {
    log.debug(`会话 ${sid} 已初始化, 跳过`)
    return
  }
  log.debug(`初始化会话 ${sid} 的 WebSocket 连接`)
  ch.initialized = true
  // 修复 R-002：捕获 connectSession 的未处理 rejection，设置错误状态
  connectSession(sid, onEvent, receiveOnly).catch(err => {
    log.error(`connectSession 失败 (sid=${sid}):`, err)
    const ch = getChatStore().channels.get(sid)
    if (ch) {
      ch.error = `连接失败：${err instanceof Error ? err.message : String(err)}`
      ch.connected = false
    }
  })
}
