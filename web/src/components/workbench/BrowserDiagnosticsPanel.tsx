import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatBytes } from '@/lib/fileMeta'
import { cn } from '@/lib/utils'
import type { BrowserConsoleEntry, BrowserDiagnostics, BrowserNetworkRequest } from '@/types/desktop'

type DiagnosticsTab = 'network' | 'console' | 'performance'

const TABS: Array<{ id: DiagnosticsTab; label: string }> = [
  { id: 'network', label: '网络' },
  { id: 'console', label: '控制台' },
  { id: 'performance', label: '性能' },
]

const DIALOG_LABELS: Record<string, string> = {
  alert: '提示框',
  confirm: '确认框',
  prompt: '输入框',
  beforeunload: '离开页面确认',
}

function statusTone(entry: BrowserNetworkRequest): string {
  if (entry.failed) return 'text-destructive'
  if (entry.status == null) return 'text-status-warn'
  if (entry.status >= 400) return 'text-destructive'
  if (entry.status >= 300) return 'text-status-warn'
  return 'text-link'
}

function statusText(entry: BrowserNetworkRequest): string {
  if (entry.failed) return entry.blockedReason ? '已拦截' : '失败'
  return entry.status == null ? '等待中' : String(entry.status)
}

function levelTone(level: string): string {
  if (level === 'error') return 'text-destructive'
  if (level === 'warning' || level === 'warn') return 'text-status-warn'
  return 'text-link'
}

function msFromSeconds(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? `${Math.round(number * 1000)} ms` : '—'
}

function countValue(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? number.toLocaleString() : '—'
}

function byteValue(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? formatBytes(number) : '—'
}

function networkSummary(diagnostics: BrowserDiagnostics): string {
  const { requests, pending, blocked } = diagnostics.network
  const parts = [`已记录 ${requests.length} 条`, `待完成 ${pending} 条`]
  if (blocked.length > 0) parts.push(`被 allowlist 拦截 ${blocked.length} 条`)
  return parts.join(' · ')
}

export function BrowserDiagnosticsPanel({
  diagnostics,
  loading,
  error,
  onRefresh,
  onClose,
  onHandleDialog,
  handlingDialog = false,
}: {
  diagnostics: BrowserDiagnostics | null
  loading: boolean
  error: string
  onRefresh: () => void
  onClose: () => void
  onHandleDialog: (accept: boolean, promptText?: string) => void
  handlingDialog?: boolean
}) {
  const [tab, setTab] = useState<DiagnosticsTab>('network')
  const [dialogPrompt, setDialogPrompt] = useState('')
  const pendingDialog = diagnostics?.dialog ?? null

  useEffect(() => {
    if (!pendingDialog) {
      setDialogPrompt('')
      return
    }
    setDialogPrompt(pendingDialog.type === 'prompt' ? pendingDialog.defaultPrompt : '')
  }, [pendingDialog])

  return (
    <div className="h-full overflow-y-auto p-3" aria-label="页面诊断面板">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-ui font-medium text-foreground">页面诊断</p>
          <p className="truncate text-caption text-muted-foreground" title={diagnostics?.url}>
            {diagnostics?.title || diagnostics?.url || '当前页签'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost" disabled={loading} onClick={onRefresh}>
            {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
            刷新
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>关闭</Button>
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-caption text-destructive">
          {error}
        </p>
      )}

      {pendingDialog && (
        <div role="alert" className="mb-3 rounded-md border border-status-warn/40 bg-status-warn/10 p-3">
          <p className="text-ui font-medium text-foreground">
            页面等待对话框：{DIALOG_LABELS[pendingDialog.type] || pendingDialog.type}
          </p>
          <p className="mt-1 whitespace-pre-wrap break-words text-caption text-muted-foreground">
            {pendingDialog.message || '（空消息）'}
          </p>
          {pendingDialog.url && (
            <p className="mt-1 truncate font-mono text-micro text-muted-foreground" title={pendingDialog.url}>
              {pendingDialog.url}
            </p>
          )}
          {pendingDialog.type === 'prompt' && (
            <Input
              className="mt-2 h-8"
              aria-label="对话框输入内容"
              value={dialogPrompt}
              onChange={(event) => setDialogPrompt(event.target.value)}
              placeholder={pendingDialog.defaultPrompt || '输入内容'}
            />
          )}
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              disabled={handlingDialog}
              onClick={() => onHandleDialog(true, pendingDialog.type === 'prompt' ? dialogPrompt : undefined)}
            >
              确定
            </Button>
            <Button size="sm" variant="outline" disabled={handlingDialog} onClick={() => onHandleDialog(false)}>
              取消
            </Button>
          </div>
        </div>
      )}

      <div className="mb-3 flex flex-wrap gap-1" role="tablist" aria-label="诊断分类">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-pressed={tab === item.id}
            className={cn(
              'rounded-md px-2.5 py-1 font-mono text-micro transition-colors duration-fast focus-visible:ring-2 focus-visible:ring-ring/55',
              tab === item.id
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
            )}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading && !diagnostics ? (
        <div role="status" className="flex items-center gap-2 py-8 font-mono text-micro text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          正在读取页面诊断…
        </div>
      ) : !diagnostics ? (
        <p className="py-8 text-center text-caption text-muted-foreground">暂时没有诊断数据，点击刷新重试。</p>
      ) : tab === 'network' ? (
        <NetworkSection diagnostics={diagnostics} />
      ) : tab === 'console' ? (
        <ConsoleSection diagnostics={diagnostics} />
      ) : (
        <PerformanceSection diagnostics={diagnostics} />
      )}
    </div>
  )
}

