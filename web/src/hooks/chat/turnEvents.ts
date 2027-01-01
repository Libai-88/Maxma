/**
 * hooks/chat/turnEvents.ts — 回合级事件（作用于当前轮次）。
 *
 * 从 `hooks/useChat.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 与会话级的分工
 *
 * 这里每个 case 都要求 `currentTurn` 存在：token 追加、工具卡片、计划步骤、
 * 审批卡片。会话级事件（心跳/用量/目标/档位/队列/扩展 UI/记忆回执）在
 * `sessionEvents.ts`，且必须在 `currentTurn` 守卫**之前**处理。
 *
 * ## done 为什么在两处
 *
 * `done` 的会话级部分（同步 contextUsage、清流式状态）在 `sessionEvents`；
 * 这里的 `case 'done'` 负责把当前轮落库、清除失败轮索引、触发回顾调度。
 * 两处都在是设计使然：会话状态在 `currentTurn` 为 null 时也要更新。
 */

import { parseToolReceipt } from '@/lib/objectReferences'
import { notifyMaterialAdded } from '@/lib/materialUpdates'
import type {
  ArtifactEvent,
  AskUserEvent,
  ChatTurn,
  PlanCompletedEvent,
  PlanProposedEvent,
  PlanStepEndEvent,
  PlanStepErrorEvent,
  PlanStepStartEvent,
  ServerEvent,
  ToolCall,
} from '@/types'
import { showSystemNotification } from '@/lib/notify'
import { notifyChatAttention } from '@/lib/chatAttention'
import { scheduleTurnStickerResolve } from '@/utils/stickerTurnSync'
import { autoReadIfEnabled } from '@/hooks/useTts'
import { userFacingModelError } from '@/utils/modelErrors'
import { readModelFallback } from '@/lib/modelFallback'
import { warnUnknownInboundEvent } from './eventRegistry'
import { applyTurnUsageFromContextUsage } from './sessionEvents'
import {
  findLastPureThinking,
  findLastThinking,
  findRunningTool,
  findToolCallByCallId,
  toolBufferKey,
} from '@/hooks/chatTurns'
import { useWorkbenchStore } from '@/stores/workbench'
import { useAnnotationStore } from '@/stores/annotations'
import { annotationReplyMeta } from './annotationReplyMeta'
import { createLogger } from '@/utils/logger'
import {
  getChatStore,
  getSessionStore,
  flushPersistTurns,
  markFailedTurn,
  persistTurns,
  refreshSessions,
  touch,
  type ChannelWithFailedTurn,
  type SessionChannel,
} from './turnStore'
import { recapSchedule } from './recap'

/** 流式 token 的用量指标最多 10Hz 写一次，回合结束强制补最终值。 */
const USAGE_THROTTLE_MS = 100
const lastUsageWriteAt = new Map<string, number>()

/**
 * MOD-1：把服务端补发的降级摘要落到本轮（已有就跳过）。
 *
 * done 与 error 都是终态，且都可能携带 `model_fallback`：开轮瞬间的广播能
 * 掉在 WS 断线窗口里，若只在 done 补，任何"降级后仍然失败"的回合（实测就是
 * 免费池 429）都会彻底看不到换过模型。
 */
function appendFallbackNotice(turn: ChatTurn, payload: Record<string, unknown>): void {
  const raw = payload.model_fallback
  const fallback = readModelFallback(
    raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined,
  )
  if (!fallback) return
  if (turn.events.some((e) => e.kind === 'system' && e.detail === 'model_fallback')) return
  turn.events.push({
    kind: 'system',
    detail: 'model_fallback',
    content: `本地模型不可用，已自动切换：${fallback.from.label} / ${fallback.from.model} → ${fallback.to.label} / ${fallback.to.model}（${fallback.reason}）`,
    data: {
      from: { provider_id: fallback.from.providerId, model: fallback.from.model, label: fallback.from.label },
      to: { provider_id: fallback.to.providerId, model: fallback.to.model, label: fallback.to.label },
      reason: fallback.reason,
    },
    timestamp: Date.now(),
  })
}

function writeLiveContextUsage(sid: string, turn: ChatTurn, tokensText: string, force = false): void {
  if (sid !== getSessionStore().sessionId) return
  const now = Date.now()
  const last = lastUsageWriteAt.get(sid) ?? 0
  if (!force && now - last < USAGE_THROTTLE_MS) return
  lastUsageWriteAt.set(sid, now)
  const live = getChatStore().contextUsage
  const started = (turn as ChatTurn & { _streamStartedAt?: number })._streamStartedAt ?? now
  ;(turn as ChatTurn & { _streamStartedAt?: number })._streamStartedAt = started
  const outputTokens = Math.max(0, Math.floor(tokensText.length / 2))
  getChatStore().updateContextUsage({
    outputTokens,
    outputSpeed: outputTokens / Math.max(0.1, (now - started) / 1000),
    modelName: live.modelName,
  })
}

