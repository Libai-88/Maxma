/**
 * SessionTabs — 对话区顶部的并行会话标签（最多 3 个，P3）。
 *
 * 切 tab 只切 sessionId，不断开旧通道；后台流式输出继续写入各自 channel。
 */

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { CircleDot, Plus, Upload, X } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useNavigate } from 'react-router-dom'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useChatStore } from '@/stores/chat'
import { useSessionStore } from '@/stores/session'
import { MAX_SESSION_TABS, useSessionTabs } from '@/stores/sessionTabs'
import { useFrontendStore } from '@/stores/frontend'
import { sessionTitle, tabLabel } from '@/lib/sessionMeta'
import { SPRING_LAYOUT } from '@/lib/motion-springs'
import { sessionTabSignal } from '@/lib/sessionTabSignal'
import { startNewSession } from '@/lib/sessionIntent'
import { showToast } from '@/lib/toast'
import { focusRingInset } from '@/lib/ui'
import { cn } from '@/lib/utils'
import { ChatHeader } from './ChatHeader'

function SessionNameEditor({
  value,
  onChange,
  onCommit,
  onCancel,
  ariaLabel,
  className,
}: {
  value: string
  onChange: (value: string) => void
  onCommit: () => void
  onCancel: () => void
  ariaLabel: string
  className?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  return (
    <input
      ref={inputRef}
      value={value}
      maxLength={80}
      spellCheck={false}
      aria-label={ariaLabel}
      className={cn('session-name-input', className)}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onCommit}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') {
          event.preventDefault()
          onCommit()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          onCancel()
        }
      }}
    />
  )
}

