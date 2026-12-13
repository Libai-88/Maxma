/**
 * hooks/chat/sessionEvents.ts — 会话级事件（与当前轮次无关）。
 *
 * 从 `hooks/useChat.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * ## 为什么和回合级事件分开
 *
 * 这里的每个事件都**不需要** `currentTurn`：心跳、用量、目标/档位广播、
 * 队列快照、扩展 UI 请求、记忆 consumer 回执。它们必须在 `currentTurn`
 * 守卫**之前**处理——空闲时 `currentTurn` 为 null，若放到 switch 里就会被
 * 提前 return 吞掉（R-005 心跳误判、WS-EVENT-SINK-001 都栽在这上面）。
 *
 * ## 返回值
 *
 * `true` = 已消费，调用方直接返回；`false` = 不是会话级事件，交给回合级 switch。
 */

import type {
  ChatTurn,
  CompactionReason,
  ContextUsage,
  MemoryDoneEvent,
  MemoryStartEvent,
  MemoryToolEndEvent,
  MemoryToolErrorEvent,
  MemoryToolStartEvent,
  ServerEvent,
  ToolCall,
  TurnEvent,
  TurnUsage,
} from '@/types'
import { normalizeContextUsage } from '@/stores/chat'
import type { GoalChannelState, TaskBriefState } from '@/stores/chat'
import { useWorkbenchStore } from '@/stores/workbench'
import { useSessionTabs } from '@/stores/sessionTabs'
import { useExtensionUiStore } from '@/stores/extensionUi'
import { showSystemNotification } from '@/lib/notify'
import { showToast } from '@/lib/toast'
import { createLogger } from '@/utils/logger'
import { knownInboundEventTypes, warnUnknownInboundEvent } from './eventRegistry'
import type { SessionChannel } from './turnStore'
import { appendShellDelta, findRunningMemoryTool, findTurnByBackendId } from '@/hooks/chatTurns'
import {
  getChatStore,
  getSessionStore,
  persistTurns,
  touch,
} from './turnStore'

const log = createLogger('chat')

const CONTEXT_USAGE_FIELDS = [
  'estimated_tokens', 'estimatedTokens', 'current_tokens',
  'max_tokens', 'maxTokens', 'message_count', 'messageCount',
  'percentage', 'usage_percent', 'usagePercentage', 'model_name', 'modelName',
]

export function hasContextUsageFields(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  const data = payload as Record<string, unknown>
  return CONTEXT_USAGE_FIELDS.some((field) => field in data)
}

export function syncContextUsage(sid: string, ch: SessionChannel, payload: unknown) {
  const store = getChatStore()
  const normalized = normalizeContextUsage(payload, store.contextUsage)
  const rawPayload = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {}

  ch.contextUsage = {
    ...(ch.contextUsage ?? {}),
    ...rawPayload,
    estimated_tokens: normalized.estimatedTokens,
    max_tokens: normalized.maxTokens,
    percentage: normalized.percentage,
    message_count: normalized.messageCount,
    model_name: normalized.modelName,
    input_tokens: normalized.inputTokens,
    output_tokens: normalized.outputTokens,
    cache_read_tokens: normalized.cacheReadTokens,
    cache_write_tokens: normalized.cacheWriteTokens,
    cache_hit_rate: normalized.cacheHitRate,
    output_speed: normalized.outputSpeed,
    latency_ms: normalized.latencyMs,
  } as ContextUsage
  // 修复 POLLUTE-001：仅当前活跃会话的用量写入全局 store（ContextUsageBadge）。
  // 此前无条件更新：切到会话 B 后，会话 A 后台继续流式的 context_usage 事件
  // 会持续污染全局徽标，用户看到的是 A 的用量（子 Agent 会话同理）。
  // 与 artifact 事件的 sid 守卫（见 handleEventForChannel）保持一致。
  if (sid === getSessionStore().sessionId) {
    store.updateContextUsage(normalized)
  }
}

/**
 * 用 done 的 `context_usage` 补全本轮用量。
 *
 * `context_usage` 的后端聚合字段是本轮的权威汇总（usage_status /
 * model_request_count / input_tokens / cache_* / latency_ms），llm_usage
 * 是逐次请求的实时事件。两者同时存在时保留逐次累加值（它更细），
 * 只补空字段，避免把一轮内多次请求算成两倍。
 */
