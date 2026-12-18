/**
 * 一轮对话里的思考与工具调用按时间顺序归组。
 *
 * 相邻的思考块和工具调用属于同一段执行过程，界面把它们收成一行活动摘要；
 * 交互确认、系统通知和最终回答会切断分组，避免把不同语义的步骤揉在一起。
 */

import type { ThinkingBlock, ToolCall, TurnEvent } from '@/types'
import { toolDisplayName } from '../components/tools/_shared/displayNames'
import { isInteractionPending } from './pendingInteractions'

export type TurnActivityItem =
  | { kind: 'thinking'; id: string; eventIndex: number; block: ThinkingBlock }
  | { kind: 'tool'; id: string; eventIndex: number; call: ToolCall }

export interface TurnActivityGroup {
  id: string
  items: TurnActivityItem[]
}

export function groupTurnActivity(
  events: TurnEvent[],
  options: { hideThinking?: boolean } = {},
): TurnActivityGroup[] {
  const groups: TurnActivityGroup[] = []
  let current: TurnActivityItem[] = []

  const flush = () => {
    if (current.length === 0) return
    groups.push({ id: current[0].id, items: current })
    current = []
  }

  events.forEach((event, eventIndex) => {
    if (event.kind === 'thinking') {
      if (event.becameAnswer) {
        flush()
        return
      }
      if (options.hideThinking) return
      if (event.done && !event.tokens.trim()) return
      current.push({
        kind: 'thinking',
        id: `thinking-${eventIndex}`,
        eventIndex,
        block: event,
      })
      return
    }

    if (event.kind === 'tool') {
      if (event.interaction) {
        flush()
        // 待处理的交互由停靠区或审批卡展示；审批通过后的真实工具调用
        // 仍属于执行过程，保留在活动时间线里，别让输出和失败状态消失。
        if (event.interaction.mode !== 'approval' || isInteractionPending(event.interaction)) return
      }
      current.push({
        kind: 'tool',
        id: `tool-${eventIndex}`,
        eventIndex,
        call: event,
      })
      return
    }

    flush()
  })

  flush()
  return groups
}

/** 折叠行里的动作词，保留出现顺序并去掉重复项。 */
export function activityActionLabel(item: TurnActivityItem): string {
  if (item.kind === 'thinking') return '思考'
  const name = item.call.name
  if (name === 'read' || name === 'ls') return '读取'
  if (['grep', 'find', 'glob', 'web_search', 'tavily_search', 'code_search', 'doc_search'].includes(name)) return '搜索'
  if (['edit', 'write', 'code_apply_patch', 'write_office_file', 'edit_office_file', 'canvas_apply'].includes(name)) return '编辑'
  if (['bash', 'powershell', 'python', 'run_python'].includes(name)) return '运行'
  return toolDisplayName(name)
}

export function summarizeActivity(items: TurnActivityItem[], maxActions = 4): string {
  const actions: string[] = []
  for (const item of items) {
    const label = activityActionLabel(item)
    if (!actions.includes(label)) actions.push(label)
  }
  if (actions.length <= maxActions) return actions.join(' · ')
  return `${actions.slice(0, maxActions).join(' · ')} +${actions.length - maxActions}`
}
