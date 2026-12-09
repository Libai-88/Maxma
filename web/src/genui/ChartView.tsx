/**
 * genui/ChartView.tsx — 生成式界面里的两张图:柱状图与折线图。
 *
 * ## 坐标全部来自 chartGeometry
 *
 * 这里只负责「画」。数值对齐、0 基准、抽稀、缺值处理都在纯函数里,
 * 可以单测;组件只把结果落到 DOM/SVG 上。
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
  formatValue,
  lineGeometry,
  normalizePoints,
  visibleAxisIndexes,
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

/** 柱状图:0 基准 + 数值标在柱顶 + 抽稀横轴标签。 */
export function BarChartView({
  labels,
  values,
  title,
}: {
  labels: string[]
  values: Array<number | string>
  title?: string
}) {
  const points = normalizePoints(labels, values)
  if (points.length === 0 || points.every((p) => p.value === null)) return <EmptyChart title={title} />
  const cols = barColumns(points)
  const summary = points
    .filter((p) => p.value !== null)
    .map((p) => `${p.label} ${formatValue(p.value as number)}`)
    .join('、')

  return (
    <div className="border-y border-[var(--nd-rule)] px-3 py-2">
      {title ? <div className="nd-eyebrow">{title}</div> : null}
      <div className="mt-2 flex h-40 items-stretch gap-1.5" role="img" aria-label={`柱状图:${summary}`}>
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
export function LineChartView({
  labels,
  values,
  title,
}: {
  labels: string[]
  values: Array<number | string>
  title?: string
}) {
  const points = normalizePoints(labels, values)
  if (points.length === 0 || points.every((p) => p.value === null)) return <EmptyChart title={title} />
  const geo = lineGeometry(points)
  const summary = points
    .filter((p) => p.value !== null)
    .map((p) => `${p.label} ${formatValue(p.value as number)}`)
    .join('、')

  return (
    <div className="border-y border-[var(--nd-rule)] px-3 py-2">
      {title ? <div className="nd-eyebrow">{title}</div> : null}
      <div className="mt-2" role="img" aria-label={`折线图:${summary}`}>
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

/** 按 kind 分发,供 library 的 Chart 组件直接用。 */
export function ChartView({
  labels,
  values,
  kind = 'bar',
  title,
}: {
  labels: string[]
  values: Array<number | string>
  kind?: GenUiChartKind
  title?: string
}) {
  return kind === 'line' ? (
    <LineChartView labels={labels} values={values} title={title} />
  ) : (
    <BarChartView labels={labels} values={values} title={title} />
  )
}