export function applyTurnUsageFromContextUsage(turn: ChatTurn, raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const cu = raw as Record<string, unknown>
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
  const hasAggregate = cu.model_request_count !== undefined
    || cu.input_tokens !== undefined
    || cu.latency_ms !== undefined
  if (!hasAggregate) return
  const prev = turn.usage
  const cacheObserved = num(cu.cache_read_tokens) !== null || num(cu.cache_write_tokens) !== null
  turn.usage = {
    provider: prev?.provider ?? null,
    model: prev?.model ?? (typeof cu.model_name === 'string' ? cu.model_name : null),
    inputTokens: prev?.inputTokens ?? num(cu.input_tokens),
    outputTokens: prev?.outputTokens ?? num(cu.output_tokens),
    cacheReadTokens: prev?.cacheReadTokens ?? num(cu.cache_read_tokens),
    cacheWriteTokens: prev?.cacheWriteTokens ?? num(cu.cache_write_tokens),
    durationMs: prev?.durationMs ?? num(cu.latency_ms),
    cacheStatus: prev?.cacheStatus ?? (cacheObserved ? 'observed' : cu.cache_hit_rate === null ? 'unknown' : null),
    priceStatus: prev?.priceStatus ?? null,
    requests: prev?.requests || num(cu.model_request_count) || 0,
    warmCalls: prev?.warmCalls ?? 0,
  }
  // 一条都没有的轮次（空回复/纯报错）不要留一个空壳
  if (
    turn.usage.inputTokens === null && turn.usage.outputTokens === null
    && turn.usage.durationMs === null && !turn.usage.model
  ) turn.usage = undefined
}

