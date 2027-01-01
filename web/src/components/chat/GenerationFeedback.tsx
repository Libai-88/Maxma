import { memo, type ReactNode } from 'react'
import { BrandMark } from '@/components/common/BrandMark'
import { LOST_STREAM_PLACEHOLDER } from '@/lib/streamReconcile'
import type { ChatTurn, TurnEvent } from '@/types'

export function generationStage(events: readonly TurnEvent[], awaitingPlan = false) {
  if (awaitingPlan) return 'waiting'
  const tool = events.find((event) => event.kind === 'tool' && event.status === 'running')
  if (tool?.kind === 'tool') {
    if (tool.interaction && !tool.interaction.submitted) return 'waiting'
    if (['grep', 'find', 'glob', 'web_search', 'tavily_search'].includes(tool.name)) return 'searching'
    return 'running'
  }
  return events.some((event) => event.kind === 'thinking' && event.becameAnswer) ? 'writing' : 'thinking'
}

const stageLabel = {
  thinking: '我先理一理',
  searching: '我去找找资料',
  running: '我在处理这一步',
  writing: '我在写回复',
  waiting: '等你回一句，我再接着做',
}

export const GenerationStatus = memo(function GenerationStatus({ stage }: { stage: keyof typeof stageLabel }) {
  return (
    <div role="status" aria-atomic="true" data-generation-stage={stage} className="generation-status -mt-3 flex w-fit items-center gap-2 text-caption text-muted-foreground">
      <BrandMark />
      <span aria-hidden className="generation-crease h-3 w-7 shrink-0" />
      <span>{stageLabel[stage]}</span>
    </div>
  )
})

const interruptionMarkers = [
  ['（连接中断，回复未完成）', '刚才断了一下，我还没写完。'],
  ['（发生错误，回复未完成）', '这次回复没能写完。'],
  ['（任务超时，回复未完成）', '等得太久了，这条回复没写完。'],
  ['（已请求停止，后端未确认；本条回复可能仍在服务端继续）', '停止请求发出去了，还在等确认。'],
  [LOST_STREAM_PLACEHOLDER, '这条回复还没同步，可以回历史里看看。'],
] as const

export function readTurnReply(turn: ChatTurn) {
  const final = turn.finalAnswer?.trimEnd() ?? ''
  const interruption = final && interruptionMarkers.find(([marker]) => final === marker || final.endsWith(`\n\n${marker}`))
  const partial = !final || interruption
    ? turn.events.map((event) => event.kind === 'thinking' && event.becameAnswer ? event.tokens : '').join('')
    : ''
  const body = interruption ? final.slice(0, -interruption[0].length).trimEnd() || partial : turn.finalAnswer || partial
  const label = interruption
    ? interruption[1]
    : turn.cancelled ? '已停止。' : turn.events.some((event) => event.kind === 'system' && event.detail === 'turn_error')
      ? '这次回复没能写完。' : ''

  return { body: /\S/.test(body) ? body : null, label }
}

export function InterruptedReply({ label, hasReply, cancelled, children }: {
  label: string
  hasReply: boolean
  cancelled?: boolean
  children?: ReactNode
}) {
  return (
    <div data-generation-interruption data-slot={cancelled ? 'turn-cancelled' : undefined} className="flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-2.5 py-1.5 text-caption text-muted-foreground">
      <BrandMark />
      <span>{label}{hasReply && ' 已经写出来的内容还在。'}</span>
      {children}
    </div>
  )
}
