/**
 * 分批投影：一次工具调用带多页，面板仍然逐页亮出来。
 */
import { describe, expect, test } from 'bun:test'

import { chunkDeckOperations } from '@/lib/deckChunks'

describe('演示操作分批', () => {
  test('开新页的操作各自成批，保证每页单独亮起来', () => {
    const chunks = chunkDeckOperations([
      { op: 'add_slide', layout: 'cover', title: '封面' },
      { op: 'add_slide', layout: 'stats', title: '数字' },
      { op: 'add_slide', layout: 'closing', title: '收尾' },
    ])
    expect(chunks).toHaveLength(3)
    expect(chunks.every((chunk) => chunk.length === 1)).toBe(true)
  })

  test('同一页的补充操作并进当前批，最多 N 条', () => {
    const chunks = chunkDeckOperations([
      { op: 'add_slide', layout: 'title-bullets', title: '要点' },
      { op: 'add_icon', slideId: 's1', icon: 'trending-up' },
      { op: 'add_table', slideId: 's1', rows: [['a']] },
    ])
    expect(chunks).toHaveLength(2)
    expect(chunks[0]).toHaveLength(2)
    expect(chunks[1]).toHaveLength(1)
  })

  test('不改动顺序，也不丢操作', () => {
    const operations = [
      { op: 'add_slide', title: 'A' },
      { op: 'add_icon', slideId: 'a' },
      { op: 'add_icon', slideId: 'b' },
      { op: 'add_slide', title: 'B' },
      { op: 'update_slide', slideId: 'b' },
    ]
    const chunks = chunkDeckOperations(operations)
    expect(chunks.flat()).toEqual(operations)
    expect(chunks.map((chunk) => chunk.length)).toEqual([2, 1, 2])
  })

  test('空列表返回空批；脏项不会被静默吞掉', () => {
    expect(chunkDeckOperations([])).toEqual([])
    const chunks = chunkDeckOperations([null, { op: 'set_theme', themeId: 'ink' }])
    expect(chunks.flat()).toHaveLength(2)
  })
})
