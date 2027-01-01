import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMetricsStore } from '@/stores/metrics'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { StatusDot } from '@/components/ui/status-dot'
import type { LlmUsageCall, LlmUsageResponse } from '@/types'
import { cn } from '@/lib/utils'
import { formatTime } from '@/lib/datetime'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Disclosure, PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'
import { buildMetricDiagnosis, type DiagnosisState } from '@/lib/metricDiagnostics'

interface BarItem {
  label: string
  value: number
  display?: string
  kind?: 'default' | 'error'
}

function MetricKpi({ value, label, hint, error }: { value: string | number; label: string; hint?: string; error?: boolean }) {
  return (
    <div className="metric-kpi">
      <div className="metric-kpi-label">{label}</div>
      <div className={cn('metric-kpi-value', error && 'text-destructive')}>{value}</div>
      {hint ? <div className="metric-kpi-hint">{hint}</div> : null}
    </div>
  )
}

function BarChart({ items, maxValue, height = 140 }: { items: BarItem[]; maxValue?: number; height?: number }) {
  if (items.length === 0) return <div className="py-3 text-center font-mono text-micro text-muted-foreground">还没有样本，跑一次对话后这里开始统计</div>
  const maxVal = maxValue !== undefined && maxValue > 0 ? maxValue : Math.max(...items.map((i) => i.value), 1)
  return (
    <div className="flex flex-col gap-1 overflow-y-auto scrollbar-thin" style={{ maxHeight: height }}>
      {items.map((item, idx) => {
        const percent = maxVal > 0 ? Math.max(2, (item.value / maxVal) * 100) : 0
        return (
          <div key={`${item.label}-${idx}`} className="flex min-h-[20px] items-center gap-2.5 text-meta" title={`${item.label}: ${item.value}`}>
            <div className="w-[118px] shrink-0 truncate font-mono text-muted-foreground" title={item.label}>{item.label}</div>
            <div className="h-1.5 flex-1 overflow-hidden rounded-sm bg-[var(--nd-paper-sunken)]">
              <div className={cn('h-full', item.kind === 'error' ? 'bg-destructive' : 'bg-primary')} style={{ width: `${percent}%` }} />
            </div>
            <div className="w-[82px] shrink-0 truncate text-right font-mono text-micro text-foreground">{item.display ?? String(item.value)}</div>
          </div>
        )
      })}
    </div>
  )
}

function SparkBars({ data, height = 60 }: { data: number[]; height?: number }) {
  if (data.length < 2) return <div className="py-3 text-center font-mono text-micro text-muted-foreground">还需要一个采样点才能画出走势</div>
  const max = Math.max(...data, 1)
  return (
    <div className="flex items-end gap-px" style={{ height }}>
      {data.map((v, i) => (
        <div key={i} className="min-h-[2px] flex-1 bg-primary" style={{ height: `${Math.max(2, (v / max) * 100)}%` }} title={String(v)} />
      ))}
    </div>
  )
}

