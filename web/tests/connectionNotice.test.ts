/**
 * web/tests/connectionNotice.test.ts — 断线提示与重连预算。
 *
 * 真机复现（2026-12-10）：停掉后端 26 秒，空会话界面**零提示**——只有输入框
 * 变灰和一句「WS 未连接」；`reconnectAttempts` 也卡在 1，因为每次重连都先跑
 * 一次 90 秒的 waitForBackend。
 */

import { describe, expect, test } from 'bun:test'

import {
  connectionElapsedSeconds,
  connectionNotice,
  reconnectHealthBudget,
} from '../src/lib/connectionNotice'

describe('connectionNotice', () => {
  test('连着的时候什么都不显示', () => {
    const notice = connectionNotice({ connected: true, attempts: 3, disconnectedAt: null, now: 0, exhausted: false })
    expect(notice.visible).toBe(false)
  })

  test('断开中：给出第几次尝试与已等秒数', () => {
    const notice = connectionNotice({ connected: false, attempts: 2, disconnectedAt: 1_000, now: 6_000, exhausted: false })
    expect(notice.visible).toBe(true)
    expect(notice.text).toContain('第 3 次尝试中')
    expect(notice.text).toContain('已等 5 秒')
    expect(notice.canRetry).toBe(true)
  })

  test('还没开始重连时说「正在重连」，不说「第 1 次」以外的假进度', () => {
    const notice = connectionNotice({ connected: false, attempts: 0, disconnectedAt: null, now: 0, exhausted: false })
    expect(notice.text).toContain('正在重连')
    expect(notice.text).not.toContain('已等')
  })

  test('放弃自动重连：文案变化且仍可手动重连', () => {
    const notice = connectionNotice({ connected: false, attempts: 20, disconnectedAt: 0, now: 30_000, exhausted: true })
    expect(notice.text).toContain('自动重连已放弃')
    expect(notice.text).toContain('已等 30 秒')
    expect(notice.canRetry).toBe(true)
  })

  test('不知道断开时刻时不显示「已等 0 秒」这种噪音', () => {
    expect(connectionElapsedSeconds(null, 12345)).toBe(0)
    expect(connectionNotice({ connected: false, attempts: 1, disconnectedAt: null, now: 9_999, exhausted: false }).text).not.toContain('已等')
  })
})

describe('reconnectHealthBudget', () => {
  test('首次连接允许长等（桌面壳可能先起窗口后起后端）', () => {
    expect(reconnectHealthBudget(0)).toEqual({ maxAttempts: 45, intervalMs: 2000 })
  })

  test('重连必须短等：否则 attempts 90 秒不前进，进度与「放弃」都到不了', () => {
    const budget = reconnectHealthBudget(1)
    expect(budget.maxAttempts).toBeLessThanOrEqual(5)
    expect(budget.maxAttempts * budget.intervalMs).toBeLessThanOrEqual(5_000)
  })
})
