/**
 * web/tests/foreignTurn.test.ts — 另一个窗口在生成时的识别。
 *
 * 真机复现（2026-12-10，两个窗口同一会话）：窗口 A 生成时，窗口 B 收到 token
 * 却没有 currentTurn，界面完全空闲；用户以为没在跑就点了发送，后端回 BUSY，
 * 而旧版把 BUSY 广播给整个会话，窗口 A 那一轮当场被终结（回答丢失）。
 */

import { describe, expect, test } from 'bun:test'

import { foreignTurnTransition } from '../src/lib/foreignTurn'

describe('foreignTurnTransition', () => {
  test('本地没有 currentTurn 却收到 token → 标记为"别的窗口在生成"', () => {
    expect(foreignTurnTransition('token', false)).toBe('start')
    expect(foreignTurnTransition('thinking_delta', false)).toBe('start')
    expect(foreignTurnTransition('tool_start', false)).toBe('start')
  })

  test('本地自己在跑时不误判', () => {
    expect(foreignTurnTransition('token', true)).toBeNull()
    expect(foreignTurnTransition('done', true)).toBeNull()
  })

  test('done/error 结束"别的窗口在生成"的标记', () => {
    expect(foreignTurnTransition('done', false)).toBe('stop')
    expect(foreignTurnTransition('error', false)).toBe('stop')
  })

  test('其它事件类型不改变状态（心跳/用量/目标等）', () => {
    for (const type of ['session', 'usage', 'goal_updated', 'hello', 'pong']) {
      expect(foreignTurnTransition(type, false)).toBeNull()
    }
  })
})
