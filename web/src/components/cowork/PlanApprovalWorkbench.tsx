import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Folder,
  HardDrive,
  ListChecks,
  Loader2,
  Pencil,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react'

import { Markdown } from '@/components/common/Markdown'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { approvalPayload } from '@/stores/cowork'
import type { CoworkApproval, CoworkTask } from '@/types/cowork'
import {
  MAX_MODIFIED_PLAN_CHARS,
  MAX_PLAN_REASON_CHARS,
  buildPlanDiff,
  formatRemainingDuration,
  plainPlanStepText,
  planTimeTone,
  remainingFraction,
  remainingMs,
  type PlanDecisionAction,
  type PlanDecisionResult,
  type PlanDiffModel,
} from './planApprovalModel'
import { baseName } from './taskUi'

function PlanDiffView({ diff }: { diff: PlanDiffModel }) {
  if (diff.lines.length === 0) {
    return <p className="plan-diff-empty">只调整了换行格式，计划文本内容没有变化。</p>
  }
  return (
    <div className="plan-diff" role="region" aria-label="计划改动对照">
      {diff.omittedBefore > 0 && (
        <p className="plan-diff-omitted">前 {diff.omittedBefore} 行未改动</p>
      )}
      {diff.lines.map((line, index) => {
        const sign = line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '
        const signLabel = line.kind === 'added' ? '新增' : line.kind === 'removed' ? '删除' : '未改动'
        const number = line.newLine ?? line.oldLine ?? ''
        return (
          <div
            key={`${line.kind}-${line.oldLine ?? 'x'}-${line.newLine ?? 'x'}-${index}`}
            className={`plan-diff-line is-${line.kind}`}
          >
            <span className="plan-diff-sign" aria-label={signLabel}>{sign}</span>
            <span className="plan-diff-number" aria-hidden>{number}</span>
            <code>{line.text || ' '}</code>
          </div>
        )
      })}
      {diff.omittedAfter > 0 && (
        <p className="plan-diff-omitted">后 {diff.omittedAfter} 行未改动</p>
      )}
    </div>
  )
}

