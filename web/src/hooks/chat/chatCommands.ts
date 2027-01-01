/**
 * hooks/chat/chatCommands.ts — 会话命令面（从 useChat.ts 搬出，R13 D4）。
 *
 * 这里只有「把用户动作翻译成 WS 消息」的函数：发送、取消、审批回执、
 * 计划/目标/检查点、排队清空、撤回、重连、错误消隐。所有守卫与失败返回
 * 逐字沿用拆分前的实现（APPROVAL-LOSS-001 / CANCEL-FEEDBACK-001 /
 * TURN-WATCHDOG-001 等注释保留在原位置）。
 */

import type { MutableRefObject } from 'react'

import type { ChatTurn, ClientMessage, CompactionReason, ServerEvent, TaskBriefMessage } from '@/types'
import { useChatStore } from '@/stores/chat'
import { api } from '@/api'
import { generateUUID } from '@/utils/env'
import { createLogger } from '@/utils/logger'
import { buildFlatMessage, buildTimestamp } from '@/utils/references'
import type { ParsedRef } from '@/utils/references'
import { recapTouch } from './recap'
import { shouldFinalizeLostStream, LOST_STREAM_PLACEHOLDER } from '@/lib/streamReconcile'
import { ensureConnected, sendClientMessage, TURN_WATCHDOG_MS } from './sessionConnection'
import { notifyChatAttention } from '@/lib/chatAttention'
import {
  flushPersistTurns,
  getChatStore,
  getOrCreateChannel,
  markFailedTurn,
  refreshSessions,
  type SessionChannel,
} from './turnStore'

const log = createLogger('chat')

/** CANCEL-CONVERGE-001：点停止后等后端 done{cancelled} 的宽限期。 */
const CANCEL_CONVERGE_MS = 8000

/**
 * STREAM-RECONCILE-001：流式对账。
 *
 * 实测过一整条链：开轮 → 降级到免费池 → 429 → 四个兜底候选全失败 → 后端
 * 记了 AGENT_ERROR 并回放终态帧，但前端一条都没收到（WS 没断、广播有连接），
 * 界面于是永久"正在生成"：附件禁用、输入被当 steering、错误无从显示。
 *
 * 结论：**不能只依赖 WS 事件流收敛回合**。流式期间定期问服务端一句
 * `is_streaming`，服务端说结束而本地还在转，就按对账结果收尾并说明。
 * 判定条件抽在 `lib/streamReconcile`，那份有单测。
 */
const STREAM_PROBE_MS = 5000

function clearStreamProbe(ch: { _streamProbe?: ReturnType<typeof setInterval> | null }): void {
  if (ch._streamProbe) {
    clearInterval(ch._streamProbe)
    ch._streamProbe = null
  }
}

function startStreamProbe(sid: string): void {
  const ch = getChatStore().channels.get(sid)
  if (!ch) return
  clearStreamProbe(ch)
  ch._streamProbe = setInterval(() => {
    const cur = getChatStore().channels.get(sid)
    if (!cur || !cur.isStreaming) {
      if (cur) clearStreamProbe(cur)
      return
    }
    const quietFor = Date.now() - (cur.lastActivityAt ?? cur.streamStartedAt ?? Date.now())
    void api.getSessionState(sid).then((state) => {
      const live = getChatStore().channels.get(sid)
      if (!live) return
      if (!shouldFinalizeLostStream({
        isStreaming: live.isStreaming,
        quietMs: quietFor,
        serverIsStreaming: state.is_streaming,
      })) return
      log.warn(`服务端已结束但本地仍在流式，按对账结果收尾 (session=${sid})`)
      if (live.currentTurn) {
        const lost = live.currentTurn
        if (!lost.finalAnswer) {
          lost.finalAnswer = LOST_STREAM_PLACEHOLDER
        }
        live.turns.push(lost)
        markFailedTurn(live)
        live.currentTurn = null
      }
      live.isStreaming = false
      live.streamPhase = 'error'
      live.streamStartedAt = null
      live.isAwaitingUser = false
      live._awaitingToolName = null
      live.error = '这一轮的结束信号没有送达（可能是连接抖动丢了帧）。已按服务端状态收尾，可直接重试。'
      live.errorCategory = 'system_error'
      clearStreamProbe(live)
      if (!live.privateMode) flushPersistTurns(sid)
    }).catch(() => {
      /* 对账失败不打扰用户，下一拍再试 */
    })
  }, STREAM_PROBE_MS)
}

