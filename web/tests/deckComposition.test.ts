import { expect, test } from 'bun:test'
import { compileDeckBrief, deckDeliveryCheck, type DeckBrief, type DeckEvidenceResolver, type DeckPoint } from '../src/lib/deckComposition'
import { normalizeDeckDoc } from '../src/lib/deckLayouts'
import { applyDeckOperations } from '../src/lib/deckOperations'
import { explicitThreshold, gapText } from '../src/lib/deckEvidenceLayouts'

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

test('差值和证据页保留可编辑对象与来源，更新图表后重新计算差值', () => {
  const pointer = (id: string) => ({ claimId: id.repeat(24), referenceId: id.repeat(24) })
  const actual = pointer('1')
  const control = pointer('2')
  const policy = pointer('3')
  const resolve: DeckEvidenceResolver = (source) => {
    const id = source.claimId[0]!
    const values = id === '1' ? ['试点', 86] as const : ['对照组', 96] as const
    const binding = { ...source, signature: id.repeat(64), excerpt: id === '3'
      ? 'Expansion requires at least 90 confirmed orders.' : `${values[0]} ${values[1]} 单` }
    return { binding, currentBinding: binding, claimText: id === '3' ? '扩大试点至少要 90 单' : binding.excerpt,
      measure: id === '3' ? null : { label: values[0], header: '已确认订单（单）', value: values[1] } }
  }
  const page: DeckBrief['pages'][number] = {
    title: '订单尚未达到门槛', metric: '已确认订单', kind: 'comparison',
    points: [{ source: actual, label: '试点', value: 86, unit: '单' }, { source: control, label: '对照组', value: 96, unit: '单' }],
    gap: { actualLabel: '试点', target: 90, targetSource: policy },
  }
  const input: DeckBrief = { ...brief, pages: [
    page, { title: '建议暂缓扩大', kind: 'closing', evidence: [{ source: actual }, { source: policy }] },
  ] }
  const deck = normalizeDeckDoc(compileDeckBrief(input, lookup, resolve).deck)
  const [gap, conclusion] = deck.slides
  expect(gap?.layout).toBe('key-gap')
  expect(gap?.elements.find((item) => item.role === 'title')).toMatchObject({ text: '试点 · 已确认订单' })
  expect(gap?.elements.find((item) => item.role === 'gap-hero')).toMatchObject({ text: '差 4 单' })
  expect(gap?.elements.find((item) => item.role === 'gap-hero')?.evidence?.map(({ referenceId }) => referenceId))
    .toEqual([actual.referenceId, policy.referenceId])
  expect(gap?.elements.find((item) => item.role === 'gap-target')?.evidence?.[0]?.referenceId).toBe(policy.referenceId)
  expect(conclusion?.layout).toBe('conclusion-evidence')
  expect(conclusion?.elements.find((item) => item.role === 'evidence-2')).toMatchObject({ text: '扩大试点至少要 90 单' })
  expect(conclusion?.notes).toBe('')
  expect(deckDeliveryCheck(deck).blockers).toHaveLength(0)
  const chart = gap?.elements.find((item) => item.type === 'chart')
  const changed = applyDeckOperations(deck, [{ op: 'update_element', slideId: gap?.id, elementId: chart?.id,
    patch: { series: [{ name: '已确认订单（单）', values: [94, 96] }] } }]).deck
  expect(changed.slides[0]?.elements.find((item) => item.role === 'gap-hero')).toMatchObject({ text: '超 4 单' })
  const largeNumber = applyDeckOperations(deck, [{ op: 'update_element', slideId: gap?.id, elementId: chart?.id,
    patch: { series: [{ name: '已确认订单（单）', values: [123456789012, 96] }] } }]).deck
  const hero = largeNumber.slides[0]?.elements.find((item) => item.role === 'gap-hero')
  expect(hero).toMatchObject({ text: '超 123456788922 单' })
  if (hero?.type !== 'text') throw new Error('缺少差值文本')
  expect(hero.fontSize).toBeLessThan(86)
  expect(() => compileDeckBrief({ ...input, pages: [{ ...page, gap: { ...page.gap!, target: 96 } }] }, lookup, resolve)).toThrow('门槛值')
})

test('阈值核对拒绝别的指标或相似单位，微小非零差值仍保留方向', () => {
  expect(explicitThreshold('已确认订单至少90单。', '已确认订单', '单')).toBe(90)
  expect(explicitThreshold('已确认订单，库存至少90单。', '已确认订单', '单')).toBeNull()
  expect(explicitThreshold('已确认订单至少90单价。', '已确认订单', '单')).toBeNull()
  expect(gapText({ actualLabel: '当前值', metric: '比值', unit: '%', target: 1.000000001 }, 1).hero).toStartWith('差 ')
})
