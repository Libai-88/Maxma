/**
 * 从对话轮次里取出仍等待用户处理的交互与计划。
 *
 * 待处理项需要停靠在输入器上方，历史消息里只保留完成后的轻量回执。
 * 这里只做纯数据派生，界面层负责决定如何呈现。
 */

import type { AskUserInteraction, ChatTurn, PlanCard } from '@/types'

export interface PendingInteractionEntry {
  interaction: AskUserInteraction
  turnId: string
  callId?: string
}

export interface PendingPlanEntry {
  plan: PlanCard
  turnId: string
}

export function isInteractionPending(interaction: AskUserInteraction): boolean {
  return !interaction.submitted && interaction.responded == null
}

export function isPlanPending(plan: PlanCard): boolean {
  return plan.status === 'pending'
}

function isActiveTurn(turn: ChatTurn): boolean {
  return !turn.cancelled && turn.finalAnswer === null
}

export function pendingInteractionsFromTurns(turns: ChatTurn[]): PendingInteractionEntry[] {
  const pending: PendingInteractionEntry[] = []
  for (const turn of turns) {
    if (!isActiveTurn(turn)) continue
    for (const event of turn.events) {
      if (event.kind !== 'tool' || !event.interaction) continue
      if (!isInteractionPending(event.interaction)) continue
      pending.push({
        interaction: event.interaction,
        turnId: turn.id,
        ...(event.callId ? { callId: event.callId } : {}),
      })
    }
  }
  return pending
}

export function pendingPlanFromTurns(turns: ChatTurn[]): PendingPlanEntry | null {
  for (const turn of turns) {
    if (isActiveTurn(turn) && turn.planCard && isPlanPending(turn.planCard)) {
      return { plan: turn.planCard, turnId: turn.id }
    }
  }
  return null
}
