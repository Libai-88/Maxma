import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { Check, ListChecks, MessageCircleQuestion, ShieldAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Trace, TraceLine } from '@/components/ui/trace'
import { Disclosure } from '@/components/layout/PageFrame'
import type { AskUserInteraction } from '@/types'
import type { PendingInteractionEntry, PendingPlanEntry } from '@/lib/pendingInteractions'
import { cn } from '@/lib/utils'

type DockAction = (payload: { action: string; data?: unknown }) => boolean | void

const INTERACTION_EYEBROW: Record<AskUserInteraction['mode'], string> = {
  approval: '需要确认',
  confirm: '请确认',
  single_choice: '选择一项',
  multi_choice: '可多选',
  qa: '需要你的回答',
}

function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(
    target.closest('input, textarea, select, [contenteditable="true"]'),
  )
}

function InteractionDock({
  entry,
  onAction,
  bodyRef,
  primaryActionRef,
}: {
  entry: PendingInteractionEntry
  onAction: DockAction
  bodyRef: RefObject<HTMLDivElement | null>
  primaryActionRef: RefObject<() => void>
}) {
  const { interaction } = entry
  const [picked, setPicked] = useState<string[]>([])
  const [answer, setAnswer] = useState('')
  const [sending, setSending] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const options = interaction.options.map((option) => typeof option === 'string' ? option : option.label)
  const multi = interaction.mode === 'multi_choice'
  const approval = interaction.mode === 'approval'
  const risk = interaction.risk_level === 'high' ? '高风险' : interaction.risk_level === 'medium' ? '中风险' : interaction.risk_level === 'low' ? '低风险' : ''

  const runAction = (payload: { action: string; data?: unknown }) => {
    if (sending) return
    setSubmitError(null)
    setSending(true)
    let result: boolean | void
    try {
      result = onAction(payload)
    } catch (error) {
      result = false
      setSubmitError(error instanceof Error ? error.message : '提交失败，请重试。')
    }
    if (result === false) {
      setSending(false)
      setSubmitError((current) => current ?? '提交失败，连接可能已断开。请恢复连接后重试。')
    } else if (result !== true) {
      queueMicrotask(() => setSending(false))
    }
  }

  const respond = (response: string | string[]) => runAction({
    action: 'user_response',
    data: { interactionId: interaction.interactionId, response },
  })

  const primaryAction = () => {
    if (approval) {
      respond('yes')
      return
    }
    if (multi) {
      if (picked.length > 0) respond(picked)
      return
    }
    if (options[0]) respond(options[0])
    else if (answer.trim()) respond(answer.trim())
  }
  primaryActionRef.current = primaryAction

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (sending) return
    if (isTypingTarget(event.target)) return
    if (!approval && !multi && /^[1-9]$/.test(event.key)) {
      const option = options[Number(event.key) - 1]
      if (option) {
        event.preventDefault()
        respond(option)
      }
    }
  }

  const details = [
    interaction.code ? { label: '代码片段', value: interaction.code, mono: true } : null,
    interaction.tool_input ? { label: '调用参数', value: JSON.stringify(interaction.tool_input, null, 2), mono: true } : null,
  ].filter((item): item is { label: string; value: string; mono: boolean } => Boolean(item))

  return (
    <div
      ref={bodyRef}
      tabIndex={-1}
      data-slot={approval ? 'approval-dock' : 'ask-card'}
      data-interaction-id={interaction.interactionId}
      aria-busy={sending || undefined}
      onKeyDown={onKeyDown}
      className="pending-dock-body outline-none"
    >
      <header className="pending-dock-head">
        <span className={cn('pending-dock-eyebrow', approval && 'is-alert')}>
          {approval ? <ShieldAlert className="size-3.5" aria-hidden /> : <MessageCircleQuestion className="size-3.5" aria-hidden />}
          {INTERACTION_EYEBROW[interaction.mode]}
          {risk ? <span className="pending-dock-tag">{risk}</span> : null}
        </span>
      </header>

      <p className="pending-dock-question">{interaction.question}</p>

      {details.length > 0 && (
        <Disclosure title="查看调用内容" className="pending-dock-details">
          {details.map((detail) => (
            <div key={detail.label} className="pending-dock-detail-block">
              <p className="pending-dock-detail-label">{detail.label}</p>
              <pre className="pending-dock-pre">{detail.value}</pre>
            </div>
          ))}
        </Disclosure>
      )}

      {approval ? (
        <div className="pending-dock-actions">
          <Button size="sm" disabled={sending} onClick={() => respond('yes')}>批准</Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={sending}
            title="批准这次，并把本会话切到自动执行（不再逐次询问）"
            onClick={() => runAction({ action: 'approve_and_auto', data: { interactionId: interaction.interactionId } })}
          >
            批准并自动执行
          </Button>
          <Button size="sm" variant="ghost" disabled={sending} className="pending-dock-danger" onClick={() => respond('no')}>拒绝</Button>
        </div>
      ) : multi ? (
        <div className="pending-dock-choices">
          <div className="pending-dock-option-list">
            {options.map((option) => {
              const checked = picked.includes(option)
              return (
                <label key={option} className={cn('pending-dock-option', checked && 'is-picked')}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={sending}
                    onChange={(event) => setPicked((current) => (
                      event.target.checked ? [...current, option] : current.filter((item) => item !== option)
                    ))}
                  />
                  <span>{option}</span>
                </label>
              )
            })}
          </div>
          <div className="pending-dock-actions">
            <Button size="sm" disabled={picked.length === 0 || sending} onClick={() => respond(picked)}>
              <ListChecks className="size-3.5" aria-hidden />
              提交
            </Button>
          </div>
        </div>
      ) : options.length > 0 ? (
        <div className="pending-dock-options">
          {options.map((option, index) => (
            <Button
              key={option}
              size="sm"
              variant="ghost"
              disabled={sending}
              className="pending-dock-option-button"
              onClick={() => respond(option)}
            >
              <span className="pending-dock-option-key">{index + 1}</span>
              <span>{option}</span>
            </Button>
          ))}
        </div>
      ) : (
        <div className="pending-dock-answer">
          <textarea
            aria-label="回答内容"
            value={answer}
            disabled={sending}
            onChange={(event) => setAnswer(event.target.value)}
            rows={2}
            placeholder="输入你的回答…"
            className="pending-dock-textarea"
          />
          <div className="pending-dock-actions">
            <Button size="sm" disabled={!answer.trim() || sending} onClick={() => respond(answer.trim())}>
              提交回答
            </Button>
          </div>
        </div>
      )}
      {submitError ? <p className="pending-dock-error" role="alert">{submitError}</p> : null}
    </div>
  )
}