export function SessionTabs({ children }: { children?: ReactNode }) {
  const navigate = useNavigate()
  const sessionId = useSessionStore((state) => state.sessionId)
  const sessions = useSessionStore((state) => state.sessions)
  const switchSession = useSessionStore((state) => state.switchSession)
  const refreshSessions = useSessionStore((state) => state.refreshSessions)
  const createSession = useSessionStore((state) => state.createSession)
  const ids = useSessionTabs((state) => state.ids)
  const openTab = useSessionTabs((state) => state.open)
  const closeTab = useSessionTabs((state) => state.close)
  const reorderTab = useSessionTabs((state) => state.reorder)
  const statuses = useChatStore((state) => state.allSessionStatuses)
  const frontend = useFrontendStore((state) => state.frontend)
  const isKanna = frontend === 'kanna'
  const indicatorId = useId()
  const reducedMotion = useReducedMotion()
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)
  const [importDraft, setImportDraft] = useState<{
    content: string
    entryCount: number
    name: string
    cwd: string
    switchNow: boolean
  } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [savingName, setSavingName] = useState(false)
  const renameStartRef = useRef('')
  const finishRenameRef = useRef(false)
  const restoreEditFocusRef = useRef<string | null>(null)

  async function openImport(file: File | undefined) {
    if (!file || importing) return
    if (file.size > 20 * 1024 * 1024) {
      showToast('导入文件超过 20MB 上限', 'error')
      return
    }
    if (ids.length >= MAX_SESSION_TABS) {
      showToast(`最多同时开 ${MAX_SESSION_TABS} 个会话，先关一个再导入`)
      return
    }
    try {
      const content = await file.text()
      const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0)
      let entryCount = 0
      for (const line of lines) {
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          throw new Error('文件里有非 JSON 行，可能不是 pi 导出的 JSONL')
        }
        if (!parsed || typeof parsed !== 'object') continue
        if ((parsed as { type?: string }).type === 'session') continue
        entryCount += 1
      }
      setImportDraft({
        content,
        entryCount,
        name: file.name.replace(/\.jsonl?$/i, '').slice(0, 200),
        cwd: '',
        switchNow: true,
      })
    } catch (e) {
      showToast(`读取失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      if (importRef.current) importRef.current.value = ''
    }
  }

  async function confirmImport() {
    if (!importDraft || importing) return
    setImporting(true)
    try {
      const imported = await api.importSession(
        importDraft.content,
        importDraft.name.trim() || undefined,
        importDraft.cwd.trim() || undefined,
      )
      showToast(`已导入 ${imported.entry_count} 条历史`, 'info')
      setImportDraft(null)
      if (importDraft.switchNow) {
        await refreshSessions()
        await switchSession(imported.session_id)
        openTab(imported.session_id)
        void navigate('/')
      } else {
        await refreshSessions()
      }
    } catch (e) {
      showToast(`导入失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setImporting(false)
    }
  }

  useEffect(() => {
    if (!sessionId) return
    // 打开第 4 个会话时，最早的那个标签会被悄悄挤掉。不解释一句，人会以为它崩了。
    const before = useSessionTabs.getState().ids
    if (before.includes(sessionId)) return
    openTab(sessionId)
    const after = useSessionTabs.getState().ids
    if (before.length >= MAX_SESSION_TABS && !before.includes(sessionId) && after.includes(sessionId)) {
      const evicted = before.find((id) => !after.includes(id))
      if (evicted) {
        // 会话名现取现用：这个 effect 不跟着 sessions 重跑，闭包里的列表可能已经旧了。
        const evictedSession = useSessionStore.getState().sessions.find((session) => session.session_id === evicted)
        showToast(`最多 ${MAX_SESSION_TABS} 个并行会话，已收起「${sessionTitle(evictedSession ?? { session_id: evicted })}」`)
      }
    }
  }, [openTab, sessionId])

  // 与页头、会话抽屉同一口径：没名字的会话显示首条消息，没聊过的显示「新会话」，
  // 不再把裸 id 摆到标签上（空会话曾经「页头新会话、标签一串 id」）。
  const titlesById = useMemo(
    () => new Map(sessions.map((session) => [session.session_id, sessionTitle(session)])),
    [sessions],
  )
  function titleOf(id: string): string {
    return titlesById.get(id) ?? sessionTitle({ session_id: id })
  }
  // 标签上的字比标题短一档（首句、去掉尾部标点），全量标题留在 title 属性里。
  const tabLabelsById = useMemo(
    () => new Map(sessions.map((session) => [session.session_id, tabLabel(session)])),
    [sessions],
  )
  function tabLabelOf(id: string): string {
    return tabLabelsById.get(id) ?? tabLabel({ session_id: id })
  }

  function beginRename(id: string) {
    if (savingName || editingId) return
    finishRenameRef.current = false
    const explicitName = sessions.find((session) => session.session_id === id)?.name?.trim()
    const initialName = (explicitName || titleOf(id)).slice(0, 80)
    renameStartRef.current = initialName
    setNameDraft(initialName)
    setEditingId(id)
  }

  async function finishRename(id: string, commit: boolean) {
    if (finishRenameRef.current) return
    finishRenameRef.current = true
    const currentName = (sessions.find((session) => session.session_id === id)?.name ?? '').trim()
    const nextName = nameDraft.trim()
    const initialName = renameStartRef.current.trim()
    restoreEditFocusRef.current = id
    setEditingId(null)
    window.setTimeout(() => { finishRenameRef.current = false }, 0)
    if (!commit || nextName === initialName || (!nextName && !currentName)) return
    setSavingName(true)
    try {
      await api.setSessionName(id, nextName)
      await refreshSessions()
    } catch (error) {
      showToast(`重命名失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      setSavingName(false)
    }
  }

  useEffect(() => {
    const id = restoreEditFocusRef.current
    if (!id || editingId) return
    restoreEditFocusRef.current = null
    requestAnimationFrame(() => {
      if (document.getElementById('session-title')) {
        document.getElementById('session-title')?.focus()
        return
      }
      const tab = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])]
        .find((element) => element.dataset.sessionId === id)
      tab?.focus()
    })
  }, [editingId])

  useEffect(() => {
    if (editingId && editingId !== sessionId) setEditingId(null)
  }, [editingId, sessionId])

  async function close(id: string) {
    const remaining = ids.filter((item) => item !== id)
    closeTab(id)
    if (id !== sessionId) return
    if (remaining[0]) {
      await switchSession(remaining[0])
    } else {
      await createSession()
      void navigate('/')
    }
  }

  async function add() {
    // 满了就先说清楚：按钮一直在，点了给一句解释，比让它凭空消失更像"能用"。
    if (ids.length >= MAX_SESSION_TABS) {
      showToast(`最多同时开 ${MAX_SESSION_TABS} 个会话，先关一个再开`)
      return
    }
    // 当前这块本来就空着，再开一块只多出一个同名的「新会话」标签。
    // 「空着就复用」只写在一处（sessionIntent），四个入口共用。
    await startNewSession()
    void navigate('/')
  }

  const current = sessions.find((session) => session.session_id === sessionId)
  const title = sessionTitle(current ?? (sessionId ? { session_id: sessionId } : null))
  const singleSignal = sessionId ? sessionTabSignal(statuses[sessionId]) : null
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [sessionId, ids])

  return (
    <header className="session-bar flex h-12 shrink-0 items-center gap-1 border-b border-[var(--nd-rule)] pr-2 pl-12 md:px-3">
      {ids.length <= 1 && (
        editingId && sessionId ? (
          <div className="flex min-w-0 flex-1 items-center">
            <SessionNameEditor
              value={nameDraft}
              onChange={setNameDraft}
              onCommit={() => void finishRename(sessionId, true)}
              onCancel={() => void finishRename(sessionId, false)}
              ariaLabel="会话名称"
              className="session-name-input--header"
            />
          </div>
        ) : (
          <ChatHeader
            title={title}
            fixed={current?.is_const}
            onClose={sessionId ? () => void close(sessionId) : undefined}
            statusLabel={singleSignal?.statusLabel}
            statusTone={singleSignal?.dotTone}
            onRename={sessionId ? () => beginRename(sessionId) : undefined}
          />
        )
      )}
      <motion.div layoutScroll ref={listRef} className={cn('min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none', ids.length > 1 ? 'flex' : 'hidden')} role="tablist" aria-label="并行会话">
        {ids.map((id) => {
          const active = id === sessionId
          const status = statuses[id]
          // 后台会话断线/没答完时，标签上必须能看出来——否则用户以为后台还在跑。
          const signal = sessionTabSignal(status)
          return (
            <span
              key={id}
              draggable={ids.length > 1 && editingId !== id}
              data-dragging={draggingId === id ? 'true' : undefined}
              data-drop-target={dropTargetId === id && draggingId !== id ? 'true' : undefined}
              onDragStart={(event) => {
                if (ids.length <= 1) return
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', id)
                setDraggingId(id)
              }}
              onDragEnd={() => {
                setDraggingId(null)
                setDropTargetId(null)
              }}
              onDragOver={(event) => {
                if (!draggingId || draggingId === id) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                if (dropTargetId !== id) setDropTargetId(id)
              }}
              onDrop={(event) => {
                event.preventDefault()
                if (draggingId && draggingId !== id) reorderTab(draggingId, id)
                setDraggingId(null)
                setDropTargetId(null)
              }}
              className={cn(
                'group relative isolate flex min-w-28 max-w-52 flex-1 items-center text-meta',
                isKanna
                  ? 'kanna-session-tab'
                  : 'border-b-2 border-transparent',
                !isKanna && (active ? 'text-foreground' : 'text-muted-foreground hover:bg-accent/30'),
                isKanna && active && 'is-active',
                draggingId === id && 'is-dragging',
                dropTargetId === id && draggingId !== id && 'is-drop-target',
              )}
            >
              {active && ids.length > 1 && (
                <motion.span
                  aria-hidden
                  data-session-indicator
                  className="session-tab-indicator pointer-events-none absolute inset-0 -z-10"
                  layoutId={reducedMotion ? undefined : indicatorId}
                  transition={SPRING_LAYOUT}
                />
              )}
              {editingId === id ? (
                <SessionNameEditor
                  value={nameDraft}
                  onChange={setNameDraft}
                  onCommit={() => void finishRename(id, true)}
                  onCancel={() => void finishRename(id, false)}
                  ariaLabel={`重命名会话 ${titleOf(id)}`}
                  className="mx-1 min-w-0 flex-1"
                />
              ) : (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    data-session-id={id}
                    className={cn(
                      'flex min-w-0 flex-1 items-center gap-1.5 text-left',
                      isKanna ? 'h-8 rounded-full px-3' : 'px-2 py-2',
                      focusRingInset,
                    )}
                    title={`${titleOf(id)}${signal.titleSuffix ?? ''}`}
                    aria-label={`${titleOf(id)}${signal.titleSuffix ?? ''}${ids.length > 1 ? '，双击重命名' : ''}`}
                    onClick={() => { if (!active) void switchSession(id) }}
                    onDoubleClick={(event) => {
                      event.preventDefault()
                      beginRename(id)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'F2') {
                        event.preventDefault()
                        beginRename(id)
                        return
                      }
                      const index = ids.indexOf(id)
                      const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
                      if (event.altKey && offset) {
                        const target = ids[index + offset]
                        if (target) {
                          event.preventDefault()
                          reorderTab(id, target)
                        }
                        return
                      }
                      if (event.altKey || event.ctrlKey || event.metaKey) return
                      const target = event.key === 'Home' ? ids[0]
                        : event.key === 'End' ? ids.at(-1)
                        : offset ? ids[(index + offset + ids.length) % ids.length] : undefined
                      if (!target) return
                      event.preventDefault()
                      const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      Array.from(buttons ?? []).find((button) => button.dataset.sessionId === target)?.focus()
                      if (target !== sessionId) void switchSession(target)
                    }}
                  >
                    {signal.statusLabel && (
                      <span
                        className="session-tab-state shrink-0"
                        data-tone={signal.dotTone ?? 'muted'}
                        title={signal.dotLabel ?? undefined}
                      >
                        {signal.statusLabel}
                      </span>
                    )}
                    <span className="truncate">{tabLabelOf(id)}</span>
                    {(status?.unreadEvents ?? 0) > 0 && !active && (
                      <span className="shrink-0 font-mono text-micro nd-clash">{status?.unreadEvents}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className={cn(
                      'shrink-0 text-muted-foreground transition-opacity duration-fast ease-standard hover:text-foreground',
                      focusRingInset,
                      isKanna
                        ? 'mr-1 rounded-full p-1.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 max-sm:opacity-100'
                        : cn('rounded-sm p-2.5', active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-sm:opacity-100'),
                    )}
                    aria-label={`关闭会话 ${titleOf(id)}`}
                    onClick={() => void close(id)}
                  >
                    <X className="size-3" />
                  </button>
                </>
              )}
            </span>
          )
        })}
      </motion.div>
      {/* 导入 / 新会话固定在右侧，不进滚动区：否则标签一多，它们就被推到视口外。 */}
      <div className={cn(
        'ml-auto flex shrink-0 items-center gap-1',
        isKanna ? 'pl-1' : 'border-l border-[var(--nd-rule)] pl-2',
      )}>
        <input
          ref={importRef}
          type="file"
          accept=".jsonl,application/jsonl,application/x-ndjson,text/plain"
          className="hidden"
          onChange={(event) => void openImport(event.target.files?.[0])}
        />
        <button
          type="button"
          disabled={importing}
          title="导入 pi 导出的 JSONL 会话"
          className={cn(
            'flex shrink-0 items-center min-h-8 min-w-8 justify-center gap-1 px-2 text-meta',
            isKanna && 'kanna-session-action',
            importing ? 'cursor-wait text-muted-foreground/60' : 'text-muted-foreground hover:text-foreground',
          )}
          onClick={() => importRef.current?.click()}
        >
          <Upload className="size-3.5" /><span className="max-lg:sr-only">{importing ? '导入中' : '导入'}</span>
        </button>
        {window.maxmaDesktop?.companion && !window.location.search.includes('companion=') && (
          <button
            type="button"
            aria-label="打开悬浮球"
            title="打开悬浮球（也可按 Alt+M）"
            className={cn('flex shrink-0 items-center min-h-8 min-w-8 justify-center px-2 text-meta text-muted-foreground hover:text-foreground', isKanna && 'kanna-session-action')}
            onClick={() => { void window.maxmaDesktop?.companion?.open('orb') }}
          >
            <CircleDot className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label="新建会话"
          aria-disabled={ids.length >= MAX_SESSION_TABS}
          title={ids.length >= MAX_SESSION_TABS ? `最多 ${MAX_SESSION_TABS} 个并行会话` : '新建会话'}
          className={cn(
            'flex shrink-0 items-center min-h-8 min-w-8 justify-center gap-1 px-2 text-meta',
            isKanna && 'kanna-session-action',
            ids.length >= MAX_SESSION_TABS ? 'cursor-not-allowed text-muted-foreground/60' : 'text-muted-foreground hover:text-foreground',
          )}
          onClick={() => void add()}
        >
          <Plus className="size-3.5" /><span className="sr-only">{ids.length >= MAX_SESSION_TABS ? '已达上限' : '新会话'}</span>
        </button>
      </div>
      {children}

      <Dialog open={importDraft !== null} onOpenChange={(open) => { if (!open) setImportDraft(null) }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>导入 pi 会话</DialogTitle>
            <DialogDescription>
              预览 {importDraft?.entryCount ?? 0} 条 entry；导入会复制历史到新会话，不修改原文件。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-caption text-muted-foreground">会话名（可选）</span>
              <Input
                value={importDraft?.name ?? ''}
                onChange={(e) => setImportDraft((draft) => draft ? { ...draft, name: e.target.value } : draft)}
                placeholder="留空则用文件名"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-caption text-muted-foreground">目标工作目录（可选）</span>
              <Input
                value={importDraft?.cwd ?? ''}
                onChange={(e) => setImportDraft((draft) => draft ? { ...draft, cwd: e.target.value } : draft)}
                placeholder="留空=后端当前目录；填项目绝对路径可避免恢复失败"
              />
            </label>
            <label className="flex items-center gap-2 text-meta text-muted-foreground">
              <input
                type="checkbox"
                checked={importDraft?.switchNow ?? true}
                onChange={(e) => setImportDraft((draft) => draft ? { ...draft, switchNow: e.target.checked } : draft)}
              />
              导入后立即切换到这个会话
            </label>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setImportDraft(null)} disabled={importing}>取消</Button>
            <Button onClick={() => void confirmImport()} disabled={importing}>
              {importing ? <Spinner className="size-3" /> : <Upload className="size-3.5" />} 确认导入
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </header>
  )
}