function NetworkSection({ diagnostics }: { diagnostics: BrowserDiagnostics }) {
  const { requests, blocked } = diagnostics.network
  return (
    <div>
      <p className="mb-2 text-caption text-muted-foreground">{networkSummary(diagnostics)}</p>
      {blocked.length > 0 && (
        <div className="mb-2 rounded-md border border-destructive/30 bg-destructive/5 p-2">
          <p className="font-mono text-micro text-destructive">最近被 allowlist 拦截的请求</p>
          <ul className="mt-1 space-y-0.5">
            {blocked.slice(0, 3).map((item, index) => (
              <li key={`${item.at}-${index}`} className="truncate font-mono text-micro text-muted-foreground" title={item.url}>
                {item.host}
              </li>
            ))}
          </ul>
        </div>
      )}
      {requests.length === 0 ? (
        <p className="py-8 text-center text-caption text-muted-foreground">当前页签还没有捕获到网络请求。</p>
      ) : (
        <ul className="space-y-1.5">
          {requests.slice().reverse().map((entry) => (
            <li key={entry.id} className="rounded-md border border-border/60 px-2 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 font-mono text-micro text-muted-foreground">{entry.method}</span>
                <span className={cn('shrink-0 font-mono text-micro', statusTone(entry))}>{statusText(entry)}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-micro text-foreground" title={entry.url}>
                  {entry.url || '（空地址）'}
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap gap-x-2 text-caption text-muted-foreground">
                {entry.type && <span>{entry.type}</span>}
                {entry.durationMs != null && <span>{entry.durationMs} ms</span>}
                {entry.size != null && <span>{formatBytes(entry.size)}</span>}
                {entry.fromCache && <span>缓存</span>}
                {entry.fromServiceWorker && <span>Service Worker</span>}
                {entry.error && <span className="text-destructive">{entry.error}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function ConsoleSection({ diagnostics }: { diagnostics: BrowserDiagnostics }) {
  const logs: BrowserConsoleEntry[] = diagnostics.console.logs
  return (
    <div>
      <p className="mb-2 text-caption text-muted-foreground">
        最近 {logs.length} 条日志
        {diagnostics.console.error ? ` · 最近异常：${diagnostics.console.error}` : ''}
      </p>
      {logs.length === 0 ? (
        <p className="py-8 text-center text-caption text-muted-foreground">当前页签还没有控制台输出。</p>
      ) : (
        <ul className="space-y-1">
          {logs.slice().reverse().map((entry, index) => (
            <li key={`${entry.at}-${index}`} className="rounded-md border border-border/60 px-2 py-1.5">
              <div className="flex items-center gap-2 font-mono text-micro">
                <span className={cn('shrink-0', levelTone(entry.level))}>{entry.level}</span>
                <span className="shrink-0 text-muted-foreground">
                  {new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
                {entry.url && (
                  <span className="min-w-0 flex-1 truncate text-muted-foreground" title={entry.url}>
                    {entry.url}{entry.line != null ? `:${entry.line}` : ''}
                  </span>
                )}
              </div>
              <p className="mt-1 whitespace-pre-wrap break-all font-mono text-micro text-foreground">{entry.text}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function PerformanceSection({ diagnostics }: { diagnostics: BrowserDiagnostics }) {
  const navigation = diagnostics.performance.navigation
  const metrics = diagnostics.performance.metrics
  const navigationRows: Array<[string, string]> = [
    ['DOMContentLoaded', navigation?.domContentLoadedMs != null ? `${navigation.domContentLoadedMs} ms` : '—'],
    ['load 完成', navigation?.loadEventMs != null ? `${navigation.loadEventMs} ms` : '—'],
    ['DOM 可交互', navigation?.domInteractiveMs != null ? `${navigation.domInteractiveMs} ms` : '—'],
    ['页面总耗时', navigation?.durationMs != null ? `${navigation.durationMs} ms` : '—'],
    ['资源数量', navigation ? navigation.resourceCount.toLocaleString() : '—'],
    ['传输大小', navigation?.transferSize != null ? formatBytes(navigation.transferSize) : '—'],
  ]
  const metricRows: Array<[string, string]> = [
    ['脚本耗时', msFromSeconds(metrics.ScriptDuration)],
    ['任务耗时', msFromSeconds(metrics.TaskDuration)],
    ['布局耗时', msFromSeconds(metrics.LayoutDuration)],
    ['样式计算', msFromSeconds(metrics.RecalcStyleDuration)],
    ['DOM 节点', countValue(metrics.Nodes)],
    ['事件监听器', countValue(metrics.JSEventListeners)],
    ['JS 堆已用', byteValue(metrics.JSHeapUsedSize)],
    ['JS 堆总量', byteValue(metrics.JSHeapTotalSize)],
  ]
  return (
    <div>
      {!navigation && Object.keys(metrics).length === 0 ? (
        <p className="py-8 text-center text-caption text-muted-foreground">当前页签暂无可读取的性能指标。</p>
      ) : (
        <>
          <p className="mb-2 text-caption text-muted-foreground">页面加载</p>
          <div className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-1.5">
            {navigationRows.map(([label, value]) => (
              <MetricCard key={label} label={label} value={value} />
            ))}
          </div>
          <p className="mb-2 text-caption text-muted-foreground">运行时指标</p>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-1.5">
            {metricRows.map(([label, value]) => (
              <MetricCard key={label} label={label} value={value} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border/60 px-2 py-1.5">
      <p className="text-caption text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-mono text-ui text-foreground">{value}</p>
    </div>
  )
}