function PlanDock({
  entry,
  onRespond,
  bodyRef,
  primaryActionRef,
}: {
  entry: PendingPlanEntry
  onRespond: DockAction
  bodyRef: RefObject<HTMLDivElement | null>
  primaryActionRef: RefObject<() => void>
}) {
  const { plan } = entry
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(plan.planText || plan.steps.join('\n'))
  const [sending, setSending] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const submit = (action: 'approve' | 'modify' | 'reject', modifiedPlan?: string) => {
    if (sending) return
    setSubmitError(null)
    setSending(true)
    let ok: boolean | void
    try {
      ok = onRespond({
        action: 'plan_respond',
        data: { planId: plan.planId, action, ...(modifiedPlan ? { modifiedPlan } : {}) },
      })
    } catch (error) {
      ok = false
      setSubmitError(error instanceof Error ? error.message : '提交失败，请重试。')
    }
    if (ok === false) {
      setSending(false)
      setSubmitError((current) => current ?? '提交失败，连接可能已断开。请恢复连接后重试。')
      return
    }
    if (action === 'modify') setEditing(false)
    if (ok !== true) queueMicrotask(() => setSending(false))
  }

  const primaryAction = () => {
    if (editing) {
      if (draft.trim()) submit('modify', draft.trim())
      return
    }
    submit('approve')
  }
  primaryActionRef.current = primaryAction

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (sending) return
    if (event.key === 'Escape' && editing) {
      event.preventDefault()
      setEditing(false)
      setDraft(plan.planText || plan.steps.join('\n'))
      return
    }
  }

  return (
    <div
      ref={bodyRef}
      tabIndex={-1}
      data-slot="plan-card"
      data-status={plan.status}
      data-variant="dock"
      aria-label={`执行计划，${plan.steps.length} 步`}
      aria-busy={sending || undefined}
      onKeyDown={onKeyDown}
      className="pending-dock-body outline-none"
    >
      <header className="pending-dock-head">
        <span className="pending-dock-eyebrow">
          <ListChecks className="size-3.5" aria-hidden />
          执行计划
          <span className="pending-dock-tag">{plan.steps.length} 步</span>
        </span>
      </header>

      {plan.steps.length > 0 && (
        <Trace className="pending-dock-steps">
          {plan.steps.map((step, index) => (
            <TraceLine key={index} status="pending" title={step} wrapTitle className="w-full items-start" />
          ))}
        </Trace>
      )}

      {plan.planText && (
        <Disclosure title="查看完整计划" className="pending-dock-details">
          <p className="pending-dock-plan-text">{plan.planText}</p>
        </Disclosure>
      )}

      {editing ? (
        <div className="pending-dock-editing">
          <textarea
            aria-label="修改计划"
            value={draft}
            disabled={sending}
            onChange={(event) => setDraft(event.target.value)}
            rows={5}
            className="pending-dock-textarea"
          />
          <div className="pending-dock-actions">
            <Button size="sm" disabled={!draft.trim() || sending} onClick={() => submit('modify', draft.trim())}>提交修改</Button>
            <Button
              size="sm"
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
        <div className="pending-dock-actions">
          <Button size="sm" disabled={sending} onClick={() => submit('approve')}>
            <Check className="size-3.5" aria-hidden />
            批准执行
          </Button>
          <Button size="sm" variant="ghost" disabled={sending} onClick={() => setEditing(true)}>修改计划</Button>
          <Button size="sm" variant="ghost" disabled={sending} className="pending-dock-danger" onClick={() => submit('reject')}>拒绝</Button>
        </div>
      )}
      {submitError ? <p className="pending-dock-error" role="alert">{submitError}</p> : null}
    </div>
  )
}

