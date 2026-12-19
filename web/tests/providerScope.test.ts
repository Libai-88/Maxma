import { describe, expect, test } from 'bun:test'
import type { ProviderConfig } from '@/types'
import {
  buildModelScopeRows,
  filterModelScopeGroups,
  groupModelScopeRows,
} from '@/lib/providerScope'

function provider(id: string, overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id,
    provider_type: 'openai',
    label: id,
    api_key: '',
    base_url: 'https://api.example.com/v1',
    models: ['m1'],
    enabled: true,
    ...overrides,
  }
}

describe('模型范围纯函数', () => {
  test('跳过停用渠道，按 provider/model 去重并保留渠道标签', () => {
    const rows = buildModelScopeRows([
      provider('a', { label: '渠道A', models: ['m1', 'm2'] }),
      provider('disabled', { enabled: false, models: ['m3'] }),
      provider('b', { label: '渠道B', models: ['m1', 'm4'] }),
    ], [])

    expect(rows.map((row) => row.key)).toEqual(['a/m1', 'a/m2', 'b/m1', 'b/m4'])
    expect(rows[0]).toEqual({ key: 'a/m1', provider: 'a', model: 'm1', label: '渠道A' })
  })

  test('插件模型补在渠道之后，与已有渠道模型去重，缺省标签用模型名', () => {
    const rows = buildModelScopeRows(
      [provider('builtin', { models: ['m1'] })],
      [
        { provider: 'builtin', name: 'm1' },
        { provider: 'plugin', name: 'p1', displayName: '插件模型' },
        { provider: 'plugin', name: 'p2' },
      ],
    )

    expect(rows.map((row) => row.key)).toEqual(['builtin/m1', 'plugin/p1', 'plugin/p2'])
    expect(rows[1]?.label).toBe('插件模型')
    expect(rows[2]?.label).toBe('p2')
  })

  test('id 缺省时用 label 作为渠道标识', () => {
    const rows = buildModelScopeRows([provider('x', { id: undefined, label: '无 id 渠道', models: ['m1'] })], [])
    expect(rows[0]?.key).toBe('无 id 渠道/m1')
    expect(rows[0]?.provider).toBe('无 id 渠道')
  })

  test('按渠道分组，保持首次出现顺序与分组标签', () => {
    const groups = groupModelScopeRows(buildModelScopeRows([
      provider('a', { label: '渠道A', models: ['m1', 'm2'] }),
      provider('b', { label: '渠道B', models: ['m3'] }),
    ], []))

    expect(groups.map((group) => group.provider)).toEqual(['a', 'b'])
    expect(groups[0]?.label).toBe('渠道A')
    expect(groups[0]?.rows.map((row) => row.model)).toEqual(['m1', 'm2'])
  })

  test('查询为空返回原数组；命中按渠道/模型/标签过滤并丢弃空分组', () => {
    const groups = groupModelScopeRows(buildModelScopeRows([
      provider('a', { label: '渠道A', models: ['gpt', 'claude'] }),
      provider('b', { label: '渠道B', models: ['llama'] }),
    ], []))

    expect(filterModelScopeGroups(groups, '   ')).toBe(groups)
    const byModel = filterModelScopeGroups(groups, 'CLAUDE')
    expect(byModel.map((group) => group.provider)).toEqual(['a'])
    expect(byModel[0]?.rows.map((row) => row.model)).toEqual(['claude'])
    const byLabel = filterModelScopeGroups(groups, '渠道b')
    expect(byLabel.map((group) => group.provider)).toEqual(['b'])
    expect(filterModelScopeGroups(groups, '不存在')).toEqual([])
  })
})
