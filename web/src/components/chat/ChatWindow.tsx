import { useEffect, useMemo, useRef, useState, useCallback, useLayoutEffect, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ArrowDown, Check, Copy, Pencil, Pin, RefreshCw, Volume2, Square, MessageSquareQuote } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Reasoning } from '@/components/ui/reasoning'
import { StepGroup, type Step } from '@/components/ui/tool-steps'
import { AskCard } from '@/components/ui/ask-card'
import { TaskNotice, type Notice } from '@/components/ui/task-notice'
import { ModelFallbackNotice, readModelFallback, type ModelFallbackData } from '@/components/chat/ModelFallbackNotice'
import { DotLoader } from '@/components/ui/dot-loader'
import { StatusGlyph, type Activity } from '@/components/ui/status-glyph'
import { safeCopyText } from '@/lib/clipboard'
import { LOST_STREAM_PLACEHOLDER } from '@/lib/streamReconcile'
import { useTtsRuntime, stopSpeaking, speakText } from '@/hooks/useTts'
import { useSetting } from '@/hooks/useSetting'
import { chatSessionAliveCache, type ScrollAnchor } from '@/hooks/sessionAliveCache'
import type { ChatTurn, ToolCall, TurnEvent, AskUserInteraction, TurnUsage } from '@/types'
import type { ParsedRef } from '@/utils/references'
import { cn } from '@/lib/utils'
import { toolDisplayName } from '@/components/tools/_shared/displayNames'
import { StickerRichText } from '@/components/common/StickerRichText'
import { ChatGenUiBlock } from '@/genui/ChatGenUiBlock'
import { Sticker } from '@/components/common/Sticker'
import { HistoryImage } from '@/components/chat/HistoryImage'
import { useFrontendStore } from '@/stores/frontend'
import { formatDuration } from '@/lib/datetime'
import { Trace, TraceLine, type TraceStatus } from '@/components/ui/trace'
import type { PlanCard } from '@/types/chatEvents/interaction'

/** StepGroup 是 memo 的：labels 必须是模块级常量，否则每次渲染都换引用、memo 全失效。 */
const STEP_LABELS = { detail: '调用参数', output: '输出', error: '错误' }

/**
 * 空回复占位文案（PLACEHOLDER-QUIET-001）。
 *
 * 这些句子是系统写的，不是模型说的。此前它们和正文同样式渲染（"Maxma" 署名 +
 * 正文大小），读起来像模型真的回了一句"这一轮处理未生成文字回复"，很怪。
 * 这里统一降权成提示行。
 */
const EMPTY_ANSWER_PLACEHOLDERS = new Set([
  '（这一轮处理未生成文字回复，请查看工具执行结果或重新提问。）',
  '（本轮没有生成回复内容，请重试或换一种问法）',
  '（发生错误，回复未完成）',
  '（任务超时，回复未完成）',
  '（连接中断，回复未完成）',
  '（已请求停止，后端未确认；本条回复可能仍在服务端继续）',
  LOST_STREAM_PLACEHOLDER,
])

export interface ChatWindowProps {
  /** 当前会话 id：只用来按会话记/还滚动位置，其余渲染不依赖它。 */
  sessionId?: string
  turns: ChatTurn[]
  currentTurn: ChatTurn | null
  isStreaming: boolean
  error: string | null
  errorCategory: 'user_error' | 'tool_error' | 'system_error' | 'rate_limit' | 'cancelled' | null
  errorTraceId: string | null
  errorDiagnostic: Record<string, unknown> | null
  privateMode?: boolean
  onAction: (payload: { action: string; data?: unknown }) => void
  onRetry: () => void
  /**
   * 有一条未完成的轮次（断线中断/模型报错）时可以重试。
   * 与 error 横幅分开：断线中断不会产生 error 字段，横幅不出现，用户就没有重试入口。
   */
  retryFailedVisible?: boolean
  onRetryFailed?: () => void
  onDismissError: () => void
  onCite: (ref: ParsedRef) => void
  onPin: (payload: { type: 'code' | 'table' | 'summary'; title: string; content: string; sourceTool?: string }) => void
  onPlanRespond?: (payload: { action: string; data?: unknown }) => boolean | void
  /**
   * 生成式界面里的动作（`SendToChat` / `@ToAssistant`）落成一条真实的用户消息。
   * 返回 `false` 表示当前不能发送（未连接 / 正在生成），调用方负责提示。
   */
  onSendToChat?: (message: string) => boolean
  /** 后端仍有更早的历史分页（HISTORY-CURSOR-001）。 */
  historyHasMore?: boolean
  historyLoading?: boolean
  onLoadEarlier?: () => void | Promise<void>
}

/** 工具名 → 人类可读的一行（Solid Glass：说清做了什么，而不是工具名+参数）。 */
const stepLabelCache = new Map<string, { label: string; hint?: string }>()

function stepLabel(name: string, input: string): { label: string; hint?: string } {
  const key = `${name}\u0000${input}`
  const cached = stepLabelCache.get(key)
  if (cached !== undefined) return cached
  let parsed: unknown = input
  try { parsed = JSON.parse(input) } catch { /* plain text input */ }
  const obj = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  const path = typeof obj.file_path === 'string' ? obj.file_path : typeof obj.path === 'string' ? obj.path : typeof obj.notebook_path === 'string' ? obj.notebook_path : ''
  const short = path ? (path.split(/[\\/]/).pop() ?? '') : ''
  const cmd = typeof obj.command === 'string' ? obj.command : ''
  const query = typeof obj.pattern === 'string' ? obj.pattern : typeof obj.query === 'string' ? obj.query : ''
  const base = toolDisplayName(name)
  let label: string
  // 折叠态只放一行，长命令截到 60 字符；但截断必须留省略号，并把完整那条
  // 挂到 hint 上——否则读起来就是句子说到一半断了，且无处置喙。
  let hint: string | undefined
  if (name === 'read' || name === 'ls' || name === 'edit' || name === 'write') {
    label = short ? `${base} ${short}` : base
    if (path.length > short.length) hint = path
  } else if (name === 'bash') {
    const full = cmd.trim()
    label = full ? `运行 ${full.length > 60 ? `${full.slice(0, 60)}…` : full}` : base
    if (full.length > 60) hint = full
  } else if (name === 'grep' || name === 'find' || name === 'glob' || name === 'web_search' || name === 'tavily_search') {
    const full = query.trim()
    label = full ? `${base} ${full.length > 40 ? `${full.slice(0, 40)}…` : full}` : base
    if (full.length > 40) hint = full
  } else {
    label = base
  }
  const out = hint ? { label, hint } : { label }
  if (stepLabelCache.size >= 500) {
    const oldest = stepLabelCache.keys().next().value
    if (oldest !== undefined) stepLabelCache.delete(oldest)
  }
  stepLabelCache.set(key, out)
  return out
}

