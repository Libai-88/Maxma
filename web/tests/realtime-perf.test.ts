import { describe, expect, test } from 'bun:test'

import { formatCacheUsage, formatCount, formatMs } from '../src/components/settings/realtimePerfFormat'

describe('实时性能看板格式化', () => {
  test('缓存字段缺失显示「渠道未返回」而不是 0', () => {
    expect(formatCacheUsage(null)).toBe('渠道未返回')
    expect(formatCacheUsage({ at: 1, kind: 'llm', cachedTokens: null })).toBe('渠道未返回')
    expect(formatCacheUsage({ at: 1, kind: 'llm', cachedTokens: 0, promptTokens: 1000 })).toBe('0 / 1000 tokens（0%）')
    expect(formatCacheUsage({ at: 1, kind: 'llm', cachedTokens: 640, promptTokens: 1000 })).toBe('640 / 1000 tokens（64%）')
    expect(formatCacheUsage({ at: 1, kind: 'llm', cachedTokens: 64 })).toBe('64 tokens')
  })

  test('耗时与计数空值安全降级', () => {
    expect(formatMs(123.4)).toBe('123 ms')
    expect(formatMs(null)).toBe('—')
    expect(formatMs(undefined)).toBe('—')
    expect(formatCount(0)).toBe('0 次')
    expect(formatCount(null)).toBe('—')
  })
})
