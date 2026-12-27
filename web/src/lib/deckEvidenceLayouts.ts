import type { DeckChartElement, DeckElement, DeckGap, DeckSlide } from '@/types/deck'
import { DECK_GRID, shapeElement, textElement, type Box, type LayoutContext } from './deckLayoutPrimitives'
import { fitTextToBox } from './deckTextMetrics'

export function readDeckGap(input: unknown): DeckGap | undefined {
  if (!input || typeof input !== 'object') return undefined
  const { actualLabel, target, metric, unit } = input as Partial<DeckGap>
  if (typeof actualLabel !== 'string' || !actualLabel.trim() || actualLabel.length > 60 ||
      typeof metric !== 'string' || !metric.trim() || metric.length > 42 ||
      typeof unit !== 'string' || !unit.trim() || unit.length > 12 ||
      typeof target !== 'number' || !Number.isFinite(target)) return undefined
  return { actualLabel, target, metric, unit }
}

export function explicitThreshold(excerpt: string, metric: string, unit: string): number | null {
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const text = excerpt.replace(/\s+/g, ' ').replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
  const number = '([+-]?\\d+(?:\\.\\d+)?)'
  const rules = [
    new RegExp(`${escaped(metric)}(?:\\s|数|量|要求|规定|须|需|应|为){0,9}(?:至少|不少于|不低于|≥|门槛(?:为|是)?)\\s*${number}\\s*${escaped(unit)}(?=$|[\\s，。,.;；、）)！？!?]|才能|方可|以上)`, 'gu'),
    ...(metric === '已确认订单' && unit === '单' ? [new RegExp(`\\bat least\\s+${number}\\s+confirmed orders?\\b`, 'giu')] : []),
  ]
  const hits = rules.flatMap((rule) => [...text.matchAll(rule)])
  const value = Number(hits[0]?.[1])
  return hits.length === 1 && Number.isFinite(value) ? value : null
}

export function verifiedThreshold(excerpt: string, measure: { header: string; label: string; value: number } | null, metric: string, unit: string) {
  if (!measure) return explicitThreshold(excerpt, metric, unit)
  return measure.header === `${metric}（${unit}）` && /门槛|阈值|目标|基准|threshold|target|benchmark/i.test(measure.label)
    ? measure.value : null
}

export function gapActual(chart: Pick<DeckChartElement, 'labels' | 'series'>, gap: DeckGap) {
  const index = chart.labels.indexOf(gap.actualLabel)
  const actual = chart.series[0]?.values[index]
  return chart.series.length === 1 && chart.series[0]?.name === `${gap.metric}（${gap.unit}）` &&
    typeof actual === 'number' && Number.isFinite(actual) ? actual : null
}

export function gapText(gap: DeckGap, actual: number | null) {
  const difference = actual === null ? null : actual - gap.target
  const magnitude = difference === null ? null : Number(Math.abs(difference).toPrecision(12))
  return {
    hero: difference === null ? '—' : difference > 0 ? `超 ${magnitude} ${gap.unit}` : difference < 0 ? `差 ${magnitude} ${gap.unit}` : '达到门槛',
    actual: actual === null ? `${gap.actualLabel}  —` : `${gap.actualLabel}  ${actual} ${gap.unit}`,
    target: `门槛  ${gap.target} ${gap.unit}`,
  }
}

export function refreshGapText(slide: DeckSlide) {
  if (!slide.gap) return
  const chart = slide.elements.find((item) => item.type === 'chart' && item.role === 'gap-chart')
  const { hero, actual, target } = gapText(slide.gap, chart?.type === 'chart' ? gapActual(chart, slide.gap) : null)
  for (const element of slide.elements) {
    if (element.type !== 'text') continue
    const text = element.role === 'gap-hero' ? hero : element.role === 'gap-actual' ? actual : element.role === 'gap-target' ? target : undefined
    if (text === undefined || text === element.text) continue
    element.text = text
    const fit = fitTextToBox(text, element, element, { minFontSize: Math.min(12, element.fontSize), widthSafety: 0.97 })
    element.fontSize = fit.fontSize
  }
}

export function layoutGap(ctx: LayoutContext, gap: DeckGap, actual: number | null, box: Box): DeckElement[] {
  const { theme } = ctx
  const { hero, actual: actualText, target } = gapText(gap, actual)
  const { x, y, width } = box
  return [
    textElement('gap-caption', '相对政策门槛', { x, y: y + 42, width, height: 34 },
      { fontSize: 20, color: theme.muted, fontWeight: 600 }),
    textElement('gap-hero', hero, { x, y: y + 82, width, height: 128 },
      { fontSize: 86, minFontSize: 40, lineHeight: 1.05, color: theme.text, fontWeight: 700, valign: 'middle' }),
    shapeElement('gap-rule', 'rect', { x, y: y + 232, width: 64, height: 5 }, theme.accent),
    textElement('gap-actual', actualText, { x, y: y + 262, width, height: 38 },
      { fontSize: 27, color: theme.text, fontWeight: 600 }),
    textElement('gap-target', target, { x, y: y + 309, width, height: 38 },
      { fontSize: 25, color: theme.muted }),
  ]
}

export function layoutConclusionEvidence(ctx: LayoutContext, title: string, evidence: string[]): DeckElement[] {
  const { theme } = ctx
  const conclusion = title.replace(/^结论\s*[：:]\s*/, '') || title
  const titleSize = [...conclusion].length <= 10 ? Math.min(69, Math.floor(450 / [...conclusion].length)) : 62
  const left = DECK_GRID.marginX
  const right = left + 565
  const width = ctx.CW - 565
  const top = Math.round((ctx.H - 720) / 2)
  const elements: DeckElement[] = [
    shapeElement('conclusion-rule', 'rect', { x: left, y: top + 194, width: 58, height: 5 }, theme.accent),
    textElement('title', conclusion, { x: left, y: top + 226, width: 482, height: 218 },
      { fontSize: titleSize, minFontSize: 32, fontWeight: 700, color: theme.text, lineHeight: 1.12 }),
    shapeElement('evidence-divider', 'rect', { x: right - 34, y: top + 143, width: 2, height: 414 }, theme.border),
    textElement('evidence-label', '判断依据', { x: right, y: top + 149, width, height: 44 },
      { fontSize: 21, color: theme.muted, fontWeight: 600 }),
  ]
  const rowHeight = evidence.length >= 3 ? 110 : 151
  evidence.slice(0, 3).forEach((text, index) => {
    const y = top + 214 + index * rowHeight
    if (index > 0) elements.push(shapeElement('evidence-rule', 'rect', { x: right, y: y - 19, width, height: 1 }, theme.border))
    elements.push(textElement(`evidence-${index + 1}`, text, { x: right, y, width, height: rowHeight - 36 },
      { fontSize: evidence.length >= 3 ? 24 : 30, minFontSize: 18, fontWeight: 500, color: theme.text, lineHeight: 1.28 }))
  })
  return elements
}
