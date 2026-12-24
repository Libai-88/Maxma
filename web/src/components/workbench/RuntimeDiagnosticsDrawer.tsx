/**
 * RuntimeDiagnosticsDrawer — 工作台内的覆盖式运行诊断抽屉。
 *
 * 绝对定位在工作台 `<aside>` 内部（aside overflow-hidden），不新增 Pane、
 * 不压缩创作区宽度、不遮挡左侧主聊天区。展示进程健康（Supervisor）、能力插件
 * 启停、Runtime、AgentRun、同步、最近事件与指标。后端暂不可达时进程健康与插件区仍可用。
 */

import { useEffect, useRef, useState } from 'react'
import { RefreshCw, RotateCw, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { pluginRegistryStore, usePluginRegistryState } from '@/lib/pluginRegistry'
import {
  createDefaultProcessTransport,
  fetchProcessHealth,
  restartRuntimeProcess,
  type ProcessHealth,
  type ProcessName,
  type RuntimeTransport,
} from '@/lib/runtimeTransport'
import { useSessionRuntimeStore } from '@/stores/sessionRuntime'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import type { SyncStatus } from '@/types/runtime'
import { useRuntimeDiagnostics } from './useRuntimeSnapshot'

const RUN_STATE_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_network: '等网络',
  waiting_user: '待确认',
  committing: '写入中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
}

const SYNC_LABEL: Record<SyncStatus, string> = {
  idle: '已同步',
  pending: '待同步',
  syncing: '同步中',
  conflict: '有冲突',
  offline: '离线',
  error: '异常',
}

const PROCESS_LABEL: Record<ProcessName, string> = {
  backend: 'Backend',
  sidecar: 'Sidecar',
  browser: 'Browser Bridge',
  worker: 'Session Worker',
}

const PROCESS_STATUS_LABEL: Record<ProcessHealth['status'], string> = {
  starting: '启动中',
  ready: '正常',
  stopped: '已停止',
  failed: '失败',
  restarting: '重启中',
}

const PLUGIN_HEALTH_LABEL: Record<string, string> = {
  healthy: '正常',
  degraded: '降级',
  disabled: '已停用',
  failed: '加载失败',
  incompatible: '版本不兼容',
}

function fmtTime(at: number): string {
  if (!Number.isFinite(at)) return ''
  try {
    return new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
  } catch {
    return ''
  }
}

function fmtDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
}