const log = createLogger('chat')


// ── tool_update throttling ──
// Accumulate partial_result deltas in a non-reactive buffer and flush via
// requestAnimationFrame.  Prevents rapid tool_execution_update events from
// triggering a reactive render per event.
const _toolUpdateBuffers = new Map<string, string>()
const _toolUpdatePending = new Set<string>()
let _toolUpdateRafId: number | null = null

// PERF-PARTIAL-001：单工具 partialResult 累积上限——长输出工具（bash 流式
// 日志等）的 partial_result 无限增长会撑爆 turn 内存与 localStorage 持久化
// 体积（每次全量 JSON.stringify）。超出部分丢弃，UI 展示截断内容。
const MAX_PARTIAL_RESULT_LEN = 64 * 1024

function flushToolUpdates() {
  _toolUpdateRafId = null
  touch()
  for (const key of _toolUpdatePending) {
    // key = `${sid}\0${turnId}\0${callId ?? toolName}`：同一轮同名工具并行时按 callId 分开
    const [sid, turnId, keyTail] = key.split('\0') as [string, string, string]
    const ch = getChatStore().channels.get(sid)
    if (!ch) { _toolUpdateBuffers.delete(key); continue }
    const turn = ch.turns.find(t => t.id === turnId) ?? ch.currentTurn
    if (!turn) { _toolUpdateBuffers.delete(key); continue }
    const tc = turn.events.find(
      (e): e is ToolCall => e.kind === 'tool' && e.status === 'running'
        && (e.callId === keyTail || (e.callId === undefined && e.name === keyTail)),
    )
    if (tc) {
      const buf = _toolUpdateBuffers.get(key)
      if (buf) {
        const next = (tc.partialResult ?? '') + buf
        tc.partialResult = next.length > MAX_PARTIAL_RESULT_LEN
          ? next.slice(-MAX_PARTIAL_RESULT_LEN)
          : next
      }
    }
    _toolUpdateBuffers.delete(key)
  }
  _toolUpdatePending.clear()
}

