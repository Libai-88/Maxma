import { describe, expect, test } from 'bun:test'

import { groupTurnActivity, summarizeActivity } from '../src/lib/turnActivity.ts'
import type { ThinkingBlock, ToolCall, TurnEvent } from '../src/types/chatEvents/ui.ts'

function thinking(tokens: string, extra: Partial<ThinkingBlock> = {}): ThinkingBlock {
  return {
    kind: 'thinking',
    tokens,
    done: true,
    becameAnswer: false,
    ...extra,
  }
}

function tool(name: string, extra: Partial<ToolCall> = {}): ToolCall {
  return {
    kind: 'tool',
    name,
    input: '{}',
    output: '',
    elapsed: 0.1,
    status: 'done',
    ...extra,
  }
}

describe('对话活动归组', () => {
  test('相邻思考与工具合并，交互和系统事件切断分组', () => {
    const events: TurnEvent[] = [
      thinking('先看目录'),
      tool('ls'),
      thinking('再读文件'),
      tool('read'),
      tool('ask_user', { interaction: {
        question: '继续吗？',
        mode: 'confirm',
        options: ['继续'],
        interactionId: 'i-1',
        submitted: false,
      } }),
      tool('edit'),
      { kind: 'system', content: '上下文已压缩', timestamp: 1 },
      tool('bash'),
    ]
    const groups = groupTurnActivity(events)
    expect(groups.map((group) => group.items.map((item) => item.kind))).toEqual([
      ['thinking', 'tool', 'thinking', 'tool'],
      ['tool'],
      ['tool'],
    ])
  })

  test('审批通过后的工具留在活动归组，待处理审批交给停靠区', () => {
    const pendingApproval = tool('powershell', { interaction: {
      question: '允许执行？',
      mode: 'approval',
      options: [],
      interactionId: 'approval-pending',
      submitted: false,
    } })
    const resolvedApproval = tool('powershell', { interaction: {
      question: '允许执行？',
      mode: 'approval',
      options: [],
      interactionId: 'approval-done',
      submitted: true,
      responded: 'yes',
    } })

    expect(groupTurnActivity([thinking('准备'), pendingApproval]).map((group) => group.items.map((item) => item.kind))).toEqual([
      ['thinking'],
    ])
    expect(groupTurnActivity([thinking('准备'), resolvedApproval, tool('read')]).map((group) => group.items.map((item) => item.kind))).toEqual([
      ['thinking'],
      ['tool', 'tool'],
    ])
  })

  test('最终回答与隐藏思考不进入活动组，已消费的推理仍可展开查看', () => {
    const events: TurnEvent[] = [
      thinking('工具前推理', { consumed: true }),
      tool('read'),
      thinking('这是最终回答', { becameAnswer: true }),
    ]
    expect(groupTurnActivity(events).map((group) => group.items.length)).toEqual([2])
    expect(groupTurnActivity(events, { hideThinking: true })[0].items.map((item) => item.kind)).toEqual(['tool'])
  })

  test('空完成思考不占位置，运行中的空思考保留', () => {
    const events: TurnEvent[] = [
      thinking('', { done: true }),
      thinking('', { done: false }),
      tool('read'),
    ]
    expect(groupTurnActivity(events)[0].items.map((item) => item.kind)).toEqual(['thinking', 'tool'])
  })

  test('摘要去重并保留动作顺序', () => {
    const events: TurnEvent[] = [
      thinking('想'),
      tool('read'),
      tool('grep'),
      tool('read'),
      tool('edit'),
      tool('bash'),
    ]
    const items = groupTurnActivity(events)[0].items
    expect(summarizeActivity(items)).toBe('思考 · 读取 · 搜索 · 编辑 +1')
    expect(summarizeActivity(items, 6)).toBe('思考 · 读取 · 搜索 · 编辑 · 运行')
  })
})
