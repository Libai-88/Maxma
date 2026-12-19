/**
 * web/tests/sessionTabSignal.test.ts — 后台会话的状态标记。
 *
 * 真机复现（2026-12-10）：后台会话在流式中途断开，标签上只多了一个未读数，
 * 没有任何"断线/没答完"的标记；用户在别的会话里会以为后台还在跑。
 */

import { describe, expect, test } from 'bun:test'

import { sessionTabSignal } from '../src/lib/sessionTabSignal'

const base = { isStreaming: false, isAwaitingUser: false, disconnectedAt: null, failedTurnIndex: null }

describe('sessionTabSignal', () => {
  test('没有状态时不画点', () => {
    expect(sessionTabSignal(undefined)).toEqual({
      dotTone: null,
      dotLabel: null,
      statusLabel: null,
      titleSuffix: null,
    })
    expect(sessionTabSignal(base).dotTone).toBeNull()
  })

  test('新建会话首次连上前（disconnectedAt 仍是 null）不误报断线', () => {
    expect(sessionTabSignal({ ...base }).dotTone).toBeNull()
  })

  test('断线优先于"后台输出中"：断着还画输出中是假话', () => {
    const signal = sessionTabSignal({ ...base, isStreaming: true, disconnectedAt: 1_000 })
    expect(signal.dotLabel).toBe('连接已断开')
    expect(signal.statusLabel).toBe('已断开')
    expect(signal.titleSuffix).toContain('连接已断开')
  })

  test('断线给出标题提示（鼠标悬停能看到怎么办）', () => {
    const signal = sessionTabSignal({ ...base, disconnectedAt: 1_000 })
    expect(signal.dotTone).toBe('error')
    expect(signal.titleSuffix).toContain('手动重连')
  })

  test('流式中/等待审批各自有点', () => {
    expect(sessionTabSignal({ ...base, isStreaming: true }).dotLabel).toBe('后台输出中')
    expect(sessionTabSignal({ ...base, isAwaitingUser: true }).dotLabel).toBe('等待审批')
    expect(sessionTabSignal({ ...base, isStreaming: true }).statusLabel).toBe('生成中')
    expect(sessionTabSignal({ ...base, isAwaitingUser: true }).statusLabel).toBe('待确认')
  })

  test('有未完成轮次（模型报错/中断）也有标记，并说明可重试', () => {
    const signal = sessionTabSignal({ ...base, failedTurnIndex: 2 })
    expect(signal.dotLabel).toBe('有未完成的回复')
    expect(signal.statusLabel).toBe('待重试')
    expect(signal.titleSuffix).toContain('可重试')
  })
})
