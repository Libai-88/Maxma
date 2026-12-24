import { describe, expect, test } from 'bun:test'

import { createMaterialsApi } from '../src/api/materials'

describe('材料 API', () => {
  test('addMaterial 向指定会话提交正文、标题和来源', async () => {
    const calls: Array<{ url: string; options?: RequestInit }> = []
    const created = {
      material: { id: 'mat_new', sessionId: '会话/一', kind: 'text' as const, title: '网页摘录', summary: '', source: 'https://example.org/a#b', bytes: 15, createdAt: 123 },
    }
    const api = createMaterialsApi(async <T>(url: string, options?: RequestInit) => {
      calls.push({ url, options })
      return created as T
    })
    const draft = { kind: 'text' as const, title: '网页摘录', source: 'https://example.org/a#b', content: '首行\n  缩进' }

    expect(await api.addMaterial('会话/一', draft)).toBe(created)
    expect(calls).toEqual([{
      url: '/materials?session_id=%E4%BC%9A%E8%AF%9D%2F%E4%B8%80',
      options: { method: 'POST', body: JSON.stringify(draft) },
    }])
  })

  test('listMaterials 拼接 session、kind、limit 与分页游标', async () => {
    const calls: string[] = []
    const page = { materials: [], nextCursor: '123:mat_next' }
    const api = createMaterialsApi(async <T>(url: string) => {
      calls.push(url)
      return page as T
    })

    expect(await api.listMaterials('会话/一', { kind: 'image', limit: 50, before: '456:mat_prev' })).toBe(page)
    expect(calls).toEqual(['/materials?session_id=%E4%BC%9A%E8%AF%9D%2F%E4%B8%80&kind=image&limit=50&before=456%3Amat_prev'])
  })

  test('getMaterial 与 deleteMaterial 对 id 做 URL 编码', async () => {
    const calls: Array<{ url: string; options?: RequestInit }> = []
    const detail = { material: { id: 'mat/a?b' } }
    const deleted = { ok: true, deleted: true }
    const api = createMaterialsApi(async <T>(url: string, options?: RequestInit) => {
      calls.push({ url, options })
      return (options?.method === 'DELETE' ? deleted : detail) as T
    })

    expect(await api.getMaterial('session 1', 'mat/a?b')).toMatchObject(detail)
    expect(await api.deleteMaterial('session 1', 'mat/a?b')).toBe(deleted)

    expect(calls[0]!.url).toBe('/materials/mat%2Fa%3Fb?session_id=session%201')
    expect(calls[0]!.options).toBeUndefined()
    expect(calls[1]!.url).toBe('/materials/mat%2Fa%3Fb?session_id=session%201')
    expect(calls[1]!.options).toEqual({ method: 'DELETE' })
  })

  test('省略筛选参数时只发送 session_id', async () => {
    let url = ''
    const api = createMaterialsApi(async <T>(nextUrl: string) => {
      url = nextUrl
      return { materials: [], nextCursor: null } as T
    })

    await api.listMaterials('session-1')

    expect(url).toBe('/materials?session_id=session-1')
  })
})