export function PlanApprovalWorkbench({
  task,
  approval,
  busy,
  onDecide,
}: {
  task: CoworkTask
  approval: CoworkApproval
  busy: boolean
  onDecide: (
    approvalId: string,
    action: PlanDecisionAction,
    options?: { reason?: string; modified_plan?: string },
  ) => Promise<PlanDecisionResult>
}) {
  const payload = useMemo(() => approvalPayload(approval), [approval])
  const planText = typeof payload.plan_text === 'string' ? payload.plan_text : ''
  const steps = useMemo(() => {
    const rawSteps = Array.isArray(payload.steps) ? payload.steps.map(String) : []
    return rawSteps.map((step) => step.trim()).filter(Boolean)
  }, [payload.steps])
  const hasPlanText = planText.trim().length > 0
  const originalPlan = useMemo(
    () => hasPlanText
      ? planText
      : steps.map((step, index) => `${index + 1}. ${step}`).join('\n'),
    [hasPlanText, planText, steps],
  )
  const hasReviewContent = hasPlanText || steps.length > 0

  const [draft, setDraft] = useState(originalPlan)
  const [editing, setEditing] = useState(false)
  const [editView, setEditView] = useState<'edit' | 'diff'>('edit')
  const [showFullPlan, setShowFullPlan] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [pendingAction, setPendingAction] = useState<PlanDecisionAction | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const adjustButtonRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!approval.expires_at) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [approval.expires_at])

  const remaining = remainingMs(approval.expires_at, now)
  const tone = planTimeTone(remaining)
  const isExpired = tone === 'expired'
  const locked = busy || pendingAction !== null || isExpired
  const diff = useMemo(() => buildPlanDiff(originalPlan, draft), [originalPlan, draft])
  const hasChanges = draft !== originalPlan
  const overLimit = draft.length > MAX_MODIFIED_PLAN_CHARS
  const emptyDraft = draft.trim().length === 0
  const canSave = hasReviewContent && hasChanges && !emptyDraft && !overLimit && !locked
  const fraction = remainingFraction(approval.created_at, approval.expires_at, remaining)
  const timeAnnouncement = tone === 'expired'
    ? '计划等待已经过期，决定已锁定。'
    : tone === 'urgent'
      ? '计划剩余时间不足两分钟。'
      : ''
  const sourceName = baseName(task.workspace_root)
  const outputName = baseName(task.staging_root)
  const editorId = `plan-editor-${approval.id}`
  const counterId = `plan-counter-${approval.id}`

  function actionLabel(action: PlanDecisionAction, label: string): string {
    return pendingAction === action ? '正在通知执行器…' : label
  }

  function finishEditing(): void {
    setEditing(false)
    setEditView('edit')
    setDraft(originalPlan)
    setConfirmDiscard(false)
    setError('')
    window.requestAnimationFrame(() => adjustButtonRef.current?.focus())
  }

  function enterEditing(): void {
    if (locked || !hasReviewContent) return
    setDraft(originalPlan)
    setEditing(true)
    setEditView('edit')
    setRejectOpen(false)
    setConfirmDiscard(false)
    setError('')
    window.requestAnimationFrame(() => editorRef.current?.focus())
  }

  function requestLeaveEditing(): void {
    if (hasChanges) {
      setConfirmDiscard(true)
      return
    }
    finishEditing()
  }

  function locateStepInEditor(step: string): void {
    setEditView('edit')
    window.requestAnimationFrame(() => {
      const editor = editorRef.current
      if (!editor) return
      const index = editor.value.indexOf(step)
      if (index < 0) return
      editor.focus()
      editor.setSelectionRange(index, index + step.length)
    })
  }

  function locateStepInRead(step: string): void {
    if (!hasPlanText || !planText.includes(step)) return
    setShowFullPlan(true)
    window.setTimeout(() => {
      type FindableWindow = Window & {
        find?: (
          text: string,
          caseSensitive?: boolean,
          backwards?: boolean,
          wrapAround?: boolean,
          wholeWord?: boolean,
          searchInFrames?: boolean,
          showDialog?: boolean,
        ) => boolean
      }
      const finder = (window as FindableWindow).find
      finder?.call(window, step, false, false, true, false, true, false)
    }, 0)
  }

  async function submitDecision(
    action: PlanDecisionAction,
    options?: { reason?: string; modified_plan?: string },
  ): Promise<void> {
    if (locked) return
    setError('')
    setPendingAction(action)
    const result = await onDecide(approval.id, action, options)
    if (!result.ok) {
      setError(result.error || '决定尚未提交，请稍后重试。')
      setPendingAction(null)
    }
  }

  function approve(): void {
    const trimmedReason = reason.trim()
    void submitDecision('approve', trimmedReason ? { reason: trimmedReason } : undefined)
  }

  function reject(): void {
    const trimmedReason = rejectReason.trim()
    void submitDecision('reject', trimmedReason ? { reason: trimmedReason } : undefined)
  }

  function modify(): void {
    if (!canSave) return
    const trimmedReason = reason.trim()
    void submitDecision('modify', {
      modified_plan: draft,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    })
  }

  const missingReason = !hasReviewContent
    ? '模型没有提交可审阅的计划正文或步骤，无法批准执行。'
    : isExpired
      ? '计划已过期，当前审批不再接受提交。'
      : error

  return (
    <section className="plan-approval" aria-labelledby={`plan-title-${approval.id}`}>
      <div className="plan-scope">
        <div className="plan-scope-head">
          <ShieldCheck className="size-4 text-link" aria-hidden />
          <span className="nd-eyebrow">本次授权范围</span>
        </div>
        <dl className="plan-scope-grid">
          <div className="plan-scope-item">
            <dt className="plan-scope-label">
              <Folder className="size-3.5" aria-hidden />
              源工作区
              <span className="plan-scope-tag">只读</span>
            </dt>
            <dd className="plan-scope-value" title={task.workspace_root}>{sourceName}</dd>
          </div>
          <div className="plan-scope-item">
            <dt className="plan-scope-label">
              <FileText className="size-3.5" aria-hidden />
              产物目录
              <span className="plan-scope-tag">可写</span>
            </dt>
            <dd className="plan-scope-value" title={task.staging_root}>{outputName}</dd>
          </div>
          <div className="plan-scope-item">
            <dt className="plan-scope-label">
              {task.data_policy === 'local_only'
                ? <HardDrive className="size-3.5" aria-hidden />
                : <ShieldCheck className="size-3.5" aria-hidden />}
              数据策略
            </dt>
            <dd className="plan-scope-value">
              {task.data_policy === 'local_only' ? '仅本地 · 0 云端请求' : '允许云端模型'}
            </dd>
          </div>
        </dl>
        <p className="plan-scope-note">
          批准后开放写工具并开始执行。源工作区文件修改和导出仍会单独请求审批。
        </p>
      </div>

      <div className={cn('plan-approval-grid', editing && 'is-editing')}>
        <article className="plan-review-paper">
          <div className="plan-paper-head">
            <div className="min-w-0">
              <p className="nd-eyebrow">{editing ? '待提交修订' : '执行计划'}</p>
              <h2 id={`plan-title-${approval.id}`} className="plan-paper-title">
                {editing ? '修订计划' : hasReviewContent ? '审阅执行计划' : '计划内容缺失'}
              </h2>
            </div>
            <span className="plan-paper-count">
              {steps.length > 0 ? `${steps.length} 步` : hasPlanText ? '模型原文' : '未提交'}
            </span>
          </div>

          {editing ? (
            <>
              <div className="plan-edit-toolbar" role="group" aria-label="修订视图">
                <button
                  type="button"
                  className={cn('plan-edit-mode', editView === 'edit' && 'is-active')}
                  aria-pressed={editView === 'edit'}
                  onClick={() => setEditView('edit')}
                >
                  <Pencil className="size-3.5" aria-hidden />
                  编辑原文
                </button>
                <button
                  type="button"
                  className={cn('plan-edit-mode', editView === 'diff' && 'is-active')}
                  aria-pressed={editView === 'diff'}
                  onClick={() => setEditView('diff')}
                >
                  <ListChecks className="size-3.5" aria-hidden />
                  改动对照
                  {(diff.added > 0 || diff.removed > 0) && (
                    <span>{diff.added + diff.removed}</span>
                  )}
                </button>
              </div>

              {editView === 'diff' ? (
                <PlanDiffView diff={diff} />
              ) : (
                <div className={cn('plan-revision-layout', steps.length > 0 && 'has-steps')}>
                  {steps.length > 0 && (
                    <nav className="plan-step-nav" aria-label="计划步骤定位">
                      <p className="plan-step-nav-title">步骤定位</p>
                      <ol>
                        {steps.map((step, index) => {
                          const found = draft.includes(step)
                          const label = plainPlanStepText(step)
                          return (
                            <li key={`${index}-${step}`}>
                              <button
                                type="button"
                                disabled={!found}
                                title={found ? '在编辑区选中这一步' : '当前原文中未找到对应文本'}
                                onClick={() => locateStepInEditor(step)}
                              >
                                <span className="nd-index">{String(index + 1).padStart(2, '0')}</span>
                                <span>{label}</span>
                              </button>
                            </li>
                          )
                        })}
                      </ol>
                    </nav>
                  )}
                  <div className="plan-editor-wrap">
                    <label htmlFor={editorId} className="plan-editor-label">计划原文</label>
                    <Textarea
                      ref={editorRef}
                      id={editorId}
                      className="plan-editor"
                      value={draft}
                      aria-invalid={overLimit || emptyDraft}
                      aria-describedby={counterId}
                      spellCheck={false}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') return
                        event.preventDefault()
                        requestLeaveEditing()
                      }}
                    />
                    <div id={counterId} className="plan-editor-foot">
                      <span className={overLimit ? 'is-over-limit' : undefined}>
                        {draft.length.toLocaleString('zh-CN')} / {MAX_MODIFIED_PLAN_CHARS.toLocaleString('zh-CN')} 字符
                      </span>
                      <span>
                        {!hasPlanText && steps.length > 0
                          ? '已将步骤列表转为可提交的完整计划文本'
                          : '保存时会原样提交这里的完整计划'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : steps.length > 0 ? (
            <>
              <ol className="plan-steps">
                {steps.map((step, index) => {
                  const canLocate = hasPlanText && planText.includes(step)
                  const label = plainPlanStepText(step)
                  return (
                    <li key={`${index}-${step}`} className="plan-step-row">
                      {canLocate ? (
                        <button
                          type="button"
                          className="plan-step is-button"
                          title="在完整计划中定位"
                          onClick={() => locateStepInRead(step)}
                        >
                          <span className="plan-step-index">{String(index + 1).padStart(2, '0')}</span>
                          <span className="plan-step-copy">{label}</span>
                          <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        </button>
                      ) : (
                        <div className="plan-step">
                          <span className="plan-step-index">{String(index + 1).padStart(2, '0')}</span>
                          <span className="plan-step-copy">{label}</span>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ol>
              {hasPlanText && (
                <div className="plan-full-plan">
                  <button
                    type="button"
                    className="plan-full-plan-toggle"
                    aria-expanded={showFullPlan}
                    onClick={() => setShowFullPlan((value) => !value)}
                  >
                    {showFullPlan ? '收起完整计划' : '查看完整计划'}
                    {showFullPlan
                      ? <ChevronUp className="size-3.5" aria-hidden />
                      : <ChevronDown className="size-3.5" aria-hidden />}
                  </button>
                  {showFullPlan && (
                    <div className="plan-markdown plan-full-plan-body">
                      <Markdown content={planText} />
                    </div>
                  )}
                </div>
              )}
            </>
          ) : hasPlanText ? (
            <div className="plan-markdown plan-primary-plan">
              <Markdown content={planText} />
            </div>
          ) : (
            <div className="plan-empty" role="status">
              <AlertTriangle className="size-4 text-status-warn" aria-hidden />
              <p>模型没有提交计划正文或可执行步骤。可以退回重新规划。</p>
            </div>
          )}
        </article>

        <aside className="plan-decision" aria-label="计划决定">
          <div className="plan-decision-head">
            <p className="nd-eyebrow">{editing ? '保存前确认' : '现在决定'}</p>
            {editing && (
              <span className="plan-change-count">
                {hasChanges ? `已改 ${diff.added + diff.removed} 行` : '尚未修改'}
              </span>
            )}
          </div>

          <div className={cn('plan-timer', `is-${tone}`)}>
            <div className="plan-timer-head">
              <span className="plan-timer-label">
                <Clock className="size-3.5" aria-hidden />
                {approval.expires_at ? '剩余时间' : '审批时限'}
              </span>
              <span className="plan-timer-value" aria-hidden>
                {remaining === null ? '等待批准' : formatRemainingDuration(remaining)}
              </span>
            </div>
            {approval.expires_at && (
              <div className="plan-timer-track" aria-hidden>
                <span style={{ transform: `scaleX(${fraction})` }} />
              </div>
            )}
          </div>
          <span className="sr-only" role="status" aria-live="polite">{timeAnnouncement}</span>

          <div className="plan-grant-note">
            <p>批准后开放写工具并开始执行。</p>
            <p>新文件进入产物目录，源文件修改与导出继续单独确认。</p>
          </div>

          {noteOpen && (
            <div className="plan-note-field">
              <label htmlFor={`plan-note-${approval.id}`}>给 Agent 的备注（可选）</label>
              <Textarea
                id={`plan-note-${approval.id}`}
                className="plan-note-input"
                value={reason}
                maxLength={MAX_PLAN_REASON_CHARS}
                rows={2}
                placeholder="例如补充验收要求或修改原因"
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
          )}

          {editing ? (
            <div className="plan-decision-actions">
              <Button className="w-full" disabled={!canSave} onClick={modify}>
                {pendingAction === 'modify'
                  ? <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  : <Check className="size-3.5" aria-hidden />}
                {actionLabel('modify', '保存修订并开始执行')}
              </Button>
              {confirmDiscard ? (
                <div className="plan-confirm-box" role="group" aria-label="确认放弃修订">
                  <p>放弃当前未保存的改动？</p>
                  <div className="plan-confirm-actions">
                    <Button size="sm" variant="destructive" onClick={finishEditing}>放弃修改</Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(false)}>继续修订</Button>
                  </div>
                </div>
              ) : (
                <Button className="w-full" variant="outline" disabled={locked} onClick={requestLeaveEditing}>
                  {hasChanges ? '放弃修改' : '退出修订'}
                </Button>
              )}
              <button
                type="button"
                className="plan-note-toggle"
                aria-expanded={noteOpen}
                onClick={() => setNoteOpen((value) => !value)}
              >
                <Pencil className="size-3.5" aria-hidden />
                {noteOpen ? '收起备注' : '添加修改说明'}
              </button>
            </div>
          ) : rejectOpen ? (
            <div className="plan-reject-box">
              <h3>退回重新规划</h3>
              <p>说明希望 Agent 怎样修改，任务会回到规划阶段。</p>
              <Textarea
                className="plan-reject-input"
                value={rejectReason}
                maxLength={MAX_PLAN_REASON_CHARS}
                rows={3}
                aria-label="退回重新规划的原因"
                placeholder="例如保留现有步骤，但改用可编辑的 Excel 输出"
                onChange={(event) => setRejectReason(event.target.value)}
              />
              <div className="plan-reject-actions">
                <Button size="sm" variant="destructive" disabled={locked} onClick={reject}>
                  {pendingAction === 'reject'
                    ? <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    : <RotateCcw className="size-3.5" aria-hidden />}
                  {actionLabel('reject', '确认退回')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={locked}
                  onClick={() => {
                    setRejectOpen(false)
                    setRejectReason('')
                  }}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : (
            <div className="plan-decision-actions">
              <Button className="w-full" disabled={!hasReviewContent || locked} onClick={approve}>
                {pendingAction === 'approve'
                  ? <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  : <Check className="size-3.5" aria-hidden />}
                {actionLabel('approve', '批准并开始执行')}
              </Button>
              <Button
                ref={adjustButtonRef}
                className="w-full"
                variant="outline"
                disabled={!hasReviewContent || locked}
                onClick={enterEditing}
              >
                <Pencil className="size-3.5" aria-hidden />
                调整计划
              </Button>
              <Button
                className="w-full"
                variant="destructive"
                disabled={locked}
                onClick={() => {
                  setRejectOpen(true)
                  setError('')
                }}
              >
                <RotateCcw className="size-3.5" aria-hidden />
                退回重新规划
              </Button>
              <button
                type="button"
                className="plan-note-toggle"
                aria-expanded={noteOpen}
                onClick={() => setNoteOpen((value) => !value)}
              >
                <Pencil className="size-3.5" aria-hidden />
                {noteOpen ? '收起备注' : '添加备注'}
              </button>
            </div>
          )}

          {overLimit && editing && (
            <p className="plan-decision-alert" role="alert">
              当前计划超出 {MAX_MODIFIED_PLAN_CHARS.toLocaleString('zh-CN')} 字符上限，请缩短后再保存。
            </p>
          )}
          {missingReason && (
            <p className={cn('plan-decision-alert', (isExpired || error) && 'is-error')} role="alert">
              {missingReason}
            </p>
          )}
        </aside>
      </div>
    </section>
  )
}
