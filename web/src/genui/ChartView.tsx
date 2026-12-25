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
 *
 * ## 2.8.28 视觉重做
 *
 * 旧版是 `border-y` 裸块:没有卡片边界、没有网格线、柱子是尖角灰块,放在对话流里
 * 像一段调试输出。现在每张图都是成品卡片:纸面底 + 发丝边 + 圆角,标题在左、
 * 极值摘要在右;柱状图带四条水平参考线与圆角柱身,折线图带渐变面积与虚线网格;
 * 入场用 tw-animate 的淡入上浮,流式生成时逐块出现而不是整块闪现。
 */
import { useId } from 'react'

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

/** 图表卡片外壳：纸面底、发丝边、圆角，入场淡入上浮。 */
function ChartCard({ title, meta, children }: { title?: string; meta?: string; children: React.ReactNode }) {
  return (
    <div className="animate-in fade-in-0 slide-in-from-bottom-1 flex flex-col gap-3 rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-4 duration-300 ease-out">
      {(title || meta) && (
        <div className="flex items-baseline justify-between gap-3">
          {title ? <div className="text-ui font-medium leading-snug text-foreground">{title}</div> : <span />}
          {meta ? <span className="shrink-0 font-mono text-micro tabular-nums text-muted-foreground">{meta}</span> : null}
        </div>
      )}
      {children}
    </div>
  )
}

/** 没有可用数值时的占位:说明为什么空,而不是画一条假的水平线。 */
function EmptyChart({ title }: { title?: string }) {
  return (
    <div className="animate-in fade-in-0 flex flex-col gap-1 rounded-lg border border-dashed border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-4 py-6 text-center duration-300 ease-out">
      {title ? <div className="text-ui font-medium text-foreground">{title}</div> : null}
      <p className="text-caption text-muted-foreground">没有可用数值</p>
    </div>
  )
}

function AxisLabels({ points }: { points: ChartPoint[] }) {
  const visible = new Set(visibleAxisIndexes(points.length))
  return (
    <div className="flex gap-2">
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

/** 极值摘要：图表右上角的一行小字，说明这组数的量级。 */
function peakOf(points: ChartPoint[]): string | undefined {
  const values = points.map((p) => p.value).filter((v): v is number => v !== null)
  if (values.length === 0) return undefined
  return `峰值 ${formatValue(Math.max(...values))}`
}

/** 柱状图：0 基准 + 数值标在柱顶 + 四条水平参考线 + 抽稀横轴标签。 */
function BarChartView({ points, title }: { points: ChartPoint[]; title?: string }) {
  if (points.length === 0 || points.every((p) => p.value === null)) return <EmptyChart title={title} />
  const cols = barColumns(points)

  return (
    <ChartCard title={title} meta={peakOf(points)}>
      <div className="relative">
        {/* 参考线固定在柱身区域（数值行下方），不穿过柱顶数字。 */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-6 bottom-0 flex flex-col justify-between">
          <span className="h-px w-full bg-[var(--nd-rule)]" />
          <span className="h-px w-full bg-[var(--nd-rule)]" />
          <span className="h-px w-full bg-[var(--nd-rule)]" />
          <span className="h-px w-full bg-[var(--nd-rule-strong)]" />
        </div>
        <div className="relative flex h-44 items-stretch gap-2" role="img" aria-label={`柱状图:${summaryOf(points)}`}>
          {cols.map((c) => (
            <div key={c.index} className="group flex min-w-0 flex-1 flex-col">
              <span className="flex h-5 items-end justify-center truncate text-center text-caption tabular-nums text-muted-foreground">
                {c.value === null ? '—' : formatValue(c.value)}
              </span>
              <div className="flex min-h-0 flex-1 items-end">
                {c.pct > 0 ? (
                  <div
                    className="w-full rounded-t-sm bg-chart-1 opacity-90 transition-opacity duration-base ease-out-quint group-hover:opacity-100"
                    style={{ height: `${Math.max(c.pct, 2)}%` }}
                  />
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
      <AxisLabels points={points} />
    </ChartCard>
  )
}

/** 折线图:纵向按数据自身区间铺满,带渐变面积、虚线网格与底部 0 线。 */
function LineChartView({ points, title }: { points: ChartPoint[]; title?: string }) {
  const gradientId = useId().replace(/:/g, '')
  if (points.length === 0 || points.every((p) => p.value === null)) return <EmptyChart title={title} />
  const geo = lineGeometry(points)
  const gridYs = [LINE_VIEW.top, (LINE_VIEW.top + LINE_VIEW.bottom) / 2, LINE_VIEW.bottom]

  return (
    <ChartCard title={title} meta={peakOf(points)}>
      <div role="img" aria-label={`折线图:${summaryOf(points)}`}>
        <svg
          viewBox={`0 0 ${LINE_VIEW.width} ${LINE_VIEW.height}`}
          preserveAspectRatio="none"
          className="h-40 w-full"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.26} />
              <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
            </linearGradient>
          </defs>
          {gridYs.slice(0, 2).map((y, i) => (
            <line
              key={i}
              x1={LINE_VIEW.insetX}
              x2={LINE_VIEW.width - LINE_VIEW.insetX}
              y1={y}
              y2={y}
              className="stroke-[var(--nd-rule)]"
              strokeWidth={1}
              strokeDasharray="3 4"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {geo.areaPath ? <path d={geo.areaPath} fill={`url(#${gradientId})`} /> : null}
          <line
            x1={LINE_VIEW.insetX}
            x2={LINE_VIEW.width - LINE_VIEW.insetX}
            y1={LINE_VIEW.bottom}
            y2={LINE_VIEW.bottom}
            className="stroke-[var(--nd-rule-strong)]"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          {geo.path ? (
            <path
              d={geo.path}
              className="stroke-[var(--chart-1)]"
              fill="none"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>
      </div>
      <AxisLabels points={points} />
      <div className="-mt-2 flex justify-between font-mono text-caption tabular-nums text-muted-foreground">
        <span>{geo.min === null ? '' : `最低 ${formatValue(geo.min)}`}</span>
        <span>{geo.max === null ? '' : `最高 ${formatValue(geo.max)}`}</span>
      </div>
    </ChartCard>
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