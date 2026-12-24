/**
 * RuntimeStatusStrip — 工作台顶部单行轻量状态条（不新增 Pane）。
 *
 * 只在本组件内部订阅 Runtime、连接与运行摘要；它变化时不会带动 WorkbenchHost
 * 或聊天区重渲染。详细运行记录、事件与指标收进 RuntimeDiagnosticsDrawer。
 */

import { memo, useMemo } from 'react'
import { Activity } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useRuntimeRunsStore } from '@/stores/runtimeRuns'
import type { SessionSyncStatus } from '@/types/runtime'
import { useRuntimeSnapshot } from './useRuntimeSnapshot'

const EMPTY_SYNC: SessionSyncStatus = {}

function syncSummary(sync: SessionSyncStatus): { text: string; conflict: boolean } | null {
  const items: Array<[string, string | undefined]> = [
    ['演示', sync.deck],
    ['画布', sync.canvas],
    ['材料', sync.materials],
  ]
  const active = items.filter(([, status]) => status && status !== 'idle')
  if (!active.length) return null
  const conflict = active.some(([, status]) => status === 'conflict')
  const label = active.map(([name, status]) => {
    const word = status === 'conflict' ? '冲突' : status === 'error' || status === 'offline' ? '异常' : '待同步'
    return `${name}${word}`
  }).join(' · ')
  return { text: label, conflict }
}

export const RuntimeStatusStrip = memo(function RuntimeStatusStrip({
  sessionId,
  isOpen,
  onOpenDiagnostics,
}: {
  sessionId?: string
  isOpen: boolean
  onOpenDiagnostics: () => void
}) {
  const { snapshot, runtimeView } = useRuntimeSnapshot(sessionId, { enabled: isOpen })
  const runs = useRuntimeRunsStore((state) => (sessionId ? state.runs.get(sessionId) : undefined))
  const sync = useRuntimeRunsStore((state) => (sessionId ? state.sync[sessionId] : undefined)) ?? EMPTY_SYNC

  const activeRunCount = useMemo(
    () => (runs ?? []).filter((run) => ['queued', 'running', 'waiting_network', 'committing'].includes(run.state)).length,
    [runs],
  )
  const syncInfo = useMemo(() => syncSummary(sync), [sync])

  return (
    <div
      data-runtime-strip="true"
      className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-[var(--nd-paper-sunken)] px-2.5 text-micro"
    >
      <div className="flex min-w-0 items-center gap-2">
        {sessionId ? (
          <span
            role="status"
            aria-live="polite"
            data-runtime-status={runtimeView.label}
            data-runtime-event-seq={snapshot?.eventSeq ?? ''}
            title={`Runtime：${runtimeView.detail}`}
            className={cn(
              'inline-flex min-w-0 shrink-0 items-center gap-1 rounded-sm border px-1.5 py-0.5 font-normal whitespace-nowrap',
              runtimeView.tone === 'success' && 'border-success/30 text-success',
              runtimeView.tone === 'warning' && 'border-warning/35 text-warning',
              runtimeView.tone === 'danger' && 'border-destructive/35 text-destructive',
              runtimeView.tone === 'muted' && 'border-border text-muted-foreground',
            )}
          >
            <span aria-hidden="true" className={cn(
              'size-1.5 shrink-0 rounded-full',
              runtimeView.tone === 'success' && 'bg-success',
              runtimeView.tone === 'warning' && 'bg-warning',
              runtimeView.tone === 'danger' && 'bg-destructive',
              runtimeView.tone === 'muted' && 'bg-muted-foreground',
            )} />
            <span className="truncate">{runtimeView.label}</span>
          </span>
        ) : (
          <span className="text-muted-foreground">未选择会话</span>
        )}
        {activeRunCount > 0 && (
          <span data-runtime-active-runs={activeRunCount} className="truncate text-muted-foreground">运行 {activeRunCount}</span>
        )}
        {syncInfo && (
          <span
            data-runtime-sync-summary={syncInfo.text}
            className={cn('truncate', syncInfo.conflict ? 'text-destructive' : 'text-warning')}
          >
            {syncInfo.text}
          </span>
        )}
      </div>
      <Button
        variant="ghost"
        size="xs"
        className="h-5 shrink-0 gap-1 px-1.5 text-micro font-normal text-muted-foreground hover:text-foreground"
        aria-label="打开运行诊断"
        title="查看运行记录、同步与诊断信息"
        data-runtime-diagnostics-open="true"
        onClick={onOpenDiagnostics}
      >
        <Activity className="size-3" aria-hidden="true" />
        诊断
      </Button>
    </div>
  )
})