export function handleSessionEvent(sid: string, event: ServerEvent, ch: SessionChannel): boolean {
  touch()
  // WS-EVENT-SINK-001：未知入站类型必须在**任何**状态判断之前宣告。
  // 放在通道查找/迟到轮次过滤/currentTurn 守卫之前，是因为后端广播的
  // 会话级事件（goal_updated / permission_mode_updated）本来就与当前回合无关，
  // 若只在 switch 的 default 里告警，无活跃轮次时事件会在更早的 return
  // 处被吞掉，仍然静默。已登记类型零成本通过（Set.has）。
  // default 分支里 event 已被收窄成 never（联合成员全部有分支），所以原始
  // type/payload 必须在 switch 之前取好，兜底日志才有内容可说。
  const inboundType = String(event.type)
  const inboundPayload = event.payload
  if (!knownInboundEventTypes.has(inboundType)) {
    warnUnknownInboundEvent(sid, inboundType, inboundPayload)
    return true
  }

  // B4: plan_* / memory_* 事件已由后端 chat.py 直接 emit，sidecar 透传。
  // 前端 handler 已就绪，事件自动激活。context_compressed 经 A3 接通。
  // 通道由调用方查好传入（ch），这里不再重复 getState()。

  // 修复 TURN-OWNERSHIP-001：丢弃已终结轮次的迟到事件。
  // 场景：cancel 后旧轮 done(cancelled) 已到达并设置 _lastDoneTurnId，
  // 用户立刻发新消息；旧轮在 cancel RPC 生效前已序列化的
  // tool_end/ask_user/error 事件此时才经 WS 到达——若不过滤会污染新轮
  // （幽灵工具卡片、error 误杀新轮流式）。规则：事件携带 turn_id 且与
  // 最近一次 done 的 turn_id 相同 → 属于已终结轮次，丢弃。
  // memory_* 事件例外：done 之后才到达（记忆 consumer 后台处理），
  // 且走 turn_id 查找目标轮次的独立路径，不能丢。
  const eventPayload = event.payload as Record<string, unknown> | undefined
  const eventTurnId = typeof eventPayload?.turn_id === 'string' ? eventPayload.turn_id : null
  if (
    eventTurnId !== null
    && ch._lastDoneTurnId !== null
    && eventTurnId === ch._lastDoneTurnId
    && !event.type.startsWith('memory_')
    && event.type !== 'task_review_update'
    && event.type !== 'llm_usage'
  ) {
    log.debug(`丢弃已终结轮次 ${eventTurnId} 的迟到事件: ${event.type}`)
    return true
  }

  // FLOW-CONTINUITY-001：所有可见任务事件都更新会话级活动时间；
  // 对话页被 keep-alive 暂停时累计少量未读事件，回来后由 markSessionView 清零。
  // 心跳和用量同步属于传输噪声，不计入未读提示。
  const observableEvent = event.type !== 'pong' && event.type !== 'context_usage'
  if (observableEvent) {
    ch.lastActivityAt = Date.now()
    if (!ch.isChatViewActive) {
      ch.unreadEvents = Math.min(99, ch.unreadEvents + 1)
    }
  }

  // context_usage 可以在无活跃轮次时接收（如连接初始化）
  if (event.type === 'context_usage') {
    syncContextUsage(sid, ch, event.payload)
    return true
  }

  // 扩展自定义消息：pi 的 `message_end` role=custom / display=true。
  // 不创建新轮次，挂在当前轮或最近一轮的系统事件区；空闲且没有历史轮次时丢弃。
  if (event.type === 'custom_message') {
    const target = ch.currentTurn ?? ch.turns[ch.turns.length - 1]
    if (target) {
      target.events.push({
        kind: 'system',
        detail: `custom_message:${event.payload.custom_type}`,
        content: event.payload.content,
        timestamp: Date.now(),
      })
    }
    return true
  }

  // T1：用户 shell 执行期间的逐块输出。占位轮次由 runShellCommand 先 push
  // 到 ch.turns（不是 currentTurn，因为它不经过模型），这里按 detail 找到它。
  if (event.type === 'bash_execution_update') {
    const delta = event.payload.delta
    if (typeof delta === 'string' && delta && appendShellDelta(ch.turns, delta)) {
      touch()
    }
    return true
  }

  // llm_usage：pi 的权威用量。可能在 done 之后到达，所以挂在 currentTurn 守卫之前。
  if (event.type === 'llm_usage') {
    const target = ch.currentTurn ?? ch.turns[ch.turns.length - 1]
    if (target) {
      const p = event.payload
      const num = (v: unknown): number | null =>
        typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
      const add = (a: number | null, b: number | null): number | null =>
        a === null && b === null ? null : (a ?? 0) + (b ?? 0)
      const prev: TurnUsage = target.usage ?? {
        provider: null, model: null,
        inputTokens: null, outputTokens: null,
        cacheReadTokens: null, cacheWriteTokens: null,
        durationMs: null, cacheStatus: null, priceStatus: null,
        requests: 0, warmCalls: 0,
      }
      const cacheStatus = p.cache_status === 'observed' || p.cache_status === 'unknown'
        ? p.cache_status
        : prev.cacheStatus
      const priceStatus = p.price_status === 'catalog_estimate' || p.price_status === 'unknown'
        ? p.price_status
        : prev.priceStatus
      const usage = p.usage ?? null
      if (p.kind === 'cache_warm') {
        // 预热不进对话上下文，也不参与命中率；只累计次数与它真实读取的缓存 token。
        target.usage = {
          ...prev,
          warmCalls: prev.warmCalls + 1,
          cacheReadTokens: add(prev.cacheReadTokens, num(usage?.cacheRead)),
          cacheStatus,
        }
      } else {
        target.usage = {
          ...prev,
          requests: prev.requests + 1,
          provider: p.provider ?? prev.provider,
          model: p.model ?? prev.model,
          inputTokens: add(prev.inputTokens, num(usage?.input)),
          outputTokens: add(prev.outputTokens, num(usage?.output)),
          cacheReadTokens: add(prev.cacheReadTokens, num(usage?.cacheRead)),
          cacheWriteTokens: add(prev.cacheWriteTokens, num(usage?.cacheWrite)),
          durationMs: num(p.request_duration_ms) ?? prev.durationMs,
          cacheStatus,
          priceStatus,
        }
      }
    }
    return true
  }

  // context_compressed：上下文压缩完成通知（可能在无活跃轮次时到达，如手动压缩）
  if (event.type === 'context_compressed') {
    const payload = event.payload
    // 压缩事件只携带部分字段，合并到现有用量，避免覆盖模型和消息信息。
    const usagePayload = {
      ...payload,
      ...(payload.after_tokens !== undefined ? { estimated_tokens: payload.after_tokens } : {}),
      ...(payload.context_usage_after !== undefined ? { percentage: payload.context_usage_after } : {}),
    }
    if (hasContextUsageFields(usagePayload)) {
      syncContextUsage(sid, ch, {
        ...usagePayload,
      })
    }
    // 在当前 turn 事件流中追加压缩通知
    if (ch.currentTurn) {
      const tokenNote = typeof payload.before_tokens === 'number'
        ? `${payload.before_tokens} → 约 ${payload.after_tokens ?? '?'} tokens`
        : `${payload.removed_count ?? 0} 条消息`
      ch.currentTurn.events.push({
        kind: 'system',
        detail: 'context_compressed',
        content: `上下文已压缩：${tokenNote}` +
          (payload.summary_preview ? `，摘要：${payload.summary_preview}` : ''),
        timestamp: Date.now(),
      })
    }
    return true
  }

  // context_compressing：上下文压缩开始通知
  // 如果 currentTurn 为 null 则缓存到 ch.pendingCompaction，等下一轮创建后回放。
  // 例如压缩发生在 turn 边界时，开始事件可能错过 active turn。
  if (event.type === 'context_compressing') {
    if (ch.currentTurn) {
      ch.pendingCompaction = undefined
      const reasonLabels: Record<CompactionReason, string> = {
        manual: '手动压缩',
        threshold: '上下文触达阈值',
        overflow: '上下文溢出',
        idle: '空闲超时',
        incomplete: '不完整状态',
      }
      ch.currentTurn.events.push({
        kind: 'system',
        detail: 'context_compressing',
        content: `压缩中：${reasonLabels[event.payload.reason]}（${event.payload.action}）`,
        timestamp: Date.now(),
      })
    } else {
      ch.pendingCompaction = { reason: event.payload.reason, action: event.payload.action }
    }
    return true
  }

  // done 也可能在 currentTurn 已被清理后到达；上下文用量仍需同步到 Badge。
  if (event.type === 'done') {
    ch.streamPhase = 'completed'
    ch.lastCompletedAt = Date.now()
    ch.streamStartedAt = null
    const donePayload = event.payload as Record<string, unknown>
    const usagePayload = donePayload.context_usage
    if (hasContextUsageFields(usagePayload)) {
      syncContextUsage(sid, ch, usagePayload)
    } else if (hasContextUsageFields(donePayload)) {
      syncContextUsage(sid, ch, donePayload)
    }
  }

    // memory_tool_* / memory_start / memory_done 可能在 done 事件之后到达（currentTurn 已清空），
  // 必须在 const turn = ch.currentTurn 守卫之前处理，通过 turn_id 自行查找目标。
  if (event.type === 'memory_start' || event.type === 'memory_tool_start' || event.type === 'memory_tool_end'
    || event.type === 'memory_tool_error' || event.type === 'memory_done') {
    handleMemoryToolEvent(ch, sid, event)
    return true
  }

  // pong：心跳响应。必须在 turn 守卫之前处理，否则空闲时（currentTurn=null）
  // _lastPongAt 永不更新 → 心跳误判超时 → 反复关 WS 重连（R-005 回归）。
  if (event.type === 'pong') {
    ch._lastPongAt = Date.now()
    return true
  }

  if (event.type === 'task_brief_update') {
    const payload = event.payload as Partial<TaskBriefState> & { turn_id?: string }
    const expectedTurnId = ch.currentTurn?.turnId ?? ch.currentTurn?.id
    if (payload.turn_id && expectedTurnId && payload.turn_id !== expectedTurnId) return true
    ch.taskBrief = {
      turnId: String(payload.turn_id ?? expectedTurnId ?? ''),
      status: payload.status === 'clarify' || payload.status === 'ready' || payload.status === 'fallback' ? payload.status : 'thinking',
      ...(typeof payload.summary === 'string' ? { summary: payload.summary } : {}),
      ...(Array.isArray(payload.questions) ? { questions: payload.questions.filter((item): item is string => typeof item === 'string') } : {}),
      ...(Array.isArray(payload.missing) ? { missing: payload.missing.filter((item): item is string => typeof item === 'string') } : {}),
      ...(Array.isArray(payload.assumptions) ? { assumptions: payload.assumptions.filter((item): item is string => typeof item === 'string') } : {}),
      ...(typeof payload.confidence === 'number' ? { confidence: Math.min(1, Math.max(0, payload.confidence)) } : {}),
      ...(payload.riskLevel === 'low' || payload.riskLevel === 'medium' || payload.riskLevel === 'high' ? { riskLevel: payload.riskLevel } : {}),
      ...(typeof payload.executionPrompt === 'string' ? { executionPrompt: payload.executionPrompt } : {}),
      ...(typeof payload.error === 'string' ? { error: payload.error } : {}),
    }
    return true
  }

  if (event.type === 'collaboration_update') {
    if (ch.currentTurn) {
      const payload = event.payload
      ch.currentTurn.events.push({
        kind: 'system',
        detail: 'collaboration_update',
        content: payload.status === 'queued'
          ? payload.mode === 'steer' ? '已将你的调整要求交给 Agent。' : '已将你的补充要求排入下一步。'
          : `协作消息未送达：${payload.message}`,
        timestamp: Date.now(),
      })
    }
    return true
  }

  if (event.type === 'task_review_update') {
    const payload = event.payload
    if (payload.status === 'available') {
      ch.taskReview = { turnId: payload.turn_id, status: 'available', answer: payload.answer ?? '' }
    } else if (payload.status === 'accepted') {
      ch.taskReview = null
    } else if (payload.status === 'revising') {
      ch.taskReview = null
      ch.isStreaming = true
      ch.streamPhase = 'streaming'
      ch.streamStartedAt = Date.now()
      ch.currentTurn = {
        id: payload.turn_id,
        userMessage: payload.message ?? '根据反馈修订上一轮结果',
        refs: [],
        events: [],
        memoryEvents: [],
        finalAnswer: null,
      }
    }
    return true
  }

  // artifact_result：后端对 artifact_action 的确认/失败回执（ARTIFACT-ACK-001）。
  // 必须在 turn 守卫之前处理——用户操作 artifact 按钮时通常没有进行中的轮次。
  if (event.type === 'artifact_result') {
    const payload = event.payload as { artifact_id?: string; action_id?: string; status?: string; content?: string | null; error?: string | null } | undefined
    // 此前前端乐观标记"已提交"后无 ack 处理——后端执行失败（token 失效/
    // 动作非法）时 UI 永久显示"已提交"且无回滚入口。失败时恢复按钮样式。
    // ARTIFACT-RESULT-001：成功回执的 content（"预览"的文件内容）存入
    // workbench，卡片据此真实展示——此前成功也永远只显示"已提交"。
    if (payload?.artifact_id && payload?.action_id) {
      if (payload.status === 'error') {
        useWorkbenchStore.getState().revertArtifactAction(payload.artifact_id, payload.action_id)
      } else {
        useWorkbenchStore.getState().setArtifactResult(payload.artifact_id, payload.action_id, payload.content ?? '', payload.error ?? undefined)
      }
    }
    return true
  }

  // GAP-B1-001：目标模式状态事件（sidecar 透传 goal_updated / goal_action
  // 回执）。可能在无活跃轮次时到达，必须在 turn 守卫之前处理。
  if (event.type === 'goal_updated') {
    const payload = event.payload as { goal?: GoalChannelState['goal']; state?: GoalChannelState['state'] } | undefined
    ch.goalState = {
      goal: payload?.goal ?? null,
      state: payload?.state ?? null,
    }
    return true
  }

  // PERM-ANNOUNCE-001：内核每次写 record.permissionMode 都广播真值
  // （set_permission_mode 四档 / 「自动执行」开关走的 set_auto_approve 两态）。
  // 会话级状态，与回合无关，可能在无活跃轮次时到达 → 必须在 turn 守卫之前处理。
  // 通道状态是唯一真相源：权限选择器从这里收敛，不再各存一份本地档位。
  if (event.type === 'permission_mode_updated') {
    const mode = event.payload?.permission_mode
    if (!mode) return true
    ch.permissionMode = mode
    // 「自动执行」= auto 档；两态开关与四档选择器从此读同一份通道状态。
    ch.autoApprove = mode === 'auto'
    // 切到自动执行时内核会放行在途审批；界面把还没答复的审批卡一并标成
    // 「已批准」，否则用户会看到一张永远点不动的旧卡。
    if (mode === 'auto') {
      const markAll = (turnEvents: TurnEvent[]) => {
        for (const e of turnEvents) {
          if (e.kind !== 'tool') continue
          const it = (e as ToolCall).interaction
          if (it && it.mode === 'approval' && !it.responded) it.responded = 'yes'
        }
      }
      for (const t of ch.turns) markAll(t.events)
      if (ch.currentTurn) markAll(ch.currentTurn.events)
      ch.isAwaitingUser = false
      ch._awaitingToolName = null
    }
    return true
  }

  // ACTION-FAIL-001：会话级动作失败回执 → 全局 toast。会话级事件，
  // 与回合无关，可能在无活跃轮次时到达 → 必须在 turn 守卫之前处理。
  if (event.type === 'action_failed') {
    const { action, message } = event.payload ?? {}
    if (!message) return true
    showToast(`「${action || '操作'}」失败：${message}`, 'warning')
    return true
  }

  // M1：扩展命令通过 pi runtime 替换了当前会话。事件发在旧 session 上，
  // 收到后刷新列表并切到新 id；不切会让后续消息继续打到已释放的旧会话。
  // S3：会话创建/替换后的引擎诊断与模型回退。会话级事件，可能在无活跃轮次时到达。
  if (event.type === 'session_diagnostics') {
    const diagnostics = Array.isArray(event.payload?.diagnostics) ? event.payload.diagnostics : []
    const fallback = typeof event.payload?.model_fallback === 'string' ? event.payload.model_fallback : ''
    for (const diagnostic of diagnostics) {
      const level = diagnostic.type === 'error' ? 'error' : diagnostic.type === 'warning' ? 'warning' : 'info'
      const message = diagnostic.message.length > 240
        ? `${diagnostic.message.slice(0, 240)}…`
        : diagnostic.message
      showToast(`[引擎] ${message}`, level)
    }
    if (fallback) showToast(`[模型回退] ${fallback}`, 'warning')
    const target = ch.currentTurn ?? ch.turns[ch.turns.length - 1]
    if (target && (diagnostics.length > 0 || fallback)) {
      const lines = [
        ...diagnostics.map((d) => d.message),
        ...(fallback ? [`模型回退：${fallback}`] : []),
      ]
      target.events.push({
        kind: 'system',
        detail: 'session_diagnostics',
        content: lines.join('\n'),
        timestamp: Date.now(),
      })
    }
    return true
  }

  if (event.type === 'session_replaced') {
    const nextId = event.payload?.session_id
    if (nextId) {
      const store = getSessionStore()
      void store.refreshSessions()
        .then(() => store.switchSession(nextId))
        .then(() => useSessionTabs.getState().open(nextId))
        .catch((err) => log.warn('session_replaced switch failed:', err))
      showToast(`会话已${event.payload.reason === 'fork' ? '分叉' : event.payload.reason === 'resume' ? '切换' : '新建'}`, 'info')
    }
    return true
  }

  // QUEUE-001：pi 的 steering/followUp 队列快照。会话级、与回合无关。
  // 运行中连发几条消息时，界面上要能看到"还有几条在排队"——否则像消息丢了。
  if (event.type === 'queue_update') {
    ch.queue = {
      steering: Array.isArray(event.payload?.steering) ? event.payload.steering : [],
      followUp: Array.isArray(event.payload?.follow_up) ? event.payload.follow_up : [],
    }
    touch()
    return true
  }

  // EXT-UI-001：pi 扩展的 ctx.ui 请求。同样是会话级事件、可能在无活跃轮次时到达
  // （扩展可以在 session_start 或任何钩子里问用户），所以也在 turn 守卫之前处理。
  // 对话框入队交给 ExtensionPromptDialog；notify/setStatus/setWidget/setTitle/
  // set_editor_text 是 fire-and-forget，直接更新会话 UI 状态。
  if (event.type === 'extension_ui_request') {
    const req = event.payload
    if (!req?.id || !req.method) return true
    const ui = useExtensionUiStore.getState()
    if (req.method === 'notify') {
      const level = req.notify_type === 'error' ? 'error' : req.notify_type === 'warning' ? 'warning' : 'info'
      showToast(`[扩展] ${req.title ?? ''}`, level)
      return true
    }
    if (req.method === 'setStatus') {
      if (typeof req.statusKey === 'string') ui.setStatus(sid, req.statusKey, req.statusText)
      return true
    }
    if (req.method === 'setWidget') {
      if (typeof req.widgetKey === 'string') {
        ui.setWidget(
          sid,
          req.widgetKey,
          Array.isArray(req.widgetLines) ? req.widgetLines : undefined,
          req.widgetPlacement === 'belowEditor' ? 'belowEditor' : 'aboveEditor',
        )
      }
      return true
    }
    if (req.method === 'setTitle') {
      if (typeof req.title === 'string' && req.title) document.title = req.title
      return true
    }
    if (req.method === 'set_editor_text') {
      if (typeof req.text === 'string') ui.setEditorText(sid, req.text)
      return true
    }
    // 只有四种对话框需要用户应答；未知 fire-and-forget 方法直接忽略。
    if (req.method !== 'select' && req.method !== 'confirm' && req.method !== 'input' && req.method !== 'editor') {
      return true
    }
    useExtensionUiStore.getState().push(req)
    // 后台窗口时提示——扩展可能在等用户，不提示会一直挂着。
    showSystemNotification('Maxma — 扩展请求', (req.title ?? '扩展请求').slice(0, 80))
    return true
  }

  // 不是会话级事件 → 交给回合级 switch
  return false
}

