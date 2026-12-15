/**
 * ReasoningPane — 最近几轮对话的推理时间线投影。
 * 纯展示：只读 ChatTurn，不产生第二套状态。
 */

import type { WorkbenchPaneProps } from './paneProps'

export function ReasoningPane({ allTurns }: WorkbenchPaneProps) {
  const entries = allTurns.flatMap((turn) => turn.events.flatMap((event, index) => {
    if (event.kind !== 'thinking' || event.consumed || event.becameAnswer || !event.tokens.trim()) return []
    return [<p key={turn.id + '-' + index} className="whitespace-pre-wrap break-words border-b border-[var(--nd-rule)] py-3 text-meta leading-relaxed">{event.tokens}</p>]
  }))
  return <div className="text-muted-foreground">{entries.length ? entries : <p className="p-3 text-meta">当前会话暂无推理记录</p>}</div>
}
