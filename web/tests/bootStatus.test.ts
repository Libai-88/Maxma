/**
 * web/tests/bootStatus.test.ts — 启动等待文案。
 *
 * 事故形状：`waitForBackend` 最多重试 45×2s = 90 秒，而引导页全程只有一句
 * 「正在连接后端服务」。端口被另一个实例占住时，用户看到的就是 90 秒静止画面，
 * 分不清「在重试」和「已经死了」。
 */

import { describe, expect, test } from 'bun:test'

import { BOOT_HINT_AFTER_MS, bootHintText, bootStatusText } from '../src/lib/bootStatus'

describe('bootStatusText', () => {
  test('显示次数与已等秒数', () => {
    expect(bootStatusText(3, 45, 4_000)).toBe('正在连接后端服务 · 第 3/45 次 · 4 秒')
  })

  test('第一次尝试就是 1/45，不是 0/45', () => {
    expect(bootStatusText(1, 45, 0)).toContain('第 1/45 次')
  })

  test('次数被夹在合法区间（越界的 attempt 不会写出 47/45）', () => {
    expect(bootStatusText(47, 45, 0)).toContain('第 45/45 次')
    expect(bootStatusText(0, 45, 0)).toContain('第 1/45 次')
    expect(bootStatusText(1, 0, 0)).toContain('/1 次')
  })

  test('毫秒向下取整，不出现小数秒', () => {
    expect(bootStatusText(2, 45, 1_999)).toContain('1 秒')
  })
})

describe('bootHintText', () => {
  test('15 秒之前保持安静', () => {
    expect(bootHintText(0)).toBeNull()
    expect(bootHintText(BOOT_HINT_AFTER_MS - 1)).toBeNull()
  })

  test('15 秒之后给出可执行的排查路径', () => {
    const hint = bootHintText(BOOT_HINT_AFTER_MS)
    expect(hint).toBeTruthy()
    expect(hint).toContain('端口')
    expect(hint).toContain('diagnostics.jsonl')
  })
})
