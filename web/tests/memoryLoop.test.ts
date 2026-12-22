import { describe, expect, test } from 'bun:test'

import { experienceMemoryContent, missingExperienceMemories } from '../src/lib/memoryLoop.ts'

describe('创作经验记忆闭环', () => {
  test('正文带创作面与标题前缀，长文本截断', () => {
    expect(experienceMemoryContent('deck', '季度汇报', '封面先给结论')).toBe('[演示 · 季度汇报] 封面先给结论')
    expect(experienceMemoryContent('canvas', '  ', '标题留白')).toBe('[画布 · 未命名] 标题留白')
    const long = experienceMemoryContent('deck', '标题'.repeat(30), '要'.repeat(320))
    expect(long.startsWith('[演示 · ')).toBe(true)
    expect(long).not.toContain('要'.repeat(301))
  })

  test('过滤已存在、重复与空白经验', () => {
    const existing = [experienceMemoryContent('deck', '季度汇报', '封面先给结论')]
    const pending = missingExperienceMemories(
      ['封面先给结论', '封面先给结论', '图表用单色', '   '],
      'deck',
      '季度汇报',
      existing,
    )
    expect(pending).toEqual([experienceMemoryContent('deck', '季度汇报', '图表用单色')])
  })

  test('同一经验换个文档标题不误判为已存在', () => {
    const pending = missingExperienceMemories(
      ['封面先给结论'],
      'deck',
      '月度复盘',
      [experienceMemoryContent('deck', '季度汇报', '封面先给结论')],
    )
    expect(pending).toHaveLength(1)
  })
})