export function PendingInteractionDock({
  interactions,
  plan,
  onAction,
  onPlanRespond,
}: {
  interactions: PendingInteractionEntry[]
  plan: PendingPlanEntry | null
  onAction: DockAction
  onPlanRespond?: DockAction
}) {
  const activeInteraction = interactions[0] ?? null
  const showPlan = !activeInteraction && plan
  const queued = Math.max(0, interactions.length - (activeInteraction ? 1 : 0)) + (activeInteraction && plan ? 1 : 0)
  const rootRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const primaryActionRef = useRef<() => void>(() => {})

  const activeKey = useMemo(
    () => activeInteraction ? `i:${activeInteraction.interaction.interactionId}` : plan ? `p:${plan.plan.planId}` : '',
    [activeInteraction, plan],
  )

  useEffect(() => {
    if (!activeKey) return
    if (!isTypingTarget(document.activeElement)) bodyRef.current?.focus({ preventScroll: true })
  }, [activeKey])

  useEffect(() => {
    if (!activeKey) return
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key !== 'Enter' && event.key !== 'NumpadEnter') return
      if (event.isComposing || event.defaultPrevented) return
      const target = event.target
      if (target instanceof Element && target.closest('[role="dialog"], [role="alertdialog"]')) return
      const insideDock = target instanceof Node && Boolean(rootRef.current?.contains(target))
      const insideComposer = target instanceof Element && Boolean(target.closest('[data-slot="composer"]'))
      if (!insideDock && !insideComposer) return
      event.preventDefault()
      event.stopPropagation()
      primaryActionRef.current()
    }
    window.addEventListener('keydown', onWindowKeyDown, true)
    return () => window.removeEventListener('keydown', onWindowKeyDown, true)
  }, [activeKey])

  if (!activeInteraction && !showPlan) return null

  return (
    <section
      ref={rootRef}
      data-slot="pending-dock"
      aria-label="待处理事项"
      aria-live="polite"
      className="pending-dock"
    >
      <div className="pending-dock-card">
        {queued > 0 && <span className="pending-dock-queue">还有 {queued} 项待处理</span>}
        {activeInteraction ? (
          <InteractionDock
            key={activeInteraction.interaction.interactionId}
            entry={activeInteraction}
            onAction={onAction}
            bodyRef={bodyRef}
            primaryActionRef={primaryActionRef}
          />
        ) : showPlan && plan ? (
          <PlanDock
            key={plan.plan.planId}
            entry={plan}
            onRespond={onPlanRespond ?? onAction}
            bodyRef={bodyRef}
            primaryActionRef={primaryActionRef}
          />
        ) : null}
        <footer className="pending-dock-foot">
          <span><kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> 确认</span>
          {activeInteraction && activeInteraction.interaction.mode !== 'approval' && activeInteraction.interaction.mode !== 'multi_choice' && activeInteraction.interaction.options.length > 0 && (
            <span><kbd>1</kbd>–<kbd>{Math.min(activeInteraction.interaction.options.length, 9)}</kbd> 快速选择</span>
          )}
        </footer>
      </div>
    </section>
  )
}
