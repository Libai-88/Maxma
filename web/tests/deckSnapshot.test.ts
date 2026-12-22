/**
 * 视觉审阅截图选择：页索引过滤、去重与单次上限。
 */
import { describe, expect, test } from 'bun:test'

import { selectSnapshotIndexes } from '@/lib/deckSnapshot'

describe('视觉审阅页选择', () => {
  test('默认取前 4 页，忽略越界与重复', () => {
    expect(selectSnapshotIndexes(undefined, 10)).toEqual([0, 1, 2, 3])
    expect(selectSnapshotIndexes([2, 2, 9, -1, 1], 4)).toEqual([2, 1])
    expect(selectSnapshotIndexes(['3', 'x'], 5)).toEqual([3])
  })

  test('最多返回 6 页，且不超过文档页数', () => {
    expect(selectSnapshotIndexes([0, 1, 2, 3, 4, 5, 6], 8)).toEqual([0, 1, 2, 3, 4, 5])
    expect(selectSnapshotIndexes(undefined, 2)).toEqual([0, 1])
  })
})
