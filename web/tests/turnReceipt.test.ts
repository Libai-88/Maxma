import { describe, expect, test } from 'bun:test'

import {
  buildTurnReceipt,
  formatTokenCount,
  formatTurnDuration,
  turnModelLabel,
} from '../src/lib/turnReceipt'
import type { TurnUsage } from '../src/types'

function usage(overrides: Partial<TurnUsage> = {}): TurnUsage {
  return {
    provider: 'magpie',
    model: 'group/never-stuck',
    inputTokens: 316,
    outputTokens: 95,
    cacheReadTokens: 38_500,
    cacheWriteTokens: null,
    durationMs: 42_500,
    cacheStatus: 'observed',
    priceStatus: null,
    requests: 2,
    warmCalls: 0,
    ...overrides,
  }
}

describe('回合落款', () => {
  test('摘要只留短模型名，明细保留完整渠道与请求信息', () => {
    const receipt = buildTurnReceipt(usage())
    expect(receipt.model).toBe('never-stuck')
    expect(receipt.headline).toEqual(['never-stuck', '42.5s', '入 316', '出 95'])
    expect(receipt.rows).toContainEqual({ label: '模型', value: 'magpie / group/never-stuck' })
    expect(receipt.rows).toContainEqual({ label: '请求', value: '2 次' })
    expect(receipt.rows).toContainEqual({ label: '末次耗时', value: '42.5s' })
    expect(receipt.note).toBeNull()
    expect(receipt.ariaLabel).toContain('缓存读 38.5K tokens')
  })

  test('渠道没上报 token 时略去假数据并说明原因', () => {
    const receipt = buildTurnReceipt(usage({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: null,
      cacheStatus: 'unknown',
      requests: 1,
    }))
    expect(receipt.tokensReported).toBe(false)
    expect(receipt.headline).toEqual(['never-stuck', '42.5s'])
    expect(receipt.rows.some((row) => row.label === '输入')).toBe(false)
    expect(receipt.note).toBe('该渠道未上报 token 用量。')
  })

  test('缓存状态未知但 tokens 正常时，单独提示缓存未观测', () => {
    const receipt = buildTurnReceipt(usage({ cacheReadTokens: null, cacheStatus: 'unknown' }))
    expect(receipt.note).toBe('缓存命中情况未观测。')
  })

  test('模型缺失时依次回退到渠道和本轮', () => {
    expect(turnModelLabel({ provider: 'magpie', model: null })).toBe('magpie')
    expect(turnModelLabel({ provider: null, model: null })).toBe('本轮')
  })

  test('token 与耗时的边界值可读', () => {
    expect(formatTokenCount(null)).toBe('—')
    expect(formatTokenCount(999)).toBe('999')
    expect(formatTokenCount(1_500)).toBe('1.5K')
    expect(formatTokenCount(1_250_000)).toBe('1.25M')
    expect(formatTurnDuration(842)).toBe('842ms')
    expect(formatTurnDuration(65_000)).toBe('1m 05s')
    expect(formatTurnDuration(null)).toBeNull()
  })
})
