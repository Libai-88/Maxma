import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus, Search, Trash2, X, MessageSquare } from 'lucide-react'
import { useSessionStore } from '@/stores/session'
import { useChatStore } from '@/stores/chat'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { filterSessions, formatSessionWhen, sessionTitle, sessionWhen } from '@/lib/sessionMeta'
import { focusComposer, isEmptySession } from '@/lib/newSession'
import { showToast } from '@/lib/toast'
import { cn } from '@/lib/utils'

/**
 * 会话抽屉（历史列表）。
 *
 * 2026-11-29 加固：会话一多，光靠一串被截断的首条消息找不回来——同一条模板
 * 问出来的会话（「请简要回顾当前对话：进…」）会并排出现七八个。这里补两件事：
 *   1. 顶部搜索：名字、首条消息、会话 id 都能过滤，Esc 先清搜索再关抽屉；
 *   2. 右侧时间：越近说得越细（刚刚 / 12 分钟前 / 3 小时前 / 昨天 / 11-12），
 *      鼠标移上去时才让位给删除按钮，行宽不跳。
 */
export function SessionDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const { sessions, sessionId, createSession, switchSession, deleteSession } = useSessionStore()
  const channels = useChatStore((s) => s.channels)
  const version = useChatStore((s) => s.version)
  const [query, setQuery] = useState('')
  void version

  const visible = useMemo(() => filterSessions(sessions, query), [sessions, query])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const t = e.target
      if (t instanceof Element && t.closest('input, [role="menu"]')) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // 关掉再打开时不保留上一次的关键词，避免下次找会话以为列表被吞了。
  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  if (!open) return null

  const handleCreate = async () => {
    const current = sessions.find((s) => s.session_id === sessionId)
    if (isEmptySession(current, Boolean(sessionId && channels.get(sessionId)?.isStreaming))) {
      showToast('当前会话还没开始，直接写就好')
      onClose()
      void navigate('/')
      focusComposer()
      return
    }
    await createSession()
    onClose()
    void navigate('/')
  }
  const handleSwitch = (id: string) => {
    void switchSession(id)
    onClose()
    void navigate('/')
  }
  const handleDelete = async (id: string) => {
    if (!await confirmAction({ message: '确定删除这个会话？此操作不可撤销。', danger: true, confirmText: '删除' })) return
    await deleteSession(id)
  }

  const statusOf = (id: string) => {
    const ch = channels.get(id)
    if (!ch) return null
    if (ch.isStreaming) return '生成中'
    if (ch.streamPhase === 'awaiting_user') return '等待输入'
    return null
  }

  return (
    <div className="flex h-full w-64 shrink-0 flex-col border-r border-[var(--nd-rule-strong)] bg-background" aria-label="会话列表">
      <div className="flex h-14 items-center justify-between border-b border-[var(--nd-rule-strong)] px-3">
        <span className="font-mono text-micro text-muted-foreground">sessions</span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" onClick={() => void handleCreate()} aria-label="新建会话"><Plus /></Button>
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="关闭会话列表"><X /></Button>
        </div>
      </div>

      {sessions.length > 0 && (
        <div className="border-b border-[var(--nd-rule)] px-2 py-2">
          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" aria-hidden />
            <input
              value={query}
              placeholder="搜索会话…"
              aria-label="搜索会话"
              className="w-full rounded-sm border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] py-1.5 pr-7 pl-7 text-ui text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-brand"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.stopPropagation()
                setQuery('')
              }}
            />
            {query && (
              <button
                type="button"
                aria-label="清除搜索"
                className="absolute right-1 flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                onClick={() => setQuery('')}
              >
                <X className="size-3" />
              </button>
            )}
          </label>
        </div>
      )}

      <div className="flex flex-1 flex-col overflow-y-auto scrollbar-thin">
        {sessions.length === 0 && <p className="px-3 py-6 font-mono text-micro text-muted-foreground">暂无会话</p>}
        {sessions.length > 0 && visible.length === 0 && (
          <div className="px-3 py-6 text-ui text-muted-foreground">
            没有匹配「{query.trim()}」的会话
            <button type="button" className="mt-1 block text-caption text-foreground underline" onClick={() => setQuery('')}>
              清除搜索
            </button>
          </div>
        )}
        {visible.map((s) => {
          const active = s.session_id === sessionId
          const status = statusOf(s.session_id)
          const when = formatSessionWhen(sessionWhen(s))
          return (
            <div key={s.session_id} className={cn('group flex items-center gap-1 border-b border-[var(--nd-rule)] py-1.5 pl-2 pr-1 transition-colors duration-fast ease-standard', active ? 'border-l-2 border-l-brand text-foreground' : 'border-l-2 border-l-transparent hover:bg-[var(--nd-paper-sunken)]')}>
              <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => handleSwitch(s.session_id)} title={sessionTitle(s)}>
                <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-ui">{sessionTitle(s)}</span>
              </button>
              {/* 时间与删除共用一个格子：悬停时时间让位，行宽不跳。 */}
              <div className="relative flex h-6 w-14 shrink-0 items-center justify-end">
                <span
                  className={cn('truncate font-mono text-micro text-muted-foreground tabular-nums transition-opacity duration-fast ease-standard group-hover:opacity-0', status && 'pr-1')}
                  title={when || undefined}
                >
                  {status ?? when}
                </span>
                <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center opacity-0 transition-opacity duration-fast ease-standard group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
                  <Button variant="ghost" size="icon-sm" onClick={() => void handleDelete(s.session_id)} aria-label={`删除会话 ${sessionTitle(s)}`}><Trash2 /></Button>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
