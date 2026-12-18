import { useState } from 'react'
import { Check, Copy, Gauge, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { AskCard } from '@/components/ui/ask-card'
import type { Step } from '@/components/ui/tool-steps'
import { Trace, TraceCollapsible, TraceLine, useTraceOpen, type TraceStatus } from '@/components/ui/trace'
import { safeCopyText } from '@/lib/clipboard'
import { cn } from '@/lib/utils'
import { toolDisplayName } from '@/components/tools/_shared/displayNames'
import { isInteractionPending } from '@/lib/pendingInteractions'
import type { AskUserInteraction, ToolCall, TurnUsage } from '@/types'
import type { PlanCard } from '@/types/chatEvents/interaction'
import type { ChatWindowProps } from './ChatWindow'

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

export function toolToStep(tc: ToolCall, turnId: string, index: number): Step {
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

function InteractionReceipt({ interaction }: { interaction: AskUserInteraction }) {
  const approved = interaction.responded === 'yes'
  const rejected = interaction.responded === 'no'
  const label = approved ? '已批准' : rejected ? '已拒绝' : interaction.submitted ? '已回答' : '待处理'
  return (
    <div
      data-slot="interaction-receipt"
      data-state={approved ? 'approved' : rejected ? 'rejected' : 'answered'}
      title={interaction.question}
      className="flex min-w-0 items-center gap-2 py-0.5 text-caption text-muted-foreground"
    >
      {rejected
        ? <X className="size-3.5 shrink-0 text-destructive" aria-hidden />
        : <Check className="size-3.5 shrink-0 text-success" aria-hidden />}
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 truncate opacity-75">· {interaction.question}</span>
    </div>
  )
}

/** ask_user 五种交互模式 → AskCard / 审批卡。 */
export function AskUserBlock({
  interaction,
  onAction,
  docked = false,
  compactReceipt = false,
}: {
  interaction: AskUserInteraction
  onAction: ChatWindowProps['onAction']
  docked?: boolean
  compactReceipt?: boolean
}) {
  if (docked && isInteractionPending(interaction)) return null
  if (compactReceipt && !isInteractionPending(interaction)) return <InteractionReceipt interaction={interaction} />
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

export function PlanCardView({
  plan,
  onRespond,
  docked = false,
  compactReceipt = false,
}: {
  plan: PlanCard
  onRespond?: ChatWindowProps['onPlanRespond']
  docked?: boolean
  compactReceipt?: boolean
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
  if (docked && status === 'pending') return null
  if (compactReceipt && status !== 'pending') {
    return <PlanReceipt plan={plan} statusText={statusText} />
  }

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

function planReceiptTraceStatus(status: PlanCard['status']): TraceStatus {
  if (status === 'approved' || status === 'modified') return 'done'
  if (status === 'rejected') return 'skipped'
  if (status === 'running' || status === 'replanning') return 'running'
  if (status === 'failed') return 'error'
  return 'pending'
}

function PlanReceipt({ plan, statusText }: { plan: PlanCard; statusText: string }) {
  const { open, setOpen } = useTraceOpen(
    plan.status === 'failed' || plan.status === 'running' || plan.status === 'replanning',
  )
  return (
    <div data-slot="plan-card" data-status={plan.status} data-variant="receipt" className="flex min-w-0 flex-col">
      <TraceCollapsible
        open={open}
        onOpenChange={setOpen}
        trigger={(
          <TraceLine
            status={planReceiptTraceStatus(plan.status)}
            title={`执行计划 · ${plan.steps.length} 步`}
            description={statusText}
          />
        )}
        contentClassName="pb-0.5"
      >
        <div className="flex min-w-0 flex-col gap-1.5 py-1">
          {plan.steps.length > 0 && (
            <Trace className="gap-1.5">
              {plan.steps.map((step, index) => (
                <TraceLine
                  key={index}
                  status={planStepStatus(plan.stepStatuses?.[String(index)])}
                  title={step}
                  wrapTitle
                  className="w-full items-start"
                />
              ))}
            </Trace>
          )}
          {plan.planText && (
            <p className="text-meta leading-relaxed whitespace-pre-wrap text-muted-foreground">{plan.planText}</p>
          )}
        </div>
      </TraceCollapsible>
    </div>
  )
}

export function CopyButton({ text, label = '复制' }: { text: string; label?: string }) {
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
export function TurnUsageBadge({ usage }: { usage: TurnUsage }) {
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
      data-slot="turn-usage"
      role="img"
      className="ml-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground/65 transition-colors duration-fast ease-standard hover:bg-foreground/5 hover:text-foreground"
      title={detail || undefined}
      aria-label={detail || friendlyModel}
    >
      <Gauge className="size-3.5" aria-hidden />
    </span>
  )
}
