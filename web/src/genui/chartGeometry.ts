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

/** 模型写的系列配置（recharts 形状；与下面的 yKey 二选一）。 */
export interface ChartSeriesConfig {
  /** 从每行数据里取哪个字段作为数值。 */
  key: string
  /** 系列名，缺省时用 key。 */
  label?: string
}

/**
 * 模型写的图表参数。
 *
 * 真机实测（2026-12-09）出现了**两种**写法：
 *   - `series: [{key: "value"}]`（recharts 完整形）
 *   - `yKey: "value"`（简写）
 * 两种都接受：让模型顺手写，比反复纠正它省事，也不影响渲染口径。
 */
export interface ChartConfig {
  title?: string
  data: Array<Record<string, unknown>>
  xKey: string
  /** 数值列字段名（简写形态）。 */
  yKey?: string
  series?: ChartSeriesConfig[]
}

/** 数值列字段名：优先 yKey，其次 series[0].key。 */
export function valueKeyOf(config: ChartConfig): string | undefined {
  return config.yKey ?? config.series?.[0]?.key
}

/**
 * 两种真实写法归一。
 *
 * 真机连续两次跑出不同形状（2026-12-09）：
 *   1. `BarChart({"title": ..., "data": [...]})`  —— 整体一个对象字面量
 *   2. `BarChart(title="...", data=[...], xKey="week", yKey="value")` —— 具名参数
 *
 * OpenUI Lang 两种都认：对象字面量绑到第一个位置参数，具名参数按键名绑。
 * 所以 schema 里同时留 `config`（第一键）与扁平字段，这里合成一个 config。
 * 不平铺成只有扁平的写法：那样对象字面量会绑到 `title` 上，校验必错。
 */
export function resolveChartConfig(props: {
  config?: ChartConfig
  title?: string
  data?: Array<Record<string, unknown>>
  xKey?: string
  yKey?: string
  series?: ChartSeriesConfig[]
}): ChartConfig | null {
  if (Array.isArray(props.data) && props.xKey) {
    return { title: props.title, data: props.data, xKey: props.xKey, yKey: props.yKey, series: props.series }
  }
  if (props.config && Array.isArray(props.config.data) && props.config.xKey) return props.config
  return null
}

/**
 * 宽松数值解析。
 *
 * 模型常把「1,234」「12%」「 ¥88 」原样写进来；去掉装饰再解析，否则整条
 * 柱子消失而页面只是空白。`null`/`undefined`/布尔值**不**当 0——缺值必须
 * 能区分于真实 0。
 */
export function coerceNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const n = Number(value.replace(/[,%\s¥$€£]/g, ''))
  return Number.isFinite(n) ? n : null
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}

/**
 * 把模型的 `{data, xKey, series}` 拍平成点列。
 *
 * 只取第一个系列：分组柱/多折线是另一层能力，本次范围外。
 * `xKey` 缺失或该行没有这个字段时用序号兜底，不丢整行。
 */
export function configPoints(config: ChartConfig): ChartPoint[] {
  const rows = Array.isArray(config.data) ? config.data : []
  const xKey = config.xKey
  const seriesKey = valueKeyOf(config)
  return rows.map((row, i) => {
    const record = row !== null && typeof row === 'object' ? (row as Record<string, unknown>) : {}
    const rawLabel = xKey ? record[xKey] : undefined
    return {
      label: rawLabel === undefined || rawLabel === null || rawLabel === '' ? String(i + 1) : String(rawLabel),
      value: seriesKey ? coerceNumber(record[seriesKey]) : null,
    }
  })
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