function notifyTurnDone(finalAnswer: string | null): void {
  if (!finalAnswer) return
  const plain = finalAnswer
    .replace(/```[\s\S]*?```/g, '（代码块）')
    .replace(/[#>*`_~[\]|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return
  showSystemNotification('Maxma — 任务完成', plain.length > 80 ? plain.slice(0, 80) + '…' : plain)
}

export function handleTurnEvent(sid: string, event: ServerEvent, ch: SessionChannel): void {
  const turn = ch.currentTurn
  if (!turn) return

switch (event.type) {
  case 'thinking_start':
    // CHAT-UX-002：记录开始时间，thinking_end 时算出耗时供 header 展示
    turn.events.push({ kind: 'thinking', tokens: '', done: false, becameAnswer: false, startedAt: Date.now() })
    break

  case 'token': {
    let lastThink = findLastThinking(turn.events)
    // 非推理模型不发 thinking_start，text_delta token 到达时没有 thinking block。
    // 自动创建一个 becameAnswer=true 的 block 作为流式回复容器，否则 token 被静默丢弃。
    //
    // ⚠️ THINK-SPLIT-001：**不能等 thinking_end**。
    // pi 的真实事件顺序（受控复现实测）是：
    //   thinking_start → thinking_delta… → text_delta… → thinking_end → text_end
    // 即文本增量全部到在 thinking_end **之前**。旧判据是"思考块已结束才另起
    // 答案块"，于是所有答案文字被拼进思考块，界面上思考与回答混成一段
    // （用户报障：回复开头是"用户想了解我。用 Maxma 人格介绍自己…"这类思考）。
    //
    // 正确判据：`text_delta` 一定是答案正文。只要最后一个块**不是**答案块，
    // 就另起一个——与我们处理 thinking_delta 的判据正好对称。
    if (!lastThink || !lastThink.becameAnswer) {
      turn.events.push({
        kind: 'thinking',
        tokens: '',
        done: false,
        becameAnswer: true,
      })
      lastThink = findLastThinking(turn.events)
    }
    if (lastThink) {
      // 修复 TOKEN-DEFENSE-001：token 字段缺失/非字符串时跳过，
      // 此前会把字面 "undefined" 拼进可见回复流
      const tok = event.payload?.token
      if (typeof tok === 'string' && tok) lastThink.tokens += tok
      writeLiveContextUsage(sid, turn, lastThink.tokens)
    }
    break
  }

  case 'thinking_delta': {
    // 追加推理 token 到当前 thinking block（与 token 事件分开，避免混入答案
    // 流。thinking_delta 一定是推理过程，不应 auto-create becameAnswer block）。
    const lastThink = findLastThinking(turn.events)
    if (lastThink && !lastThink.becameAnswer) {
      const delta = event.payload?.delta
      if (typeof delta === 'string' && delta) lastThink.tokens += delta
    }
    break
  }

  case 'thinking_end': {
    // THINK-SPLIT-001：必须找**纯思考**块。pi 的 thinking_end 在全部 text_delta
    // 之后才到，此时最后一块已是流式答案块——用 findLastThinking 会把答案块
    // 标成 done，而真正的思考块永远转圈。
    const lastThink = findLastPureThinking(turn.events)
    if (lastThink) {
      lastThink.done = true
      // CHAT-UX-002：算出思考耗时（秒，1 位小数），完成态 header 显示「思考 · N.Ns」
      if (lastThink.startedAt != null) {
        lastThink.elapsed = Math.max(0, Math.round((Date.now() - lastThink.startedAt) / 100) / 10)
      }
    }
    break
  }

  case 'tool_start': {
    log.debug(`tool_start: "${event.payload.tool_name}"`, { input: event.payload.input, session: sid })
    // 标记上一个 thinking 块为 consumed（工具调用前的中间思考，UI 不渲染）
    const lastThink = findLastThinking(turn.events)
    if (lastThink && !lastThink.becameAnswer) {
      lastThink.consumed = true
    }
    // 归属：有 tool_call_id 时**只认 id**。
    // 只按工具名找「最新的 running」会让同一轮里第二次 bash 的 tool_start
    // 改写第一次的输入（实测：A 的审批卡上显示 B 的命令），
    // 也会让 B 的审批覆盖 A 的 interaction——表现为审批卡反复出现、点了没用。
    const startCallId = event.payload.tool_call_id
    const byCallId = findToolCallByCallId(turn.events, startCallId)
    const legacyApproval = startCallId
      ? undefined
      : findRunningTool(turn.events, event.payload.tool_name)
    const reusable = byCallId
      ?? (legacyApproval?.interaction?.mode === 'approval' ? legacyApproval : undefined)
    if (reusable) {
      if (startCallId) reusable.callId = startCallId
      reusable.input = event.payload.input
      reusable.status = 'running'
      break
    }
    turn.events.push({
      kind: 'tool',
      ...(startCallId ? { callId: startCallId } : {}),
      // NEST-001：子调用（codemode / 复合工具经 ctx.executeTool 发起）带父 id。
      // 渲染层据此把它们缩进到父工具下面，而不是并排成独立步骤——
      // 否则一次 codemode 调用会炸出十几条看不出关系的工具行。
      ...(event.payload.parent_tool_call_id ? { parentCallId: event.payload.parent_tool_call_id } : {}),
      name: event.payload.tool_name,
      input: event.payload.input,
      output: null,
      elapsed: null,
      status: 'running',
    })
    break
  }

  case 'tool_end': {
    const receipt = parseToolReceipt(event.payload.tool_data, event.payload.run_id)
    if (receipt?.references.some((reference) => reference.kind === 'material')) {
      notifyMaterialAdded(sid)
    }
    const endCallId = event.payload.tool_call_id
    const tc = findToolCallByCallId(turn.events, endCallId) ?? findRunningTool(turn.events, event.payload.tool_name)
    if (tc) {
      // Flush any remaining buffered partial result before finalizing
      const key = toolBufferKey(sid, turn.id, event.payload.tool_name, endCallId ?? tc.callId)
      const buf = _toolUpdateBuffers.get(key)
      if (buf) {
        tc.partialResult = (tc.partialResult ?? '') + buf
        _toolUpdateBuffers.delete(key)
        _toolUpdatePending.delete(key)
      }
      if (receipt) tc.receipt = receipt
      tc.output = event.payload.output
      tc.elapsed = event.payload.elapsed ?? null
      tc.status = 'done'
      if (event.payload.tool_data) {
        tc.toolData = event.payload.tool_data
        if (event.payload.tool_name === 'task_tracker' && event.payload.tool_data) {
          ch.taskTrackerData = event.payload.tool_data as Record<string, unknown>
        }
      }
      log.debug(`tool_end: "${event.payload.tool_name}"`, {
        output_len: (event.payload.output || '').length,
        output_preview: (event.payload.output || '').slice(0, 100),
        has_tool_data: !!event.payload.tool_data,
        elapsed: event.payload.elapsed,
        session: sid,
      })
    }
    // ask_user 工具执行完毕 → 用户已回应，回到工作态
    if (ch.isAwaitingUser && event.payload.tool_name === ch._awaitingToolName) {
      ch.isAwaitingUser = false
      ch._awaitingToolName = null
    }
    break
  }

  case 'tool_error': {
    const errCallId = event.payload.tool_call_id
    const tc = findToolCallByCallId(turn.events, errCallId) ?? findRunningTool(turn.events, event.payload.tool_name)
    if (tc) {
      // Flush buffered partial result before marking error
      const key = toolBufferKey(sid, turn.id, event.payload.tool_name, errCallId ?? tc.callId)
      const buf = _toolUpdateBuffers.get(key)
      if (buf) {
        tc.partialResult = (tc.partialResult ?? '') + buf
        _toolUpdateBuffers.delete(key)
        _toolUpdatePending.delete(key)
      }
      tc.status = 'error'
      tc.output = event.payload.error ?? null
      tc.elapsed = event.payload.elapsed ?? null
    }
    break
  }

  case 'tool_update': {
    const upCallId = event.payload.tool_call_id
    const tc = findToolCallByCallId(turn.events, upCallId) ?? findRunningTool(turn.events, event.payload.tool_name)
    if (tc) {
      // Throttle via rAF: accumulate to non-reactive buffer, flush once per frame
      const key = toolBufferKey(sid, turn.id, event.payload.tool_name, upCallId ?? tc.callId)
      const buf = (_toolUpdateBuffers.get(key) ?? '') + event.payload.partial_result
      _toolUpdateBuffers.set(key, buf)
      if (!_toolUpdatePending.has(key)) {
        _toolUpdatePending.add(key)
      }
      if (_toolUpdateRafId === null) {
        _toolUpdateRafId = requestAnimationFrame(flushToolUpdates)
      }
    }
    break
  }

  case 'answer': {
    const lastThink = findLastThinking(turn.events)
    if (lastThink) {
      // 关键修复：工具调用（tool_start）会把最后一个 thinking 块标记为
      // consumed=true（工具调用前的中间思考，UI 不渲染）。当模型最终回复以
      // answer 事件一次性到达（不走 token 流）时，复用的是同一个块 ——
      // 必须清除 consumed，否则该块既不渲染、hasAnswerBlock() 又返回 true
      // 导致 finalAnswer 也被跳过，聊天页整条回复"消失"（活动中心却有记录）。
      lastThink.consumed = false
      lastThink.becameAnswer = true
      lastThink.tokens = event.payload.content
      // 非推理模型不发 thinking_end，必须在这里标记 done=true，
      // 否则 ThinkingBlock 的 spinner 永远转，"思考中" 标签不消失。
      lastThink.done = true
    }
    turn.finalAnswer = event.payload.content
    // 兜底：answer 自带权威 usage/provider/model（bridge 一直发，类型此前丢了）。
    // 有 llm_usage 的轮次已由上面累加，这里只在缺失时补一次。
    if (!turn.usage && (event.payload.usage || event.payload.model)) {
      const u = event.payload.usage ?? null
      const n = (v: unknown): number | null =>
        typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
      turn.usage = {
        provider: event.payload.provider ?? null,
        model: event.payload.model ?? null,
        inputTokens: n(u?.input),
        outputTokens: n(u?.output),
        cacheReadTokens: n(u?.cacheRead),
        cacheWriteTokens: n(u?.cacheWrite),
        durationMs: n(event.payload.request_duration_ms),
        cacheStatus: n(u?.cacheRead) !== null ? 'observed' : null,
        priceStatus: null,
        requests: 1,
        warmCalls: 0,
      }
    }
    // 显式表情指令 → 精确贴纸标记（混合检索/在线补图统一走后端，原位替换不丢流式正文）
    if (event.payload?.content) {
      scheduleTurnStickerResolve(turn, sid)
    }
    break
  }

  case 'done': {
    ch.taskBrief = null
    if (ch._turnWatchdog) { clearTimeout(ch._turnWatchdog); ch._turnWatchdog = null }
    // CANCEL-CONVERGE-001：后端的停止回执到了，撤掉本地兜底，别误报"未确认"
    if (ch._cancelWatchdog) { clearTimeout(ch._cancelWatchdog); ch._cancelWatchdog = null }
    // CHAT-UX-012：本轮成功完成 → 清除失败轮索引，重试回退「取最后一轮」现行为
    ;(ch as ChannelWithFailedTurn).failedTurnIndex = null
    ch.isAwaitingUser = false
    ch._awaitingToolName = null
    // TURN-OWNERSHIP-001：记录已终结轮次 id，用于过滤迟到事件
    const doneTurnId = (event.payload as Record<string, unknown>).turn_id
    if (typeof doneTurnId === 'string' && doneTurnId) {
      ch._lastDoneTurnId = doneTurnId
    }
    // 存储后端 turn_id，用于关联后台记忆 consumer 的事件
    if (ch.currentTurn && (event.payload as Record<string, unknown>).turn_id) {
      ch.currentTurn.turnId = (event.payload as Record<string, unknown>).turn_id as string
      log.debug(`turnId set on turn.id=${ch.currentTurn.id}: ${ch.currentTurn.turnId}`)
    }
    if (ch.currentTurn) {
      const turnToFinalize = ch.currentTurn
      const lastThink = findLastThinking(turnToFinalize.events)
      if (lastThink) writeLiveContextUsage(sid, turnToFinalize, lastThink.tokens, true)
      lastUsageWriteAt.delete(sid)
      const trackBecame = lastThink?.becameAnswer
      // UX-EMPTY-001：模型返回空内容（内容过滤/拒绝）且无任何工具/思考
      // 活动时，done 到达后该轮 UI 空白（"发出去没回音"的假死感）。
      // 补占位文案让用户明确知道"本轮没有内容"并可重试。
      const donePayload = event.payload as Record<string, unknown>
      // MOD-1：结算时补发的降级摘要（done / error 两条终态都要补，见 helper）
      appendFallbackNotice(turnToFinalize, donePayload)
      if (
        donePayload.empty === true
        && !turnToFinalize.finalAnswer
        && turnToFinalize.events.length === 0
      ) {
        turnToFinalize.finalAnswer = '（本轮没有生成回复内容，请重试或换一种问法）'
        ch.error = '模型未返回内容'
        ch.errorCategory = 'system_error'
      }
      // 每轮用量收口：done.payload.context_usage 带的是**本轮**聚合
      // （model_request_count / input/output/cache / latency_ms / model_name），
      // 一直只喂给了上下文徽标。这里补进 turn.usage，让回答下方能显示
      // "哪个模型、用了多少 token、多久"；若 llm_usage 已逐次累加则不覆盖。
      applyTurnUsageFromContextUsage(turnToFinalize, donePayload.context_usage)
      // 被停止的轮次：保留已流出的半句，但打上标记，界面据此显示「已停止」。
      if (donePayload.cancelled === true) {
        turnToFinalize.cancelled = true
      }
      log.debug(`会话 ${sid}: becameAnswer=${trackBecame}, events=${turnToFinalize.events.length}, finalAnswer=${turnToFinalize.finalAnswer?.slice(0, 50) ?? 'null'}`)
      ch.turns.push(turnToFinalize)
      scheduleTurnStickerResolve(turnToFinalize, sid, true)
      // GAP-A3-001：任务完成系统通知（仅后台窗口时弹出）
      if (donePayload.cancelled !== true && donePayload.empty !== true) {
        notifyTurnDone(turnToFinalize.finalAnswer)
      }
      // GAP-A2-001：自动朗读回复（配置启用 auto_read 时）
      if (turnToFinalize.finalAnswer) {
        autoReadIfEnabled(turnToFinalize.finalAnswer)
        if (donePayload.cancelled !== true && !turnToFinalize.finalAnswer.startsWith('（本轮没有生成回复')) {
          useAnnotationStore.getState().attachAssistantReply(sid, turnToFinalize.finalAnswer, annotationReplyMeta(turnToFinalize.events))
        } else if (donePayload.cancelled === true) {
          useAnnotationStore.getState().clearPendingReply(sid)
        }
      } else if (donePayload.cancelled === true) {
        useAnnotationStore.getState().clearPendingReply(sid)
      }
      // GAP-B3-001：轮次完成 → 调度闲置回顾（用户活动会重置计时）
      recapSchedule(sid, persistTurns)
      if (ch.currentTurn?.id === turnToFinalize.id) {
        ch.currentTurn = null
      }
      ch.isStreaming = false
      if (!(ch._privateAtSend ?? ch.privateMode)) {
        persistTurns(sid)
      }
      void refreshSessions()  // 轮次结束，刷新会话列表以更新 message_count
    } else {
      log.warn(`会话 ${sid} 的 done 事件到达时 currentTurn 为 null`)
      ch.isStreaming = false
      ch.streamPhase = 'completed'
    }
    break
  }

  case 'error': {
    const stopRequested = Boolean(ch._cancelWatchdog)
    ch.streamPhase = 'error'
    ch.streamStartedAt = null
    useAnnotationStore.getState().clearPendingReply(sid)
    if (ch._turnWatchdog) { clearTimeout(ch._turnWatchdog); ch._turnWatchdog = null }
    if (ch._cancelWatchdog) { clearTimeout(ch._cancelWatchdog); ch._cancelWatchdog = null }
    ch.isAwaitingUser = false
    ch._awaitingToolName = null
    // 修复 ERROR-TURN-OWNERSHIP-001：error 终结轮次同样记录 turn_id，
    // 此后旧轮迟到的 tool_end/tool_update 事件不再污染新轮
    const errTurnId = (event.payload as Record<string, unknown>).turn_id
    if (typeof errTurnId === 'string' && errTurnId) {
      ch._lastDoneTurnId = errTurnId
    }
    ch.error = userFacingModelError(event.payload.message, event.payload.diagnostic)
    ch.errorCategory = event.payload.category ?? null
    ch.errorTraceId = event.payload.trace_id ?? null
    ch.errorDiagnostic = event.payload.diagnostic && typeof event.payload.diagnostic === 'object'
      ? event.payload.diagnostic as Record<string, unknown>
      : null
    ch.isStreaming = false
    // 清理当前轮次：error 到达时该 turn 不会再有后续事件，
    // 若不清空会被下一条 send() 覆盖丢失
    if (ch.currentTurn) {
      const interrupted = ch.currentTurn
      // MOD-1：降级后仍然失败时 error 是终态，摘要跟着 error 一起补。
      appendFallbackNotice(interrupted, event.payload as Record<string, unknown>)
      // ERR-IN-TURN-001：错误条是通道级瞬时状态，done/刷新后就没了；把原因同时
      // 写进这一轮，用户回头翻还能看到"那次为什么失败"。
      interrupted.events.push({
        kind: 'system',
        detail: 'turn_error',
        content: ch.error,
        timestamp: Date.now(),
      })
      if (!interrupted.finalAnswer) {
        interrupted.finalAnswer = '（发生错误，回复未完成）'
      }
      ch.turns.push(interrupted)
      // CHAT-UX-012：失败轮落库 → 绑定失败轮索引供重试定位
      markFailedTurn(ch)
      if (event.payload.category !== 'cancelled' && !stopRequested) {
        notifyChatAttention('interrupted', `${sid}:${typeof errTurnId === 'string' && errTurnId || interrupted.turnId || interrupted.id}`,
          ch._privateAtSend ?? ch.privateMode, '这次回复没能写完。打开 Maxma 查看或重试。')
      }
      ch.currentTurn = null
      // ERR-PERSIST-001：失败轮必须立即落盘。此前只 push 不 flush，刷新后
      // 这一轮只剩历史里的"未生成文字回复"，降级卡与错误原因全丢——实测
      // 就是这么复现出"R14 的降级提示看不见"的。
      if (!(ch._privateAtSend ?? ch.privateMode)) flushPersistTurns(sid)
    }
    log.warn(`error: ${event.payload.code} (${event.payload.category ?? 'unknown'})`, event.payload.message)
    break
  }

  case 'retry_start':
    if (turn) {
      turn.events.push({
        kind: 'system',
        detail: 'retry_start',
        content: `重试第 ${event.payload.attempt}/${event.payload.max_attempts} 次（延迟 ${event.payload.delay_ms}ms）: ${event.payload.error_message}`,
        timestamp: Date.now(),
      })
    }
    break

  case 'retry_end': {
    const msg = event.payload.success
      ? `重试成功（第 ${event.payload.attempt} 次后恢复）`
      : `重试失败: ${event.payload.final_error ?? '未知错误'}`
    if (turn) {
      turn.events.push({
        kind: 'system',
        detail: 'retry_end',
        content: msg,
        timestamp: Date.now(),
      })
    }
    break
  }

  case 'todo_reminder':
    if (turn) {
      turn.events.push({
        kind: 'system',
        detail: 'todo_reminder',
        content: `待办提醒 (${event.payload.attempt}/${event.payload.max_attempts}): ${event.payload.todos.map(t => `[${t.status}] ${t.content}`).join('; ')}`,
        timestamp: Date.now(),
      })
    }
    break

  case 'notice': {
    const prefix = `[${event.payload.level.toUpperCase()}]`
    const source = event.payload.source ? ` (${event.payload.source})` : ''
    if (turn) {
      turn.events.push({
        kind: 'system',
        detail: 'notice',
        content: `${prefix}${source}: ${event.payload.message}`,
        timestamp: Date.now(),
      })
    }
    break
  }

  case 'model_fallback':
    if (turn) {
      turn.events.push({
        kind: 'system',
        detail: 'model_fallback',
        content: `本地模型不可用，已自动切换：${event.payload.from.label} / ${event.payload.from.model} → ${event.payload.to.label} / ${event.payload.to.model}（${event.payload.reason}）`,
        // 结构化一份：回退卡要按"原渠道/新渠道/原因"三段排版，并提供改用入口，
        // 只靠拼好的中文串回推字段太脆。
        data: {
          from: event.payload.from,
          to: event.payload.to,
          reason: event.payload.reason,
        },
        timestamp: Date.now(),
      })
    }
    break

  case 'irc_message':
    if (turn) {
      turn.events.push({
        kind: 'system',
        detail: 'irc_message',
        content: `[IRC] ${event.payload.from} → ${event.payload.to}: ${event.payload.body}`,
        timestamp: Date.now(),
      })
    }
    break

  case 'ask_user': {
    const ae = event as AskUserEvent
    const mode = ae.payload.mode
    ch.streamPhase = 'awaiting_user'
    ch.isAwaitingUser = true
    ch._awaitingToolName = ae.payload.tool_name
    notifyChatAttention('attention',
      `${sid}:${ae.payload.interaction_id || ae.payload.tool_call_id || `${turn.turnId || turn.id}:${ae.payload.tool_name}`}`,
      ch._privateAtSend ?? ch.privateMode,
      mode === 'approval' ? '有一步需要审批，打开 Maxma 查看。' : '有个问题等你回答，打开 Maxma 查看。')
    log.debug('received ask_user event:', {
      tool_name: ae.payload.tool_name,
      question: ae.payload.question?.slice(0, 50),
      mode,
      interaction_id: ae.payload.interaction_id,
      session: sid,
    })
    const approvalCallId = ae.payload.tool_call_id
    let runningTool = approvalCallId
      ? findToolCallByCallId(turn.events, approvalCallId)
      : findRunningTool(turn.events, ae.payload.tool_name)
    // 该事件已经有交互了 → 这次 ask_user 属于另一次同名调用，必须另建占位，
    // 否则会把上一张未答复的审批卡覆盖掉（APPROVAL-LOSS-002）。
    if (runningTool?.interaction) runningTool = undefined
    log.debug('ask_user target:', runningTool ? {
      name: runningTool.name,
      status: runningTool.status,
      call_id: runningTool.callId ?? null,
    } : 'NOT FOUND')
    // ApprovalToolNode 场景：ask_user 事件先于 tool_start 到达（工具尚未执行，等待审批），
    // 此时 runningTool 不存在，需先创建一个 running 状态的 tool event 承载 interaction 数据，
    // 待用户批准后 ApprovalToolNode 才执行工具，后续 tool_start/tool_end 会通过 findRunningTool
    // 找到这个已存在的 event 并填充 output/elapsed。
    if (!runningTool) {
      log.debug(`${mode} mode: runningTool 不存在，创建占位 tool event 承载 interaction`)
      // 修复 DEEP-JSON-001：深嵌套 tool_input 的 stringify 可能 RangeError 爆栈，
      // 失败时降级为类型提示而不是丢失整个 ask_user 事件（Agent 静默卡审批）
      let inputText = ''
      try {
        inputText = ae.payload.tool_input ? JSON.stringify(ae.payload.tool_input, null, 2) : ''
      } catch {
        inputText = String(ae.payload.tool_input ?? '')
      }
      turn.events.push({
        kind: 'tool',
        ...(approvalCallId ? { callId: approvalCallId } : {}),
        name: ae.payload.tool_name,
        input: inputText,
        output: null,
        elapsed: null,
        status: 'running',
      })
      runningTool = approvalCallId
        ? findToolCallByCallId(turn.events, approvalCallId)
        : findRunningTool(turn.events, ae.payload.tool_name)
    }
    if (runningTool) {
      runningTool.interaction = {
        question: ae.payload.question,
        mode,
        options: ae.payload.options,
        interactionId: ae.payload.interaction_id,
        submitted: false,
        code: ae.payload.code,
        detail: ae.payload.detail,
        // 审批模式特有字段
        risk_level: mode === 'approval' ? ae.payload.risk_level : undefined,
        tool_input: mode === 'approval' ? ae.payload.tool_input : undefined,
      }
    }
    break
  }

  case 'artifact': {
    // Artifacts are only accepted by the strict store guard and only shown
    // for the active session, preventing a background session from moving
    // a user's workbench focus.
    if (sid === getSessionStore().sessionId) {
      useWorkbenchStore.getState().addArtifact((event as ArtifactEvent).payload, sid)
    }
    break
  }

  case 'plan_proposed': {
    const pe = event as PlanProposedEvent
    log.debug('received plan_proposed:', {
      plan_id: pe.payload.plan_id,
      steps: pe.payload.steps.length,
      session: sid,
    })
    // 将计划卡片附加到当前正在执行的 turn（不是已完成的 turn）
    const targetTurn = ch.currentTurn
    if (targetTurn) {
      notifyChatAttention('attention', `${sid}:plan:${pe.payload.plan_id}`,
        ch._privateAtSend ?? ch.privateMode, '工作计划已经写好，等你确认。')
      targetTurn.planCard = {
        planId: pe.payload.plan_id,
        steps: pe.payload.steps,
        planText: pe.payload.plan_text,
        status: 'pending',
        currentStepIndex: -1,
        stepStatuses: {},
        failureCount: 0,
        replanCount: 0,
      }
    }
    break
  }

  case 'plan_step_start': {
    const se = event as PlanStepStartEvent
    const targetTurn = ch.currentTurn
    if (targetTurn?.planCard) {
      targetTurn.planCard.status = 'running'
      targetTurn.planCard.currentStepIndex = se.payload.step_index
      if (!targetTurn.planCard.stepStatuses) targetTurn.planCard.stepStatuses = {}
      targetTurn.planCard.stepStatuses[String(se.payload.step_index)] = 'running'
      if (se.payload.tool_hint && targetTurn.planCard.toolHints) {
        targetTurn.planCard.toolHints[String(se.payload.step_index)] = se.payload.tool_hint
      } else if (se.payload.tool_hint) {
        targetTurn.planCard.toolHints = { [String(se.payload.step_index)]: se.payload.tool_hint }
      }
    }
    break
  }

  case 'plan_step_end': {
    const se = event as PlanStepEndEvent
    const targetTurn = ch.currentTurn
    if (targetTurn?.planCard) {
      if (!targetTurn.planCard.stepStatuses) targetTurn.planCard.stepStatuses = {}
      targetTurn.planCard.stepStatuses[String(se.payload.step_index)] = se.payload.status
    }
    break
  }

  case 'plan_step_error': {
    const se = event as PlanStepErrorEvent
    const targetTurn = ch.currentTurn
    if (targetTurn?.planCard) {
      if (!targetTurn.planCard.stepStatuses) targetTurn.planCard.stepStatuses = {}
      targetTurn.planCard.stepStatuses[String(se.payload.step_index)] = 'failed'
      targetTurn.planCard.failureCount = (targetTurn.planCard.failureCount || 0) + 1
      if (se.payload.replanning) {
        targetTurn.planCard.status = 'replanning'
        targetTurn.planCard.replanCount = (targetTurn.planCard.replanCount || 0) + 1
      } else if (se.payload.skipped) {
        targetTurn.planCard.stepStatuses[String(se.payload.step_index)] = 'skipped'
      } else {
        targetTurn.planCard.status = 'failed'
      }
    }
    break
  }

  case 'plan_completed': {
    const ce = event as PlanCompletedEvent
    const targetTurn = ch.currentTurn
    if (targetTurn?.planCard) {
      targetTurn.planCard.status = 'approved'  // 保持已确认状态
      targetTurn.planCard.currentStepIndex = ce.payload.summary.total_steps
      if (ce.payload.summary.statuses) {
        targetTurn.planCard.stepStatuses = { ...ce.payload.summary.statuses }
      }
      targetTurn.planCard.failureCount = ce.payload.summary.failure_count
      targetTurn.planCard.replanCount = ce.payload.summary.replan_count
    }
    break
  }
  default: {
    // WS-EVENT-SINK-001：兜底分支。函数入口已按 SERVER_EVENT_HANDLER_TYPES
    // 拦下未登记类型，这里是第二道防线——入口守卫被改动/未来重构掉时，
    // 未知事件仍然会自我宣告，而不是静默变成空白 UI。
    // 类型上 event 在此已是 never（联合成员全部有分支），故用宽化类型
    // 重新取原始 type/payload 记录内容。
    const rawEvent = event as unknown as { type: string; payload?: unknown }
    warnUnknownInboundEvent(sid, rawEvent.type, rawEvent.payload)
    break
  }
}}
