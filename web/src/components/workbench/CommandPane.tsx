/**
 * CommandPane — 工作区命令运行器（P2，无 TTY，不是终端）。
 *
 * 每次运行一次性进程，cwd 由后端锁到工作区根；默认关闭，用户显式启用并
 * 自己点“运行”。不做交互式 shell，也不保存命令历史到服务端。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, CircleAlert, Loader2, Maximize2, Minimize2, Play, RefreshCw, Square, SquareTerminal } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { LoadingState } from '@/components/ui/surface'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { generateUUID } from '@/utils/env'
import type { CommandResult, WorkspaceRoot } from '@/types/workspace'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { subscribeWorkspaceRootsChanged } from './workspaceRootsBus'
import { SplitFrame } from './SplitFrame'
import { SPLIT_BOUNDS, SPLIT_DEFAULTS, SPLIT_SNAP_POINTS } from '@/lib/windowLayout'
import { useWorkbenchStore } from '@/stores/workbench'

const ENABLED_KEY = 'maxmahere.command-runner.enabled'

export function CommandPane() {
  const [roots, setRoots] = useState<WorkspaceRoot[]>([])
  const [rootId, setRootId] = useState('')
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(ENABLED_KEY) === '1' } catch { return false }
  })
  const [command, setCommand] = useState('')
  const [timeoutMs, setTimeoutMs] = useState(60000)
  const [allowNetwork, setAllowNetwork] = useState(false)
  const [result, setResult] = useState<CommandResult | null>(null)
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState('')
  const [loadingRoots, setLoadingRoots] = useState(true)
  const runningIdRef = useRef('')
  const commandsLayout = useWorkbenchStore((state) => state.splitLayouts.commands)
  const setSplitMode = useWorkbenchStore((state) => state.setSplitMode)
  const setSplitRatio = useWorkbenchStore((state) => state.setSplitRatio)
  const canFocusOutput = Boolean(result || running)
  const outputToggleLabel = commandsLayout.mode === 'split'
    ? '专注命令输出'
    : commandsLayout.mode === 'secondary' ? '返回命令输入' : '返回分栏'

  function toggleOutputFocus() {
    setSplitMode('commands', commandsLayout.mode === 'split' ? 'secondary' : 'split')
  }

  const activeRoot = useMemo(() => roots.find((root) => root.id === rootId) ?? roots[0] ?? null, [rootId, roots])

  useEffect(() => {
    let alive = true
    const loadRoots = () => {
      void api.listWorkspaceRoots().then((response) => {
        if (!alive) return
        setRoots(response.roots)
        setRootId((current) => response.roots.some((root) => root.id === current) ? current : response.roots[0]?.id ?? '')
      }).catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)) })
        .finally(() => { if (alive) setLoadingRoots(false) })
    }
    loadRoots()
    const unsubscribe = subscribeWorkspaceRootsChanged(loadRoots)
    return () => {
      alive = false
      unsubscribe()
    }
  }, [])

  async function toggleEnabled() {
    if (!enabled && !(await confirmAction({ message: '命令以当前系统账号执行，可读写工作区并能访问网络。它不是沙箱；确定启用？', danger: true, confirmText: '启用' }))) return
    const next = !enabled
    setEnabled(next)
    try { localStorage.setItem(ENABLED_KEY, next ? '1' : '0') } catch { /* ignore */ }
  }

  async function run() {
    if (!activeRoot || !command.trim() || running) return
    const runId = generateUUID()
    runningIdRef.current = runId
    setRunning(true)
    setStopping(false)
    setError('')
    setResult(null)
    try {
      setResult(await api.workspaceRun(activeRoot.id, command.trim(), timeoutMs, {
        allowNetwork,
        runId,
      }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (runningIdRef.current === runId) {
        runningIdRef.current = ''
        setRunning(false)
        setStopping(false)
      }
    }
  }

  async function stop() {
    const runId = runningIdRef.current
    if (!runId || stopping) return
    setStopping(true)
    setError('')
    try {
      const response = await api.workspaceCancel(runId)
      if (!response.cancelled) {
        setStopping(false)
        setError('命令已结束，无需停止')
      }
    } catch (e) {
      setStopping(false)
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  // 离开会让本面板卸载的页面/会话时停止仍在运行的命令，避免后台留下孤儿进程。
  useEffect(() => () => {
    const runId = runningIdRef.current
    if (!runId) return
    runningIdRef.current = ''
    void api.workspaceCancel(runId).catch(() => { /* 面板已卸载，尽力而为 */ })
  }, [])

  if (loadingRoots) return <LoadingState label="加载工作区…" className="flex-1 justify-center text-caption" />

  if (!activeRoot) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <SquareTerminal className="size-7 text-muted-foreground" />
        <p className="text-caption text-foreground">还没有工作区</p>
        <p className="text-micro text-muted-foreground">先在“文件”标签页授权一个文件夹。</p>
      </div>
    )
  }

  if (!enabled) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 border-y border-dashed border-[var(--nd-rule)] p-6 text-center">
        <CircleAlert className="size-7 text-muted-foreground" />
        <div>
          <p className="text-caption text-foreground">命令运行器默认关闭</p>
          <p className="mt-1 text-micro text-muted-foreground">它不是终端：每次只运行一条命令，cwd 固定在工作区根，超时会杀进程树。命令以你的系统账号权限执行，没有沙箱。</p>
        </div>
        {error && <p className="text-micro text-destructive">{error}</p>}
        <Button size="sm" onClick={toggleEnabled}><Play className="mr-1 size-3.5" />启用命令运行器</Button>
      </div>
    )
  }

  return (
    <SplitFrame
      className="flex-1"
      mode={commandsLayout.mode}
      ratio={commandsLayout.ratio}
      defaultRatio={SPLIT_DEFAULTS.commands.ratio}
      minRatio={SPLIT_BOUNDS.commands.min}
      maxRatio={SPLIT_BOUNDS.commands.max}
      snapPoints={SPLIT_SNAP_POINTS.commands}
      primaryLabel="命令输入"
      secondaryLabel="命令输出"
      onModeChange={(mode) => setSplitMode('commands', mode)}
      onRatioChange={(ratio) => setSplitRatio('commands', ratio)}
      primary={(
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto scrollbar-thin pr-1">
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <select
            aria-label="命令运行器工作区"
            value={activeRoot.id}
            disabled={running}
            onChange={(event) => setRootId(event.target.value)}
            className="h-7 w-full appearance-none truncate border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] pl-2 pr-7 text-caption outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            {roots.map((root) => <option key={root.id} value={root.id}>{root.label}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 top-1.5 size-3.5 text-muted-foreground" />
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={outputToggleLabel}
          title={outputToggleLabel}
          disabled={commandsLayout.mode === 'split' && !canFocusOutput}
          onClick={toggleOutputFocus}
        >
          {commandsLayout.mode === 'secondary' ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>
        <Button size="xs" variant="ghost" onClick={toggleEnabled} aria-label="关闭命令运行器">关闭</Button>
      </div>
      <p className="truncate px-1 text-micro text-muted-foreground" title={activeRoot.path}>{activeRoot.path}</p>

      <div className="flex items-center justify-between gap-2 px-1">
        <label className="flex items-center gap-1.5 text-micro text-muted-foreground">
          <Switch
            size="sm"
            checked={allowNetwork}
            onCheckedChange={setAllowNetwork}
            disabled={running}
            aria-label="允许网络命令"
          />
          允许联网（curl/wget/ssh 等）
        </label>
        {allowNetwork && <span className="shrink-0 text-micro text-destructive">已放行网络命令</span>}
      </div>

      <div className="flex items-center gap-1">
        <Input
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          placeholder="输入一条命令，例如 git status"
          className="h-8 min-w-0 flex-1 font-mono text-caption"
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void run() }}
          aria-label="命令"
        />
        <select
          aria-label="超时"
          value={timeoutMs}
          onChange={(event) => setTimeoutMs(Number(event.target.value))}
          className="h-8 shrink-0 border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] px-2 text-micro text-muted-foreground"
        >
          <option value={30000}>30s</option>
          <option value={60000}>60s</option>
          <option value={120000}>120s</option>
        </select>
        {running ? (
          <Button size="icon-sm" aria-label="停止命令" title="停止" disabled={stopping} onClick={() => void stop()}>
            <Square className="size-3" />
          </Button>
        ) : (
          <Button size="icon-sm" aria-label="运行命令" title="运行" disabled={!command.trim()} onClick={() => void run()}>
            <Play className="size-3.5" />
          </Button>
        )}
      </div>

      {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-caption text-destructive">{error}</p>}
        </div>
      )}
      secondary={(
        <div className="flex min-h-0 flex-1 flex-col gap-1">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-micro text-muted-foreground">命令输出</span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={outputToggleLabel}
              title={outputToggleLabel}
              onClick={toggleOutputFocus}
            >
              {commandsLayout.mode === 'secondary' ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
            </Button>
          </div>
          {result && (
            <div className="flex min-h-0 flex-1 flex-col border-y border-[var(--nd-rule)] bg-[var(--nd-paper)]">
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1.5 text-micro text-muted-foreground">
                <span className={cn('font-mono', result.exitCode === 0 ? 'text-foreground' : 'text-destructive')}>
                  exit {result.exitCode ?? result.signal ?? '?'}
                </span>
                <span>{result.durationMs} ms</span>
                {result.timedOut && <span className="text-destructive">超时，已杀进程树</span>}
                {result.cancelled && <span className="text-destructive">已停止</span>}
                {result.truncated && <span className="text-destructive">输出截断</span>}
                <Button variant="ghost" size="xs" className="ml-auto" onClick={() => setResult(null)}><RefreshCw className="mr-1 size-3" />清空</Button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto scrollbar-thin p-2 font-mono text-caption leading-5">
                {result.stdout && <pre className="whitespace-pre-wrap text-foreground">{result.stdout}</pre>}
                {result.stderr && <pre className="mt-2 whitespace-pre-wrap text-destructive">{result.stderr}</pre>}
                {!result.stdout && !result.stderr && <p className="text-muted-foreground">（无输出）</p>}
              </div>
            </div>
          )}
          {running && (
            <div className="flex flex-1 items-center justify-center gap-2 text-caption text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />运行中…
            </div>
          )}
          {!result && !error && !running && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
              <SquareTerminal className="size-6 text-muted-foreground" />
              <p className="text-caption text-muted-foreground">一次性运行，不保留交互会话。</p>
              <p className="text-micro text-muted-foreground">超时上限 120 秒；工作区根之外不可作为 cwd。</p>
            </div>
          )}
          {error && commandsLayout.mode === 'secondary' && (
            <p className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-caption text-destructive">{error}</p>
          )}
        </div>
      )}
    />
  )
}
