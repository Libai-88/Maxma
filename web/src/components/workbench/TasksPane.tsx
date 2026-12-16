/**
 * TasksPane — 任务/计划面板（P2）。
 *
 * 不新增第二套任务状态：目标来自 goal_updated，任务来自 task_tracker 工具负载，
 * 计划来自 ChatTurn.planCard。这里只做投影与展示，不修改执行引擎状态。
 */

import { ListTodo } from 'lucide-react'

import { cn } from '@/lib/utils'
import { TraceLine, type TraceStatus } from '@/components/ui/trace'
import type { WorkbenchPaneProps } from './paneProps'
import { normalizeTasks, recentPlans } from './tasksModel'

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
  allTurns: turns,
  goalState,
  taskTrackerData,
}: WorkbenchPaneProps) {
  const tasks = normalizeTasks(taskTrackerData)
  const plans = recentPlans(turns).flatMap((turn) => turn.planCard ? [{ turn, plan: turn.planCard }] : [])
  const empty = !goalState?.goal && tasks.length === 0 && plans.length === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {empty && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <ListTodo className="size-7 text-muted-foreground" />
          <p className="text-caption text-foreground">还没有任务或计划</p>
          <p className="text-micro text-muted-foreground">用 /goal 设置目标，或让 Agent 在执行中建立任务清单；这里会实时同步。</p>
        </div>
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

      {plans.length > 0 && (
        <section className="flex min-h-0 flex-col">
          <h3 className="nd-eyebrow border-b border-[var(--nd-rule-strong)] pb-2">最近计划</h3>
          {plans.map(({ turn, plan }) => (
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
                    <li key={index}>
                      <TraceLine
                        status={planStepTraceStatus(stepStatus)}
                        title={step}
                        wrapTitle
                        className="w-full items-start"
                        titleClassName={stepStatus === 'done' ? 'text-muted-foreground line-through decoration-border' : undefined}
                      />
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
