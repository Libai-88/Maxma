import { Check, ChevronDown, Pencil, RotateCcw } from 'lucide-react'

import { Markdown } from '@/components/common/Markdown'
import { approvalPayload } from '@/stores/cowork'
import type { CoworkApprovalStatus, CoworkTaskDetail } from '@/types/cowork'
import type { PlanDecisionAction } from './planApprovalModel'

export interface LocalPlanDecision {
  taskId: string
  approvalId: string
  runId: string | null
  action: PlanDecisionAction
  reason: string
  submittedPlan: string | null
  decidedAt: string
}

interface PlanReceiptView {
  approvalId: string
  action: PlanDecisionAction
  reason: string
  decidedAt: string
  planText: string
  planLabel: string
}

function actionFromStatus(status: CoworkApprovalStatus): PlanDecisionAction | null {
  if (status === 'approved') return 'approve'
  if (status === 'modified') return 'modify'
  if (status === 'rejected') return 'reject'
  return null
}

function receiptFromLocal(detail: CoworkTaskDetail, local: LocalPlanDecision): PlanReceiptView {
  const approval = detail.approvals.find((item) => item.id === local.approvalId)
  const originalPlan = approval
    ? String(approvalPayload(approval).plan_text ?? '')
    : ''
  return {
    approvalId: local.approvalId,
    action: local.action,
    reason: local.reason,
    decidedAt: local.decidedAt,
    planText: local.submittedPlan ?? originalPlan,
    planLabel: local.action === 'modify'
      ? '修订后的计划'
      : local.action === 'reject'
        ? '被退回的计划'
        : '已批准的计划',
  }
}

export function resolvePlanReceipt(
  detail: CoworkTaskDetail | null,
  local: LocalPlanDecision | null,
): PlanReceiptView | null {
  if (!detail || detail.task.status === 'awaiting_plan') return null
  const runId = detail.latest_run?.id ?? null

  if (
    local
    && local.taskId === detail.task.id
    && (runId === null || local.runId === null || local.runId === runId)
  ) {
    return receiptFromLocal(detail, local)
  }

  const latest = detail.approvals
    .filter((approval) => {
      if (approval.kind !== 'plan') return false
      if (!actionFromStatus(approval.status)) return false
      if (runId && approval.run_id && approval.run_id !== runId) return false
      return true
    })
    .sort((left, right) => {
      const leftTime = Date.parse(left.resolved_at ?? left.created_at)
      const rightTime = Date.parse(right.resolved_at ?? right.created_at)
      return rightTime - leftTime
    })[0]
  if (!latest) return null

  const action = actionFromStatus(latest.status)
  if (!action) return null
  const payload = approvalPayload(latest)
  return {
    approvalId: latest.id,
    action,
    reason: latest.decision_reason ?? '',
    decidedAt: latest.resolved_at ?? latest.created_at,
    planText: typeof payload.plan_text === 'string' ? payload.plan_text : '',
    planLabel: action === 'reject' ? '被退回的计划' : '提交时的计划原文',
  }
}

export function PlanDecisionReceipt({
  detail,
  local,
}: {
  detail: CoworkTaskDetail
  local: LocalPlanDecision | null
}) {
  const receipt = resolvePlanReceipt(detail, local)
  if (!receipt) return null

  const Icon = receipt.action === 'approve' ? Check : receipt.action === 'modify' ? Pencil : RotateCcw
  const title = receipt.action === 'approve'
    ? '计划已批准并进入执行'
    : receipt.action === 'modify'
      ? '已按修订后的计划进入执行'
      : '计划已退回重新规划'
  const hasDetails = Boolean(receipt.reason.trim() || receipt.planText.trim())
  const heading = (
    <>
      <span className="plan-receipt-icon" aria-hidden>
        <Icon className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <strong className="block text-ui font-medium text-foreground">{title}</strong>
        <span className="mt-0.5 block font-mono text-micro text-muted-foreground">
          {new Date(receipt.decidedAt).toLocaleString('zh-CN')}
        </span>
      </span>
    </>
  )

  if (!hasDetails) {
    return (
      <section className="plan-receipt" aria-label="计划决定回执">
        <div className="plan-receipt-summary is-static">{heading}</div>
      </section>
    )
  }

  return (
    <details className="plan-receipt">
      <summary className="plan-receipt-summary">
        {heading}
        <ChevronDown className="plan-receipt-chevron size-4 shrink-0 text-muted-foreground" aria-hidden />
      </summary>
      <div className="plan-receipt-body">
        {receipt.reason.trim() && (
          <p className="plan-receipt-reason">
            <span className="font-mono text-micro text-muted-foreground">备注</span>
            <span className="mt-1 block whitespace-pre-wrap text-caption leading-relaxed text-foreground">
              {receipt.reason}
            </span>
          </p>
        )}
        {receipt.planText.trim() && (
          <details className="plan-receipt-plan">
            <summary>查看{receipt.planLabel}</summary>
            <div className="plan-markdown plan-receipt-markdown">
              <Markdown content={receipt.planText} />
            </div>
          </details>
        )}
      </div>
    </details>
  )
}
