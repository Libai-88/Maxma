import { describe, expect, test } from 'bun:test'

import { taskRunReceiptSummary, taskRunReceiptsFromTurns } from '../src/lib/taskRunReceipts'
import { parseToolReceipt } from '../src/lib/objectReferences'
import type { ChatTurn } from '../src/types'

function toolTurn(id: string, runId: string | undefined, toolData: Record<string, unknown>): ChatTurn {
  return {
    id,
    userMessage: '制作交付物',
    refs: [],
    finalAnswer: null,
    events: [{
      kind: 'tool',
      callId: id,
      name: 'deck',
      input: '{}',
      output: '完成',
      elapsed: 1,
      status: 'done',
      toolData,
      ...(parseToolReceipt(toolData, runId) ? { receipt: parseToolReceipt(toolData, runId) } : {}),
    }],
  }
}

describe('任务中心运行回执', () => {
  test('从真实工具步骤合并同一运行的材料和 Deck/Canvas 对象引用', () => {
    const turns = [
      toolTurn('call-1', 'run-1', { materialIds: ['m1'], objectIds: ['deck-1'] }),
      toolTurn('call-2', 'run-1', { materialIds: ['m1', 'm2'], objectSummaries: [{ id: 'canvas-1', kind: 'canvas', dataUrl: 'data:image/png;base64,ZmFrZQ==' }] }),
    ]
    const receipts = taskRunReceiptsFromTurns(turns)
    expect(receipts).toEqual([{
      runId: 'run-1',
      references: [
        { kind: 'material', id: 'm1' },
        { kind: 'object', id: 'deck-1' },
        { kind: 'material', id: 'm2' },
        { kind: 'object', id: 'canvas-1' },
      ],
    }])
    expect(taskRunReceiptSummary(receipts)).toContain('运行 run-1')
    expect(taskRunReceiptSummary(receipts)).toContain('材料 2 份')
    expect(taskRunReceiptSummary(receipts)).toContain('deck-1、canvas-1')
    expect(JSON.stringify(receipts)).not.toContain('base64')
    expect(JSON.stringify(receipts)).not.toContain('data:image')
  })

  test('旧工具数据没有 runId 时仍投影对象引用', () => {
    const receipts = taskRunReceiptsFromTurns([
      toolTurn('legacy-call', undefined, { material_ids: ['legacy-m'], object_ids: ['legacy-o'] }),
    ])
    expect(receipts).toEqual([{
      references: [
        { kind: 'material', id: 'legacy-m' },
        { kind: 'object', id: 'legacy-o' },
      ],
    }])
    expect(taskRunReceiptSummary(receipts)).toBe('材料 1 份 · 对象 legacy-o')
  })
})
