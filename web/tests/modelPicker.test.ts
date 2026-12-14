import { describe, expect, test } from 'bun:test'

import type { ModelOption } from '../src/lib/modelOptions.ts'
import {
  CHANNEL_EXPAND_LIMIT,
  ambiguousLabels,
  buildPickerSections,
  filterModelOptions,
  flattenPickerRows,
  groupModelOptions,
} from '../src/lib/modelPicker.ts'

function opt(group: string, label: string, value = `${group}::${label}`): ModelOption {
  return { value, label, group }
}

const options: ModelOption[] = [
  opt('Magpie 网关', 'loomy/spark-x2.6'),
  opt('Magpie 网关', 'auto/glm-5.4'),
  opt('Spark X2.6 直连', 'spark-x2.6'),
  opt('Kilo 免费池', 'nemotron-3.5-lightning-free'),
]

describe('模型搜索', () => {
  test('按模型名命中，忽略大小写', () => {
    expect(filterModelOptions(options, 'SPARK').map((o) => o.label)).toEqual(['loomy/spark-x2.6', 'spark-x2.6'])
  })

  test('按渠道名命中——用户往往记得渠道不记得模型', () => {
    expect(filterModelOptions(options, 'kilo').map((o) => o.label)).toEqual(['nemotron-3.5-lightning-free'])
  })

  test('空查询返回全部，避免首屏空白', () => {
    expect(filterModelOptions(options, '   ')).toHaveLength(4)
  })

  test('没有命中就是空数组', () => {
    expect(filterModelOptions(options, 'gpt-9')).toEqual([])
  })
})

describe('按渠道切段', () => {
  test('相邻同渠道合并，顺序保持首次出现', () => {
    expect(groupModelOptions(options).map((g) => [g.group, g.options.length])).toEqual([
      ['Magpie 网关', 2],
      ['Spark X2.6 直连', 1],
      ['Kilo 免费池', 1],
    ])
  })
})

describe('同名模型', () => {
  test('跨渠道撞名才算，同渠道重复不算', () => {
    const dup = ambiguousLabels([
      opt('Magpie 网关', 'spark-x2.6'),
      opt('Spark X2.6 直连', 'spark-x2.6'),
      opt('Kilo 免费池', 'nemotron-3.5-lightning-free'),
    ])
    expect(dup.has('spark-x2.6')).toBe(true)
    expect(dup.has('nemotron-3.5-lightning-free')).toBe(false)
  })

  test('只有撞名的条目挂渠道徽标，别的行保持干净', () => {
    const sections = buildPickerSections({
      options: [
        opt('Magpie 网关', 'loomy/spark-x2.6'),
        opt('Spark X2.6 直连', 'spark-x2.6'),
        opt('Kilo 免费池', 'nemotron-3.5-lightning-free'),
      ],
      query: 'spark',
      currentValue: '',
      recents: [],
      expanded: [],
    })
    const rows = flattenPickerRows(sections)
    // 完整标签不同、本名相同，也要认作撞名；徽标取渠道尾词，不整条铺开
    expect(rows.map((row) => (row.kind === 'option' ? row.badge : null))).toEqual(['网关', '直连'])

    const plain = buildPickerSections({
      options: [opt('Kilo 免费池', 'nemotron-3.5-lightning-free')],
      query: 'nemotron',
      currentValue: '',
      recents: [],
      expanded: [],
    })
    expect(flattenPickerRows(plain)[0]).toMatchObject({ badge: undefined })
  })
})

describe('选择器编排', () => {
  test('空查询：当前在前、其余渠道各自折叠成一行', () => {
    const sections = buildPickerSections({
      options,
      query: '',
      currentValue: 'Spark X2.6 直连::spark-x2.6',
      recents: [],
      expanded: [],
    })
    expect(sections[0].rows[0]).toMatchObject({ kind: 'option', selected: true, value: 'Spark X2.6 直连::spark-x2.6' })
    const channels = sections.filter((s) => s.rows[0].kind === 'channel')
    expect(channels.map((s) => (s.rows[0] as { count: number }).count)).toEqual([2, 1, 1])
    // 折叠时首屏只有「当前 + 三个渠道行」，不是 4 条模型：当前那条保留是为了
    // 打开就知道自己在哪，渠道行则是去同渠道挑兄弟模型的入口。
    expect(flattenPickerRows(sections)).toHaveLength(4)
  })

  test('最近使用会把用过的那条提到当前之后，且不重复当前', () => {
    const sections = buildPickerSections({
      options,
      query: '',
      currentValue: 'Spark X2.6 直连::spark-x2.6',
      recents: ['Magpie 网关::auto/glm-5.4', 'Spark X2.6 直连::spark-x2.6', 'gone::model'],
      expanded: [],
    })
    const recents = sections.find((s) => s.key === 'recents')
    expect(recents?.rows.map((row) => (row as { value: string }).value)).toEqual(['Magpie 网关::auto/glm-5.4'])
  })

  test('展开的渠道就地铺开，并在标题上标条数', () => {
    const sections = buildPickerSections({
      options,
      query: '',
      currentValue: '',
      recents: [],
      expanded: ['Magpie 网关'],
    })
    const magpie = sections.find((s) => s.key === 'channel:Magpie 网关')
    expect(magpie?.title).toBe('Magpie 网关')
    expect(magpie?.meta).toBe('2')
    expect(magpie?.rows).toHaveLength(2)
  })

  test('超长渠道按上限截断并写成 n/总', () => {
    const many = Array.from({ length: CHANNEL_EXPAND_LIMIT + 5 }, (_, i) => opt('Magpie 网关', `m-${i}`))
    const sections = buildPickerSections({ options: many, query: '', currentValue: '', recents: [], expanded: ['Magpie 网关'] })
    expect(sections[0].rows).toHaveLength(CHANNEL_EXPAND_LIMIT)
    expect(sections[0].meta).toBe(`${CHANNEL_EXPAND_LIMIT}/${CHANNEL_EXPAND_LIMIT + 5}`)
  })

  test('有查询时按渠道分段全展开，标题数等于命中数', () => {
    const sections = buildPickerSections({
      options,
      query: 'spark',
      currentValue: '',
      recents: [],
      expanded: [],
    })
    expect(sections.map((s) => [s.title, s.meta])).toEqual([
      ['Magpie 网关', '1'],
      ['Spark X2.6 直连', '1'],
    ])
  })
})