import { expect, test } from 'bun:test'
import { compileDeckBrief, deckDeliveryCheck, type DeckBrief, type DeckPoint } from '../src/lib/deckComposition'
import { normalizeDeckDoc } from '../src/lib/deckLayouts'

const makePoint = (label: string, value: number, unit = '%'): DeckPoint => ({
  label, value, unit, materialId: 'notes', excerpt: `${label} 活跃率 ${value}${unit}`,
})
const points = [makePoint('2026-01', 12), makePoint('2026-02', 15), makePoint('2026-03', 19)]
const brief: DeckBrief = { title: '月度复盘', objective: '决定是否扩大试点', audience: '业务负责人', pages: [
  { title: '月度复盘', kind: 'cover' },
  { title: '活跃率连续三月上升', kind: 'trend', metric: '活跃率', points },
] }
const lookup = (id: string) => id === 'notes' ? {
  kind: 'text' as const, title: '复盘数据', source: '用户提供',
  content: [...points, makePoint('2026-02', 15, '人')].map(({ excerpt }) => excerpt).join('\n'),
} : null

test('按数据关系生成原生折线、柱形、表格或关键数字', () => {
  const chart = compileDeckBrief(brief, lookup).deck.slides[1]!
  expect(chart.elements.find(({ type }) => type === 'chart')).toMatchObject({ chartType: 'line', labels: points.map(({ label }) => label) })
  for (const [kind, values, expected] of [
    ['comparison', points, 'chart'], ['lookup', points, 'table'], ['trend', points.slice(0, 2), 'table'], ['comparison', points.slice(0, 1), 'stats'],
  ] as const) {
    const result = compileDeckBrief({ ...brief, pages: [brief.pages[0]!, { ...brief.pages[1]!, kind, points: values }] }, lookup)
    expect(result.deck.slides[1]?.layout).toBe(expected)
  }
})

test('混合单位和摘录数字不匹配时不绘图，缺图可继续编辑', () => {
  for (const wrong of [makePoint('2026-02', 15, '人'), { ...points[1]!, value: 2026 }]) {
    const result = compileDeckBrief({ ...brief, pages: [brief.pages[0]!, { ...brief.pages[1]!, points: [points[0]!, wrong],
      image: { materialId: 'missing', caption: '实拍结果' } }] }, lookup)
    expect(result.deck.slides[1]?.elements.some(({ type }) => type === 'chart' || type === 'image')).toBe(false)
    expect(result.diagnostics).toHaveLength(2)
  }
})

test('同步保留图表证据，旧图表数据被修改后交付预检阻止导出', () => {
  const deck = normalizeDeckDoc(compileDeckBrief(brief, lookup).deck)
  expect(deck.composed).toBe(true)
  expect(deckDeliveryCheck(deck).blockers).toHaveLength(0)
  const chart = deck.slides[1]?.elements.find((item) => item.type === 'chart')
  if (!chart) throw Error('缺少图表')
  chart.series[0]!.values[0] = 99
  expect(deckDeliveryCheck(deck).blockers.map((item) => item.code)).toContain('CHART_DATA_CHANGED')
})

test('数据点拒绝异口径、估算值和另一条记录的数字', () => {
  for (const [excerpt, unit] of [
    ['华南 活跃率 12人次', '人'],
    ['华南 活跃率 约12%', '%'],
    ['华南 活跃率 12%–18%', '%'],
    ['华北 活跃率 12%；华南 活跃率 8%', '%'],
  ] as const) {
    const result = compileDeckBrief({ ...brief, pages: [{ title: '比较活跃率', metric: '活跃率',
      points: [{ label: '华南', value: 12, unit, materialId: 'notes', excerpt }] }] }, () => ({
      kind: 'text', title: '数据', source: '用户提供', content: excerpt,
    }))
    expect(result.deck.slides[0]?.layout).toBe('bullets')
    expect(result.diagnostics).toHaveLength(1)
  }
})
