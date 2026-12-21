/** mergeActivityRecords 的纯函数行为：合并、上限、保序。 */
import { describe, expect, test } from 'bun:test'

import { mergeActivityRecords } from '@/stores/activity'
import type { ActivityRecord } from '@/types'

function rec(i: number): ActivityRecord {
    return {
      timestamp: new Date(i).toISOString(),
      event_type: 'tool',
      session_id: 's1',
      message: `msg-${i}`,
    } as unknown as ActivityRecord
}

describe('mergeActivityRecords', () => {
  test('缓冲追加到已有记录之后，保持顺序', () => {
    const prev = [rec(1), rec(2)]
    const merged = mergeActivityRecords(prev, [rec(3), rec(4)])
    expect(merged.map((r) => r.message)).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4'])
  })

  test('超过 500 条保留最新 500 条', () => {
    const prev = Array.from({ length: 400 }, (_, i) => rec(i))
    const pending = Array.from({ length: 200 }, (_, i) => rec(1000 + i))
    const merged = mergeActivityRecords(prev, pending)
    expect(merged.length).toBe(500)
    // 400 旧 + 200 新 = 600，截断保留后 500 条：从旧数组第 100 条开始
    expect(merged[0]!.message).toBe('msg-100')
    expect(merged.at(-1)!.message).toBe('msg-1199')
  })

  test('空缓冲不改变原数组', () => {
    const prev = [rec(1)]
    expect(mergeActivityRecords(prev, [])).toBe(prev)
  })

  test('加载过历史后可传入更大上限，不再按 500 截断', () => {
    const prev = Array.from({ length: 600 }, (_, i) => rec(i))
    const merged = mergeActivityRecords(prev, [rec(2000)], 2500)
    expect(merged.length).toBe(601)
    expect(merged.at(-1)!.message).toBe('msg-2000')
  })
})
