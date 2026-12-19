import { describe, expect, test } from 'bun:test'
import type { ChatTurn, PlanCard, ToolCall } from '@/types'
import { buildConversationLandmarks, sampleRailLandmarks } from '@/lib/conversationRoute'

function tool(overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    kind: 'tool',
    callId: 'call-1',
    name: 'read',
    input: '{}',
    output: 'ok',
    elapsed: 0.2,
    status: 'done',
    ...overrides,
  }
}

function turn(overrides: Partial<ChatTurn> = {}): ChatTurn {
  return {
    id: 'turn-1',
    userMessage: '请读取配置',
    refs: [],
    events: [],
    finalAnswer: null,
    ...overrides,
  }
}

const plan: PlanCard = {
  planId: 'plan-1',
  steps: ['检查配置', '修改配置'],
  planText: '先检查配置，再修改配置',
  status: 'pending',
}

describe('conversation route landmarks', () => {
  test('extracts prompt, activity, approval, plan and reply from real turn fields', () => {
    const lands = buildConversationLandmarks([
      turn({
        events: [
          tool(),
          tool({
            callId: 'call-2',
            name: 'write',
            interaction: {
              question: '允许写入？',
              mode: 'approval',
              options: ['允许', '拒绝'],
              interactionId: 'approval-1',
              submitted: true,
              responded: 'yes',
            },
          }),
        ],
        planCard: plan,
        finalAnswer: '配置已经更新',
      }),
    ])

    expect(lands.map((item) => item.kind)).toEqual([
      'prompt',
      'activity',
      'approval',
      'plan',
      'reply',
    ])
    expect(lands.find((item) => item.kind === 'plan')?.preview).toBe('先检查配置，再修改配置')
  })

  test('samples dense rails while preserving approval and plan landmarks', () => {
    const turns = Array.from({ length: 80 }, (_, index) => turn({
      id: `turn-${index}`,
      userMessage: `问题 ${index}`,
      events: index % 10 === 0
        ? [tool({
            callId: `approval-${index}`,
            interaction: {
              question: '确认？',
              mode: 'approval',
              options: ['确认'],
              interactionId: `interaction-${index}`,
              submitted: true,
              responded: 'yes',
            },
          })]
        : [],
      planCard: index % 20 === 0 ? plan : undefined,
      finalAnswer: `回答 ${index}`,
    }))

    const all = buildConversationLandmarks(turns)
    const sampled = sampleRailLandmarks(all, 24)

    expect(all.length).toBeGreaterThan(24)
    expect(sampled.length).toBeLessThanOrEqual(24)
    expect(sampled.some((item) => item.kind === 'approval')).toBe(true)
    expect(sampled.some((item) => item.kind === 'plan')).toBe(true)
    expect(sampled.map((item) => item.turnIndex)).toEqual(
      [...sampled.map((item) => item.turnIndex)].sort((a, b) => a - b),
    )
  })
})
