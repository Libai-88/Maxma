import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  Check,
  HardDrive,
  History,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  approvalPayload,
  coworkStepLabel,
  isPlanApproval,
  pendingApprovals,
  useCoworkStore,
} from '@/stores/cowork'
import type {
  CoworkArtifact,
  CoworkEvent,
  CoworkFileBackup,
  CoworkModelRouteSummary,
  CoworkStep,
} from '@/types/cowork'
import {
  baseName,
  ConnectBadge,
  parseCoworkJson,
  StatusPill,
  StepIcon,
} from './taskUi'
import { CoworkArtifactStudio } from './CoworkArtifactStudio'
import { ArtifactsList, FileBackupsSection } from './TaskDetailArtifacts'
import { TaskPassportCard } from './TaskPassportCard'
import { ToolApprovalCard } from './ApprovalCards'
import { PlanApprovalWorkbench } from './PlanApprovalWorkbench'
import { PlanDecisionReceipt, type LocalPlanDecision } from './PlanDecisionReceipt'
import { plainPlanStepText, type PlanDecisionAction, type PlanDecisionResult } from './planApprovalModel'

function StepsTimeline({ steps }: { steps: CoworkStep[] }) {
  if (steps.length === 0) {
    return <p className="px-4 py-6 text-sm text-muted-foreground">Agent 还没有提交步骤。</p>
  }
  return (
    <ol>
      {steps.map((step, index) => {
        const detail = parseCoworkJson(step.detail_json)
        const detailText = typeof detail.detail === 'string' ? detail.detail : ''
        return (
          <li key={step.id} className="flex gap-3 border-b border-[var(--nd-rule)] py-3 last:border-b-0">
            <div className="flex w-5 flex-col items-center pt-0.5">
              <StepIcon status={step.status} />
              {index < steps.length - 1 && <span className="mt-1 h-full w-px flex-1 bg-[var(--nd-rule)]" aria-hidden />}
            </div>
            <div className="min-w-0 flex-1 pb-0.5">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="nd-index">{String(step.seq).padStart(2, '0')}</span>
                <span className={cn(
                  'text-ui',
                  step.status === 'completed' ? 'text-muted-foreground line-through decoration-[var(--nd-rule-strong)]' : 'text-foreground',
                )}>
                  {plainPlanStepText(step.label)}
                </span>
                <span className="font-mono text-micro text-muted-foreground">{coworkStepLabel(step.status)}</span>
              </div>
              {detailText && <p className="mt-1 whitespace-pre-wrap text-caption leading-relaxed text-muted-foreground">{detailText}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function parseRouteEvent(events: CoworkEvent[]): Record<string, unknown> | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.type !== 'cowork.model.routed') continue
    return event.payload ?? parseCoworkJson(event.payload_json)
  }
  return null
}

function routeBadgeText(payload: Record<string, unknown>): string {
  const location = payload.location === 'local' ? '本机' : '云端'
  const provider = String(payload.provider_label ?? payload.provider_id ?? '模型')
  const model = String(payload.model ?? '')
  const cost = payload.cost && typeof payload.cost === 'object'
    ? (payload.cost as Record<string, unknown>).estimated_usd
    : null
  const costText = location === '本机'
    ? '无 API 费用'
    : typeof cost === 'number'
      ? `约 $${cost.toFixed(4)}`
      : '价格未知'
  return `${provider} · ${model} · ${location} · ${costText}`
}

function describeEvent(event: CoworkEvent): string {
  const payload = event.payload ?? parseCoworkJson(event.payload_json)
  switch (event.type) {
    case 'cowork.task.created': return '任务已创建'
    case 'cowork.task.inputs.updated': return '任务输入已更新'
    case 'cowork.schedule.created': return '定时任务已创建'
    case 'cowork.schedule.triggered': return '定时任务已触发'
    case 'cowork.schedule.skipped': return `定时任务已跳过：${payload.reason ?? ''}`.trim()
    case 'cowork.schedule.failed': return `定时任务失败：${payload.error ?? ''}`.trim()
    case 'cowork.run.started': return `开始第 ${payload.attempt ?? '?'} 次运行`
    case 'cowork.plan.requested': return '已请求计划，等待模型提交'
    case 'cowork.plan.proposed': return '计划已提交，等待批准'
    case 'cowork.plan.approved': return '计划已批准'
    case 'cowork.plan.rejected': return '计划被拒绝'
    case 'cowork.plan.completed': return '计划阶段完成'
    case 'cowork.approval.requested': return `请求${payload.kind === 'plan' ? '计划' : '操作'}审批`
    case 'cowork.approval.resolved': return `审批已处理：${payload.status ?? ''}`
    case 'cowork.steps.updated': return `步骤更新${payload.count ? `（${payload.count} 项）` : ''}`
    case 'cowork.tool.started': return `调用工具 ${payload.tool_name ?? ''}`.trim()
    case 'cowork.tool.completed': return `工具完成 ${payload.tool_name ?? ''}`.trim()
    case 'cowork.tool.failed': return `工具失败 ${payload.tool_name ?? ''}`.trim()
    case 'cowork.tool.decided': return `工具审批：${payload.decision ?? payload.status ?? ''}`
    case 'cowork.artifact.created': return `生成产物 ${payload.path ? baseName(String(payload.path)) : ''}`.trim()
    case 'cowork.artifact.exported': return `产物已导出 ${payload.path ? baseName(String(payload.path)) : ''}`.trim()
    case 'cowork.artifact.deleted': return `产物已移入回收站 ${payload.path ? baseName(String(payload.path)) : ''}`.trim()
    case 'cowork.file.restored': return '文件已从备份恢复'
    case 'cowork.model.routed': return `模型路由：${payload.provider_label ?? payload.provider_id ?? ''} · ${payload.model ?? ''}`.trim()
    case 'cowork.approval.batch': return '低风险只读操作已批量批准'
    case 'cowork.answer': return 'Agent 回复已记录'
    case 'cowork.run.paused': return '任务已暂停'
    case 'cowork.run.resumed': return '任务已恢复'
    case 'cowork.run.interrupted': return '应用重启，任务已转为暂停'
    case 'cowork.run.completed': return '运行完成，等待验收'
    case 'cowork.run.failed': return `运行失败：${payload.error ?? ''}`.trim()
    case 'cowork.run.cancelled': return '任务已取消'
    case 'cowork.task.completed': return '任务已验收完成'
    case 'cowork.agent.error': return `Agent 错误：${payload.message ?? ''}`.trim()
    default: return event.type
  }
}

function EventLog({ events }: { events: CoworkEvent[] }) {
  if (events.length === 0) return <p className="px-4 py-5 text-sm text-muted-foreground">还没有运行事件。</p>
  const last = events.slice(-20)
  return (
    <ul>
      {last.map((event) => (
        <li key={event.id} className="flex items-start gap-2.5 border-b border-[var(--nd-rule)] py-2.5 last:border-b-0">
          <History className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-meta leading-relaxed text-foreground">{describeEvent(event)}</p>
            <p className="mt-0.5 font-mono text-micro text-muted-foreground">
              #{event.id} <span aria-hidden>·</span> {new Date(event.created_at).toLocaleTimeString('zh-CN')}
            </p>
          </div>
        </li>
      ))}
    </ul>
  )
}

function DetailActions({ onAccept, onPackage, hasArtifacts, handoffRecovery, quiet = false }: {
  onAccept: () => void
  onPackage: () => void
  hasArtifacts: boolean
  handoffRecovery: boolean
  quiet?: boolean
}) {
  const task = useCoworkStore((state) => state.detail?.task ?? null)
  const action = useCoworkStore((state) => state.action)
  const runTask = useCoworkStore((state) => state.runTask)
  const pauseTask = useCoworkStore((state) => state.pauseTask)
  const resumeTask = useCoworkStore((state) => state.resumeTask)
  const cancelTask = useCoworkStore((state) => state.cancelTask)
  const [confirming, setConfirming] = useState<'run' | 'resume' | null>(null)
  const [route, setRoute] = useState<CoworkModelRouteSummary | null>(null)
  const [routeError, setRouteError] = useState('')
  if (!task) return null
  const busy = Boolean(action)
  const canStart = ['draft', 'failed', 'cancelled'].includes(task.status)
  const canPause = ['planning', 'awaiting_plan', 'running', 'awaiting_approval'].includes(task.status)
  const canResume = task.status === 'paused'
  const canCancel = !['completed', 'cancelled'].includes(task.status)
  const canAccept = task.status === 'review'
  const needsCloudConfirm = task.data_policy !== 'local_only'
  const taskId = task.id
  const objectiveChars = task.objective.length

  async function begin(kind: 'run' | 'resume'): Promise<void> {
    setRouteError('')
    if (!needsCloudConfirm || handoffRecovery) {
      if (kind === 'run') await runTask()
      else await resumeTask()
      return
    }
    try {
      const result = await api.previewCoworkModelRoute({
        task_id: taskId,
        prompt_chars: Math.max(200, objectiveChars),
      })
      setRoute(result.route)
      setConfirming(kind)
    } catch (err) {
      setRouteError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {canStart && (
          <Button size="sm" disabled={busy} onClick={() => void begin('run')}>
            {action === 'run' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
            {task.status === 'draft' ? '继续生成计划' : '开始执行'}
          </Button>
        )}
        {canResume && (
          <Button size="sm" disabled={busy} onClick={() => void begin('resume')}>
            {action === 'resume' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RotateCcw className="size-3.5" aria-hidden />}
            恢复
          </Button>
        )}
        {canPause && (
          <Button size="sm" variant={quiet ? 'ghost' : 'outline'} disabled={busy} onClick={() => void pauseTask()}>
            {action === 'pause' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
            暂停
          </Button>
        )}
        {canAccept && (
          <Button size="sm" disabled={busy} onClick={onAccept}>
            {action === 'accept' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Check className="size-3.5" aria-hidden />}
            验收完成
          </Button>
        )}
        {hasArtifacts && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onPackage} title="包含产物、来源清单与 README 的 ZIP">
            <Archive className="size-3.5" aria-hidden />
            交付包
          </Button>
        )}
        {canCancel && (
          <Button
            size="sm"
            variant={quiet ? 'ghost' : 'destructive'}
            className={quiet ? 'text-destructive' : undefined}
            disabled={busy}
            onClick={() => void cancelTask()}
          >
            {action === 'cancel' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Square className="size-3.5" aria-hidden />}
            取消
          </Button>
        )}
      </div>
      {routeError && <p className="mt-2 text-caption text-destructive">模型预检失败：{routeError}</p>}
      <Dialog open={Boolean(confirming)} onOpenChange={(open) => { if (!open) setConfirming(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>发送前确认</DialogTitle>
            <DialogDescription>
              {task.data_policy === 'cloud'
                ? '这个任务允许云端模型。确认后才会开始运行，可能把任务资料发送给云端渠道。'
                : '确认后开始运行。'}
            </DialogDescription>
          </DialogHeader>
          <div className="border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] py-3 text-ui">
            <p className="font-medium text-foreground">{route ? routeBadgeText({
              location: route.location,
              provider_label: route.provider_label,
              model: route.model,
              cost: { estimated_usd: route.cost.estimated_usd },
            }) : '正在检查模型路由…'}</p>
            {route && <p className="mt-1 text-caption leading-relaxed text-muted-foreground">{route.reason}。{route.cost.note}</p>}
            {route?.fallback && <p className="mt-1 text-caption text-muted-foreground">已回退：{route.fallback.from_model} → {route.model}</p>}
          </div>
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>取消</Button>
            <Button
              disabled={busy}
              onClick={() => {
                const kind = confirming
                setConfirming(null)
                if (kind === 'run') void runTask()
                if (kind === 'resume') void resumeTask()
              }}
            >
              <Play className="size-4" aria-hidden />
              确认并开始
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function TaskDetail({
  onDownload,
  onOpenApprovals,
  recoveryNotice = '',
  autoFocusTitle = false,
  onTitleFocused,
}: {
  onDownload: (artifact: CoworkArtifact) => void
  onOpenApprovals: () => void
  recoveryNotice?: string
  autoFocusTitle?: boolean
  onTitleFocused?: () => void
}) {
  const detail = useCoworkStore((state) => state.detail)
  const detailLoading = useCoworkStore((state) => state.detailLoading)
  const action = useCoworkStore((state) => state.action)
  const connection = useCoworkStore((state) => state.connection)
  const fileBackups = useCoworkStore((state) => state.fileBackups)
  const decideApproval = useCoworkStore((state) => state.decideApproval)
  const refreshDetail = useCoworkStore((state) => state.refreshDetail)
  const acceptTask = useCoworkStore((state) => state.acceptTask)
  const restoreFileBackup = useCoworkStore((state) => state.restoreFileBackup)
  const requestArtifactExport = useCoworkStore((state) => state.requestArtifactExport)
  const requestArtifactDelete = useCoworkStore((state) => state.requestArtifactDelete)
  const [studio, setStudio] = useState<CoworkArtifact | null>(null)
  const [selectedTab, setDetailTab] = useState<'steps' | 'artifacts' | 'backups' | 'logs'>()
  const [acceptOpen, setAcceptOpen] = useState(false)
  const [memoryDraft, setMemoryDraft] = useState('')
  const [writeMemory, setWriteMemory] = useState(true)
  const [acceptBusy, setAcceptBusy] = useState(false)
  const [acceptError, setAcceptError] = useState('')
  const [acceptNote, setAcceptNote] = useState('')
  const [actionNote, setActionNote] = useState('')
  const [packageBusy, setPackageBusy] = useState(false)
  const [objectiveExpanded, setObjectiveExpanded] = useState(false)
  const [planDecision, setPlanDecision] = useState<LocalPlanDecision | null>(null)
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  const detailArtifacts = detail?.artifacts

  useEffect(() => {
    if (!autoFocusTitle || !detail?.task.id) return
    titleRef.current?.focus()
    onTitleFocused?.()
  }, [autoFocusTitle, detail?.task.id, onTitleFocused])

  // 产物 SSE 只刷新 detail；打开中的弹层要跟随同一路径的最新版本，
  // 否则 Agent 写入新版本后，用户仍盯着旧字节。
  useEffect(() => {
    setStudio((current) => {
      if (!current) return current
      const latest = (detailArtifacts ?? [])
        .filter((artifact) => artifact.path === current.path)
        .sort((a, b) => b.version - a.version)[0]
      return latest && latest.id !== current.id ? latest : current
    })
  }, [detailArtifacts])

  // 产物弹层打开期间补一个低频对账：SSE 断线/重启后可能没有新事件可推；连接正常（open）
  // 时事件会到，不必每 2 秒问一次——轮询只在没连上时兜底。
  useEffect(() => {
    if (!studio || connection === 'open') return
    const timer = setInterval(() => { void refreshDetail() }, 2000)
    return () => clearInterval(timer)
  }, [studio, refreshDetail, connection])

  function openAccept(): void {
    if (!detail) return
    const { task } = detail
    setMemoryDraft(`${task.title}：${task.objective}`.slice(0, 2000))
    setWriteMemory(Boolean(task.project_id))
    setAcceptError('')
    setAcceptNote('')
    setAcceptOpen(true)
  }

  async function confirmAccept(): Promise<void> {
    if (!detail || acceptBusy) return
    setAcceptBusy(true)
    setAcceptError('')
    try {
      await acceptTask()
      let note = '任务已验收完成。'
      if (writeMemory && detail.task.project_id && memoryDraft.trim()) {
        try {
          await api.addCoworkProjectMemory(detail.task.project_id, memoryDraft.trim(), '验收摘要')
          note = '任务已验收，摘要已写入项目记忆。'
        } catch (err) {
          note = `任务已验收，但项目记忆写入失败：${err instanceof Error ? err.message : String(err)}`
        }
      }
      setAcceptOpen(false)
      setAcceptNote(note)
    } catch (err) {
      setAcceptError(err instanceof Error ? err.message : String(err))
    } finally {
      setAcceptBusy(false)
    }
  }

  async function exportArtifact(artifact: CoworkArtifact): Promise<void> {
    setActionNote('')
    const approval = await requestArtifactExport(artifact.id)
    if (!approval) return
    setActionNote(`已创建导出审批：${baseName(artifact.path)}。在审批中心确认后才会写入工作区。`)
    onOpenApprovals()
  }

  async function deleteArtifact(artifact: CoworkArtifact): Promise<void> {
    setActionNote('')
    const approval = await requestArtifactDelete(artifact.id)
    if (!approval) return
    setActionNote(`已创建删除审批：${baseName(artifact.path)}。确认后产物移入任务回收站，可恢复。`)
    onOpenApprovals()
  }

  async function downloadPackage(): Promise<void> {
    if (!detail || packageBusy) return
    setPackageBusy(true)
    setActionNote('')
    try {
      const url = await api.prepareCoworkPackage(detail.task.id)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.rel = 'noopener'
      anchor.download = `${detail.task.title}-交付包.zip`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    } catch (err) {
      setActionNote(err instanceof Error ? err.message : String(err))
    } finally {
      setPackageBusy(false)
    }
  }

  async function restore(backup: CoworkFileBackup): Promise<void> {
    setActionNote('')
    const ok = await restoreFileBackup(backup.id)
    setActionNote(ok
      ? `已恢复 ${baseName(backup.original_path)}；恢复前版本也已自动备份。`
      : (useCoworkStore.getState().error || '恢复失败'))
  }

  async function handlePlanDecide(
    approvalId: string,
    action: PlanDecisionAction,
    options?: { reason?: string; modified_plan?: string },
  ): Promise<PlanDecisionResult> {
    const current = useCoworkStore.getState()
    const approval = current.detail?.approvals.find((item) => item.id === approvalId)
    const task = current.detail?.task
    const payload = approval ? approvalPayload(approval) : {}
    const originalPlan = typeof payload.plan_text === 'string' ? payload.plan_text : ''
    const reason = options?.reason?.trim() ?? ''
    await decideApproval(approvalId, action, options)
    const after = useCoworkStore.getState()
    if (after.error) return { ok: false, error: after.error }
    if (!task || after.detail?.task.id !== task.id) return { ok: false, error: '任务已切换，请回到原任务完成审批。' }
    if (after.detail.approvals.some((item) => item.id === approvalId && item.status === 'pending')) {
      return { ok: false, error: '审批尚未完成，请稍后重试。' }
    }
    setPlanDecision({
      taskId: task.id,
      approvalId,
      runId: approval?.run_id ?? current.detail?.latest_run?.id ?? null,
      action,
      reason,
      submittedPlan: action === 'modify' && options?.modified_plan ? options.modified_plan : originalPlan || null,
      decidedAt: new Date().toISOString(),
    })
    if (action !== 'reject') setDetailTab('steps')
    return { ok: true }
  }

  useEffect(() => {
    if (!planDecision || planDecision.action === 'reject') return
    const frame = window.requestAnimationFrame(() => document.getElementById('detail-tab-steps')?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [planDecision])

  if (detailLoading && !detail) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        正在读取任务
      </div>
    )
  }
  if (!detail) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-sm text-muted-foreground">
        选择左侧任务查看计划、步骤与产物。
      </div>
    )
  }

  const { task, steps, artifacts, events, latest_run: latestRun } = detail
  const detailTab = selectedTab ?? (artifacts.length ? 'artifacts' : 'steps')
  const pending = pendingApprovals(detail)
  const routeEvent = parseRouteEvent(events)
  // 审批卡只在对应状态显示；旧轮/已恢复任务可能残留 pending 记录，不能当作可操作。
  const planApproval = task.status === 'awaiting_plan' ? pending.find(isPlanApproval) ?? null : null
  const toolApprovals = task.status === 'awaiting_approval' || (task.status === 'running' && pending.some((approval) => !isPlanApproval(approval)))
    ? pending.filter((approval) => !isPlanApproval(approval))
    : []
  const artifactApprovals = pending.filter((approval) => approval.kind === 'export' || approval.kind === 'delete')
  const busy = Boolean(action)
  const isPlanReview = Boolean(planApproval)

  return (
    <div className="flex min-h-full flex-col gap-5 bg-[var(--nd-paper)] p-5">
      <header className={cn('nd-case', isPlanReview && 'plan-review-case')}>
        <div className="nd-case-head">
          <div className="nd-case-kicker">
            <StatusPill status={task.status} />
            <ConnectBadge connection={connection} />
            {!isPlanReview && (
              <span className="inline-flex items-center gap-1.5">
                {task.data_policy === 'local_only' ? <HardDrive className="size-3" aria-hidden /> : <ShieldCheck className="size-3" aria-hidden />}
                {task.data_policy === 'local_only' ? '仅本地 · 0 云端请求' : '允许云端'}
              </span>
            )}
            {latestRun && <span>第 {latestRun.attempt} 次运行</span>}
          </div>
          <div className="mt-4 flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
            <div className="min-w-0 flex-1">
              <h1 ref={titleRef} tabIndex={-1} className="nd-title outline-none">{task.title}</h1>
              <p className={cn(
                'nd-prose mt-3 whitespace-pre-wrap text-muted-foreground',
                isPlanReview && !objectiveExpanded && 'line-clamp-2',
              )}>
                {task.objective}
              </p>
              {isPlanReview && task.objective.length > 100 && (
                <button
                  type="button"
                  className="plan-objective-toggle"
                  aria-expanded={objectiveExpanded}
                  onClick={() => setObjectiveExpanded((value) => !value)}
                >
                  {objectiveExpanded ? '收起目标原文' : '展开目标原文'}
                </button>
              )}
            </div>
            <DetailActions
              onAccept={openAccept}
              onPackage={() => void downloadPackage()}
              hasArtifacts={artifacts.length > 0 && !packageBusy}
              handoffRecovery={Boolean(recoveryNotice && task.status === 'draft')}
              quiet={isPlanReview}
            />
          </div>
        </div>

        {latestRun?.error && (
          <p className="mt-3 border-l-2 border-destructive pl-3 font-mono text-micro leading-relaxed text-foreground">
            {latestRun.error}
          </p>
        )}
      </header>

      {recoveryNotice && task.status === 'draft' && (
        <p role="status" className="handoff-recovery-note">
          {recoveryNotice}
        </p>
      )}
      {acceptNote && (
        <p className="border-l-2 border-success pl-3 font-mono text-micro text-foreground">{acceptNote}</p>
      )}
      {actionNote && (
        <p className="border-l-2 border-[var(--nd-rule-strong)] pl-3 font-mono text-micro text-foreground">{actionNote}</p>
      )}
      {artifactApprovals.length > 0 && (
        <button
          type="button"
          onClick={onOpenApprovals}
          className="flex items-center justify-between gap-3 border-y border-[var(--nd-rule-strong)] px-0 py-2.5 text-left text-ui text-foreground transition-colors duration-fast ease-standard hover:bg-foreground/[0.04]"
        >
          <span>{artifactApprovals.length} 个导出/删除审批等待确认；确认后才会改动工作区文件。</span>
          <span className="shrink-0 font-mono text-micro nd-link">打开审批中心 →</span>
        </button>
      )}

      <PlanDecisionReceipt detail={detail} local={planDecision} />
      {planApproval && (
        <PlanApprovalWorkbench
          key={planApproval.id}
          task={task}
          approval={planApproval}
          busy={busy}
          onDecide={handlePlanDecide}
        />
      )}
      {toolApprovals.map((approval) => (
        <ToolApprovalCard
          key={approval.id}
          approval={approval}
          busy={busy}
          onDecide={(id, act, options) => void decideApproval(id, act, options)}
        />
      ))}

      <div
        className="detail-tabs"
        role="tablist"
        aria-label="任务详情分区"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
          const index = tabs.indexOf(document.activeElement as HTMLButtonElement)
          if (index < 0) return
          event.preventDefault()
          const next = event.key === 'Home' ? 0
            : event.key === 'End' ? tabs.length - 1
              : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
          const target = tabs[next]
          target?.focus()
          if (target?.dataset.tab) setDetailTab(target.dataset.tab as 'steps' | 'artifacts' | 'backups' | 'logs')
        }}
      >
        <button
          type="button"
          role="tab"
          id="detail-tab-artifacts"
          data-tab="artifacts"
          aria-selected={detailTab === 'artifacts'}
          aria-controls="detail-panel"
          tabIndex={detailTab === 'artifacts' ? 0 : -1}
          className={detailTab === 'artifacts' ? 'detail-tab is-active' : 'detail-tab'}
          onClick={() => setDetailTab('artifacts')}
        >
          交付物 <span className="detail-tab-count">{artifacts.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="detail-tab-steps"
          data-tab="steps"
          aria-selected={detailTab === 'steps'}
          aria-controls="detail-panel"
          tabIndex={detailTab === 'steps' ? 0 : -1}
          className={detailTab === 'steps' ? 'detail-tab is-active' : 'detail-tab'}
          onClick={() => setDetailTab('steps')}
        >
          执行步骤 <span className="detail-tab-count">{steps.filter((step) => step.status === 'completed').length}/{steps.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="detail-tab-backups"
          data-tab="backups"
          aria-selected={detailTab === 'backups'}
          aria-controls="detail-panel"
          tabIndex={detailTab === 'backups' ? 0 : -1}
          className={detailTab === 'backups' ? 'detail-tab is-active' : 'detail-tab'}
          onClick={() => setDetailTab('backups')}
        >
          文件备份 <span className="detail-tab-count">{fileBackups.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="detail-tab-logs"
          data-tab="logs"
          aria-selected={detailTab === 'logs'}
          aria-controls="detail-panel"
          tabIndex={detailTab === 'logs' ? 0 : -1}
          className={detailTab === 'logs' ? 'detail-tab is-active' : 'detail-tab'}
          onClick={() => setDetailTab('logs')}
        >
          运行日志 <span className="detail-tab-count">{events.length}</span>
        </button>
      </div>

      <div id="detail-panel" className="detail-tab-panel" role="tabpanel" aria-labelledby={`detail-tab-${detailTab}`}>
        {detailTab === 'steps' && (
          steps.length > 0
            ? <StepsTimeline steps={steps} />
            : <p className="py-8 text-body text-muted-foreground">还没有执行步骤。开始执行后，计划与每一步的状态会出现在这里。</p>
        )}
        {detailTab === 'artifacts' && (
          <ArtifactsList
            artifacts={artifacts}
            onDownload={onDownload}
            onPreview={setStudio}
            onExport={(artifact) => void exportArtifact(artifact)}
            onDelete={(artifact) => void deleteArtifact(artifact)}
          />
        )}
        {detailTab === 'backups' && (
          fileBackups.length > 0
            ? <FileBackupsSection backups={fileBackups} busy={busy} onRestore={(backup) => void restore(backup)} hideTitle />
            : <p className="py-8 text-body text-muted-foreground">还没有写入备份。Agent 修改或删除工作区文件前，会在这里留一份可恢复的副本。</p>
        )}
        {detailTab === 'logs' && (
          <div className="detail-log">
            <EventLog events={events} />
          </div>
        )}
      </div>
      <details>
        <summary className="cursor-pointer text-meta text-muted-foreground">工作区、权限与模型路由</summary>
        <dl className="mt-4 grid gap-x-8 gap-y-2.5 font-mono text-micro xl:grid-cols-2">
          <div className="flex min-w-0 gap-3 border-b border-[var(--nd-rule)] pb-2">
            <dt className="w-16 shrink-0 text-muted-foreground">源工作区</dt>
            <dd className="truncate text-foreground" title={task.workspace_root}>{task.workspace_root}</dd>
          </div>
          <div className="flex min-w-0 gap-3 border-b border-[var(--nd-rule)] pb-2">
            <dt className="w-16 shrink-0 text-muted-foreground">产物目录</dt>
            <dd className="truncate text-foreground" title={task.staging_root}>{task.staging_root}</dd>
          </div>
          <div className="flex gap-3 border-b border-[var(--nd-rule)] pb-2">
            <dt className="w-16 shrink-0 text-muted-foreground">权限</dt>
            <dd className="text-foreground">{task.permission_mode}</dd>
          </div>
          <div className="flex gap-3 border-b border-[var(--nd-rule)] pb-2">
            <dt className="w-16 shrink-0 text-muted-foreground">更新时间</dt>
            <dd className="text-foreground">{new Date(task.updated_at).toLocaleString('zh-CN')}</dd>
          </div>
        </dl>

        {routeEvent && (
          <p className="mt-3 border-l-2 border-[var(--brand)] pl-3 font-mono text-micro leading-relaxed text-muted-foreground">
            <span className="text-foreground">本次模型路由</span>
            <span className="mx-1.5" aria-hidden>·</span>
            {routeBadgeText(routeEvent)}
            {typeof routeEvent.reason === 'string' && <><br />{routeEvent.reason}</>}
          </p>
        )}
      </details>

      {artifacts.length > 0 && (
        <TaskPassportCard taskId={task.id} status={task.status} artifactCount={artifacts.length} updatedAt={task.updated_at} />
      )}

      <Dialog open={acceptOpen} onOpenChange={setAcceptOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>验收并写入项目记忆</DialogTitle>
            <DialogDescription>
              {task.project_id
                ? '验收会把任务标记为完成；只有你勾选并确认，摘要才会写入项目记忆。'
                : '这个任务不属于项目，验收后不会写入项目记忆。'}
            </DialogDescription>
          </DialogHeader>
          {task.project_id ? (
            <div className="space-y-3">
              <label className="flex items-start gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 rounded-sm border-border"
                  checked={writeMemory}
                  onChange={(event) => setWriteMemory(event.target.checked)}
                />
                把验收摘要写进项目记忆
              </label>
              {writeMemory && (
                <Textarea
                  className="min-h-32 text-sm"
                  value={memoryDraft}
                  onChange={(event) => setMemoryDraft(event.target.value)}
                  maxLength={2000}
                  aria-label="项目记忆摘要"
                />
              )}
              {writeMemory && (
                <p className="text-caption text-muted-foreground">在项目设置的「项目记忆」里可以搜到这条摘要。</p>
              )}
            </div>
          ) : null}
          {acceptError && <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{acceptError}</p>}
          <DialogFooter>
            <Button variant="ghost" disabled={acceptBusy} onClick={() => setAcceptOpen(false)}>取消</Button>
            <Button disabled={acceptBusy} onClick={() => void confirmAccept()}>
              {acceptBusy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Check className="size-4" aria-hidden />}
              验收完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {studio && (
        <CoworkArtifactStudio
          taskId={task.id}
          artifact={studio}
          onClose={() => setStudio(null)}
        />
      )}
    </div>
  )
}
