/**
 * 任务与决策中心里的两类待决定卡：ask_user/审批 与 执行计划。
 *
 * 动作载荷与对话页完全一致（user_response / approve_and_auto / plan_respond），
 * 通过 pane 的统一决策回调提交，不维护独立状态机。
 */
import { useState } from 'react'
import { Check, MessageCircleQuestion, MessageSquarePlus, Pencil, ShieldAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { TraceLine } from '@/components/ui/trace'
import type { AskUserInteraction } from '@/types'
import type { PlanCard } from '@/types/chatEvents/interaction'
import type { WorkbenchDecisionPayload } from './paneProps'

export type WorkbenchDecisionAction = (payload: WorkbenchDecisionPayload) => boolean | void

const INTERACTION_EYEBROW: Record<AskUserInteraction['mode'], string> = {
  approval: '需要确认',
  confirm: '请确认',
  single_choice: '选择一项',
  multi_choice: '可多选',
  qa: '需要你的回答',
}

function riskLabel(risk: AskUserInteraction['risk_level']): string {
  if (risk === 'high') return '高风险'
  if (risk === 'medium') return '中风险'
  if (risk === 'low') return '低风险'
  return ''
}

function useDecisionSubmit(onAction?: WorkbenchDecisionAction) {
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  function submit(payload: WorkbenchDecisionPayload): boolean | void {
    if (!onAction || sending) return false
    setError('')
    setSending(true)
    try {
      const result = onAction(payload)
      if (result === false) {
        setSending(false)
        setError('提交失败，连接可能已断开。请稍后重试。')
        return false
      }
      if (result !== true) queueMicrotask(() => setSending(false))
      return result
    } catch (reason) {
      setSending(false)
      setError(reason instanceof Error ? reason.message : '提交失败，请重试。')
      return false
    }
  }

  return { sending, error, submit }
}

export function PendingInteractionCard({
  interaction,
  onAction,
}: {
  interaction: AskUserInteraction
  onAction?: WorkbenchDecisionAction
}) {
  const [picked, setPicked] = useState<string[]>([])
  const [answer, setAnswer] = useState('')
  const { sending, error, submit } = useDecisionSubmit(onAction)
  const options = interaction.options.map((option) => typeof option === 'string' ? option : option.label)
  const approval = interaction.mode === 'approval'
  const multi = interaction.mode === 'multi_choice'
  const risk = riskLabel(interaction.risk_level)
  const details = [
    interaction.code ? { label: '代码片段', value: interaction.code } : null,
    interaction.tool_input ? { label: '调用参数', value: JSON.stringify(interaction.tool_input, null, 2) } : null,
  ].filter((item): item is { label: string; value: string } => Boolean(item))

  const respond = (response: string | string[]) => submit({
    action: 'user_response',
    data: { interactionId: interaction.interactionId, response },
  })
  const approveAndAuto = () => submit({
    action: 'approve_and_auto',
    data: { interactionId: interaction.interactionId },
  })

  return (
    <div
      className="content-swap-in rounded-xl border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-3"
      data-decision-id={interaction.interactionId}
      data-decision-kind={approval ? 'approval' : interaction.mode}
      aria-busy={sending || undefined}
    >
      <header className="flex items-center gap-1.5 text-micro text-muted-foreground">
        {approval
          ? <ShieldAlert className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
          : <MessageCircleQuestion className="size-3.5 shrink-0" aria-hidden="true" />}
        <span className="nd-eyebrow">{INTERACTION_EYEBROW[interaction.mode]}</span>
        {risk && <span className="rounded-sm bg-destructive/10 px-1.5 py-0.5 text-micro text-destructive">{risk}</span>}
      </header>

      <p className="mt-1.5 whitespace-pre-wrap text-caption leading-relaxed text-foreground">{interaction.question}</p>
      {interaction.detail && (
        <p className="mt-1 whitespace-pre-wrap text-micro leading-relaxed text-muted-foreground">{interaction.detail}</p>
      )}
      {details.length > 0 && (
        <details className="mt-2 rounded-md border border-border/70 bg-muted/30 p-2">
          <summary className="cursor-pointer select-none text-micro text-muted-foreground">查看调用内容</summary>
          <div className="mt-1.5 flex flex-col gap-2">
            {details.map((detail) => (
              <div key={detail.label}>
                <p className="text-micro text-muted-foreground">{detail.label}</p>
                <pre className="mt-1 max-h-40 overflow-auto scrollbar-thin whitespace-pre-wrap break-all font-mono text-micro leading-relaxed text-foreground">{detail.value}</pre>
              </div>
            ))}
          </div>
        </details>
      )}

      {!onAction ? (
        <p className="mt-2.5 text-micro text-muted-foreground">请在对话窗口处理这项决定。</p>
      ) : approval ? (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <Button size="xs" disabled={sending} onClick={() => respond('yes')}>
            <Check className="size-3" aria-hidden="true" />批准
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={sending}
            title="批准这次，并把本会话切到自动执行（不再逐次询问）"
            onClick={approveAndAuto}
          >
            批准并自动执行
          </Button>
          <Button size="xs" variant="destructive" disabled={sending} onClick={() => respond('no')}>拒绝</Button>
        </div>
      ) : multi ? (
        <div className="mt-2.5 flex flex-col gap-1.5">
          {options.map((option) => {
            const checked = picked.includes(option)
            return (
              <label key={option} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-caption hover:bg-accent/50">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={sending}
                  onChange={(event) => setPicked((current) => (
                    event.target.checked ? [...current, option] : current.filter((item) => item !== option)
                  ))}
                />
                <span className="min-w-0 break-words">{option}</span>
              </label>
            )
          })}
          <div>
            <Button size="xs" disabled={sending || picked.length === 0} onClick={() => respond(picked)}>
              提交选择
            </Button>
          </div>
        </div>
      ) : options.length > 0 ? (
        <div className="mt-2.5 flex flex-col gap-1.5">
          {options.map((option, index) => (
            <Button
              key={`${option}-${index}`}
              size="xs"
              variant="outline"
              disabled={sending}
              className="h-auto w-full justify-start whitespace-normal px-2.5 py-1.5 text-left"
              onClick={() => respond(option)}
            >
              {option}
            </Button>
          ))}
        </div>
      ) : (
        <div className="mt-2.5 flex flex-col gap-1.5">
          <Textarea
            aria-label="回答内容"
            value={answer}
            disabled={sending}
            onChange={(event) => setAnswer(event.target.value)}
            rows={2}
            placeholder="输入你的回答…"
            className="min-h-14 resize-none text-caption"
          />
          <div>
            <Button size="xs" disabled={sending || !answer.trim()} onClick={() => respond(answer.trim())}>
              提交回答
            </Button>
          </div>
        </div>
      )}

      {error && <p className="mt-1.5 text-micro text-destructive" role="alert">{error}</p>}
    </div>
  )
}

export function PendingPlanCard({
  plan,
  onRespond,
  onAnnotateStep,
}: {
  plan: PlanCard
  onRespond?: WorkbenchDecisionAction
  onAnnotateStep?: (index: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(() => plan.planText || plan.steps.join('\n'))
  const { sending, error, submit } = useDecisionSubmit(onRespond)

  function respond(action: 'approve' | 'modify' | 'reject', modifiedPlan?: string): void {
    const result = submit({
      action: 'plan_respond',
      data: { planId: plan.planId, action, ...(modifiedPlan ? { modifiedPlan } : {}) },
    })
    if (result !== false && action === 'modify') setEditing(false)
  }

  return (
    <div
      className="content-swap-in rounded-xl border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-3"
      data-decision-kind="plan"
      data-plan-id={plan.planId}
      aria-busy={sending || undefined}
    >
      <header className="flex items-center gap-1.5 text-micro text-muted-foreground">
        <Check className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="nd-eyebrow">执行计划</span>
        <span className="ml-auto tabular-nums">{plan.steps.length} 步</span>
      </header>

      <ol className="mt-2 flex flex-col gap-1.5">
        {plan.steps.map((step, index) => (
          <li key={`${index}-${step}`} className="group flex items-start gap-1">
            <div className="min-w-0 flex-1">
              <TraceLine status="pending" title={step} wrapTitle className="w-full items-start" />
            </div>
            {onAnnotateStep && (
              <button
                type="button"
                aria-label={`批注计划步骤 ${index + 1}`}
                title="批注此步骤"
                className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-fast ease-standard hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none max-sm:opacity-100"
                onClick={() => onAnnotateStep(index)}
              >
                <MessageSquarePlus className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ol>

      {plan.planText && (
        <details className="mt-2 rounded-md border border-border/70 bg-muted/30 p-2">
          <summary className="cursor-pointer select-none text-micro text-muted-foreground">查看完整计划</summary>
          <p className="mt-1.5 whitespace-pre-wrap text-micro leading-relaxed text-muted-foreground">{plan.planText}</p>
        </details>
      )}

      {!onRespond ? (
        <p className="mt-2.5 text-micro text-muted-foreground">请在对话窗口处理这项决定。</p>
      ) : editing ? (
        <div className="mt-2.5 flex flex-col gap-1.5">
          <Textarea
            aria-label="修改计划"
            value={draft}
            disabled={sending}
            onChange={(event) => setDraft(event.target.value)}
            rows={5}
            className="min-h-28 resize-y text-caption"
          />
          <div className="flex flex-wrap gap-1.5">
            <Button size="xs" disabled={sending || !draft.trim()} onClick={() => respond('modify', draft.trim())}>提交修改</Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={sending}
              onClick={() => {
                setEditing(false)
                setDraft(plan.planText || plan.steps.join('\n'))
              }}
            >
              取消
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <Button size="xs" disabled={sending} onClick={() => respond('approve')}>
            <Check className="size-3" aria-hidden="true" />批准执行
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={sending}
            onClick={() => {
              setDraft(plan.planText || plan.steps.join('\n'))
              setEditing(true)
            }}
          >
            <Pencil className="size-3" aria-hidden="true" />修改计划
          </Button>
          <Button size="xs" variant="destructive" disabled={sending} onClick={() => respond('reject')}>拒绝</Button>
        </div>
      )}

      {error && <p className="mt-1.5 text-micro text-destructive" role="alert">{error}</p>}
    </div>
  )
}
