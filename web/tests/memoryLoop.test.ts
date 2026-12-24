import { describe, expect, test } from 'bun:test'

import { experienceMemoryContent, missingExperienceMemories, saveExperienceMemories } from '../src/lib/memoryLoop.ts'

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

  test('同一批同 key 版本只保留较长的新结论', () => {
    const pending = missingExperienceMemories(
      ['结论先行', '结论先行并补充关键数字'],
      'deck',
      '季度汇报',
      [],
    )
    expect(pending).toEqual([experienceMemoryContent('deck', '季度汇报', '结论先行并补充关键数字')])
  })

  test('首次写入、重复确认与版本更新返回准确回执', async () => {
    const originalFetch = globalThis.fetch
    const records: Array<{ id: string; content: string; category: string }> = []
    const methods: string[] = []
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      methods.push(method)
      if (url.pathname.endsWith('/auth/token')) {
        return new Response(JSON.stringify({ token: 'memory-loop-test' }), { status: 200 })
      }
      if (url.pathname.endsWith('/memory') && method === 'GET') {
        return new Response(JSON.stringify(records), { status: 200 })
      }
      if (url.pathname.endsWith('/memory') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { content: string; category: string }
        records.push({ id: `memory-${records.length + 1}`, ...body })
        return new Response(JSON.stringify(records.at(-1)), { status: 201 })
      }
      if (url.pathname.includes('/memory/') && method === 'PUT') {
        const id = decodeURIComponent(url.pathname.split('/').at(-1) ?? '')
        const body = JSON.parse(String(init?.body)) as { content: string; category: string }
        const record = records.find((item) => item.id === id)
        if (!record) return new Response(JSON.stringify({ detail: 'missing' }), { status: 404 })
        record.content = body.content
        record.category = body.category
        return new Response(JSON.stringify({ status: 'updated', id }), { status: 200 })
      }
      return new Response(JSON.stringify({ detail: 'unexpected request' }), { status: 500 })
    }) as typeof globalThis.fetch
    try {
      const first = await saveExperienceMemories('deck', '季度汇报', ['结论先行'])
      expect(first).toEqual({ added: 1, updated: 0, skipped: 0 })

      const repeated = await saveExperienceMemories('deck', '季度汇报', ['结论先行'])
      expect(repeated).toEqual({ added: 0, updated: 0, skipped: 1 })

      const revised = await saveExperienceMemories('deck', '季度汇报', ['结论先行并补充关键数字'])
      expect(revised).toEqual({ added: 0, updated: 1, skipped: 0 })
      expect(records).toHaveLength(1)
      expect(records[0]?.content).toContain('并补充关键数字')
      expect(methods.filter((method) => method === 'POST')).toHaveLength(1)
      expect(methods.filter((method) => method === 'PUT')).toHaveLength(1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