function toolToStep(tc: ToolCall, turnId: string, index: number): Step {
  const named = stepLabel(tc.name, tc.input)
  const step: Step = {
    id: `${turnId}-${index}`,
    label: named.label,
    status: tc.status,
    detail: tc.input || undefined,
    detailLabel: '调用参数',
    ...(named.hint ? { hint: named.hint } : {}),
    // NEST-001：子调用缩进显示，让"这次工具是上面那个工具内部发起的"可见。
    ...(tc.parentCallId ? { nested: true } : {}),
    ...(tc.images && tc.images.length > 0 ? { images: tc.images } : {}),
    ...(tc.imageRefs && tc.imageRefs.length > 0 ? { imageRefs: tc.imageRefs } : {}),
    elapsed: tc.elapsed,
    toolName: tc.name,
    ...(tc.toolData ? { toolData: tc.toolData } : {}),
  }
  if (tc.status === 'error') {
    step.error = tc.output ?? '工具执行失败'
  } else if (tc.output != null) {
    // diff 内容（file_edit / write 的统一补丁）走 DiffView
    const data = tc.toolData as { diff?: string; patch?: string } | undefined
    const patch = data?.diff ?? data?.patch
    if (patch) { step.patch = patch; step.output = undefined }
    else step.output = tc.output
  } else if (tc.partialResult) {
    step.output = tc.partialResult
  }
  return step
}

function activityOf(events: TurnEvent[]): Activity {
  const running = events.find((e) => e.kind === 'tool' && e.status === 'running') as ToolCall | undefined
  if (!running) return events.some((e) => e.kind === 'thinking' && e.becameAnswer) ? 'writing' : 'thinking'
  const n = running.name
  if (n === 'grep' || n === 'find' || n === 'glob' || n === 'web_search' || n === 'tavily_search') return 'searching'
  if (n === 'bash' || n === 'python' || n === 'run_python') return 'running'
  if (n === 'edit' || n === 'write') return 'writing'
  return 'running'
}

/** ask_user 五种交互模式 → AskCard / 审批卡。 */
function AskUserBlock({ interaction, onAction }: { interaction: AskUserInteraction; onAction: ChatWindowProps['onAction'] }) {
  if (interaction.mode === 'approval') {
    const responded = interaction.responded
    return (
      <div className="border-l-2 border-[var(--clash,var(--primary))] bg-[var(--nd-paper)] py-3 pl-4 pr-3">
        <p className="nd-eyebrow nd-clash">需要确认{interaction.risk_level ? ` · 风险 ${interaction.risk_level === 'high' ? '高' : interaction.risk_level === 'medium' ? '中' : '低'}` : ''}</p>
        <p className="mt-1.5 text-body whitespace-pre-wrap">{interaction.question}</p>
        {interaction.code && <pre className="mt-2 max-h-48 overflow-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] p-2.5 font-mono text-micro leading-relaxed text-muted-foreground">{interaction.code}</pre>}
        {interaction.tool_input && (
          <pre className="mt-2 max-h-48 overflow-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] p-2.5 font-mono text-micro leading-relaxed text-muted-foreground">{JSON.stringify(interaction.tool_input, null, 2)}</pre>
        )}
        {responded ? (
          <p className="mt-2 flex items-center gap-2 font-mono text-micro text-muted-foreground"><Check className="size-3.5" /> {responded === 'yes' ? '已批准' : '已拒绝'}</p>
        ) : interaction.submitted ? (
          <p className="mt-2 font-mono text-micro text-muted-foreground">已提交，等待结果…</p>
        ) : (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <Button size="sm" onClick={() => onAction({ action: 'user_response', data: { interactionId: interaction.interactionId, response: 'yes' } })}>批准</Button>
            <Button size="sm" variant="outline" title="批准这次，并把本会话切到自动执行（不再逐次询问）" onClick={() => onAction({ action: 'approve_and_auto', data: { interactionId: interaction.interactionId } })}>批准并自动执行</Button>
            <Button size="sm" variant="destructive" onClick={() => onAction({ action: 'user_response', data: { interactionId: interaction.interactionId, response: 'no' } })}>拒绝</Button>
          </div>
        )}
      </div>
    )
  }
  const options = interaction.options.map((o) => typeof o === 'string' ? o : o.label)
  const multi = interaction.mode === 'multi_choice'
  if (multi) {
    return <MultiChoiceCard interaction={interaction} options={options} onAction={onAction} />
  }
  const disabled = interaction.submitted || interaction.responded != null
  return (
    <AskCard
      question={interaction.question}
      options={disabled ? [] : options}
      eyebrow={interaction.mode === 'confirm' ? '请确认' : '需要你的回答'}
      onAnswer={disabled ? undefined : (option) => onAction({ action: 'user_response', data: { interactionId: interaction.interactionId, response: option } })}
    />
  )
}

