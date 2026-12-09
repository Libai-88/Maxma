/**
 * genui/ChartView.tsx — 生成式界面里的两张图:柱状图与折线图。
 *
 * ## 数据形状由模型决定,不是由我们决定
 *
 * 第一版用 `Chart(labels, values)` 两列并存。真机验证(2026-12-09)失败:
 * 模型写的是 `BarChart({title, data: [{week, value}], xKey: "week", series: [...]})`
 * —— recharts 的形状。提示词打不过先验:模型见过的图表 API 比我们写在
 * prompt 里的那两行长得多。硬要让模型改写法,等于每次生成都在赌它听话。
 *
 * 所以改成贴合先验:`BarChart` / `LineChart` 两个名字(模型自己会写),
 * 配置对象整体作为**第一个位置参数**——OpenUI Lang 的位置参数按 zod 键序
 * 绑定,声明一个 `config` 键,整个对象就落到这第一个参数上。
 *
 * ## 坐标全部来自 chartGeometry
 *
 * 这里只负责「画」。标签取值、0 基准、抽稀、缺值处理都在纯函数里,可单测。
 *
 * ## 颜色只走 token
 *
 * 柱子用 `.bg-chart-1`——这条规则在 solid-glass.css 里给填充块补了玻璃高光
 * 与发丝描边,和其余材质是同一套口径。折线用 `stroke-[var(--chart-1)]`。
 * 一个字面色值都不写,否则色彩守卫会直接红。
 */
import {
  LINE_VIEW,
  barColumns,
  configPoints,
  formatValue,
  lineGeometry,
  visibleAxisIndexes,
  type ChartConfig,
  type ChartPoint,
} from '@/genui/chartGeometry'

export type GenUiChartKind = 'bar' | 'line'

/** 没有可用数值时的占位:说明为什么空,而不是画一条假的水平线。 */
function EmptyChart({ title }: { title?: string }) {
  return (
    <div className="border-y border-[var(--nd-rule)] px-3 py-2">
      {title ? <div className="nd-eyebrow">{title}</div> : null}
      <p className="mt-1 text-meta text-muted-foreground">没有可用数值</p>
    </div>
  )
}

function AxisLabels({ points }: { points: ChartPoint[] }) {
  const visible = new Set(visibleAxisIndexes(points.length))
  return (
    <div className="mt-1 flex gap-1.5">
      {points.map((p, i) => (
        <span key={i} className="min-w-0 flex-1 truncate text-center text-caption text-muted-foreground">
          {visible.has(i) ? p.label : ''}
        </span>
      ))}
    </div>
  )
}

function summaryOf(points: ChartPoint[]): string {
  return points
    .filter((p) => p.value !== null)
    .map((p) => `${p.label} ${formatValue(p.value as number)}`)
    .join('、')
}

/** 柱状图:0 基准 + 数值标在柱顶 + 抽稀横轴标签。 */
function BarChartView({ points, title }: { points: ChartPoint[]; title?: string }) {
  if (points.length === 0 || points.every((p) => p.value === null)) return <EmptyChart title={title} />
  const cols = barColumns(points)

  return (
    <div className="border-y border-[var(--nd-rule)] px-3 py-2">
      {title ? <div className="nd-eyebrow">{title}</div> : null}
      <div className="mt-2 flex h-40 items-stretch gap-1.5" role="img" aria-label={`柱状图:${summaryOf(points)}`}>
        {cols.map((c) => (
          <div key={c.index} className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1 flex-col justify-end">
              <span className="truncate text-center text-caption tabular-nums text-muted-foreground">
                {c.value === null ? '—' : formatValue(c.value)}
              </span>
              {c.pct > 0 ? (
                <div className="w-full rounded-t-sm bg-chart-1" style={{ height: `${Math.max(c.pct, 1)}%` }} />
              ) : null}
            </div>
          </div>
        ))}
      </div>
      <AxisLabels points={points} />
    </div>
  )
}

/** 折线图:纵向按数据自身区间铺满,带面积底与 0 基准线。 */
function LineChartView({ points, title }: { points: ChartPoint[]; title?: string }) {
  if (points.length === 0 || points.every((p) => p.value === null)) return <EmptyChart title={title} />
  const geo = lineGeometry(points)

  return (
    <div className="border-y border-[var(--nd-rule)] px-3 py-2">
      {title ? <div className="nd-eyebrow">{title}</div> : null}
      <div className="mt-2" role="img" aria-label={`折线图:${summaryOf(points)}`}>
        <svg
          viewBox={`0 0 ${LINE_VIEW.width} ${LINE_VIEW.height}`}
          preserveAspectRatio="none"
          className="h-40 w-full"
          aria-hidden="true"
        >
          {geo.areaPath ? <path d={geo.areaPath} className="fill-[var(--chart-1)] opacity-10" /> : null}
          <path
            d={`M ${LINE_VIEW.insetX} ${LINE_VIEW.bottom} L ${LINE_VIEW.width - LINE_VIEW.insetX} ${LINE_VIEW.bottom}`}
            className="stroke-[var(--nd-rule)]"
            fill="none"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          {geo.path ? (
            <path
              d={geo.path}
              className="stroke-[var(--chart-1)]"
              fill="none"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>
      </div>
      <AxisLabels points={points} />
      <div className="mt-1 flex justify-between text-caption tabular-nums text-muted-foreground">
        <span>{geo.min === null ? '' : formatValue(geo.min)}</span>
        <span>{geo.max === null ? '' : formatValue(geo.max)}</span>
      </div>
    </div>
  )
}

/** 标题拼上系列名,省得模型自己重复写一遍。 */
function titleOf(config: ChartConfig): string | undefined {
  const series = config.series?.[0]
  const suffix = series?.label || series?.key
  if (!config.title && !suffix) return undefined
  return [config.title, suffix].filter(Boolean).join(' · ')
}

/** 按 kind 分发。config 已由 library 的 zod schema 校验过,这里只做取值。 */
export function ChartView({ config, kind = 'bar' }: { config: ChartConfig; kind?: GenUiChartKind }) {
  const points = configPoints(config)
  const title = titleOf({ ...config, title: config.title })
  return kind === 'line' ? <LineChartView points={points} title={title} /> : <BarChartView points={points} title={title} />
}
