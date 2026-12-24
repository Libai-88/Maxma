import { describe, expect, test } from 'bun:test'
import { parseToolReceipt } from '../src/lib/objectReferences'
import { backendMessagesToTurns } from '../src/hooks/chatTurns'
import { request } from '../src/api'
import { handleTurnEvent } from '../src/hooks/chat/turnEvents'
import { toolToStep } from '../src/components/chat/ChatTurnParts'
import type { ChatTurn, ToolCall } from '../src/types'
import type { SessionChannel } from '../src/stores/chat'

describe('工具对象引用回执', () => {
  test('解析材料、对象和摘要，清理重复及非法 ID', () => {
    const summary = { id: 'o1', kind: 'deck', title: '季度报告', revision: 0 }
    expect(parseToolReceipt({
      runId: 'run-1',
      materialIds: [' m1 ', 'm1', '', null, 3],
      objectIds: ['o1', 'o1'],
      objectSummaries: [summary, null, { objectId: 'o2', title: '画布' }],
    })).toEqual({
      runId: 'run-1',
      references: [
        { kind: 'material', id: 'm1' },
        { kind: 'object', id: 'o1', summary },
        { kind: 'object', id: 'o2', summary: { objectId: 'o2', title: '画布' } },
      ],
    })
  })

  test('顶层 run_id 优先，兼容 camelCase 与旧 snake_case 工具数据', () => {
    expect(parseToolReceipt({ runId: 'nested' }, 'top')).toEqual({ runId: 'top', references: [] })
    expect(parseToolReceipt(undefined, 'run')).toEqual({ runId: 'run', references: [] })
    expect(parseToolReceipt({ run_id: 'legacy-run', material_ids: ['legacy-material'], object_ids: ['legacy-object'], object_summaries: [{ object_id: 'legacy-object', title: '旧画布' }] })).toEqual({
      runId: 'legacy-run',
      references: [
        { kind: 'material', id: 'legacy-material' },
        { kind: 'object', id: 'legacy-object', summary: { object_id: 'legacy-object', title: '旧画布' } },
      ],
    })
    expect(parseToolReceipt(undefined)).toBeUndefined()
    expect(parseToolReceipt({ results: [], objectIds: 1, objectSummaries: [null, {}] })).toBeUndefined()
  })

  test('实时回执按调用 ID 消费、通知材料刷新并传入工具步骤', () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const originalChannel = Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel')
    const notifications: Event[] = []
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { dispatchEvent: (event: Event) => notifications.push(event) } })
    Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined })
    try {
      const tool: ToolCall = { kind: 'tool', callId: 'call', name: 'material_add', input: '{}', output: null, elapsed: null, status: 'running' }
      const other: ToolCall = { ...tool, callId: 'other' }
      const turn: ChatTurn = { id: 'turn', userMessage: '', refs: [], events: [tool, other], finalAnswer: null }
      const channel = { currentTurn: turn } as SessionChannel
      const data = { materialIds: ['m1'], objectIds: ['o1'], diff: 'patch' }
      handleTurnEvent('session', { type: 'tool_end', payload: {
        tool_name: 'material_add', tool_call_id: 'call', output: '完成', elapsed: 1, tool_data: data, run_id: 'run',
      } }, channel)
      expect(tool.status).toBe('done')
      expect(other.status).toBe('running')
      expect(tool.toolData).toEqual(data)
      expect(tool.receipt?.runId).toBe('run')
      expect(notifications).toHaveLength(1)
      expect((notifications[0] as CustomEvent).detail).toBe('session')
      expect(toolToStep(tool, 'turn', 0)).toMatchObject({ receipt: tool.receipt, patch: 'patch', toolData: data })
      expect(toolToStep({ ...tool, receipt: undefined }, 'turn', 0).receipt?.references).toHaveLength(2)
    } finally {
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
      else Reflect.deleteProperty(globalThis, 'window')
      if (originalChannel) Object.defineProperty(globalThis, 'BroadcastChannel', originalChannel)
      else Reflect.deleteProperty(globalThis, 'BroadcastChannel')
    }
  })

  test('历史重建为配对与孤立工具调用恢复回执并保留原始数据', () => {
    const data = { materialIds: ['m1'], objectIds: ['o1'], diff: 'patch' }
    const [turn] = backendMessagesToTurns('session', [
      { role: 'human', content: '生成报告' },
      { role: 'assistant', content: '', blocks: [{ type: 'toolCall', id: 'call', name: 'deck' }] },
      { role: 'toolResult', content: '完成', tool_call_id: 'call', tool_data: data, run_id: 'run' },
      { role: 'toolResult', content: '保存', tool_name: 'material_add', tool_data: data },
    ])
    for (const event of turn!.events) {
      expect(event.kind).toBe('tool')
      if (event.kind !== 'tool') continue
      expect(event.toolData).toEqual(data)
      expect(event.receipt?.references).toHaveLength(2)
    }
    const paired = turn!.events[0]
    expect(paired?.kind === 'tool' && paired.receipt?.runId).toBe('run')
  })
})

describe('API 冲突回执', () => {
  test('409 透传 currentRevision，保留 status、body 和业务消息', async () => {
    const originalFetch = globalThis.fetch
    const body = { error: { code: 'REVISION_CONFLICT', message: '版本冲突', currentRevision: 0 } }
    globalThis.fetch = (async (input) => {
      if (String(input).endsWith('/auth/token')) return Response.json({ token: '' })
      return Response.json(body, { status: 409 })
    }) as typeof fetch
    try {
      await expect(request('/objects/o1')).rejects.toMatchObject({
        message: '版本冲突', status: 409, body, currentRevision: 0,
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
