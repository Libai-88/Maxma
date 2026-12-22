/**
 * 任务与决策中心的纯投影函数。
 *
 * 待处理交互与计划直接来自对话轮次；演示/画布的创作阶段来自运行中的面板快照。
 * 这里只把人话标签与提示算出来，不改执行状态。
 */
import type { ChatTurn } from '@/types'
import { pendingInteractionsFromTurns, pendingPlanFromTurns } from './pendingInteractions'
import type { RunbookSummary, RunbookStage } from './runbook'

export type TaskRunbookSurface = 'deck' | 'canvas'

export function normalizeDecisionSession(sessionId: unknown): string {
  return typeof sessionId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(sessionId)
    ? sessionId
    : 'global'
}

export function pendingDecisionCount(turns: ChatTurn[]): number {
  return pendingInteractionsFromTurns(turns).length + (pendingPlanFromTurns(turns) ? 1 : 0)
}

export function runbookStageLabel(stage: RunbookStage): string {
  switch (stage) {
    case 'brief': return '对齐目标'
    case 'research': return '资料研究'
    case 'plan': return '方案大纲'
    case 'build': return '制作中'
    case 'review': return '视觉审阅'
    case 'done': return '已完成'
  }
}

/** 当前阶段面向用户的一句话提示，不直接展示面向 Agent 的工具调用指令。 */
export function runbookStageHint(summary: RunbookSummary, surface: TaskRunbookSurface): string {
  if (summary.mode === 'fast') return '快速模式，无需阶段确认'
  switch (summary.stage) {
    case 'brief':
      return summary.brief.goal ? '目标已记录，等待继续对齐' : '等待补齐目标与受众'
    case 'research':
      return summary.researchCount > 0
        ? `已收集 ${summary.researchCount} 条研究`
        : '等待资料研究与参考收集'
    case 'plan':
      if (summary.planCount === 0) return surface === 'deck' ? '等待生成逐页大纲' : '等待生成方案'
      return `大纲 ${summary.planCount} 项待确认`
    case 'build':
      return '方案已确认，正在制作'
    case 'review':
      return summary.reviewedRevision === null
        ? '制作完成，等待视觉审阅'
        : '修改后等待重新审阅'
    case 'done':
      return '阶段已完成，可导出或继续修改'
  }
}