function MultiChoiceCard({ interaction, options, onAction }: { interaction: AskUserInteraction; options: string[]; onAction: ChatWindowProps['onAction'] }) {
  const [picked, setPicked] = useState<string[]>([])
  const disabled = interaction.submitted || interaction.responded != null
  return (
    <div className="border-l-2 border-[var(--clash,var(--primary))] bg-[var(--nd-paper)] py-3 pl-4 pr-3">
      <p className="nd-eyebrow nd-clash">可多选</p>
      <p className="mt-1.5 text-body whitespace-pre-wrap">{interaction.question}</p>
      <div className="mt-2.5 flex flex-col gap-2">
        {options.map((o) => (
          <label key={o} className="flex cursor-pointer items-center gap-2 text-ui">
            <input type="checkbox" checked={picked.includes(o)} disabled={disabled} onChange={(e) => setPicked((p) => e.target.checked ? [...p, o] : p.filter((x) => x !== o))} />
            {o}
          </label>
        ))}
      </div>
      {!disabled && (
        <Button size="sm" className="mt-2.5" disabled={picked.length === 0} onClick={() => onAction({ action: 'user_response', data: { interactionId: interaction.interactionId, response: picked } })}>
          提交
        </Button>
      )}
    </div>
  )
}

const PLAN_STATUS_TEXT: Record<PlanCard['status'], string> = {
  pending: '待确认',
  approved: '已完成',
  modified: '已修改',
  rejected: '已拒绝',
  running: '执行中',
  failed: '执行失败',
  replanning: '重新规划中',
}

function planStepStatus(status: string | undefined): TraceStatus {
  if (status === 'done') return 'done'
  if (status === 'running') return 'running'
  if (status === 'failed') return 'error'
  if (status === 'skipped') return 'skipped'
  return 'pending'
}

