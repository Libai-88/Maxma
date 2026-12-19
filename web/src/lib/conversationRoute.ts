import type { ChatTurn } from '@/types'
import { groupTurnActivity, summarizeActivity } from './turnActivity'

export type ConversationLandmarkKind = 'prompt' | 'activity' | 'approval' | 'plan' | 'reply'

export interface ConversationLandmark {
  id: string
  turnId: string
  turnIndex: number
  kind: ConversationLandmarkKind
  label: string
  preview: string
}

function compactPreview(text: string, maxLength = 96): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength).trimEnd()}…`
}

export function buildConversationLandmarks(turns: readonly ChatTurn[]): ConversationLandmark[] {
  const landmarks: ConversationLandmark[] = []

  turns.forEach((turn, turnIndex) => {
    const add = (kind: ConversationLandmarkKind, label: string, preview: string) => {
      landmarks.push({
        id: `${turn.id}:${kind}`,
        turnId: turn.id,
        turnIndex,
        kind,
        label,
        preview: compactPreview(preview),
      })
    }

    if (turn.userMessage.trim()) {
      add('prompt', '你的提问', turn.userMessage)
    }

    const activity = groupTurnActivity(turn.events, { hideThinking: true })
    if (activity.length > 0) {
      const summary = summarizeActivity(activity.flatMap((group) => group.items))
      add('activity', '执行片段', summary || turn.userMessage || '工具执行过程')
    }

    const hasApproval = turn.events.some(
      (event) => event.kind === 'tool' && event.interaction?.mode === 'approval',
    )
    if (hasApproval) {
      add('approval', '审批请求', turn.userMessage || '需要确认的工具操作')
    }

    if (turn.planCard) {
      const preview = turn.planCard.planText
        || turn.planCard.steps.join(' → ')
        || turn.userMessage
      add('plan', '计划', preview)
    }

    const reply = turn.finalAnswer?.trim()
    if (reply) {
      add('reply', turn.cancelled ? '已停止的回复' : '回复', reply)
    }
  })

  return landmarks
}

/**
 * 边缘轨道保持可辨认的密度。完整目录仍会展示全部地标。
 */
export function sampleRailLandmarks(
  landmarks: readonly ConversationLandmark[],
  maxMarkers = 40,
): ConversationLandmark[] {
  if (landmarks.length <= maxMarkers) return [...landmarks]

  const special = landmarks.filter((item) => item.kind === 'approval' || item.kind === 'plan')
  const ordinary = landmarks.filter((item) => item.kind !== 'approval' && item.kind !== 'plan')
  const ordinaryBudget = Math.max(8, maxMarkers - Math.min(special.length, Math.floor(maxMarkers / 3)))
  const sampledOrdinary: ConversationLandmark[] = []
  const ordinaryStride = Math.max(1, Math.ceil(ordinary.length / ordinaryBudget))

  for (let index = 0; index < ordinary.length; index += ordinaryStride) {
    sampledOrdinary.push(ordinary[index])
  }

  const chosen = [...sampledOrdinary, ...special]
    .sort((a, b) => a.turnIndex - b.turnIndex)

  if (chosen.length <= maxMarkers) return chosen

  const finalStride = Math.ceil(chosen.length / maxMarkers)
  return chosen.filter((_, index) => index % finalStride === 0).slice(0, maxMarkers)
}
