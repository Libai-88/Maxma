/**
 * turnReconcile.test.ts — 校准历史时保留本地系统留痕（RECONCILE-KEEP-001）。
 *
 * 背景：pi 的 transcript 只有 user/assistant 文本，`model_fallback`（换过渠道）
 * 与 `turn_error`（为什么失败）只在本地。历史校准曾整体 splice，刷新一次就把
 * 降级卡与错误原因冲掉——R14 的"降级提示看不见"有一半是这么来的。
 */
import { describe, expect, test } from 'bun:test'

import { carryLocalSystemEvents } from '@/hooks/chat/turnStore'
import type { ChatTurn } from '@/types'

function turn(userMessage: string, finalAnswer: string | null, events: unknown[] = []): ChatTurn {
  return {
    id: `t-${userMessage}`,
    userMessage,
    refs: [],
    events: events as ChatTurn['events'],
    memoryEvents: [],
    finalAnswer,
  }
}

const fallbackEvent = {
  kind: 'system',
  detail: 'model_fallback',
  content: '已自动切换：Magpie 网关 / loomy/spark-x2.6 → Maxma 免费模型 / mimo-v2.6-flash-free',
  timestamp: 1,
}

const errorEvent = {
  kind: 'system',
  detail: 'turn_error',
  content: '内置免费通道的上游额度已用完',
  timestamp: 2,
}

describe('carryLocalSystemEvents', () => {
  test('后端占位文案与本地不同也能按 userMessage 顺序对齐', () => {
    const local = [turn('你好', '（发生错误，回复未完成）', [fallbackEvent, errorEvent])]
    const backend = [turn('你好', '（这一轮处理未生成文字回复，请查看工具执行结果或重新提问。）')]

    const merged = carryLocalSystemEvents(local, backend)

    expect(merged[0]!.events.map((e) => (e as { detail?: string }).detail)).toEqual([
      'model_fallback',
      'turn_error',
    ])
  })

  test('只搬降级与错误两类系统事件，工具与思考块不重复拼', () => {
    const toolEvent = { kind: 'tool', name: 'Read', status: 'done' }
    const local = [turn('跑个工具', '结果', [toolEvent, fallbackEvent])]
    const backend = [turn('跑个工具', '结果', [{ kind: 'tool', name: 'Read', status: 'done' }])]

    const merged = carryLocalSystemEvents(local, backend)

    expect(merged[0]!.events).toHaveLength(2)
    expect(merged[0]!.events.some((e) => (e as { detail?: string }).detail === 'model_fallback')).toBe(true)
  })

  test('同一条留痕不会因为重复校准而叠加', () => {
    const local = [turn('再说一次', null, [fallbackEvent])]
    const backend = [turn('再说一次', null, [fallbackEvent])]

    const merged = carryLocalSystemEvents(local, backend)

    expect(merged[0]!.events).toHaveLength(1)
  })

  test('同文多轮按出现顺序各自配对，不串轮', () => {
    const local = [
      turn('ping', '第一轮', [fallbackEvent]),
      turn('ping', '第二轮', [errorEvent]),
    ]
    const backend = [turn('ping', '第一轮'), turn('ping', '第二轮')]

    const merged = carryLocalSystemEvents(local, backend)

    expect((merged[0]!.events[0] as { detail?: string }).detail).toBe('model_fallback')
    expect((merged[1]!.events[0] as { detail?: string }).detail).toBe('turn_error')
  })
})