/**
 * genui/chartGeometry.ts — 生成式界面里图表的纯几何计算。
 *
 * ## 为什么自己算,不引图表库
 *
 * 本仓 2026-11-17 已移除 `recharts`（0 引用）。而这两张图需要的只是
 * 「值 → 高度百分比」和「值 → 一条折线路径」，两段纯算术。引一个图表库
 * 等于为两条公式拉进一个渲染引擎、一套主题适配和一堆 canvas 分支。
 *
 * ## 为什么这些函数不碰 React / DOM
 *
 * 坐标算错在页面上只表现为「柱子贴顶」或「线冲出去」，肉眼很难定位；
 * 而它们是纯函数，可以单测。组件（ChartView）只负责把结果画出来。
 */

/** 折线画布（viewBox 单位，非像素：容器多宽就铺多宽）。 */
export const LINE_VIEW = { width: 300, height: 100, insetX: 2, top: 4, bottom: 96 } as const

/** 轴上最多保留几个标签；超过就按步长抽稀，避免文字叠在一起。 */
export const MAX_AXIS_LABELS = 8

export type ChartKind = 'bar' | 'line'

export interface ChartPoint {
  label: string
  /** `null` = 这一项没有可用数值。**不静默当 0**，否则空数据会画成真实水平。 */
  value: number | null
}

function toNumber(value: number | string): number | null {
  // 模型常把「1,234」「12%」原样写进来；去掉装饰再解析，否则整条柱子消失。
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[,%\s]/g, ''))
  return Number.isFinite(n) ? n : null
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}

/** 把并存的两列（labels / values）对齐成点；长度不齐时短的补空，不丢长的那边。 */
export function normalizePoints(labels: string[], values: Array<number | string>): ChartPoint[] {
  const count = Math.max(labels.length, values.length)
  const points: ChartPoint[] = []
  for (let i = 0; i < count; i++) {
    const raw = values[i]
    points.push({
      label: labels[i]?.trim() || String(i + 1),
      value: raw === undefined ? null : toNumber(raw),
    })
  }
  return points
}

/** 数值格式化：整数带千分位，小数留一位。不依赖 locale（测试可断言）。 */
export function formatValue(n: number): string {
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  if (Number.isInteger(abs)) {
    return sign + String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  }
  return sign + abs.toFixed(1)
}

export interface BarColumn {
  index: number
  label: string
  value: number | null
  /** 相对最大值的百分比高度。负值按 0 画（数值本身仍标在柱顶）。 */
  pct: number
}

/**
 * 柱状图的列。
 *
 * 基准是 0（`max` 里的 0 参与比较），所以 10 和 5 的柱子高度确实是 2:1；
 * 若换成「从最小值起算」，两根柱子看起来一样高而数值差一倍——这是柱状图
 * 最常见的误导。
 */
export function barColumns(points: ChartPoint[]): BarColumn[] {
  let max = 0
  for (const p of points) {
    if (p.value !== null && p.value > max) max = p.value
  }
  return points.map((p, index) => ({
    index,
    label: p.label,
    value: p.value,
    pct: p.value === null || p.value <= 0 || max <= 0 ? 0 : (p.value / max) * 100,
  }))
}

export interface LineGeometry {
  /** 折线路径；没有可用数值时为空串。 */
  path: string
  /** 折线下方的填充区（同一条线闭回底部）。 */
  areaPath: string
  /** 数据本身的最小/最大值（未加 padding），用于图注。 */
  min: number | null
  max: number | null
}

/**
 * 折线图的路径。
 *
 * 纵向用**数据自身的最小/最大值**而不是 0 基准：趋势图的意义是看变化，
 * 强行带 0 会把 100→110 压成一条直线。柱状图则相反（见 barColumns）。
 *
 * 中间缺值（`null`）直接跳过并让两侧相连；缺值极少见，为它断线会画出
 * 更多断口，反而更难读。
 */
export function lineGeometry(points: ChartPoint[]): LineGeometry {
  const usable: Array<{ index: number; value: number }> = []
  for (let i = 0; i < points.length; i++) {
    const v = points[i]!.value
    if (v !== null) usable.push({ index: i, value: v })
  }
  if (usable.length === 0) return { path: '', areaPath: '', min: null, max: null }

  const raw = usable.map((u) => u.value)
  const min = Math.min(...raw)
  const max = Math.max(...raw)
  // 全部相等时给一个 ±1 的窗口，否则除零；返回值仍是原始 min/max。
  let lo = min
  let hi = max
  if (lo === hi) {
    lo -= 1
    hi += 1
  }
  const span = hi - lo
  const plotW = LINE_VIEW.width - LINE_VIEW.insetX * 2
  const plotH = LINE_VIEW.bottom - LINE_VIEW.top
  const step = points.length > 1 ? plotW / (points.length - 1) : 0

  const coords = usable.map((u) => ({
    x: round(points.length > 1 ? LINE_VIEW.insetX + step * u.index : LINE_VIEW.width / 2),
    y: round(LINE_VIEW.bottom - ((u.value - lo) / span) * plotH),
  }))

  // 只有一个点：画一条贯穿的水平线，比「什么都没有」更能说明「值就是这个数」。
  if (coords.length === 1) {
    const y = coords[0]!.y
    const left = LINE_VIEW.insetX
    const right = LINE_VIEW.width - LINE_VIEW.insetX
    return {
      path: `M ${left} ${y} L ${right} ${y}`,
      areaPath: `M ${left} ${y} L ${right} ${y} L ${right} ${LINE_VIEW.height} L ${left} ${LINE_VIEW.height} Z`,
      min,
      max,
    }
  }

  const path = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x} ${c.y}`).join(' ')
  const first = coords[0]!
  const last = coords[coords.length - 1]!
  return {
    path,
    areaPath: `${path} L ${last.x} ${LINE_VIEW.height} L ${first.x} ${LINE_VIEW.height} Z`,
    min,
    max,
  }
}

/** 标签抽稀步长：8 个以内全显示，超过就等间隔挑。 */
export function axisLabelStep(count: number): number {
  return count <= MAX_AXIS_LABELS ? 1 : Math.ceil(count / MAX_AXIS_LABELS)
}

/** 需要显示标签的下标（等间隔，含首个）。 */
export function visibleAxisIndexes(count: number): number[] {
  const step = axisLabelStep(count)
  const out: number[] = []
  for (let i = 0; i < count; i += step) out.push(i)
  return out
}
