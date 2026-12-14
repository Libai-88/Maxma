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

// R13：ChatTurn 定义已从 chat-events.ts 搬到 chatEvents/ui.ts，源文本断言跟着搬。
const typeFile = readFileSync(new URL('../src/types/chatEvents/ui.ts', import.meta.url), 'utf8')
const windowFile = readFileSync(new URL('../src/components/chat/ChatWindow.tsx', import.meta.url), 'utf8')
const eventsFile = readFileSync(new URL('../src/hooks/chat/turnEvents.ts', import.meta.url), 'utf8')

describe('cancelled turn', () => {
  test('ChatTurn 有 cancelled 字段', () => {
    expect(typeFile).toMatch(/cancelled\?:\s*boolean/)
  })

  test('done{cancelled:true} 会把它写到轮次上', () => {
    expect(eventsFile).toContain('donePayload.cancelled === true')
    expect(eventsFile).toContain('turnToFinalize.cancelled = true')
  })

  test('答案区渲染「已停止」标记（否则短回复会被误读成完整回答）', () => {
    expect(windowFile).toContain('data-slot="turn-cancelled"')
    expect(windowFile).toContain('已停止')
  })
})
