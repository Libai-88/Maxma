/**
 * TasksPane — 会话级任务与决策中心。
 *
 * 待处理提问/审批/计划来自对话轮次，创作阶段来自演示/画布注册的 runbook 快照；
 * 目标与任务沿用现有投影。这里不新增第二套状态机：所有决策动作回到对话页的
 * 同一套处理函数，输入框上方的快捷停靠只是同一份数据的另一种呈现。
 */
import { useEffect, useState } from 'react'
import { ListTodo, MessageSquarePlus, RefreshCw } from 'lucide-react'

import { TraceLine, type TraceStatus } from '@/components/ui/trace'
import { Presence, useRetainedItems } from '@/components/ui/presence'
import { cn } from '@/lib/utils'
import { pendingInteractionsFromTurns, pendingPlanFromTurns } from '@/lib/pendingInteractions'
import { normalizeDecisionSession } from '@/lib/taskCenter'
import { taskRunReceiptSummary, taskRunReceiptsFromTurns } from '@/lib/taskRunReceipts'
import type { WorkbenchPaneProps } from './paneProps'
import { normalizeTasks, recentPlans } from './tasksModel'
import { PendingInteractionCard, PendingPlanCard } from './TaskDecisionCards'
import { TaskRunbookCard } from './TaskRunbookCard'
import { annotationToContextItem, type AnnotationTarget } from '@/context/annotations'
import { emitContextItem } from '@/context/contextBus'
import { useAnnotationStore } from '@/stores/annotations'
import { useTaskRunbooksStore } from '@/stores/taskRunbooks'
import { useWorkbenchStore } from '@/stores/workbench'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import type { AgentRun } from '@/types/runtime'
import { Button } from '@/components/ui/button'
import { AnnotationComposer } from './AnnotationComposer'
import { AnnotationTray } from './AnnotationTray'

const PLAN_ANNOTATION_FILTER = { surface: 'plan' as const }
const EMPTY_RUNS: AgentRun[] = []

const RUN_STATE_TEXT: Record<string, string> = {
  queued: '排队',
  running: '运行中',
  waiting_network: '等网络',
  waiting_user: '待确认',
  committing: '写入中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
}

function taskTraceStatus(status: string): TraceStatus {
  if (status === 'completed' || status === 'done') return 'done'
  if (status === 'in_progress' || status === 'running') return 'running'
  if (status === 'failed') return 'error'
  if (status === 'cancelled' || status === 'deleted') return 'skipped'
  return 'pending'
}

function statusText(status: string) {
  if (status === 'completed' || status === 'done') return '完成'
  if (status === 'in_progress' || status === 'running') return '进行中'
  if (status === 'failed') return '失败'
  if (status === 'cancelled') return '已取消'
  if (status === 'deleted') return '已删除'
  return '待办'
}

function goalTraceStatus(status: string): TraceStatus {
  if (status === 'complete') return 'done'
  if (status === 'active') return 'running'
  if (status === 'budget-limited') return 'error'
  if (status === 'dropped') return 'skipped'
  return 'pending'
}

function goalStatusText(status: string): string {
  if (status === 'active') return '进行中'
  if (status === 'complete') return '已完成'
  if (status === 'paused') return '已暂停'
  if (status === 'budget-limited') return '预算受限'
  if (status === 'dropped') return '已放弃'
  return status
}

function planStatusText(status: string): string {
  if (status === 'running') return '执行中'
  if (status === 'approved') return '已完成'
  if (status === 'pending') return '待确认'
  if (status === 'modified') return '已修改'
  if (status === 'rejected') return '已拒绝'
  if (status === 'failed') return '执行失败'
  if (status === 'replanning') return '重新规划中'
  return status
}

function planStepTraceStatus(status: string): TraceStatus {
  if (status === 'done') return 'done'
  if (status === 'running') return 'running'
  if (status === 'failed') return 'error'
  if (status === 'skipped') return 'skipped'
  return 'pending'
}