export interface ChatRuntime {
  sidRef: MutableRefObject<string>
  activeChannel: { value: SessionChannel }
  touch: () => void
  /** 连接层要的事件回调（useChat 的 handleEventForChannel），reconnect 时重新挂上。 */
  onEvent: (sid: string, event: ServerEvent) => void
}

export function createChatCommands(rt: ChatRuntime) {
  const { sidRef, activeChannel, touch, onEvent } = rt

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
    //
    // GHOST-STREAM-001：实测存在"isStreaming=true 但 currentTurn 为空"的幽灵态
    //（上一轮 turn 已丢、结算事件也没到）。此时守卫会把用户每一条输入都拒掉，
    // UI 又只在 isStreaming 时把它当 steering 收进"实时调整"面板 —— 表现就是
    // 发了没反应、附件禁用、也没有任何错误。没有轮次可保护，就地复位再发。
    if (ch.isStreaming) {
      if (!ch.currentTurn) {
        log.warn(`幽灵流式态（无当前轮次），就本地复位后继续发送 (session=${sidRef.current})`)
        ch.isStreaming = false
        ch.streamPhase = 'idle'
        ch.streamStartedAt = null
        ch.isAwaitingUser = false
        ch._awaitingToolName = null
        if (ch._turnWatchdog) {
          clearTimeout(ch._turnWatchdog)
          ch._turnWatchdog = null
        }
      } else {
        log.warn(`流式输出进行中，拒绝发送 (session=${sidRef.current})`)
        return false
      }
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
    const watchdogSid = sidRef.current
    ch._turnWatchdog = setTimeout(() => {
      const c = getChatStore().channels.get(watchdogSid)
      if (!c || !c.isStreaming) return
      log.warn(`轮次看门狗超时：强制复位 isStreaming (session=${watchdogSid})`)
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
        if (!c._cancelWatchdog) {
          notifyChatAttention('interrupted', `${watchdogSid}:${stalled.turnId || stalled.id}`,
            c._privateAtSend ?? c.privateMode, '这次等待超时了，打开 Maxma 可以重试。')
        }
        c.currentTurn = null
        c.isAwaitingUser = false
        c._awaitingToolName = null
        if (!c.privateMode) flushPersistTurns(watchdogSid)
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
    // STREAM-RECONCILE-001：开轮即挂对账器，防"终态事件丢失 → 永久转圈"
    startStreamProbe(sidRef.current)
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
        window.dispatchEvent(new CustomEvent('maxma:append-composer', { detail: { text, sessionId: sid, source: 'queue' } }))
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
    // CANCEL-CONVERGE-001：停止不能只靠后端的 done{cancelled}。
    // 实测 WS 在开轮窗口被服务端以 1013 关闭后，cancel 消息发不出去、done 也回不来，
    // 界面就永远停在 Stop。这里给 8 秒：真收不到回执就本地收尾，并明确告诉用户
    // "已请求停止、后端未确认"，而不是继续假装在跑。
    if (ch._cancelWatchdog) clearTimeout(ch._cancelWatchdog)
    const cancelSid = sid
    ch._cancelWatchdog = setTimeout(() => {
      const c = getChatStore().channels.get(cancelSid)
      if (!c) return
      c._cancelWatchdog = null
      if (!c.isStreaming) return
      log.warn(`停止未收到回执，本地收敛 (session=${cancelSid})`)
      const stalled = c.currentTurn
      if (stalled) {
        stalled.finalAnswer = stalled.finalAnswer || '（已请求停止，后端未确认；本条回复可能仍在服务端继续）'
        c.turns.push(stalled)
        markFailedTurn(c)
        c.currentTurn = null
      }
      c.isStreaming = false
      c.streamPhase = 'error'
      c.streamStartedAt = null
      c.isAwaitingUser = false
      c._awaitingToolName = null
      c.error = '已请求停止，但后端未确认（可能连接已断）。刷新页面可重新同步状态。'
      c.errorCategory = 'system_error'
      if (!c.privateMode) flushPersistTurns(cancelSid)
    }, CANCEL_CONVERGE_MS)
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

  // 修复 RECONNECT-STATE-001：手动重连（重置退避计数并重新连接）。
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
    ensureConnected(sidRef.current, onEvent)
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
    send, sendTaskBriefMessage, answerTaskBrief, executeTaskBrief, cancelTaskBrief,
    sendCollaborationMessage, sendTaskReview, clearQueuedMessages, cancel,
    sendUserResponse, sendExtensionUiResponse, sendArtifactAction, sendPlanResponse,
    sendPlanMode, sendCheckpointAction, sendGoalAction,
    removeTurns, reconnect, dismissError,
  }
}