export function RuntimeDiagnosticsDrawer({
  open,
  sessionId,
  onClose,
}: {
  open: boolean
  sessionId?: string
  onClose: () => void
}) {
  const diagnostics = useRuntimeDiagnostics(sessionId)
  const runsError = useRuntimeRunsStore((state) => (sessionId ? state.runsErrors.get(sessionId) : undefined))
  const refreshRuns = useRuntimeRunsStore((state) => state.refreshRuns)
  const recoverRuntime = useSessionRuntimeStore((state) => state.recover)
  const pluginState = usePluginRegistryState()

  const transportRef = useRef<RuntimeTransport | null>(null)
  const [processes, setProcesses] = useState<ProcessHealth[]>([])
  const [processError, setProcessError] = useState<string | null>(null)
  const [transportKind, setTransportKind] = useState<string>('')
  const [restartingName, setRestartingName] = useState<string | null>(null)
  const [pluginsExpanded, setPluginsExpanded] = useState(true)

  const getTransport = () => {
    if (!transportRef.current) transportRef.current = createDefaultProcessTransport()
    return transportRef.current
  }

  const refreshProcesses = async () => {
    try {
      const transport = getTransport()
      await transport.connect()
      const rows = await fetchProcessHealth(transport)
      setTransportKind(transport.kind)
      setProcesses(rows)
      setProcessError(null)
    } catch (error) {
      setProcessError(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    if (open && sessionId) void refreshRuns(sessionId)
  }, [open, sessionId, refreshRuns])

  useEffect(() => {
    if (!open) return
    void refreshProcesses()
    void pluginRegistryStore.load(true)
    const bridge = window.maxmaDesktop?.supervisor
    if (bridge?.onEvent) {
      bridge.onEvent((next) => {
        setProcesses(next)
        setTransportKind('local-ipc')
      })
      return () => bridge.offEvent?.()
    }
    return undefined
  }, [open])

  useEffect(() => {
    return () => {
      void transportRef.current?.close()
      transportRef.current = null
    }
  }, [])

  if (!open) return null

  const runs = (diagnostics?.runs ?? []).slice(0, 15)
  const events = (diagnostics?.recentEvents ?? []).slice(-10).reverse()
  const sync = diagnostics?.sync ?? {}
  const metrics = diagnostics?.metrics

  async function restartProcess(name: ProcessName) {
    setRestartingName(name)
    setProcessError(null)
    try {
      const transport = getTransport()
      await transport.connect()
      await restartRuntimeProcess(transport, name)
      await refreshProcesses()
    } catch (error) {
      setProcessError(error instanceof Error ? error.message : String(error))
    } finally {
      setRestartingName(null)
    }
  }

  return (
    <div
      className="absolute inset-0 z-30 flex justify-end bg-background/25"
      onClick={onClose}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="运行诊断"
        data-runtime-diagnostics-drawer="true"
        className="flex h-full w-[min(340px,94%)] flex-col border-l border-border bg-background elev-3"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <span className="text-caption font-medium text-foreground">运行诊断</span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="刷新运行诊断"
              title="刷新进程健康、运行记录与 Runtime 状态"
              data-diagnostics-refresh="true"
              onClick={() => {
                void refreshProcesses()
                void pluginRegistryStore.load(true)
                if (sessionId) {
                  void refreshRuns(sessionId)
                  void recoverRuntime(sessionId).catch(() => {})
                }
              }}
            >
              <RefreshCw className="size-3.5" />
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label="关闭运行诊断" title="关闭（Esc）" onClick={onClose}>
              <X className="size-3.5" />
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin p-3 text-caption">
          <div className="mb-3 flex flex-col gap-3">
            <section data-process-health-section="true" data-transport-kind={transportKind}>
              <h3 className="nd-eyebrow mb-1.5">进程健康（Supervisor）</h3>
              <ul className="flex flex-col gap-1" data-process-health-list="true">
                {(processes.length ? processes : (['backend', 'sidecar', 'browser', 'worker'] as ProcessName[]).map((name): ProcessHealth => ({
                  name, status: 'starting', restartCount: 0,
                }))).map((proc) => (
                  <li
                    key={proc.name}
                    data-process-name={proc.name}
                    data-process-status={proc.status}
                    className="rounded-md border border-border/70 px-2 py-1.5 text-micro"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{PROCESS_LABEL[proc.name] ?? proc.name}</span>
                      <div className="flex items-center gap-1.5">
                        <span className={cn(
                          proc.status === 'ready' ? 'text-success' : proc.status === 'failed' || proc.status === 'stopped' ? 'text-destructive' : 'text-warning',
                        )} data-process-status-text="true">
                          {PROCESS_STATUS_LABEL[proc.status] ?? proc.status}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`重启 ${PROCESS_LABEL[proc.name]}`}
                          title={`单独重启 ${PROCESS_LABEL[proc.name]}`}
                          disabled={restartingName !== null}
                          data-process-restart={proc.name}
                          onClick={() => void restartProcess(proc.name)}
                        >
                          <RotateCw className={cn('size-3', restartingName === proc.name && 'animate-spin')} />
                        </Button>
                      </div>
                    </div>
                    <p className="mt-0.5 text-muted-foreground">
                      pid {proc.pid ?? '—'} · 重启 {proc.restartCount} 次{proc.startedAt ? ` · ${fmtTime(proc.startedAt)}` : ''}
                    </p>
                    {proc.lastError && <p className="mt-0.5 line-clamp-2 text-destructive" title={proc.lastError}>{proc.lastError}</p>}
                  </li>
                ))}
              </ul>
              {processError && <p className="mt-1 text-micro text-destructive" data-process-health-error="true">{processError}</p>}
            </section>

            <section data-capability-plugins-details="true">
              <button
                type="button"
                className="nd-eyebrow flex items-center gap-1 text-left"
                aria-expanded={pluginsExpanded}
                data-capability-plugins-expand="true"
                onClick={() => setPluginsExpanded((value) => !value)}
              >
                <span>能力插件（{pluginState.plugins.length || '…'}）</span>
                <span className="text-muted-foreground">{pluginsExpanded ? '收起' : '展开'}</span>
              </button>
              {pluginsExpanded && (
                <ul className="mt-1.5 flex flex-col gap-1" data-capability-plugin-list="true">
                  {pluginState.plugins.map((plugin) => (
                    <li
                      key={plugin.id}
                      data-plugin-id={plugin.id}
                      data-plugin-enabled={String(plugin.status === 'loaded')}
                      data-plugin-health={plugin.health}
                      className="rounded-md border border-border/70 px-2 py-1.5 text-micro"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-foreground">{plugin.title}</span>
                        <div className="flex items-center gap-1.5">
                          <span className={plugin.health === 'healthy' ? 'text-success' : plugin.health === 'disabled' ? 'text-muted-foreground' : 'text-warning'}>
                            {PLUGIN_HEALTH_LABEL[plugin.health] ?? plugin.health}
                          </span>
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-5 px-1.5 text-micro"
                            disabled={pluginState.togglingId !== null || (plugin.status !== 'loaded' && plugin.status !== 'disabled')}
                            data-plugin-toggle={plugin.id}
                            onClick={() => void pluginRegistryStore.toggle(plugin.id, !(plugin.status === 'loaded'))}
                          >
                            {(plugin.status !== 'loaded' && plugin.status !== 'disabled')
                              ? '已隔离'
                              : plugin.status === 'loaded' ? '停用' : '启用'}
                          </Button>
                        </div>
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-muted-foreground">
                        {plugin.manifest.dependencies?.length ? `依赖：${plugin.manifest.dependencies.join('、')} · ` : ''}
                        工具 {plugin.manifest.tools?.length ?? 0} · Pane {plugin.manifest.panes?.length ?? 0}
                      </p>
                      {plugin.error && <p className="mt-0.5 line-clamp-2 text-destructive" title={plugin.error.message}>{plugin.error.code}：{plugin.error.message}</p>}
                    </li>
                  ))}
                </ul>
              )}
                {!pluginState.registryEnabled && <p className="mt-1 text-micro text-muted-foreground">MAXMA_PLUGIN_REGISTRY=off：插件裁剪已回退关闭。</p>}
                {pluginState.error && <p className="mt-1 text-micro text-destructive" data-plugin-error="true">{pluginState.error}</p>}
            </section>
          </div>

          {!diagnostics ? (
            <p className="py-4 text-center text-micro text-muted-foreground">正在读取 Runtime 状态…</p>
          ) : (
            <div className="flex flex-col gap-3">
              <section>
                <h3 className="nd-eyebrow mb-1.5">Runtime</h3>
                <div className="rounded-md border border-border bg-muted/20 p-2 text-micro text-muted-foreground">
                  <p>状态：{diagnostics.runtime.status} · 事件 {diagnostics.runtime.eventSeq}</p>
                  <p className="mt-0.5">心跳：{diagnostics.runtime.lastHeartbeatAt ? fmtTime(diagnostics.runtime.lastHeartbeatAt) : '—'}</p>
                  {diagnostics.runtime.lastError && (
                    <p className="mt-1 text-destructive">{diagnostics.runtime.lastError.code}：{diagnostics.runtime.lastError.message}</p>
                  )}
                </div>
              </section>

              <section>
                <h3 className="nd-eyebrow mb-1.5">同步状态</h3>
                <div className="flex flex-wrap gap-1.5 text-micro" data-diagnostics-sync="true">
                  {([['deck', '演示', sync.deck], ['canvas', '画布', sync.canvas], ['materials', '材料', sync.materials]] as const).map(([key, label, status]) => (
                    <span
                      key={key}
                      data-sync-surface={key}
                      data-sync-status={status ?? 'idle'}
                      className={cn(
                        'rounded-sm border px-1.5 py-0.5',
                        status === 'conflict' || status === 'error' ? 'border-destructive/35 text-destructive'
                          : status && status !== 'idle' ? 'border-warning/35 text-warning' : 'border-border text-muted-foreground',
                      )}
                    >
                      {label} · {SYNC_LABEL[status ?? 'idle']}
                    </span>
                  ))}
                </div>
              </section>

              <section>
                <h3 className="nd-eyebrow mb-1.5">运行记录（{runs.length}）</h3>
                {runsError && <p className="mb-1 text-micro text-destructive">{runsError}</p>}
                {runs.length === 0 ? (
                  <p className="text-micro text-muted-foreground">暂无持久化运行记录</p>
                ) : (
                  <ul className="flex flex-col gap-1" data-diagnostics-runs="true">
                    {runs.map((run) => {
                      const failureKind = typeof run.receipt?.failureKind === 'string' ? run.receipt.failureKind : undefined
                      const elapsed = typeof run.receipt?.elapsed === 'number' ? run.receipt.elapsed * 1000 : undefined
                      return (
                        <li
                          key={run.id}
                          data-run-id={run.runId || run.id}
                          data-run-state={run.state}
                          className="rounded-md border border-border/70 px-2 py-1.5 text-micro"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-foreground">{run.title}</span>
                            <span className={cn(
                              'shrink-0',
                              run.state === 'failed' ? 'text-destructive' : run.state === 'succeeded' ? 'text-success' : 'text-warning',
                            )}>
                              {RUN_STATE_LABEL[run.state] ?? run.state}
                            </span>
                          </div>
                          <p className="mt-0.5 text-muted-foreground">
                            {fmtTime(run.updatedAt)} · {fmtDuration(elapsed)}
                            {run.materialIds.length > 0 && ` · 材料 ${run.materialIds.length}`}
                            {run.objectIds.length > 0 && ` · 对象 ${run.objectIds.length}`}
                            {failureKind && ` · ${failureKind}`}
                          </p>
                          {(run.error || run.summary) && (
                            <p className="mt-0.5 line-clamp-2 text-muted-foreground/90" title={run.error || run.summary}>
                              {run.error || run.summary}
                            </p>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>

              <section>
                <h3 className="nd-eyebrow mb-1.5">最近事件</h3>
                {events.length === 0 ? (
                  <p className="text-micro text-muted-foreground">暂无最近事件</p>
                ) : (
                  <ul className="flex flex-col gap-0.5 font-mono text-micro text-muted-foreground" data-diagnostics-events="true">
                    {events.map((event, index) => (
                      <li key={`${event.at}-${index}`} className="flex items-center justify-between gap-2">
                        <span className="truncate">{event.type}</span>
                        <span>{fmtTime(event.at)} · {event.ok ? 'ok' : 'fail'}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {metrics && (
                <section>
                  <h3 className="nd-eyebrow mb-1.5">指标摘要</h3>
                  <div className="grid grid-cols-2 gap-1 text-micro text-muted-foreground" data-diagnostics-metrics="true">
                    <span>本轮耗时：{fmtDuration(metrics.lastTurnMs)}</span>
                    <span>末次工具：{fmtDuration(metrics.lastToolMs)}</span>
                    <span>工具字符：{metrics.toolResultChars ?? 0}</span>
                    <span>上下文：{metrics.contextUsage !== undefined ? `${metrics.contextUsage.toFixed(0)}%` : '—'}</span>
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