export function TasksPane({
  sessionId,
  visible = true,
  allTurns: turns,
  goalState,
  taskTrackerData,
  onDecisionAction,
}: WorkbenchPaneProps) {
  const tasks = normalizeTasks(taskTrackerData)
  const pendingInteractions = pendingInteractionsFromTurns(turns)
  const pendingPlan = pendingPlanFromTurns(turns)
  const decisionCount = pendingInteractions.length + (pendingPlan ? 1 : 0)
  const retainedInteractions = useRetainedItems(
    pendingInteractions,
    (entry) => entry.interaction.interactionId,
  )
  const retainedPlans = useRetainedItems(
    pendingPlan ? [pendingPlan] : [],
    (entry) => entry.plan.planId,
  )
  const hasDecisionCards = decisionCount > 0 || retainedInteractions.length > 0 || retainedPlans.length > 0
  const plans = recentPlans(turns).flatMap((turn) => turn.planCard ? [{ turn, plan: turn.planCard }] : [])
  const decidedPlans = plans.filter(({ plan }) => plan.status !== 'pending')
  const sessionKey = normalizeDecisionSession(sessionId)
  const runReceiptSummary = taskRunReceiptSummary(taskRunReceiptsFromTurns(turns))
  const runbookEntries = useTaskRunbooksStore((state) => state.entries)
  const runbooks = Object.values(runbookEntries)
    .filter((entry) => entry.sessionKey === sessionKey)
    .sort((a, b) => Number(a.surface === 'deck') - Number(b.surface === 'deck'))
  const runs = useRuntimeRunsStore((state) => (sessionId ? state.runs.get(sessionId) : undefined)) ?? EMPTY_RUNS
  const runsLoading = useRuntimeRunsStore((state) => (sessionId ? state.runsLoading.has(sessionId) : false))
  const syncStatus = useRuntimeRunsStore((state) => (sessionId ? state.sync[sessionId] : undefined))
  const syncParts: string[] = []
  if (syncStatus?.deck && syncStatus.deck !== 'idle') syncParts.push(`演示${syncStatus.deck === 'conflict' ? '冲突' : '待同步'}`)
  if (syncStatus?.canvas && syncStatus.canvas !== 'idle') syncParts.push(`画布${syncStatus.canvas === 'conflict' ? '冲突' : '待同步'}`)
  if (syncStatus?.materials && syncStatus.materials !== 'idle') syncParts.push('材料同步中')

  useEffect(() => {
    if (sessionId && visible) void useRuntimeRunsStore.getState().refreshRuns(sessionId)
  }, [sessionId, visible])

  const empty = !goalState?.goal && tasks.length === 0 && decidedPlans.length === 0 && !hasDecisionCards && runbooks.length === 0 && runs.length === 0
  const [annotationDraft, setAnnotationDraft] = useState<{ target: AnnotationTarget; location: string } | null>(null)

  function beginPlanAnnotation(planId: string, step: string, index: number, status: string) {
    setAnnotationDraft({
      target: {
        surface: 'plan',
        label: `计划步骤 ${index + 1}`,
        quote: step,
        meta: { 计划: planId, 步骤: index + 1, 状态: status },
      },
      location: `第 ${index + 1} 步`,
    })
  }

  function submitPlanAnnotation(comment: string) {
    if (!annotationDraft) return
    const annotation = useAnnotationStore.getState().addAnnotation(sessionId, annotationDraft.target, comment)
    setAnnotationDraft(null)
    if (!annotation) return
    const item = annotationToContextItem(annotation)
    if (item) emitContextItem(item)
  }

  function openSurface(surface: 'deck' | 'canvas') {
    const workbench = useWorkbenchStore.getState()
    workbench.open()
    workbench.setTab(surface, sessionId)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {annotationDraft && (
        <AnnotationComposer
          title={annotationDraft.target.label}
          location={annotationDraft.location}
          quote={annotationDraft.target.quote}
          placeholder="说明这个计划步骤要调整什么…"
          onCancel={() => setAnnotationDraft(null)}
          onSubmit={submitPlanAnnotation}
        />
      )}
      <AnnotationTray sessionId={sessionId} filter={PLAN_ANNOTATION_FILTER} title="计划批注" />

      {empty && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <ListTodo className="size-7 text-muted-foreground" />
          <p className="text-caption text-foreground">还没有任务、阶段或待决定事项</p>
          <p className="text-micro text-muted-foreground">用 /goal 设置目标，或让 Agent 执行任务；计划、审批、提问与演示/画布的阶段会同步到这里。</p>
        </div>
      )}

      {hasDecisionCards && (
        <section className="flex flex-col gap-2">
          <h3 className="nd-eyebrow border-b border-[var(--nd-rule-strong)] pb-2">待你决定（{decisionCount}）</h3>
          {retainedInteractions.map((entry) => (
            <Presence key={entry.key} open={entry.open}>
              <PendingInteractionCard
                interaction={entry.item.interaction}
                onAction={onDecisionAction}
              />
            </Presence>
          ))}
          {retainedPlans.map((entry) => (
            <Presence key={entry.key} open={entry.open}>
              <PendingPlanCard
                plan={entry.item.plan}
                onRespond={onDecisionAction}
                onAnnotateStep={(index) => {
                  const step = entry.item.plan.steps[index]
                  if (step) beginPlanAnnotation(entry.item.plan.planId, step, index, 'pending')
                }}
              />
            </Presence>
          ))}
        </section>
      )}

      {goalState?.goal && (
        <section className="rounded-xl border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-3">
          <TraceLine
            status={goalTraceStatus(goalState.goal.status)}
            title={goalState.goal.objective}
            description={goalStatusText(goalState.goal.status)}
            wrapTitle
            className="w-full items-start"
          />
          <p className="mt-1.5 pl-6 font-mono text-micro text-muted-foreground">
            已用 {goalState.goal.tokensUsed ?? 0} tokens
            {goalState.goal.tokenBudget ? ` / ${goalState.goal.tokenBudget}` : ''}
          </p>
        </section>
      )}

      {tasks.length > 0 && (
        <section className="flex min-h-0 flex-col">
          <h3 className="nd-eyebrow border-b border-[var(--nd-rule-strong)] pb-2">任务（{tasks.length}）</h3>
          <div className="overflow-y-auto scrollbar-thin border-t border-[var(--nd-rule)]">
            {tasks.map((task) => (
              <div key={task.id} className="flex items-start gap-2 border-b border-[var(--nd-rule)] px-2 py-2 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <TraceLine
                    status={taskTraceStatus(task.status)}
                    title={task.subject}
                    wrapTitle
                    className="w-full items-start"
                  />
                  {task.description && (
                    <p className="mt-0.5 pl-6 text-meta leading-relaxed text-muted-foreground">{task.description}</p>
                  )}
                </div>
                <span className="mt-0.5 shrink-0 font-mono text-micro text-muted-foreground">{statusText(task.status)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {runbooks.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="nd-eyebrow border-b border-[var(--nd-rule-strong)] pb-2">创作进度（{runbooks.length}）</h3>
          {runbooks.map((entry) => (
            <TaskRunbookCard
              key={`${entry.surface}:${entry.sessionKey}`}
              entry={entry}
              receiptSummary={runReceiptSummary}
              onOpen={openSurface}
            />
          ))}
        </section>
      )}

      {(runs.length > 0 || syncParts.length > 0) && (
        <section className="flex flex-col gap-1" data-agent-runs="true" data-runs-count={runs.length}>
          <div className="flex items-center justify-between border-b border-[var(--nd-rule-strong)] px-2 py-1.5">
            <h3 className="nd-eyebrow">运行记录（{runs.length}）</h3>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="刷新运行记录"
              title="刷新运行记录"
              disabled={!sessionId || runsLoading}
              onClick={() => { if (sessionId) void useRuntimeRunsStore.getState().refreshRuns(sessionId) }}
            >
              <RefreshCw className={cn('size-3', runsLoading && 'animate-spin')} />
            </Button>
          </div>
          {syncParts.length > 0 && <p className="text-micro text-warning" data-task-sync-summary={syncParts.join(' · ')}>{syncParts.join(' · ')}</p>}
          <ul className="flex flex-col divide-y divide-[var(--nd-rule)]">
            {runs.slice(0, 8).map((run) => (
              <li key={run.id} data-agent-run-id={run.runId || run.id} data-agent-run-state={run.state} className="flex items-center justify-between gap-2 py-1.5 text-micro">
                <span className="min-w-0 flex-1 truncate text-foreground" title={run.error || run.summary}>{run.title}</span>
                <span className={cn('shrink-0', run.state === 'failed' ? 'text-destructive' : run.state === 'succeeded' ? 'text-muted-foreground' : 'text-warning')}>
                  {RUN_STATE_TEXT[run.state] ?? run.state}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {decidedPlans.length > 0 && (
        <section className="flex min-h-0 flex-col">
          <h3 className="nd-eyebrow border-b border-[var(--nd-rule-strong)] pb-2">最近计划</h3>
          {decidedPlans.map(({ turn, plan }) => (
            <div key={`${turn.id}-${plan.planId}`} className="border-b border-[var(--nd-rule)] py-2.5 last:border-b-0">
              <div className="flex items-center justify-between gap-2 font-mono text-micro">
                <span className="text-foreground">计划 {plan.steps.length} 步</span>
                <span className={cn(
                  'text-muted-foreground',
                  plan.status === 'running' && 'text-link',
                  plan.status === 'failed' && 'text-destructive',
                )}>
                  {planStatusText(plan.status)}
                </span>
              </div>
              <ol className="mt-2 flex flex-col gap-1.5">
                {plan.steps.map((step, index) => {
                  const stepStatus = plan.stepStatuses?.[String(index)] ?? (index < (plan.currentStepIndex ?? -1) ? 'done' : 'pending')
                  return (
                    <li key={index} className="group flex items-start gap-1">
                      <div className="min-w-0 flex-1">
                        <TraceLine
                          status={planStepTraceStatus(stepStatus)}
                          title={step}
                          wrapTitle
                          className="w-full items-start"
                          titleClassName={stepStatus === 'done' ? 'text-muted-foreground line-through decoration-border' : undefined}
                        />
                      </div>
                      <button
                        type="button"
                        aria-label={`批注计划步骤 ${index + 1}`}
                        title="批注此步骤"
                        className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-fast ease-standard hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none max-sm:opacity-100"
                        onClick={() => beginPlanAnnotation(plan.planId, step, index, stepStatus)}
                      >
                        <MessageSquarePlus className="size-3.5" />
                      </button>
                    </li>
                  )
                })}
              </ol>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
