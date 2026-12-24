/**
 * ChangesPane — 工作区 Git 只读变更审阅（P2）。
 *
 * status/diff 都从后端 /api/git/* 获取；不在这里执行任何 git 命令。
 * P3 的 stage/commit 会在此面板上增加显式审批，不会自动 push。
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ChevronDown, FileDiff, Maximize2, MessageSquarePlus, Minimize2, RefreshCw } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { GitDiffResult, GitFileStatus, GitRemoteStatus, GitStatusResult, WorkspaceRoot } from '@/types/workspace'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { changePaths, chunkPaths, parseDiffLines, type DiffLine } from './changesModel'
import { subscribeWorkspaceRootsChanged } from './workspaceRootsBus'
import type { WorkbenchPaneProps } from './paneProps'
import { annotationToContextItem, type AnnotationTarget } from '@/context/annotations'
import { emitContextItem } from '@/context/contextBus'
import { useAnnotationStore } from '@/stores/annotations'
import { AnnotationComposer } from './AnnotationComposer'
import { AnnotationTray } from './AnnotationTray'
import { SplitFrame } from './SplitFrame'
import { SPLIT_BOUNDS, SPLIT_DEFAULTS, SPLIT_SNAP_POINTS } from '@/lib/windowLayout'
import { useWorkbenchStore } from '@/stores/workbench'

const DIFF_ANNOTATION_FILTER = { surface: 'diff' as const }

function statusLabel(file: GitFileStatus): string {
  if (file.untracked) return '未跟踪'
  if (file.renamed) return '重命名'
  if (file.deleted) return '删除'
  if (file.index !== ' ' && file.worktree !== ' ') return `${file.index}${file.worktree}`
  return file.index !== ' ' ? `暂存 ${file.index}` : `工作区 ${file.worktree}`
}

function PatchView({ diff, onAnnotate }: { diff: GitDiffResult; onAnnotate?: (line: DiffLine) => void }) {
  const lines = useMemo(() => parseDiffLines(diff.patch), [diff.patch])
  if (diff.untracked) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-caption text-muted-foreground">
        <FileDiff className="size-6" />
        <p>未跟踪文件，Git 还没有 diff。</p>
        <p className="text-micro">可在“文件”标签页打开，或暂存后查看新增内容。</p>
      </div>
    )
  }
  if (!diff.patch.trim()) {
    return <div className="flex flex-1 items-center justify-center p-6 text-caption text-muted-foreground">这个范围没有差异。</div>
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper)]">
      <div className="min-w-max py-2 font-mono text-caption leading-5">
        {lines.map((line, index) => (
          <div
            key={`${index}-${line.anchor}`}
            className={cn(
              'group flex items-start whitespace-pre px-2',
              line.kind === 'add' && 'bg-primary/10 text-foreground',
              line.kind === 'del' && 'bg-destructive/10 text-destructive',
              line.kind === 'hunk' && 'text-muted-foreground',
              line.kind === 'meta' && 'text-foreground',
            )}
          >
            {onAnnotate && (line.kind === 'add' || line.kind === 'del' || line.kind === 'context') && (
              <button
                type="button"
                aria-label={`批注第 ${line.newLine ?? line.oldLine ?? index + 1} 行`}
                title="添加批注"
                className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-fast ease-standard hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none max-sm:opacity-100"
                onClick={() => onAnnotate(line)}
              >
                <MessageSquarePlus className="size-3.5" />
              </button>
            )}
            <span className="whitespace-pre px-1">{line.text || ' '}</span>
          </div>
        ))}
      </div>
      {diff.truncated && <p className="border-t border-border px-3 py-2 text-caption text-muted-foreground">diff 过大，仅显示前 400 KiB。</p>}
    </div>
  )
}

export function ChangesPane({ sessionId }: WorkbenchPaneProps) {
  const [roots, setRoots] = useState<WorkspaceRoot[]>([])
  const [rootId, setRootId] = useState('')
  const [status, setStatus] = useState<GitStatusResult | null>(null)
  const [selected, setSelected] = useState<GitFileStatus | null>(null)
  const [diff, setDiff] = useState<GitDiffResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [diffLoading, setDiffLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [commitMessage, setCommitMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshToken, setRefreshToken] = useState(0)
  const [remote, setRemote] = useState<GitRemoteStatus | null>(null)
  const [prOpen, setPrOpen] = useState(false)
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')
  const [prBase, setPrBase] = useState('main')
  const [annotationDraft, setAnnotationDraft] = useState<{ target: AnnotationTarget; location: string } | null>(null)
  const changesLayout = useWorkbenchStore((state) => state.splitLayouts.changes)
  const setSplitMode = useWorkbenchStore((state) => state.setSplitMode)
  const setSplitRatio = useWorkbenchStore((state) => state.setSplitRatio)

  const activeRoot = useMemo(() => roots.find((root) => root.id === rootId) ?? roots[0] ?? null, [rootId, roots])
  const activeRootId = activeRoot?.id ?? ''
  const activeRootRef = useRef(activeRoot)
  activeRootRef.current = activeRoot
  const diffSeqRef = useRef(0)
  const stageableFiles = status?.files.filter((file) => !file.staged || file.worktree !== ' ') ?? []

  useEffect(() => {
    let alive = true
    const applyRoots = (list: WorkspaceRoot[]) => {
      const sorted = [...list].sort((a, b) => Number(b.available !== false) - Number(a.available !== false) || b.last_used_at - a.last_used_at)
      setRoots(sorted)
      setRootId((current) => sorted.some((root) => root.id === current) ? current : sorted[0]?.id ?? '')
    }
    const loadRoots = () => {
      void api.listWorkspaceRoots().then((result) => {
        if (alive) applyRoots(result.roots)
      }).catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)) })
        .finally(() => { if (alive) setLoading(false) })
    }
    loadRoots()
    const unsubscribe = subscribeWorkspaceRootsChanged(loadRoots)
    return () => {
      alive = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    diffSeqRef.current += 1
    setSelected(null)
    setDiff(null)
    setDiffLoading(false)
    setNotice('')
  }, [activeRootId])

  useEffect(() => {
    if (!activeRootId) return
    let alive = true
    diffSeqRef.current += 1
    setLoading(true)
    setError('')
    setSelected(null)
    setDiff(null)
    setDiffLoading(false)
    void api.gitStatus(activeRootId).then((result) => {
      if (alive) setStatus(result)
    }).catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (alive) setLoading(false) })
    void api.gitRemote(activeRootId).then((result) => { if (alive) setRemote(result) }).catch(() => { if (alive) setRemote(null) })
    return () => { alive = false }
  }, [activeRootId, refreshToken])

  async function openDiff(file: GitFileStatus, staged: boolean) {
    const root = activeRoot
    if (!root) return
    const seq = diffSeqRef.current + 1
    diffSeqRef.current = seq
    setSelected(file)
    setDiffLoading(true)
    setError('')
    try {
      const result = await api.gitDiff(root.id, file.path, staged)
      if (seq !== diffSeqRef.current || activeRootRef.current?.id !== root.id) return
      setDiff(result)
    } catch (e) {
      if (seq !== diffSeqRef.current || activeRootRef.current?.id !== root.id) return
      setDiff(null)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (seq === diffSeqRef.current) setDiffLoading(false)
    }
  }

  async function stage(paths: string[], fileCount = paths.length) {
    const root = activeRoot
    if (!root || paths.length === 0) return
    if (!(await confirmAction({ message: `暂存 ${fileCount} 个文件到 Git 索引？不会提交或推送。`, confirmText: '暂存' }))) return
    setBusy(true)
    setError('')
    let stagedCount = 0
    try {
      let nextStatus: GitStatusResult | null = null
      for (const batch of chunkPaths(paths)) {
        nextStatus = await api.gitStage(root.id, batch)
        if (activeRootRef.current?.id !== root.id) return
        stagedCount += batch.length
      }
      if (!nextStatus) return
      setStatus(nextStatus)
      setNotice('已暂存到索引')
      setSelected(null)
      setDiff(null)
    } catch (e) {
      if (activeRootRef.current?.id === root.id) {
        const message = e instanceof Error ? e.message : String(e)
        setError(stagedCount > 0 ? `已暂存 ${stagedCount} 个文件，后续暂存失败：${message}` : message)
        if (stagedCount > 0) {
          void api.gitStatus(root.id)
            .then((result) => { if (activeRootRef.current?.id === root.id) setStatus(result) })
            .catch(() => {})
        }
      }
    } finally {
      setBusy(false)
    }
  }

  async function unstage(paths: string[], fileCount = paths.length) {
    const root = activeRoot
    if (!root || paths.length === 0) return
    if (!(await confirmAction({ message: `从索引取消暂存 ${fileCount} 个文件？工作区内容不会丢失。`, confirmText: '取消暂存' }))) return
    setBusy(true)
    setError('')
    try {
      const nextStatus = await api.gitUnstage(root.id, paths)
      if (activeRootRef.current?.id !== root.id) return
      setStatus(nextStatus)
      setNotice('已取消暂存')
      setSelected(null)
      setDiff(null)
    } catch (e) {
      if (activeRootRef.current?.id === root.id) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function discardWorktree(file: GitFileStatus) {
    const root = activeRoot
    if (!root || file.untracked) return
    if (!(await confirmAction({
      message: `确认回退文件「${file.path}」的未提交工作区改动？回退粒度为整文件（恢复到暂存区版本，不逐块回退）；仅回退工作区内容，不会删除未跟踪文件。`,
      confirmText: '回退此文件',
    }))) return
    setBusy(true)
    setError('')
    try {
      const nextStatus = await api.gitDiscardWorktree(root.id, [file.path])
      if (activeRootRef.current?.id !== root.id) return
      setStatus(nextStatus)
      const stillChanged = nextStatus.files.find((f) => f.path === file.path)
      if (stillChanged) {
        await openDiff(stillChanged, false)
      } else {
        // 工作区已恢复干净：仍重新拉一次该路径 diff 以真实刷新视图，再清空选中项
        try { await api.gitDiff(root.id, file.path, false) } catch { /* best effort */ }
        if (activeRootRef.current?.id !== root.id) return
        setSelected(null)
        setDiff(null)
        setDiffLoading(false)
      }
      setNotice(`已回退 ${file.path} 的工作区改动（整文件粒度），文件已恢复并刷新 diff`)
      setRefreshToken((value) => value + 1)
    } catch (e) {
      if (activeRootRef.current?.id === root.id) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function commit() {
    const root = activeRoot
    if (!root || !status) return
    const stagedCount = status.files.filter((file) => file.staged).length
    if (stagedCount === 0) { setError('暂存区为空，没有可提交的变更。'); return }
    if (!commitMessage.trim()) { setError('请填写提交信息'); return }
    if (!(await confirmAction({ message: `提交 ${stagedCount} 个已暂存文件？只创建本地 commit，不会 push。`, confirmText: '提交' }))) return
    setBusy(true)
    setError('')
    try {
      const result = await api.gitCommit(root.id, commitMessage.trim())
      if (activeRootRef.current?.id !== root.id) return
      setCommitMessage('')
      setNotice(`已提交 ${result.commit ?? ''}（未推送）`)
      setSelected(null)
      setDiff(null)
      setRefreshToken((value) => value + 1)
    } catch (e) {
      if (activeRootRef.current?.id === root.id) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function push() {
    const root = activeRoot
    if (!root) return
    if (!remote?.remote) { setError('没有 origin 远端，无法推送。'); return }
    if (!(await confirmAction({ message: '推送当前分支到 origin？这是显式网络动作，不会 force。', confirmText: '推送' }))) return
    setBusy(true)
    setError('')
    try {
      const result = await api.gitPush(root.id)
      if (activeRootRef.current?.id !== root.id) return
      setNotice(`已推送 ${result.branch} → ${result.remote}`)
      setRefreshToken((value) => value + 1)
    } catch (e) {
      if (activeRootRef.current?.id === root.id) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function createPr() {
    const root = activeRoot
    if (!root) return
    if (!prTitle.trim()) { setError('请填写 PR 标题'); return }
    if (!prBase.trim()) { setError('请填写 base 分支'); return }
    if (!(await confirmAction({ message: `用 GitHub CLI 创建 PR（${prBase} ← ${remote?.branch ?? '当前分支'}）？`, confirmText: '创建 PR' }))) return
    setBusy(true)
    setError('')
    try {
      const result = await api.gitPr(root.id, prTitle.trim(), prBody, prBase.trim())
      if (activeRootRef.current?.id !== root.id) return
      setNotice(result.url ? `PR 已创建：${result.url}` : 'PR 已创建（gh 未返回 URL）')
      setPrOpen(false)
      setPrTitle('')
      setPrBody('')
      setRefreshToken((value) => value + 1)
    } catch (e) {
      if (activeRootRef.current?.id === root.id) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  function annotateDiffLine(line: DiffLine) {
    if (!selected || !activeRoot) return
    if (line.kind !== 'add' && line.kind !== 'del' && line.kind !== 'context') return
    const lineNumber = line.newLine ?? line.oldLine ?? 0
    const side = line.kind === 'del' ? '删除行' : line.kind === 'add' ? '新增行' : '上下文行'
    setAnnotationDraft({
      target: {
        surface: 'diff',
        label: `${selected.path} · ${side} ${lineNumber}`,
        path: selected.path,
        rootId: activeRoot.id,
        quote: line.text.trim(),
        meta: {
          文件: selected.path,
          行号: lineNumber,
          类型: side,
          ...(line.hunk ? { hunk: line.hunk } : {}),
        },
      },
      location: `${side} ${lineNumber}`,
    })
  }

  function submitDiffAnnotation(comment: string) {
    if (!annotationDraft) return
    const annotation = useAnnotationStore.getState().addAnnotation(sessionId, annotationDraft.target, comment)
    setAnnotationDraft(null)
    if (!annotation) return
    const item = annotationToContextItem(annotation)
    if (item) emitContextItem(item)
    setNotice('已添加 diff 批注，可在输入框或批注列表查看')
  }

  if (!activeRoot) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <FileDiff className="size-7 text-muted-foreground" />
        <p className="text-caption text-foreground">还没有工作区</p>
        <p className="text-micro text-muted-foreground">先在“文件”标签页选择授权文件夹，再回来查看 Git 变更。</p>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <select
            aria-label="变更面板工作区"
            value={activeRoot.id}
            onChange={(event) => setRootId(event.target.value)}
            className="h-7 w-full appearance-none truncate border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] pl-2 pr-7 text-caption outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {roots.map((root) => <option key={root.id} value={root.id}>{root.label}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 top-1.5 size-3.5 text-muted-foreground" />
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={changesLayout.mode === 'split' ? 'diff 独占面板' : changesLayout.mode === 'secondary' ? '退出 diff 专注' : '返回分栏'}
          title={changesLayout.mode === 'split' ? 'diff 独占面板' : changesLayout.mode === 'secondary' ? '退出 diff 专注' : '返回分栏'}
          disabled={changesLayout.mode === 'split' && !selected}
          onClick={() => setSplitMode('changes', changesLayout.mode === 'split' ? 'secondary' : 'split')}
        >
          {changesLayout.mode === 'secondary' ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label="刷新 Git 状态" title="刷新" onClick={() => setRefreshToken((value) => value + 1)}>
          <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
        </Button>
      </div>

      {loading && <p className="px-1 text-caption text-muted-foreground">读取 Git 状态…</p>}
      {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-caption text-destructive">{error}</p>}
      {notice && <p className="rounded-md border border-border bg-accent/40 px-2 py-1.5 text-caption text-muted-foreground">{notice}</p>}

      {!loading && status && !status.isRepo && (
        <p className="px-1 py-4 text-center text-caption text-muted-foreground">这个工作区不是 Git 仓库。</p>
      )}

      {status?.isRepo && (
        <>
          <div className="flex flex-wrap items-center gap-2 px-1 text-caption text-muted-foreground">
            <span className="rounded-md bg-accent/50 px-1.5 py-0.5 text-foreground">{status.detached ? 'detached' : status.branch ?? '未知分支'}</span>
            {status.head && <span className="font-mono text-micro">{status.head}</span>}
            <span>{status.files.length} 个变更</span>
            <span title="当前回退仅支持整文件粒度，不支持单个 hunk 假回退">回退粒度：整文件</span>
            {stageableFiles.length > 0 && (
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => void stage(stageableFiles.flatMap((file) => changePaths(file, 'stage')), stageableFiles.length)}
              >
                全部暂存
              </Button>
            )}
          </div>
          {status.truncated && <p className="px-1 text-micro text-muted-foreground">变更过多，仅显示前 500 项。</p>}

          <SplitFrame
            className="flex-1"
            mode={changesLayout.mode}
            ratio={changesLayout.ratio}
            defaultRatio={SPLIT_DEFAULTS.changes.ratio}
            minRatio={SPLIT_BOUNDS.changes.min}
            maxRatio={SPLIT_BOUNDS.changes.max}
            snapPoints={SPLIT_SNAP_POINTS.changes}
            primaryLabel="变更列表"
            secondaryLabel="diff"
            onModeChange={(mode) => setSplitMode('changes', mode)}
            onRatioChange={(ratio) => setSplitRatio('changes', ratio)}
            primary={(
              <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin border-y border-[var(--nd-rule)] bg-[var(--nd-paper)]">
                {status.files.length === 0 && <p className="px-3 py-4 text-center text-caption text-muted-foreground">工作区是干净的。</p>}
                {status.files.map((file) => (
                  <div key={`${file.path}-${file.oldPath ?? ''}`} className="border-b border-border/60 last:border-b-0"
                    style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 58px' } as CSSProperties}>
                    <button
                      type="button"
                      className={cn('flex w-full items-center gap-2 px-2 py-1.5 text-left text-caption hover:bg-accent/30', selected?.path === file.path && 'bg-accent/40')}
                      onClick={() => void openDiff(file, file.staged && !file.untracked)}
                    >
                      <span className="w-14 shrink-0 truncate text-micro text-muted-foreground">{statusLabel(file)}</span>
                      <span className="min-w-0 flex-1 truncate" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
                        {file.path}
                        {file.oldPath && <span className="text-muted-foreground"> ← {file.oldPath}</span>}
                      </span>
                    </button>
                    <div className="flex flex-wrap gap-1 px-2 pb-1.5">
                      {file.staged ? (
                        <Button variant="ghost" size="xs" disabled={busy} onClick={() => void unstage(changePaths(file, 'unstage'), 1)}>取消暂存</Button>
                      ) : (
                        <Button variant="ghost" size="xs" disabled={busy} onClick={() => void stage(changePaths(file, 'stage'), 1)}>暂存</Button>
                      )}
                      {!file.untracked && file.worktree !== ' ' && (
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          aria-label={`回退工作区改动 ${file.path}`}
                          title="回退此文件未提交的工作区改动（整文件粒度）"
                          onClick={() => void discardWorktree(file)}
                        >回退</Button>
                      )}
                      {file.staged && file.worktree !== ' ' && (
                        <>
                          <Button variant="ghost" size="xs" disabled={busy} onClick={() => void stage(changePaths(file, 'stage'), 1)}>暂存工作区</Button>
                          <Button variant="ghost" size="xs" disabled={busy} onClick={() => void openDiff(file, true)}>暂存 diff</Button>
                          <Button variant="ghost" size="xs" disabled={busy} onClick={() => void openDiff(file, false)}>工作区 diff</Button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            secondary={(
              <div className="flex min-h-0 flex-1 flex-col gap-1">
                {selected && (
                  <div className="flex items-center justify-between gap-2 px-1 text-micro text-muted-foreground">
                    <span className="truncate">
                      {selected.path}
                      {diff ? ` · ${diff.staged ? '已暂存 diff' : '工作区 diff'}` : ''}
                    </span>
                    {diffLoading && <span>读取 diff…</span>}
                  </div>
                )}
                {annotationDraft && (
                  <AnnotationComposer
                    title={annotationDraft.target.label}
                    location={annotationDraft.location}
                    quote={annotationDraft.target.quote}
                    placeholder="说明这一行要问 AI 或要修改什么…"
                    onCancel={() => setAnnotationDraft(null)}
                    onSubmit={submitDiffAnnotation}
                  />
                )}
                <AnnotationTray sessionId={sessionId} filter={DIFF_ANNOTATION_FILTER} title="diff 批注" />
                {diff ? <PatchView diff={diff} onAnnotate={annotateDiffLine} /> : <div className="flex flex-1 items-center justify-center rounded-md border border-border p-4 text-caption text-muted-foreground">选一个变更查看 diff。</div>}
              </div>
            )}
          />

          <div className="flex flex-col gap-1 border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] p-2">
            <div className="flex items-center justify-between text-micro text-muted-foreground">
              <span>本地提交（不 push）</span>
              <span>{status.files.filter((file) => file.staged).length} 个已暂存</span>
            </div>
            <div className="flex items-center gap-1">
              <Input
                value={commitMessage}
                onChange={(event) => setCommitMessage(event.target.value)}
                placeholder="提交信息"
                className="h-7 min-w-0 flex-1 text-caption"
                maxLength={5000}
                aria-label="提交信息"
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void commit() }}
              />
              <Button size="xs" disabled={busy || !commitMessage.trim() || status.files.every((file) => !file.staged)} onClick={() => void commit()}>提交</Button>
            </div>
          </div>

          <div className="flex flex-col gap-1 border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] p-2">
            <div className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
              <span className="min-w-0 truncate" title={remote?.remote ?? ''}>
                {remote?.remote ? `origin：${remote.remote}` : '未配置 origin 远端'}
              </span>
              <Button size="xs" variant="ghost" disabled={busy || !remote?.remote || status.detached} onClick={() => void push()}>推送</Button>
            </div>
            {remote?.upstream && (
              <p className="text-micro text-muted-foreground">上游 {remote.upstream} · ahead {remote.ahead} / behind {remote.behind}</p>
            )}
            {remote?.remote && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-micro text-muted-foreground">GitHub PR（需要本机 gh）</span>
                <Button size="xs" variant="ghost" disabled={busy || status.detached} onClick={() => setPrOpen((value) => !value)}>{prOpen ? '收起' : '创建 PR'}</Button>
              </div>
            )}
            {prOpen && (
              <div className="flex flex-col gap-1 border-t border-border/60 px-2 pt-2">
                <div className="flex items-center gap-1">
                  <Input value={prTitle} onChange={(event) => setPrTitle(event.target.value)} placeholder="PR 标题" maxLength={200} className="h-7 min-w-0 flex-1 text-caption" aria-label="PR 标题" />
                  <Input value={prBase} onChange={(event) => setPrBase(event.target.value)} placeholder="base" maxLength={120} className="h-7 w-24 text-caption" aria-label="PR base 分支" />
                </div>
                <textarea
                  value={prBody}
                  onChange={(event) => setPrBody(event.target.value)}
                  placeholder="PR 正文（可选）"
                  maxLength={10000}
                  aria-label="PR 正文"
                  className="min-h-16 resize-y border-y border-[var(--nd-rule)] bg-[var(--nd-paper)] px-2 py-1.5 text-caption outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <div className="flex justify-end">
                  <Button size="xs" disabled={busy || !prTitle.trim()} onClick={() => void createPr()}>创建 PR</Button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
