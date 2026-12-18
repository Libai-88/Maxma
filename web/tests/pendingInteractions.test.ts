import { describe, expect, test } from 'bun:test'

import {
  isInteractionPending,
  isPlanPending,
  pendingInteractionsFromTurns,
  pendingPlanFromTurns,
} from '../src/lib/pendingInteractions.ts'
import type { ChatTurn } from '../src/types/chatEvents/ui.ts'
import type { PlanCard } from '../src/types/chatEvents/interaction.ts'

function turn(id: string, patch: Partial<ChatTurn> = {}): ChatTurn {
  return { id, userMessage: '', refs: [], events: [], finalAnswer: null, ...patch }
}

function interaction(overrides: Record<string, unknown> = {}) {
  return {
    question: '继续执行吗？',
    mode: 'approval' as const,
    options: [],
    interactionId: 'i-1',
    submitted: false,
    responded: null,
    ...overrides,
  }
}

describe('待处理交互派生', () => {
  test('未提交且未答复的交互保持待处理，提交或答复后退出队列', () => {
    expect(isInteractionPending(interaction())).toBe(true)
    expect(isInteractionPending(interaction({ submitted: true }))).toBe(false)
    expect(isInteractionPending(interaction({ responded: 'yes' }))).toBe(false)
  })

  test('按对话时间顺序收集待处理交互', () => {
    const turns = [
      turn('t1', {
        events: [{ kind: 'tool', name: 'ask_user', input: '{}', output: null, elapsed: null, status: 'running', interaction: interaction({ interactionId: 'i-1' }) }],
      }),
      turn('t2', {
        events: [
          { kind: 'tool', name: 'ask_user', input: '{}', output: null, elapsed: null, status: 'done', interaction: interaction({ interactionId: 'i-2', responded: 'yes' }) },
          { kind: 'tool', name: 'ask_user', input: '{}', output: null, elapsed: null, status: 'running', interaction: interaction({ interactionId: 'i-3', mode: 'single_choice', options: ['A', 'B'] }) },
        ],
      }),
    ]
    expect(pendingInteractionsFromTurns(turns).map((entry) => entry.interaction.interactionId)).toEqual(['i-1', 'i-3'])
  })

  test('只把 pending 计划视为待确认', () => {
    const base: PlanCard = { planId: 'p-1', steps: ['a'], planText: '', status: 'pending' }
    expect(isPlanPending(base)).toBe(true)
    expect(isPlanPending({ ...base, status: 'approved' })).toBe(false)
    expect(pendingPlanFromTurns([turn('t1', { planCard: base })])?.plan.planId).toBe('p-1')
    expect(pendingPlanFromTurns([turn('t1', { planCard: { ...base, status: 'rejected' } })])).toBeNull()
  })

  test('已结束或已停止的轮次不再停靠交互与计划', () => {
    const pendingInteraction = interaction({ interactionId: 'i-stale' })
    const pendingPlan: PlanCard = { planId: 'p-stale', steps: ['a'], planText: '', status: 'pending' }
    const events = [
      { kind: 'tool' as const, name: 'bash', input: '{}', output: null, elapsed: null, status: 'running' as const, interaction: pendingInteraction },
    ]
    expect(pendingInteractionsFromTurns([
      turn('done', { events, finalAnswer: '完成' }),
      turn('cancelled', { events: [events[0]], finalAnswer: null, cancelled: true }),
    ])).toEqual([])
    expect(pendingPlanFromTurns([
      turn('done', { planCard: pendingPlan, finalAnswer: '完成' }),
      turn('cancelled', { planCard: pendingPlan, finalAnswer: null, cancelled: true }),
    ])).toBeNull()
  })
})
