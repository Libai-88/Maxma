/**
 * web/tests/cancelledTurn.test.ts — 被停止的轮次要看得出来。
 *
 * 真机（2026-12-10，本地假模型 + 两个窗口）：
 *  - 自己点 Stop：provider 流被真的中止（stub 收到 cancel），保留 4 个字，
 *    但界面显示得像"模型只回了 4 个字"，没有任何"已停止"标记。
 *  - 另一个窗口发 cancel：同样中止，两个窗口拿到的半句长度还不一致（4 vs 5 字）。
 */

import { describe, expect, test } from 'bun:test'

import { readFileSync } from 'node:fs'
import { readTurnReply } from '../src/components/chat/GenerationFeedback'
import type { ChatTurn } from '../src/types'

// R13：ChatTurn 定义已从 chat-events.ts 搬到 chatEvents/ui.ts，源文本断言跟着搬。
const typeFile = readFileSync(new URL('../src/types/chatEvents/ui.ts', import.meta.url), 'utf8')
const eventsFile = readFileSync(new URL('../src/hooks/chat/turnEvents.ts', import.meta.url), 'utf8')

describe('cancelled turn', () => {
  test('ChatTurn 有 cancelled 字段', () => {
    expect(typeFile).toMatch(/cancelled\?:\s*boolean/)
  })

  test('done{cancelled:true} 会把它写到轮次上', () => {
    expect(eventsFile).toContain('donePayload.cancelled === true')
    expect(eventsFile).toContain('turnToFinalize.cancelled = true')
  })

  test('已停止轮次保留已收到的正文并返回停止提示', () => {
    const turn: ChatTurn = {
      id: 'turn', userMessage: '问题', refs: [], cancelled: true, finalAnswer: null,
      events: [
        { kind: 'thinking', tokens: '思考', done: true, becameAnswer: false },
        { kind: 'thinking', tokens: '收到的半句', done: true, becameAnswer: true },
      ],
    }
    expect(readTurnReply(turn)).toEqual({ body: '收到的半句', label: '已停止。' })
    expect(readTurnReply({ ...turn, events: [] })).toEqual({ body: null, label: '已停止。' })
  })
})