function PlanCardView({
  plan,
  onRespond,
}: {
  plan: PlanCard
  onRespond?: ChatWindowProps['onPlanRespond']
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(plan.planText || plan.steps.join('\n'))
  const [submitted, setSubmitted] = useState(false)
  const respond = (action: 'approve' | 'modify' | 'reject', modifiedPlan?: string) => {
    if (!onRespond) return
    const ok = onRespond({ action: 'plan_respond', data: { planId: plan.planId, action, ...(modifiedPlan ? { modifiedPlan } : {}) } })
    if (ok !== false) {
      setSubmitted(true)
      if (action === 'modify') setEditing(false)
    }
  }
  const status = plan.status
  const statusText = submitted && plan.status === 'pending' ? '已提交' : PLAN_STATUS_TEXT[plan.status]

  return (
    <section
      data-slot="plan-card"
      data-status={status}
      aria-label={`执行计划，${statusText}`}
      className={cn(
        'flex min-w-0 flex-col rounded-xl border border-[var(--nd-rule)] border-l-2 border-l-link bg-[var(--nd-paper)] p-4',
        status === 'rejected' && 'border-l-[var(--nd-rule-strong)] opacity-85',
        status === 'failed' && 'border-l-destructive',
      )}
    >
      <header className="flex items-center justify-between gap-3">
        <p className="nd-eyebrow">执行计划</p>
        <span
          className={cn(
            'shrink-0 rounded-md px-2 py-0.5 font-mono text-micro',
            status === 'pending' && 'bg-link/10 text-link',
            status === 'running' && 'bg-link/10 text-link',
            status === 'failed' && 'bg-destructive/10 text-destructive',
            status !== 'pending' && status !== 'running' && status !== 'failed' && 'bg-foreground/5 text-muted-foreground',
          )}
        >
          {statusText}
        </span>
      </header>
      {plan.steps.length > 0 && (
        <Trace className="mt-3 gap-2">
          {plan.steps.map((st, i) => {
            const desc = typeof st === 'string' ? st : (st as { description?: string }).description ?? JSON.stringify(st)
            return (
              <TraceLine
                key={i}
                status={planStepStatus(plan.stepStatuses?.[String(i)])}
                title={desc}
                wrapTitle
                className="w-full items-start"
                titleClassName={plan.stepStatuses?.[String(i)] === 'done' ? 'text-muted-foreground line-through decoration-border' : undefined}
              />
            )
          })}
        </Trace>
      )}
      {plan.planText && (
        <div className="mt-3 max-h-56 overflow-auto scrollbar-thin rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-3 py-2 text-meta leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {plan.planText}
        </div>
      )}
      {plan.status === 'pending' && !submitted && onRespond && (
        <div className="mt-3.5 flex flex-col gap-2 border-t border-[var(--nd-rule)] pt-3">
          {editing ? (
            <>
              <textarea
                aria-label="修改计划"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={6}
                className="w-full resize-y rounded-lg border border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-3 py-2 text-ui leading-relaxed outline-none focus-visible:border-brand"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" disabled={!draft.trim()} onClick={() => respond('modify', draft.trim())}>提交修改</Button>
                <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(plan.planText || plan.steps.join('\n')) }}>取消</Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" onClick={() => respond('approve')}>批准执行</Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>修改计划</Button>
              <Button size="sm" variant="destructive" onClick={() => respond('reject')}>拒绝</Button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function CopyButton({ text, label = '复制' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      onClick={() => { void safeCopyText(text).then((ok) => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500) } }) }}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  )
}

function TurnBlock({ turn, isLast, hideThinking, onAction, onCite, onPin, onSendToChat, onPlanRespond }: {
  turn: ChatTurn
  isLast: boolean
  /** hideThinkingBlock 设置：只隐藏思考块，becameAnswer 的答案正文不受影响。 */
  hideThinking: boolean
  onAction: ChatWindowProps['onAction']
  onCite: ChatWindowProps['onCite']
  onPin: ChatWindowProps['onPin']
  onSendToChat?: ChatWindowProps['onSendToChat']
  onPlanRespond?: ChatWindowProps['onPlanRespond']
}) {  const speaking = useTtsRuntime((s) => s.speaking)
  const isKanna = useFrontendStore((state) => state.frontend === 'kanna')
  // 历史轮次的步骤在流式期间不变：签名不变就复用数组，StepGroup 的 memo 才真正生效。
  const stepsKey = turn.events
    .map((e) => (e.kind === 'tool'
      ? `${e.status}:${e.output?.length ?? 0}:${e.input.length}:${e.elapsed ?? ''}:${e.toolData ? Object.keys(e.toolData).length : 0}`
      : e.kind))
    .join('|')
  const steps = useMemo(
    () => turn.events
      .filter((e): e is ToolCall => e.kind === 'tool')
      .map((tc, i) => toolToStep(tc, turn.id, i)),
    // 只依赖 stepsKey：turn.events 每次流式事件都会换引用，依赖它会让
    // StepGroup 的 memo 失效；stepsKey 已经把工具状态/输出长度/输入纳入签名。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [turn.id, stepsKey],
  )
  const askBlocks = turn.events.filter((e) => e.kind === 'tool' && e.interaction) as ToolCall[]
  const systemEvents = turn.events.filter((e): e is Extract<TurnEvent, { kind: 'system' }> => e.kind === 'system')
  // 降级有自己的卡（结论/原渠道/原因 + 改用入口），不再往纯文本通知里塞；
  // 但旧会话里的事件没有结构化 data，读不出来就仍按原文显示，不能凭空吞掉。
  const fallbacks: ModelFallbackData[] = []
  const systemNotes: Notice[] = []
  systemEvents.forEach((e, i) => {
    const fallback = e.detail === 'model_fallback' ? readModelFallback(e.data) : null
    if (fallback) { fallbacks.push(fallback); return }
    systemNotes.push({
      id: `${turn.id}-sys-${i}`,
      title: e.content,
      status: e.detail === 'retry_start' || e.detail === 'context_compressing' ? 'failed' : 'completed',
    })
  })
  const thinkingEvents = turn.events.filter((e): e is Extract<TurnEvent, { kind: 'thinking' }> => e.kind === 'thinking')
  const thinkings = hideThinking
    ? []
    : thinkingEvents.filter((e) => !e.consumed && !e.becameAnswer && e.tokens)
  // 非推理模型的流式回复复用 becameAnswer 的 thinking block：它就是答案正文。
  const streamingAnswer = !turn.finalAnswer
    ? thinkingEvents.filter((e) => e.becameAnswer).map((e) => e.tokens).join('')
    : ''
  const answerText = turn.finalAnswer ?? (streamingAnswer || null)
  // PLACEHOLDER-QUIET-001：系统写的占位句子降权成提示行，不占"模型回复"的位置。
  const placeholderAnswer = !!answerText && EMPTY_ANSWER_PLACEHOLDERS.has(answerText.trim())
  const planCard = turn.planCard

  return (
    <article
      data-message-id={turn.id}
      data-scroll-anchor={turn.userMessage ? 'true' : 'false'}
      className={cn('group/turn flex flex-col gap-2', !isLast && 'turn-virtual')}
      aria-label={turn.userMessage ? '对话轮次' : undefined}
    >
      {turn.userMessage && (
        <div className="flex items-start justify-end gap-2">
          <div
            className={cn(
              'max-w-[78%] break-words rounded-lg border border-[var(--nd-rule)] px-4 py-3 text-body leading-relaxed text-foreground',
              isKanna ? 'kanna-user-bubble bg-[var(--nd-paper)] py-2.5' : 'bg-[var(--nd-paper-raised)]',
            )}
          >
            {!isKanna && <p className="nd-eyebrow mb-1.5">你</p>}
            <StickerRichText content={turn.userMessage} markdown={false} />
            {turn.images && turn.images.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {turn.images.map((src, i) => (
                  <img
                    key={`${turn.id}-image-${i}`}
                    src={src}
                    alt="随消息发送的图片"
                    loading="lazy"
                    className="max-h-56 max-w-full rounded-md border border-[var(--nd-rule)] object-contain"
                  />
                ))}
              </div>
            )}
            {turn.imageRefs && turn.imageRefs.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {turn.imageRefs.map((ref, i) => (
                  <HistoryImage key={`${turn.id}-image-ref-${ref.message}-${ref.block}-${i}`} imageRef={ref} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {thinkings.map((t, i) => (
        <Reasoning
          key={i}
          thinking={!t.done}
          label="已思考"
          description={t.elapsed != null ? formatDuration(t.elapsed * 1000) : undefined}
          thinkingLabel="思考中…"
        >
          {t.tokens}
        </Reasoning>
      ))}

      {steps.length > 0 && (
        <div className="max-w-full">
          <StepGroup steps={steps} defaultOpen={steps.some((s) => s.status === 'running')} summary={steps.some((s) => s.status === 'running') ? `正在执行 ${steps.filter((s) => s.status !== 'done').length} 步` : `执行了 ${steps.length} 步`} labels={STEP_LABELS} />
        </div>
      )}

      {askBlocks.map((tc) => tc.interaction && (
        <AskUserBlock key={tc.interaction.interactionId} interaction={tc.interaction} onAction={onAction} />
      ))}

      {fallbacks.map((fb, i) => (
        <ModelFallbackNotice key={`${turn.id}-fallback-${i}`} data={fb} />
      ))}

      {systemNotes.length > 0 && <TaskNotice notices={systemNotes} />}

      {planCard && <PlanCardView plan={planCard} onRespond={onPlanRespond} />}

      {turn.memoryEvents && turn.memoryEvents.length > 0 && (
        <TaskNotice notices={turn.memoryEvents.map((m, i) => ({ id: `${turn.id}-mem-${i}`, title: `记忆：${m.name}`, status: m.status === 'error' ? 'failed' : 'completed', note: m.status === 'running' ? '处理中' : undefined }))} />
      )}

      {/* 一个字都没流出来就被停止：没有 answerText，答案块不渲染，
          标记必须单独给，否则这一轮在界面上完全消失（只剩用户那句话）。 */}
      {turn.cancelled && !answerText && (
        <div
          className={cn(
            'flex w-full items-center gap-2',
            !isKanna && 'max-w-[92%] border-t border-[var(--nd-rule)] pt-2',
          )}
        >
          {!isKanna && <p className="nd-eyebrow">Maxma</p>}
          <span data-slot="turn-cancelled" className="font-mono text-micro text-muted-foreground">已停止</span>
        </div>
      )}

      {answerText && placeholderAnswer && (
        <div className="flex w-full max-w-[92%] items-center gap-2 border-t border-[var(--nd-rule)] pt-2">
          <p data-slot="turn-placeholder" className="min-w-0 text-caption text-muted-foreground">{answerText}</p>
          {isLast && (
            <Button variant="ghost" size="sm" onClick={() => onAction({ action: 'regenerate', data: { index: -1 } })}>
              重试
            </Button>
          )}
        </div>
      )}

      {answerText && !placeholderAnswer && (
        <div
          className={cn(
            'group/answer flex w-full min-w-0 flex-col',
            isKanna ? 'kanna-answer gap-1.5' : 'gap-2 border-t border-[var(--nd-rule)] pt-2',
          )}
        >
          {!isKanna ? (
            <p className="nd-eyebrow">
              Maxma
              {/* 停止/取消也是"这一轮结束了"，但内容是半句——不标出来会被读成模型只说了几个字。 */}
              {turn.cancelled && <span data-slot="turn-cancelled" className="ml-2 font-mono text-micro text-muted-foreground">已停止</span>}
            </p>
          ) : turn.cancelled ? (
            <span data-slot="turn-cancelled" className="font-mono text-micro text-muted-foreground">已停止</span>
          ) : null}
          <div className="nd-prose text-body leading-relaxed">
            <ChatGenUiBlock content={answerText} streaming={!turn.finalAnswer} onSendToChat={onSendToChat} />
          </div>
          {turn.stickerUrl && <Sticker src={turn.stickerUrl} className="mt-1" />}
          <div className="flex flex-wrap items-center gap-0.5 opacity-70 transition-opacity duration-fast ease-standard group-hover/answer:opacity-100 focus-within:opacity-100">
            <CopyButton text={answerText} />
            <Button
              variant="ghost" size="icon-sm" aria-label={speaking ? '停止朗读' : '朗读回复'}
              onClick={() => { if (speaking) stopSpeaking(); else void speakText(answerText) }}
            >
              {speaking ? <Square /> : <Volume2 />}
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="引用选中" onClick={() => onCite({ type: 'selection', label: '对话引用', preview: answerText } as ParsedRef)}>
              <MessageSquareQuote />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="置顶到工作台" onClick={() => onPin({ type: 'summary', title: turn.userMessage.slice(0, 30) || '回复', content: answerText })}>
              <Pin />
            </Button>
            {isLast && (
              <>
                <Button variant="ghost" size="icon-sm" aria-label="重新生成" onClick={() => onAction({ action: 'regenerate', data: { index: -1 } })}><RefreshCw /></Button>
                <Button variant="ghost" size="icon-sm" aria-label="编辑并重发" onClick={() => onAction({ action: 'edit_resend', data: { index: -1 } })}><Pencil /></Button>
              </>
            )}
            {turn.usage && <TurnUsageLine usage={turn.usage} />}
          </div>
        </div>
      )}
    </article>
  )
}

function fmtTokens(n: number | null): string {
  if (n === null) return '—'
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`
  return `${(n / 1_000_000).toFixed(2)}M`
}

/**
 * 每轮用量脚注（pi 的 `llm_usage` / `answer.usage` 派生）。
 *
 * pi 会在每次模型请求结束时给出 input/output/cacheRead/cacheWrite 与耗时；
 * fallback 或多步轮次会有多次请求，这里按轮累加（耗时取最后一次，那是产出
 * 最终回答的那次）。缓存预热单独标出——它真实读取缓存，但不进命中率。
 */
function TurnUsageLine({ usage }: { usage: TurnUsage }) {
  const parts: string[] = []
  // 0/0 不是"这轮没消耗"，是渠道没上报 usage（spark 直连就只给耗时）。
  // 照实显示会读成"模型没读我的字"，所以整项略去，在 title 里说明。
  const tokensReported = (usage.inputTokens ?? 0) > 0 || (usage.outputTokens ?? 0) > 0
  if (tokensReported) {
    parts.push(`↑${fmtTokens(usage.inputTokens)} ↓${fmtTokens(usage.outputTokens)}`)
  }
  if (usage.cacheReadTokens !== null && usage.cacheReadTokens > 0) parts.push(`缓存读 ${fmtTokens(usage.cacheReadTokens)}`)
  if (usage.durationMs !== null) {
    parts.push(usage.durationMs < 1000 ? `${Math.round(usage.durationMs)}ms` : `${(usage.durationMs / 1000).toFixed(1)}s`)
  }
  if (usage.requests > 1) parts.push(`${usage.requests} 次请求`)
  if (usage.warmCalls > 0) parts.push(`预热 ${usage.warmCalls} 次`)
  if (usage.cacheStatus === 'unknown') parts.push('缓存未观测')
  const model = usage.model?.trim()
  const friendlyModel = model ? (model.split('/').pop() || model) : '本轮用量'
  const detail = [
    [usage.provider, model].filter(Boolean).join(' / '),
    parts.join(' · '),
    tokensReported ? '' : '该渠道未上报 token 用量',
  ].filter(Boolean).join(' · ')
  return (
    <span
      className="ml-1 inline-flex min-w-0 items-center text-caption text-muted-foreground"
      title={detail || undefined}
      aria-label={detail || friendlyModel}
    >
      <span className="truncate max-w-[18ch]">{friendlyModel}</span>
    </span>
  )
}

/**
 * 滚到底部。为什么要连续校正几帧：离屏轮次用 `content-visibility: auto` 跳过渲染，
 * 高度先按 `contain-intrinsic-size` 估算（600px），真正落进视口后才换成实测值
 * （实测一轮常在 700–900px）。第一次 scrollTop = scrollHeight 之后页面会"变高"，
 * 于是停在新消息上方；再校两帧才稳定。只有贴底（pinned）时才走这里，不会抢用户手势。
 *
 * 2026-12 起改成 rAF 渐近：每帧取一次当前 scrollHeight 作为目标、走 34% 的差值。
 * 硬赋值时文字是"被顶上去"的，渐近才是"滑上去"；同时它天然跟踪 content-visibility
 * 的高度修正，不需要额外的固定帧数。差值 < 1px 收口，`prefers-reduced-motion` 直接跳。
 */
function scrollToBottom(el: HTMLDivElement, immediate = false) {
  const reduced = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (immediate || reduced) {
    el.scrollTop = el.scrollHeight
    return
  }
  let frames = 0
  const step = () => {
    const target = el.scrollHeight
    const gap = target - el.scrollTop
    if (gap <= 1) { el.scrollTop = target; return }
    // 一次跳很远（加载历史 / 切会话）时不演滑行动画，直接到位。
    if (gap > 1200) { el.scrollTop = target; return }
    el.scrollTop = el.scrollTop + gap * 0.34
    if (frames < 12) { frames += 1; requestAnimationFrame(step) }
  }
  step()
}

/** 取当前视口顶部第一条可见消息，作为切换会话后恢复阅读位置的锚点。 */
function readScrollAnchor(el: HTMLDivElement): ScrollAnchor | null {
  const items = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))
  if (items.length === 0) return null
  const viewportTop = el.getBoundingClientRect().top
  let low = 0
  let high = items.length - 1
  let index = items.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (items[mid].getBoundingClientRect().bottom > viewportTop + 1) {
      index = mid
      high = mid - 1
    } else {
      low = mid + 1
    }
  }
  const item = items[index]
  const id = item?.dataset.messageId
  if (!id) return null
  return {
    id,
    offset: item.getBoundingClientRect().top - viewportTop,
    fromEnd: items.length - 1 - index,
  }
}

/** 对话窗口：轮次渲染 + 错误横幅 + 自动滚动/跳到最新。 */
export function ChatWindow(props: ChatWindowProps) {  const { sessionId, turns, currentTurn, isStreaming, error, errorCategory, errorTraceId, onAction, onRetry, onDismissError, onCite, onPin, onSendToChat, retryFailedVisible, onRetryFailed, historyHasMore, historyLoading, onLoadEarlier } = props
  const onPlanRespond = props.onPlanRespond
  const navigate = useNavigate()
  const hideThinking = useSetting('hideThinkingBlock', false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const pinnedRef = useRef(true)
  const scrollRaf = useRef(0)
  // 渐近滚动期间自己写 scrollTop 会触发 onScroll；不设这个标记，滑行途中会被
  // 判成"用户离开了底部"，滑到一半自己停下。用户真滚动（wheel/touch）才清掉。
  const glidingRef = useRef(false)
  const [pinned, setPinned] = useState(true)
  const merged = useMemo(() => [...turns, ...(currentTurn ? [currentTurn] : [])], [turns, currentTurn])
  /** 离开底部那一刻的条数。之后变多，说明脚下还有用户没看见的内容。 */
  const leftAtRef = useRef(merged.length)
  const prevPinnedRef = useRef(true)
  useEffect(() => {
    // 只在"从贴底变成不贴底"这一拍记账；之后再滚不再改写，否则点永远不亮。
    if (prevPinnedRef.current && !pinned) leftAtRef.current = merged.length
    prevPinnedRef.current = pinned
  }, [pinned, merged.length])
  /** 待落位的视口：切会话时登记，按锚点消息恢复，静态像素位置仅作回退。 */
  const restoreRef = useRef<{ sid: string; top: number | null; anchor: ScrollAnchor | null; deadline: number } | null>(null)
  /** 跟随 effect 认一下当前会话：切换那一拍由恢复逻辑定位，不要抢着贴底。 */
  const followedSidRef = useRef<string | undefined>(undefined)
  /** 恢复刚落地：同一次提交里的跟随 effect 要让位一帧。 */
  const justRestoredRef = useRef(false)
  /** 会话切换后等待缓存位置落地的超时守卫，保证隐藏态一定会解除。 */
  const pendingScrollTimerRef = useRef<number | null>(null)

  useEffect(() => { pinnedRef.current = pinned }, [pinned])

  useLayoutEffect(() => {
    if (pendingScrollTimerRef.current !== null) {
      window.clearTimeout(pendingScrollTimerRef.current)
      pendingScrollTimerRef.current = null
    }
    const el = scrollRef.current
    if (!sessionId) {
      restoreRef.current = null
      el?.removeAttribute('data-pending-scroll')
      return
    }
    const saved = chatSessionAliveCache.restoreViewport(sessionId)
    restoreRef.current = {
      sid: sessionId,
      top: saved?.scrollTop ?? null,
      anchor: saved?.anchor ?? null,
      deadline: Date.now() + 1500,
    }
    followedSidRef.current = undefined
    const shouldHide = Boolean(restoreRef.current.anchor) || (restoreRef.current.top !== null && restoreRef.current.top > 0)
    if (el) {
      if (shouldHide) el.setAttribute('data-pending-scroll', 'true')
      else el.removeAttribute('data-pending-scroll')
    }
    if (shouldHide) {
      pendingScrollTimerRef.current = window.setTimeout(() => {
        pendingScrollTimerRef.current = null
        if (restoreRef.current?.sid === sessionId) restoreRef.current = null
        scrollRef.current?.removeAttribute('data-pending-scroll')
      }, 1500)
    }
  }, [sessionId])

  useEffect(() => () => {
    if (pendingScrollTimerRef.current !== null) window.clearTimeout(pendingScrollTimerRef.current)
  }, [])

  /**
   * 落位。为什么不一次性写 scrollTop：冷会话的轮次是异步到齐的，
   * 此刻 scrollHeight 还很小，直接写会被浏览器钳到 0——那正是"切回来跑到顶上"的成因。
   * 所以等内容长到够长（或超时）再落，且只在确实到位后清账。
   */
  useLayoutEffect(() => {
    const pending = restoreRef.current
    if (!pending || pending.sid !== sessionId) return
    const el = scrollRef.current
    if (!el) return
    if (Date.now() > pending.deadline) {
      restoreRef.current = null
      el.removeAttribute('data-pending-scroll')
      return
    }
    if (merged.length === 0) return
    const finishRestore = () => {
      restoreRef.current = null
      el.removeAttribute('data-pending-scroll')
      if (pendingScrollTimerRef.current !== null) {
        window.clearTimeout(pendingScrollTimerRef.current)
        pendingScrollTimerRef.current = null
      }
    }
    if (pending.anchor) {
      const items = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))
      const byId = items.find((item) => item.dataset.messageId === pending.anchor?.id)
      const fallbackIndex = items.length - 1 - pending.anchor.fromEnd
      const target = byId ?? (fallbackIndex >= 0 && fallbackIndex < items.length ? items[fallbackIndex] : undefined)
      if (target) {
        const targetOffset = target.getBoundingClientRect().top - el.getBoundingClientRect().top
        const max = el.scrollHeight - el.clientHeight
        el.scrollTop = Math.max(0, Math.min(max, el.scrollTop + targetOffset - pending.anchor.offset))
        const atBottom = max - el.scrollTop < 80
        pinnedRef.current = atBottom
        setPinned(atBottom)
        justRestoredRef.current = true
        finishRestore()
        return
      }
    }
    if (pending.top === null || pending.top <= 0) {
      el.scrollTop = el.scrollHeight
      pinnedRef.current = true
      setPinned(true)
      justRestoredRef.current = true
      finishRestore()
      return
    }
    const max = el.scrollHeight - el.clientHeight
    if (max + 8 < pending.top) {
      return
    }
    el.scrollTop = Math.min(pending.top, max)
    const atBottom = max - el.scrollTop < 80
    pinnedRef.current = atBottom
    setPinned(atBottom)
    justRestoredRef.current = true
    if (Math.abs(el.scrollTop - pending.top) <= 8) {
      finishRestore()
    }
  }, [sessionId, merged.length])

  const glideToBottom = useCallback((el: HTMLDivElement, immediate = false) => {
    glidingRef.current = !immediate
    if (immediate) el.removeAttribute('data-autoscrolling')
    else el.setAttribute('data-autoscrolling', 'true')
    scrollToBottom(el, immediate)
    // 收口后解除；12 帧上限与 scrollToBottom 内部一致。
    window.setTimeout(() => {
      glidingRef.current = false
      el.removeAttribute('data-autoscrolling')
    }, 240)
  }, [])

  // 流式跟随：仅当用户停在底部时自动滚
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    // 刚恢复过视口：这一拍不能再用旧会话的 pinned 抢着贴底。
    if (justRestoredRef.current) { justRestoredRef.current = false; return }
    // 切会话的第一拍同样让位给恢复逻辑（冷会话还要等轮次到齐）。
    if (followedSidRef.current !== sessionId) { followedSidRef.current = sessionId; return }
    if (pinned) glideToBottom(el)
  }, [merged.length, currentTurn?.events.length, currentTurn?.finalAnswer, pinned, glideToBottom, sessionId])

  // token 增长不一定改变 merged/events 引用：内容高度变化时再校正一次，替代 500ms 轮询。
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content) return
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) glideToBottom(el)
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [glideToBottom])

  useEffect(() => () => { if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current) }, [])

  const onScroll = () => {
    // 每帧都跟手记一次：切走时不必再找时机保存，回来就能落回原处。
    const now = scrollRef.current
    if (now && sessionId) chatSessionAliveCache.rememberScroll(sessionId, now.scrollTop, readScrollAnchor(now))
    // 自己滑到底部时的 onScroll 不代表用户意图。
    if (glidingRef.current) return
    if (scrollRaf.current) return
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0
      const el = scrollRef.current
      if (!el) return
      setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 80)
    })
  }

  const jumpToLatest = () => {
    const el = scrollRef.current
    restoreRef.current = null
    pinnedRef.current = true
    if (el) { glideToBottom(el, true); setPinned(true) }
  }

  const releaseFollow = (el: HTMLDivElement | null) => {
    glidingRef.current = false
    restoreRef.current = null
    el?.removeAttribute('data-autoscrolling')
    el?.removeAttribute('data-pending-scroll')
    pinnedRef.current = false
    setPinned(false)
  }

  const handleScrollKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const el = scrollRef.current
    if (!el || el.scrollHeight <= el.clientHeight) return
    const target = event.target as HTMLElement | null
    if (target && target !== el) {
      if (target.closest('input, textarea, select, button, a, summary, [contenteditable="true"], [role="button"], [role="textbox"]')) return
    }
    const page = Math.max(160, Math.round(el.clientHeight * 0.85))
    const line = 96
    let next: number | null = null
    switch (event.key) {
      case 'ArrowUp':
        next = el.scrollTop - line
        break
      case 'ArrowDown':
        next = el.scrollTop + line
        break
      case 'PageUp':
        next = el.scrollTop - page
        break
      case 'PageDown':
        next = el.scrollTop + page
        break
      case ' ':
      case 'Spacebar':
        next = el.scrollTop + (event.shiftKey ? -page : page)
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = el.scrollHeight
        break
      default:
        return
    }
    event.preventDefault()
    releaseFollow(el)
    el.scrollTop = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, next))
  }

  const handleLoadEarlier = async () => {
    const el = scrollRef.current
    if (!el || !onLoadEarlier || historyLoading) return
    // 先记第一条可见消息及其在视口内的位置；重建后按同一消息恢复。
    // 轮次 id 在完整重建时会重排，因此再记一个“距末尾第几条”作为稳定回退。
    const items = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))
    const viewportTop = el.getBoundingClientRect().top
    const visibleIndex = items.findIndex((item) => item.getBoundingClientRect().bottom > viewportTop + 1)
    const anchorIndex = visibleIndex >= 0 ? visibleIndex : 0
    const anchor = items[anchorIndex]
    const anchorId = anchor?.dataset.messageId ?? null
    const anchorOffset = anchor ? anchor.getBoundingClientRect().top - viewportTop : 0
    const fromEnd = items.length > 0 ? items.length - 1 - anchorIndex : 0
    // 回退方案：记录距底部距离，用户仍停在原来读到的那一条。
    const fromBottom = el.scrollHeight - el.scrollTop
    await onLoadEarlier()
    const restore = () => {
      const next = scrollRef.current
      if (!next) return
      const nextItems = Array.from(next.querySelectorAll<HTMLElement>('[data-message-id]'))
      const byId = anchorId ? nextItems.find((item) => item.dataset.messageId === anchorId) : undefined
      const fallbackIndex = nextItems.length - 1 - fromEnd
      const target = byId ?? (fallbackIndex >= 0 ? nextItems[fallbackIndex] : undefined)
      if (target) {
        const delta = target.getBoundingClientRect().top - next.getBoundingClientRect().top - anchorOffset
        next.scrollTop = Math.max(0, next.scrollTop + delta)
      } else {
        next.scrollTop = Math.max(0, next.scrollHeight - fromBottom)
      }
    }
    requestAnimationFrame(() => requestAnimationFrame(restore))
  }

  const errCls = errorCategory === 'rate_limit'
    ? 'border-destructive/40 bg-destructive/10 text-destructive'
    : 'border-destructive/40 bg-destructive/10 text-destructive'

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onKeyDown={handleScrollKeyDown}
        /* 用户一动滚轮/一摸屏幕，渐近滑行立刻让位给手势——不能让"自动跟随"
           和手动上滑对撞。 */
        onWheel={() => releaseFollow(scrollRef.current)}
        onTouchStart={() => releaseFollow(scrollRef.current)}
        className="app-scroll chat-scroll px-4 py-4"
        role="log"
        tabIndex={0}
        aria-label="对话消息"
        aria-relevant="additions"
      >
        <div ref={contentRef} className="chat-thread mx-auto flex max-w-[760px] flex-col gap-6">
          {historyHasMore && (
            <div className="flex justify-center">
              <Button
                variant="ghost"
                size="sm"
                disabled={historyLoading}
                onClick={() => void handleLoadEarlier()}
              >
                {historyLoading ? '正在加载更早的消息…' : '加载更早的消息'}
              </Button>
            </div>
          )}
          {merged.map((turn, i) => (
            <TurnBlock key={turn.id} turn={turn} isLast={i === merged.length - 1} hideThinking={hideThinking} onAction={onAction} onCite={onCite} onPin={onPin} onSendToChat={onSendToChat} onPlanRespond={onPlanRespond} />
          ))}
          {isStreaming && !currentTurn?.finalAnswer && (
            <div role="status" className="-mt-3 flex items-center gap-2 text-muted-foreground" aria-label="正在生成">
              <StatusGlyph activity={activityOf(currentTurn?.events ?? [])} className="size-4" />
              <DotLoader />
            </div>
          )}
        </div>
      </div>

      {!pinned && (() => {
        // 光有个箭头，用户不知道"下面到底有没有新东西"：自己在看历史、模型
        // 还在写，此时按下去可能只是回到一段没变化的旧位置。有新增才点一颗点。
        const unseen = merged.length > leftAtRef.current || Boolean(isStreaming)
        return (
          <Button
            variant="outline"
            size="icon-sm"
            className="absolute bottom-4 left-1/2 -translate-x-1/2 elev-1 animate-in fade-in slide-in-from-bottom-1 duration-150"
            onClick={jumpToLatest}
            aria-label={unseen ? '跳到最新（有新内容）' : '跳到最新'}
            data-unseen={unseen ? 'true' : undefined}
          >
            <ArrowDown />
            {unseen && (
              <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-[var(--brand)] ring-2 ring-background" />
            )}
          </Button>
        )
      })()}

      {!error && retryFailedVisible && onRetryFailed && (
        <div
          data-slot="retry-failed-turn"
          className="mx-4 mb-3 flex items-center gap-2 border-l-2 border-[var(--nd-rule-strong)] px-3 py-2 text-caption text-muted-foreground"
        >
          <span className="min-w-0 truncate">上一条回复未完成</span>
          <Button variant="outline" size="sm" onClick={onRetryFailed}>重试</Button>
        </div>
      )}

      {error && (
        <div role="alert" className={cn('mx-4 mb-3 flex items-start justify-between gap-3 border-l-2 p-3 font-mono text-micro', errCls)}>
          <div className="min-w-0">
            <p className="font-sans text-meta">{error}</p>
            {errorTraceId && <p className="mt-1 text-micro opacity-70">trace: {errorTraceId}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="outline" size="sm" onClick={onRetry}>重试</Button>
            <Button variant="ghost" size="sm" onClick={() => navigate('/providers')}>换渠道</Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="复制错误原因"
              title="复制错误原因"
              onClick={() => { void safeCopyText(errorTraceId ? `${error}\ntrace: ${errorTraceId}` : error) }}
            >
              <Copy />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="关闭错误" onClick={onDismissError}>✕</Button>
          </div>
        </div>
      )}

    </div>
  )
}
