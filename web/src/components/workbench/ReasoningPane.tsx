/**
 * ReasoningPane — 最近几轮对话的推理时间线投影。
 * 纯展示：只读 ChatTurn，不产生第二套状态。
 */

import { Reasoning } from '@/components/ui/reasoning'
import { formatDuration } from '@/lib/datetime'
import type { WorkbenchPaneProps } from './paneProps'

export function ReasoningPane({ allTurns }: WorkbenchPaneProps) {
  const entries = allTurns.flatMap((turn) => turn.events.flatMap((event, index) => {
    if (event.kind !== 'thinking' || event.consumed || event.becameAnswer || !event.tokens.trim()) return []
    return [
      <div key={turn.id + '-' + index} className="border-b border-[var(--nd-rule)] py-2.5 last:border-b-0">
        <Reasoning
          thinking={!event.done}
          label="已思考"
          description={event.elapsed != null ? formatDuration(event.elapsed * 1000) : undefined}
          thinkingLabel="思考中…"
        >
          {event.tokens}
        </Reasoning>
      </div>,
    ]
  }))
  return <div className="text-muted-foreground">{entries.length ? entries : <p className="p-3 text-meta">这段对话还没有可查看的推理记录。</p>}</div>
}