function formatUptime(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(0)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`
}

function formatTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1000000) return `${(n / 1000).toFixed(1)}K`
  return `${(n / 1000000).toFixed(2)}M`
}

function formatCost(n: number): string {
  if (n === 0) return '$0'
  if (n < 0.001) return `$${n.toFixed(5)}`
  if (n < 1) return `$${n.toFixed(4)}`
  return `$${n.toFixed(2)}`
}

function lampTone(id: string, state: DiagnosisState): 'success' | 'warning' | 'error' | 'muted' | 'primary' {
  if (state === 'issue') return 'error'
  if (state === 'observed') return id === 'model' ? 'primary' : 'success'
  if (state === 'idle') return 'muted'
  return 'primary'
}

export default function MetricsView() {
  const { snapshot, history, loading, error, refresh, loadHistory } = useMetricsStore()
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [historyWindow, setHistoryWindow] = useState(3600)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [recentCalls, setRecentCalls] = useState<LlmUsageCall[]>([])
  const [usageSummary, setUsageSummary] = useState<LlmUsageResponse | null>(null)
  const [callsLoading, setCallsLoading] = useState(false)
  const [callsError, setCallsError] = useState('')

  async function loadHistoryWith(windowSeconds: number) {
    setHistoryLoading(true)
    try { await loadHistory(windowSeconds) } finally { setHistoryLoading(false) }
  }

  const loadRecentCalls = useCallback(async () => {
    setCallsLoading(true)
    setCallsError('')
    try {
      const res = await api.getLlmUsage({ windowSeconds: 30 * 24 * 60 * 60 })
      setUsageSummary(res)
      setRecentCalls(res.recent_calls ?? [])
    } catch (e) {
      setCallsError(e instanceof Error ? e.message : String(e))
    } finally {
      setCallsLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    void loadRecentCalls()
    setHistoryLoading(true)
    void loadHistory(3600).finally(() => setHistoryLoading(false))
  }, [refresh, loadHistory, loadRecentCalls])

  useEffect(() => {
    if (!autoRefresh) return
    const id = setInterval(() => { void useMetricsStore.getState().refresh() }, 15000)
    return () => clearInterval(id)
  }, [autoRefresh])

  const statusCodeItems: BarItem[] = snapshot
    ? Object.entries(snapshot.http.status_codes).map(([code, count]) => ({
        label: code,
        value: count,
        kind: code.startsWith('5') ? 'error' : 'default',
      }))
    : []
  const statusCodeMax = statusCodeItems.length > 0 ? Math.max(...statusCodeItems.map((i) => i.value)) : 1
  const topPathItems: BarItem[] = snapshot
    ? Object.entries(snapshot.http.top_paths).map(([path, hist]) => ({
        label: path,
        value: hist.count,
        display: `${hist.count} / ${hist.avg_ms.toFixed(0)}ms`,
      }))
    : []
  const toolItems: BarItem[] = snapshot
    ? Object.entries(snapshot.tools.by_tool).map(([name, info]) => ({
        label: name,
        value: info.count,
        display: info.errors ? `${info.count} (err ${info.errors})` : String(info.count),
        kind: info.errors && info.errors > 0 ? 'error' : 'default',
      }))
    : []
  const modelItems: BarItem[] = snapshot
    ? Object.entries(snapshot.llm.by_model).map(([model, count]) => ({ label: model, value: count }))
    : []
  const httpHistorySeries = history ? history.snapshots.map((s) => s.http?.total_requests ?? 0) : []
  const toolHistorySeries = history ? history.snapshots.map((s) => s.tools?.total_calls ?? 0) : []
  const llmHistorySeries = history ? history.snapshots.map((s) => s.llm?.total_tokens_out ?? 0) : []
  const runtimeErrors = snapshot ? Object.values(snapshot.errors).reduce((sum, count) => sum + count, 0) : 0
  const diagnosis = snapshot ? buildMetricDiagnosis(snapshot, history, recentCalls) : null

  const revealEvidence = (targetId: string) => {
    const target = document.getElementById(targetId)
    if (!target) return
    const trigger = target.querySelector<HTMLButtonElement>(':scope > .page-disclosure-trigger')
    if (trigger && trigger.getAttribute('aria-expanded') !== 'true') trigger.click()
    target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    const focusTarget = trigger ?? target
    if (!focusTarget.hasAttribute('tabindex')) focusTarget.setAttribute('tabindex', '-1')
    focusTarget.focus({ preventScroll: true })
  }

  return (
    <PageFrame>
      <PageHeader
        title="运行指标"
        description="这段时间用了哪些模型、调用了什么工具、花了多久，都可以在这里看。"
        actions={
          <>
            <span className="nd-meta">
              {loading ? '刷新中…' : error ? <span className="text-destructive" title={error}>获取失败</span> : snapshot ? `运行 ${formatUptime(snapshot.uptime_seconds)}` : '等待数据'}
            </span>
            <Button variant="ghost" size="sm" onClick={() => void refresh()}>刷新</Button>
            <label className="metrics-auto-refresh">
              <Switch checked={autoRefresh} onCheckedChange={setAutoRefresh} aria-label="自动刷新" />
              <span>自动刷新</span>
              <span className="metrics-auto-refresh__hint">15s</span>
            </label>
          </>
        }
      />

      {!snapshot && loading ? (
        <div className="metric-detail-grid metric-detail-grid--four gap-px overflow-hidden rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-rule)]">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full" />
          ))}
        </div>
      ) : !snapshot ? (
        <div className="rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-6 py-12">
          <span className="nd-eyebrow">运行指标</span>
          <div className="nd-title-sm mt-2">暂无数据</div>
          <p className="mt-2 max-w-[52ch] text-body text-muted-foreground">后端还没收到指标，或服务刚启动。刷新一次试试；如果仍然为空，先确认后端健康检查。</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => void refresh()}>再刷新一次</Button>
        </div>
      ) : (
        <>
          {diagnosis && (
            <section id="metric-diagnosis" className="metric-diagnosis" aria-labelledby="metric-diagnosis-title">
              <div className="metric-diagnosis__lead">
                <span className="nd-eyebrow">当前判断</span>
                <h2 id="metric-diagnosis-title">{diagnosis.summary}</h2>
              </div>

              <div className="metric-diagnosis__lamps" aria-label="运行链路观察状态">
                {diagnosis.lamps.map((lamp) => (
                  <div key={lamp.id} className="metric-lamp" data-state={lamp.state}>
                    <div className="metric-lamp__head">
                      <StatusDot tone={lampTone(lamp.id, lamp.state)} size="sm" />
                      <span>{lamp.label}</span>
                      <strong>{lamp.value}</strong>
                    </div>
                    <p>{lamp.detail}</p>
                  </div>
                ))}
              </div>

              {diagnosis.findings.length > 0 ? (
                <div className="metric-findings" aria-label="值得先看">
                  <span className="metric-findings__label">值得先看</span>
                  <div className="metric-findings__list">
                    {diagnosis.findings.map((finding) => (
                      <button
                        key={finding.id}
                        type="button"
                        className="metric-finding"
                        data-tone={finding.tone}
                        onClick={() => revealEvidence(finding.targetId)}
                      >
                        <span className="metric-finding__mark" aria-hidden />
                        <span className="metric-finding__copy">
                          <strong>{finding.title}</strong>
                          <span>{finding.detail}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="metric-findings__clear">当前窗口没有需要优先处理的项目。</p>
              )}
            </section>
          )}

          <div id="metrics-overview" className="metric-overview">
            <MetricKpi value={snapshot.http.total_requests} label="HTTP 请求" hint={`采样 ${snapshot.http.latency_ms.count} 次延迟`} />
            <MetricKpi value={`${snapshot.http.latency_ms.avg_ms.toFixed(1)}ms`} label="平均延迟" hint={`峰值 ${snapshot.http.latency_ms.max_ms.toFixed(1)}ms`} />
            <MetricKpi value={snapshot.tools.total_calls} label="工具调用" hint={snapshot.tools.total_errors > 0 ? `${snapshot.tools.total_errors} 次错误` : '当前无工具错误'} error={snapshot.tools.total_errors > 0} />
            <MetricKpi value={snapshot.llm.total_calls} label="模型请求" hint={`输出 ${formatTokens(snapshot.llm.total_tokens_out)} tokens`} />
          </div>

          <PageSection title="运行明细" description="HTTP 请求先展开给你看。其他项目点开就能看到明细。">
            <div className="flex flex-col gap-2.5">
              <Disclosure
                id="metric-http"
                title="HTTP 请求"
                summary={`${snapshot.http.total_requests} 次请求 · 平均 ${snapshot.http.latency_ms.avg_ms.toFixed(1)}ms · 最大 ${snapshot.http.latency_ms.max_ms.toFixed(1)}ms`}
                defaultOpen
              >
                <div className="metric-detail-grid metric-detail-grid--four gap-px overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-rule)]">
                  <MetricKpi value={snapshot.http.total_requests} label="总请求数" hint="前端 → 本地后端" />
                  <MetricKpi value={snapshot.http.latency_ms.count} label="延迟样本" hint="进入统计的请求数" />
                  <MetricKpi value={`${snapshot.http.latency_ms.avg_ms.toFixed(1)}ms`} label="平均延迟" hint="越低越顺" />
                  <MetricKpi value={`${snapshot.http.latency_ms.max_ms.toFixed(1)}ms`} label="最大延迟" hint="观察长尾" />
                </div>
                <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
                  <div>
                    <div className="mb-2 font-mono text-micro text-muted-foreground">状态码分布</div>
                    <BarChart items={statusCodeItems} maxValue={statusCodeMax} height={96} />
                  </div>
                  <div>
                    <div className="mb-2 font-mono text-micro text-muted-foreground">Top 路径（按请求数）</div>
                    <BarChart items={topPathItems} height={160} />
                  </div>
                </div>
                <p className="mt-4 border-l-2 border-[var(--nd-rule-strong)] pl-3 font-mono text-micro leading-relaxed text-muted-foreground">
                  HTTP 延迟飙升或 5xx 占比变高，通常意味着后端卡顿、数据库锁等待或服务异常；先看状态码，再看 Top 路径。
                </p>
              </Disclosure>

              <Disclosure
                id="metric-tools"
                title="工具调用"
                summary={`${snapshot.tools.total_calls} 次调用 · ${snapshot.tools.total_errors} 次错误 · ${Object.keys(snapshot.tools.by_tool).length} 种工具`}
              >
                <div className="metric-detail-grid metric-detail-grid--three gap-px overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-rule)]">
                  <MetricKpi value={snapshot.tools.total_calls} label="总调用数" />
                  <MetricKpi value={snapshot.tools.total_errors} label="错误总数" error={snapshot.tools.total_errors > 0} />
                  <MetricKpi value={Object.keys(snapshot.tools.by_tool).length} label="工具种类" />
                </div>
                <div className="mt-5">
                  <div className="mb-2 font-mono text-micro text-muted-foreground">工具调用排行</div>
                  <BarChart items={toolItems} height={180} />
                </div>
              </Disclosure>

              <Disclosure
                id="metric-llm"
                title="模型用量"
                summary={`${snapshot.llm.total_calls} 次请求 · 输入 ${formatTokens(snapshot.llm.total_tokens_in)} · 输出 ${formatTokens(snapshot.llm.total_tokens_out)} · 缓存命中 ${snapshot.llm.cache_hit_rate === null ? '未知' : `${(snapshot.llm.cache_hit_rate * 100).toFixed(1)}%`}`}
              >
                <div className="metric-detail-grid metric-detail-grid--four gap-px overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-rule)]">
                  <MetricKpi value={snapshot.llm.total_calls} label="模型请求" />
                  <MetricKpi value={formatTokens(snapshot.llm.total_tokens_in)} label="输入 Tokens" />
                  <MetricKpi value={formatTokens(snapshot.llm.total_tokens_out)} label="输出 Tokens" />
                  <MetricKpi value={formatTokens(snapshot.llm.cache_read_tokens)} label="缓存读取 Tokens" />
                  <MetricKpi value={snapshot.llm.cache_hit_rate === null ? '—' : `${(snapshot.llm.cache_hit_rate * 100).toFixed(1)}%`} label="缓存命中率" />
                  <MetricKpi value={`${snapshot.llm.latency_ms.avg_ms.toFixed(1)}ms`} label="平均轮次时长" />
                  <MetricKpi value={usageSummary?.cost_total != null ? formatCost(usageSummary.cost_total) : usageSummary ? '未知' : '—'} label="估算成本" hint="美元 / 30 天" />
                </div>
                {(snapshot.llm.missing_usage_calls || snapshot.llm.cache_unobserved_calls) ? (
                  <p className="mt-4 text-body text-muted-foreground">
                    {snapshot.llm.missing_usage_calls || 0} 次请求未返回完整 Token 用量；{snapshot.llm.cache_unobserved_calls || 0} 次请求的缓存字段不可确认，命中率不会把它们当作未命中。
                  </p>
                ) : null}
                {snapshot.llm.cache_warm_calls ? (
                  <p className="mt-2 text-body text-muted-foreground">缓存预热调用：{snapshot.llm.cache_warm_calls} 次，读取 Token 计入总用量，但不计入对话缓存命中率。</p>
                ) : null}
                {usageSummary && (usageSummary.cost_unknown_calls || 0) > 0 && (
                  <p className="mt-2 text-body text-muted-foreground">
                    {usageSummary.cost_known_calls || 0} 次请求有目录价，{usageSummary.cost_unknown_calls} 次无可用单价；未知部分不会计成 0，成本合计可能显示为“未知”。
                  </p>
                )}
                {Object.keys(snapshot.llm.by_model).length > 0 && (
                  <div className="mt-5">
                    <div className="mb-2 font-mono text-micro text-muted-foreground">按模型统计轮次</div>
                    <BarChart items={modelItems} height={100} />
                  </div>
                )}
              </Disclosure>

              <Disclosure
                id="metric-recent"
                title="最近模型请求"
                summary={`${recentCalls.length} 条记录 · 保留 30 天`}
                className="mt-0"
              >
                <div className="mb-3 flex items-center justify-between gap-3">
                  <p className="max-w-[68ch] font-mono text-micro leading-relaxed text-muted-foreground">引擎逐次上报的用量账本；预热调用单独成行，不参与命中率计算。</p>
                  <Button variant="ghost" size="sm" disabled={callsLoading} onClick={() => void loadRecentCalls()}>
                    {callsLoading ? <Spinner className="size-3" /> : null} 刷新
                  </Button>
                </div>
                {callsError ? (
                  <p className="text-ui text-destructive">读取失败：{callsError}</p>
                ) : recentCalls.length === 0 ? (
                  <p className="border-t border-[var(--nd-rule)] py-5 font-mono text-micro text-muted-foreground">暂无请求记录。对话一发起，这里就会出现逐次请求的 Token 与耗时。</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-meta tabular-nums">
                      <thead>
                        <tr className="text-left text-caption text-muted-foreground">
                          <th className="py-2 pr-3 font-medium">时间</th>
                          <th className="py-2 pr-3 font-medium">模型</th>
                          <th className="py-2 pr-3 text-right font-medium">输入</th>
                          <th className="py-2 pr-3 text-right font-medium">输出</th>
                          <th className="py-2 pr-3 text-right font-medium">缓存读</th>
                          <th className="py-2 pr-3 text-right font-medium">耗时</th>
                          <th className="py-2 pr-3 text-right font-medium">估算成本</th>
                          <th className="py-2 font-medium">状态</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentCalls.slice(0, 30).map((c) => (
                          <tr key={c.id} className="border-t border-[var(--nd-rule)]">
                            <td className="whitespace-nowrap py-2 pr-3 text-muted-foreground">{formatTime(c.occurred_at)}</td>
                            <td className="max-w-[22ch] truncate py-2 pr-3" title={`${c.provider ?? '—'} / ${c.model ?? '—'}`}>{c.model ?? '—'}</td>
                            <td className="py-2 pr-3 text-right">{formatTokens(c.input_tokens ?? 0)}</td>
                            <td className="py-2 pr-3 text-right">{formatTokens(c.output_tokens ?? 0)}</td>
                            <td className="py-2 pr-3 text-right">{c.cache_read_tokens === null ? '—' : formatTokens(c.cache_read_tokens)}</td>
                            <td className="py-2 pr-3 text-right">{c.duration_ms === null ? '—' : c.duration_ms < 1000 ? `${c.duration_ms}ms` : `${(c.duration_ms / 1000).toFixed(1)}s`}</td>
                            <td className="py-2 pr-3 text-right" title={c.cost_status === 'catalog_estimate' ? '按模型目录价估算' : '该模型没有目录价'}>
                              {c.cost_status === 'catalog_estimate' && c.cost_total !== null ? formatCost(c.cost_total) : '—'}
                            </td>
                            <td className="py-2 text-muted-foreground">
                              {c.kind === 'cache_warm' ? '缓存预热' : c.usage_status === 'reported' ? '正常' : c.usage_status === 'partial' ? '用量不全' : '缺用量'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {recentCalls.length > 30 && <p className="mt-2 text-caption text-muted-foreground">仅显示最近 30 条（共 {recentCalls.length} 条）</p>}
                  </div>
                )}
              </Disclosure>

              {runtimeErrors > 0 && (
                <Disclosure id="metric-errors" title="错误统计" summary={`${runtimeErrors} 个应用错误`}>
                  <p className="mb-3 max-w-[68ch] font-mono text-micro leading-relaxed text-muted-foreground">按类别聚合的应用级错误。某类别突增说明对应子系统可能异常。</p>
                  <div className="metric-detail-grid metric-detail-grid--three gap-px overflow-hidden rounded-md border border-[var(--nd-rule)] bg-[var(--nd-rule)]">
                    {Object.entries(snapshot.errors).map(([category, count]) => (
                      <MetricKpi key={category} value={count} label={category} error />
                    ))}
                  </div>
                </Disclosure>
              )}

              <Disclosure id="metric-history" title="历史趋势" summary={`${history?.snapshots.length ?? 0} 个采样点 · 可切 30 分钟 ~ 24 小时`}>
                <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-[var(--nd-rule)] pb-2">
                  <select
                    value={historyWindow}
                    onChange={(e) => { const w = Number(e.target.value); setHistoryWindow(w); void loadHistoryWith(w) }}
                    className="border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-1.5 font-mono text-caption text-foreground outline-none focus-visible:border-brand"
                  >
                    <option value={1800}>最近 30 分钟</option>
                    <option value={3600}>最近 1 小时</option>
                    <option value={21600}>最近 6 小时</option>
                    <option value={86400}>最近 24 小时</option>
                  </select>
                  <button onClick={() => void loadHistoryWith(historyWindow)} className="border-b border-[var(--nd-rule-strong)] pb-2 font-mono text-micro text-muted-foreground transition-colors duration-fast ease-standard hover:border-brand hover:text-foreground">刷新</button>
                </div>
                {historyLoading ? (
                  <Skeleton className="h-24 w-full" />
                ) : !history || history.snapshots.length < 2 ? (
                  <p className="border-t border-[var(--nd-rule)] py-5 font-mono text-micro text-muted-foreground">暂无足够的历史快照。历史趋势需要至少两个采样点；等一会儿再来。</p>
                ) : (
                  <>
                    <div className="mt-3">
                      <div className="mb-2 font-mono text-micro text-muted-foreground">HTTP 请求数（{history.snapshots.length} 个采样点）</div>
                      <SparkBars data={httpHistorySeries} height={60} />
                    </div>
                    <div className="mt-4">
                      <div className="mb-2 font-mono text-micro text-muted-foreground">工具调用数</div>
                      <SparkBars data={toolHistorySeries} height={60} />
                    </div>
                    <div className="mt-4">
                      <div className="mb-2 font-mono text-micro text-muted-foreground">LLM Tokens（输出）</div>
                      <SparkBars data={llmHistorySeries} height={60} />
                    </div>
                  </>
                )}
              </Disclosure>
            </div>
          </PageSection>

          <PageSection title="指标说明" className="mt-8">
            <Disclosure title="这些数字分别说明什么？" summary="HTTP / 工具 / 模型 / 错误 / 历史趋势的阅读顺序">
              <div className="max-w-[76ch] space-y-2 text-body leading-relaxed text-muted-foreground">
                <p>本页展示 Maxma 后端进程的实时运行数据，帮助判断应用是否健康、AI 是否按预期工作。</p>
                <ul className="list-disc space-y-1 pl-5">
                  <li><strong className="text-foreground">HTTP 请求</strong>：前端与本地后端通信的请求数与延迟。延迟突然飙高说明后端响应变慢。</li>
                  <li><strong className="text-foreground">工具调用</strong>：AI 实际使用的工具次数（搜索、文件读写、MCP 等）。错误数大于 0 提示有工具失败。</li>
                  <li><strong className="text-foreground">模型请求</strong>：按每条助手模型响应统计，工具循环中的多次请求分别计数。未返回的用量保持未知，不会用估算值冒充 API 用量。</li>
                  <li><strong className="text-foreground">错误统计</strong>：按类别聚合的应用错误。健康状态下应为空或极少。</li>
                  <li><strong className="text-foreground">历史趋势</strong>：可切换 30 分钟 ~ 24 小时窗口，观察指标随时间的变化。</li>
                </ul>
                <p className="font-mono text-micro">想看“AI 在什么时候做了什么”？前往<Link to="/privacy" className="text-foreground underline underline-offset-4">隐私仪表盘</Link>的审计日志区。</p>
              </div>
            </Disclosure>
          </PageSection>
        </>
      )}
    </PageFrame>
  )
}
