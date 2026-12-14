/**
 * SessionTabs — 对话区顶部的并行会话标签（最多 3 个，P3）。
 *
 * 切 tab 只切 sessionId，不断开旧通道；后台流式输出继续写入各自 channel。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Upload, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'

import { api } from '@/api'
import { StatusDot } from '@/components/ui/status-dot'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useChatStore } from '@/stores/chat'
import { useSessionStore } from '@/stores/session'
import { MAX_SESSION_TABS, useSessionTabs } from '@/stores/sessionTabs'
import { sessionTitle } from '@/lib/sessionMeta'
import { sessionTabSignal } from '@/lib/sessionTabSignal'
import { startNewSession } from '@/lib/sessionIntent'
import { showToast } from '@/lib/toast'
import { cn } from '@/lib/utils'

export function SessionTabs() {
  const navigate = useNavigate()
  const sessionId = useSessionStore((state) => state.sessionId)
  const sessions = useSessionStore((state) => state.sessions)
  const switchSession = useSessionStore((state) => state.switchSession)
  const refreshSessions = useSessionStore((state) => state.refreshSessions)
  const createSession = useSessionStore((state) => state.createSession)
  const ids = useSessionTabs((state) => state.ids)
  const openTab = useSessionTabs((state) => state.open)
  const closeTab = useSessionTabs((state) => state.close)
  const statuses = useChatStore((state) => state.allSessionStatuses)
  const importRef = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)
  const [importDraft, setImportDraft] = useState<{
    content: string
    entryCount: number
    name: string
    cwd: string
    switchNow: boolean
  } | null>(null)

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

  // 标签宽度随数量收敛：三个标签各 176px 时，「导入 / 新会话」会被挤出可视区
  // （829 宽实测 scrollWidth 656 > clientWidth 597，溢出 59px）。
  const tabMax = ids.length >= 3 ? 'max-w-28' : ids.length === 2 ? 'max-w-36' : 'max-w-44'

  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-[var(--nd-rule)] px-2 py-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none" role="tablist" aria-label="并行会话">
      {ids.map((id) => {
        const active = id === sessionId
        const status = statuses[id]
        // 后台会话断线/没答完时，标签上必须能看出来——否则用户以为后台还在跑。
        const signal = sessionTabSignal(status)
        return (
          <span
            key={id}
            className={cn(
              'flex min-w-0 shrink-0 items-center border-b-2 text-caption',
              tabMax,
              active ? 'border-border bg-accent text-foreground' : 'border-transparent text-muted-foreground hover:bg-accent/30',
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-left"
              title={`${titleOf(id)}${signal.titleSuffix ?? ''}`}
              onClick={() => { if (!active) void switchSession(id) }}
            >
              {signal.dotTone && (
                <StatusDot
                  tone={signal.dotTone}
                  pulse={signal.dotTone === 'primary'}
                  label={signal.dotLabel ?? undefined}
                />
              )}
              <span className="truncate">{titleOf(id)}</span>
              {(status?.unreadEvents ?? 0) > 0 && !active && (
                <span className="shrink-0 font-mono text-micro nd-clash">{status?.unreadEvents}</span>
              )}
            </button>
            <button type="button" className="px-1 py-1 hover:text-foreground" aria-label={`关闭会话 ${titleOf(id)}`} onClick={() => void close(id)}>
              <X className="size-3" />
            </button>
          </span>
        )
      })}
      </div>
      {/* 导入 / 新会话固定在右侧，不进滚动区：否则标签一多，它们就被推到视口外。 */}
      <div className="flex shrink-0 items-center gap-1 border-l border-[var(--nd-rule)] pl-1">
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
          'flex shrink-0 items-center gap-1 border-b-2 border-transparent px-2 py-1 text-caption',
          importing ? 'cursor-wait text-muted-foreground/60' : 'text-muted-foreground hover:text-foreground',
        )}
        onClick={() => importRef.current?.click()}
      >
        <Upload className="size-3.5" />{importing ? '导入中' : '导入'}
      </button>
      <button
        type="button"
        aria-disabled={ids.length >= MAX_SESSION_TABS}
        title={ids.length >= MAX_SESSION_TABS ? `最多 ${MAX_SESSION_TABS} 个并行会话` : '新建会话'}
        className={cn(
          'flex shrink-0 items-center gap-1 border-b-2 border-transparent px-2 py-1 text-caption',
          ids.length >= MAX_SESSION_TABS ? 'cursor-not-allowed text-muted-foreground/60' : 'text-muted-foreground hover:text-foreground',
        )}
        onClick={() => void add()}
      >
        <Plus className="size-3.5" />新会话
      </button>
      </div>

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
              <span className="font-mono text-micro text-muted-foreground">会话名（可选）</span>
              <Input
                value={importDraft?.name ?? ''}
                onChange={(e) => setImportDraft((draft) => draft ? { ...draft, name: e.target.value } : draft)}
                placeholder="留空则用文件名"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-mono text-micro text-muted-foreground">目标工作目录（可选）</span>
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
    </div>
  )
}
