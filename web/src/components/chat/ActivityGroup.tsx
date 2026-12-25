import { DiffStats, patchStats } from '@/components/ui/diff-view'
import { StepRow, type Step } from '@/components/ui/tool-steps'
import { SkyStepRow, isSkyStep } from '@/components/tools/SkyStepRow'
import { TraceCollapsible, TraceLine, useTraceOpen, type TraceStatus } from '@/components/ui/trace'
import { formatDuration } from '@/lib/datetime'
import { summarizeActivity, type TurnActivityGroup, type TurnActivityItem } from '@/lib/turnActivity'

/** 桌面操控步骤用专用行渲染：普通步骤行说不出"点了哪个按钮、耗时多久"。 */
function renderStep(step: Step, key?: string) {
  return isSkyStep(step) ? <SkyStepRow key={key} step={step} /> : <StepRow key={key} step={step} />
}

function elapsedSeconds(items: TurnActivityItem[], steps: Map<number, Step>): number {
  let total = 0
  for (const item of items) {
    if (item.kind === 'thinking') {
      if (typeof item.block.elapsed === 'number' && item.block.elapsed > 0) total += item.block.elapsed
    } else {
      const elapsed = steps.get(item.eventIndex)?.elapsed
      if (typeof elapsed === 'number' && elapsed > 0) total += elapsed
    }
  }
  return total
}

function runningTitle(items: TurnActivityItem[], steps: Map<number, Step>): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item.kind === 'thinking' && !item.block.done) return '正在思考…'
    if (item.kind === 'tool') {
      const step = steps.get(item.eventIndex)
      if (step?.status === 'running') return `正在${step.label}…`
    }
  }
  return null
}

export function ActivityGroup({
  group,
  stepsByEventIndex,
}: {
  group: TurnActivityGroup
  stepsByEventIndex: Map<number, Step>
}) {
  const { items } = group
  const toolSteps = items
    .filter((item): item is Extract<TurnActivityItem, { kind: 'tool' }> => item.kind === 'tool')
    .map((item) => stepsByEventIndex.get(item.eventIndex))
    .filter((step): step is Step => Boolean(step))
  const running = items.some((item) =>
    item.kind === 'thinking' ? !item.block.done : stepsByEventIndex.get(item.eventIndex)?.status === 'running',
  )
  const hasError = toolSteps.some((step) => step.status === 'error')
  const status: TraceStatus = running ? 'running' : hasError ? 'error' : 'done'
  const { open, setOpen } = useTraceOpen(running || hasError)

  if (items.length === 1 && items[0].kind === 'tool') {
    const step = stepsByEventIndex.get(items[0].eventIndex)
    if (step) return renderStep(step)
  }

  const patches = toolSteps.flatMap((step) => (step.patch ? [patchStats(step.patch)] : []))
  const stats = patches.length > 0
    ? patches.reduce((sum, item) => ({ added: sum.added + item.added, removed: sum.removed + item.removed }))
    : null
  const totalSeconds = elapsedSeconds(items, stepsByEventIndex)
  const duration = totalSeconds > 0 ? formatDuration(totalSeconds * 1000) : undefined
  const summary = runningTitle(items, stepsByEventIndex) ?? summarizeActivity(items)

  return (
    <div data-slot="activity-group" data-status={status} className="flex min-w-0 flex-col">
      <TraceCollapsible
        open={open}
        onOpenChange={setOpen}
        trigger={(
          <TraceLine
            status={status}
            title={summary}
            description={duration}
            trailing={stats ? <DiffStats {...stats} /> : undefined}
          />
        )}
        contentClassName="pb-1"
      >
        <div data-slot="activity-timeline" className="flex min-w-0 flex-col gap-2 py-1">
          {items.map((item) => {
            if (item.kind === 'tool') {
              const step = stepsByEventIndex.get(item.eventIndex)
              return step ? renderStep(step, item.id) : null
            }
            const elapsed = typeof item.block.elapsed === 'number' && item.block.elapsed > 0
              ? formatDuration(item.block.elapsed * 1000)
              : undefined
            return (
              <div key={item.id} data-slot="activity-thinking" className="flex min-w-0 flex-col gap-1 px-1">
                <div className="flex items-center gap-2 text-caption text-muted-foreground">
                  <span>{item.block.done ? '思考' : '思考中…'}</span>
                  {elapsed ? <span className="font-mono text-micro tabular-nums opacity-75">{elapsed}</span> : null}
                </div>
                {item.block.tokens.trim() ? (
                  <p className="text-ui leading-relaxed whitespace-pre-wrap text-muted-foreground">
                    {item.block.tokens}
                  </p>
                ) : null}
              </div>
            )
          })}
        </div>
      </TraceCollapsible>
    </div>
  )
}