/** 后台记忆 consumer 事件处理（在 done 后 currentTurn=null 时也能通过 turn_id 找到目标）。 */
export function handleMemoryToolEvent(ch: SessionChannel, sid: string, event: ServerEvent): void {
  if (event.type === 'memory_start') {
    const me = event as MemoryStartEvent
    log.debug(`memory_start session=${sid} turn_id=${me.payload.turn_id}`)
    const targetTurn = findTurnByBackendId(ch, me.payload.turn_id)
    if (!targetTurn) { log.debug(`NO turn found for ${me.payload.turn_id}`); return }
    if (!targetTurn.memoryEvents) targetTurn.memoryEvents = []
    targetTurn.memoryEvents.push({
      kind: 'memory_tool', name: 'memory_processing', input: '', output: null, elapsed: null, status: 'running',
    })
    return
  }
  if (event.type === 'memory_tool_start') {
    const me = event as MemoryToolStartEvent
    if (me.payload.tool_name === 'read_memories') return  // 纯读取不显示
    log.debug(`memory_tool_start session=${sid} turn_id=${me.payload.turn_id} tool=${me.payload.tool_name}`)
    const targetTurn = findTurnByBackendId(ch, me.payload.turn_id)
    if (!targetTurn) { log.debug(`NO turn found for ${me.payload.turn_id}`); return }
    targetTurn.memoryEvents?.push({
      kind: 'memory_tool', name: me.payload.tool_name, input: me.payload.input,
      output: null, elapsed: null, status: 'running',
    })
    return
  }
  if (event.type === 'memory_tool_end') {
    const me = event as MemoryToolEndEvent
    if (me.payload.tool_name === 'read_memories') return  // 纯读取不显示
    log.debug(`memory_tool_end session=${sid} turn_id=${me.payload.turn_id} tool=${me.payload.tool_name}`)
    const targetTurn = findTurnByBackendId(ch, me.payload.turn_id)
    if (!targetTurn) { log.debug(`NO turn`); return }
    const mt = findRunningMemoryTool(targetTurn.memoryEvents ?? [], me.payload.tool_name)
    if (mt) { mt.output = me.payload.output; mt.elapsed = me.payload.elapsed; mt.status = 'done' }
    if (ch.turns.includes(targetTurn as ChatTurn)) persistTurns(sid)
    return
  }
  if (event.type === 'memory_tool_error') {
    const me = event as MemoryToolErrorEvent
    if (me.payload.tool_name === 'read_memories') return  // 纯读取不显示
    const targetTurn = findTurnByBackendId(ch, me.payload.turn_id)
    if (!targetTurn) return
    const mt = findRunningMemoryTool(targetTurn.memoryEvents ?? [], me.payload.tool_name)
    if (mt) mt.status = 'error'
    if (ch.turns.includes(targetTurn as ChatTurn)) persistTurns(sid)
    return
  }
  if (event.type === 'memory_done') {
    const me = event as MemoryDoneEvent
    log.debug(`memory_done session=${sid} turn_id=${me.payload.turn_id}`)
    const targetTurn = findTurnByBackendId(ch, me.payload.turn_id)
    if (!targetTurn) { log.debug(`NO turn`); return }
    // 移除「处理中」占位条目
    const realEvents = (targetTurn.memoryEvents ?? []).filter(e => e.name !== 'memory_processing')
    targetTurn.memoryEvents = realEvents
    if (realEvents.length === 0) {
      targetTurn.memoryEvents = [{
        kind: 'memory_tool', name: 'memory_review', input: '', output: '', elapsed: null, status: 'done',
      }]
      log.debug(`added memory_review`)
    }
    if (ch.turns.includes(targetTurn as ChatTurn)) persistTurns(sid)
    return
  }
}
