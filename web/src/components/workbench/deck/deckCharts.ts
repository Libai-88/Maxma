/**
 * 图表几何纯函数：柱/线/饼的坐标计算与渲染共用同一份结果。
 * 只处理数值到坐标的映射，不碰 React，便于单测与导出复用。
 */

export interface ChartBox {
  width: number
  height: number
}

export interface ChartSeries {
  name: string
  values: number[]
}

export interface BarRect {
  x: number
  y: number
  width: number
  height: number
  seriesIndex: number
  pointIndex: number
}

export interface LinePoint {
  x: number
  y: number
}

export interface LinePath {
  seriesIndex: number
  points: LinePoint[]
  path: string
}

export interface PieSlice {
  startAngle: number
  endAngle: number
  path: string
  seriesIndex: number
  pointIndex: number
}

const PADDING = { top: 18, right: 16, bottom: 34, left: 46 }

export function chartMaxValue(series: readonly ChartSeries[]): number {
  let max = 0
  for (const item of series) {
    for (const value of item.values) {
      if (Number.isFinite(value) && value > max) max = value
    }
  }
  return max > 0 ? max : 1
}

function plotArea(box: ChartBox) {
  const width = Math.max(40, box.width - PADDING.left - PADDING.right)
  const height = Math.max(30, box.height - PADDING.top - PADDING.bottom)
  return { x: PADDING.left, y: PADDING.top, width, height }
}

export function computeBarRects(
  series: readonly ChartSeries[],
  box: ChartBox,
): BarRect[] {
  const area = plotArea(box)
  const groups = series[0]?.values.length ?? 0
  if (groups === 0 || series.length === 0) return []
  const max = chartMaxValue(series)
  const groupWidth = area.width / groups
  const barWidth = Math.max(3, (groupWidth * 0.66) / series.length)
  const rects: BarRect[] = []
  series.forEach((item, seriesIndex) => {
    for (let pointIndex = 0; pointIndex < groups; pointIndex += 1) {
      const value = item.values[pointIndex] ?? 0
      const ratio = Math.max(0, Math.min(1, value / max))
      const height = Math.max(0, ratio * area.height)
      const groupStart = area.x + groupWidth * pointIndex + groupWidth * 0.17
      rects.push({
        x: groupStart + barWidth * seriesIndex,
        y: area.y + area.height - height,
        width: barWidth,
        height,
        seriesIndex,
        pointIndex,
      })
    }
  })
  return rects
}

export function computeLinePaths(
  series: readonly ChartSeries[],
  box: ChartBox,
): LinePath[] {
  const area = plotArea(box)
  const groups = series[0]?.values.length ?? 0
  if (groups === 0 || series.length === 0) return []
  const max = chartMaxValue(series)
  const step = groups > 1 ? area.width / (groups - 1) : 0
  return series.map((item, seriesIndex) => {
    const points: LinePoint[] = []
    for (let pointIndex = 0; pointIndex < groups; pointIndex += 1) {
      const value = item.values[pointIndex] ?? 0
      const ratio = Math.max(0, Math.min(1, value / max))
      points.push({
        x: area.x + step * pointIndex,
        y: area.y + area.height - ratio * area.height,
      })
    }
    const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ')
    return { seriesIndex, points, path }
  })
}

export function computePieSlices(series: ChartSeries, box: ChartBox): PieSlice[] {
  const total = series.values.reduce((sum, value) => sum + (Number.isFinite(value) && value > 0 ? value : 0), 0)
  if (total <= 0) return []
  const radius = Math.max(10, Math.min(box.width, box.height) / 2 - 12)
  const cx = box.width / 2
  const cy = box.height / 2
  const slices: PieSlice[] = []
  let angle = -Math.PI / 2
  series.values.forEach((value, pointIndex) => {
    const ratio = (Number.isFinite(value) && value > 0 ? value : 0) / total
    if (ratio <= 0) return
    const sweep = ratio * Math.PI * 2
    const start = angle
    const end = angle + sweep
    const x1 = cx + radius * Math.cos(start)
    const y1 = cy + radius * Math.sin(start)
    const x2 = cx + radius * Math.cos(end)
    const y2 = cy + radius * Math.sin(end)
    const largeArc = sweep > Math.PI ? 1 : 0
    const path = `M${cx.toFixed(2)} ${cy.toFixed(2)} L${x1.toFixed(2)} ${y1.toFixed(2)} A${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`
    slices.push({ startAngle: start, endAngle: end, path, seriesIndex: 0, pointIndex })
    angle = end
  })
  return slices
}

export function computeAxisTicks(series: readonly ChartSeries[], count = 4): number[] {
  const max = chartMaxValue(series)
  const step = max / count
  return Array.from({ length: count + 1 }, (_, index) => Math.round(step * index * 100) / 100)
}

export function formatAxisValue(value: number): string {
  if (Math.abs(value) >= 10_000) return `${Math.round(value / 1000)}k`
  if (Number.isInteger(value)) return String(value)
  return String(Math.round(value * 10) / 10)
}
