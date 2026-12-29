import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus, Search, Trash2, X, MessageSquare } from 'lucide-react'
import { useSessionStore } from '@/stores/session'
import { useChatStore } from '@/stores/chat'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { useFocusReturn, usePresence } from '@/components/ui/presence'
import { filterSessions, formatSessionWhen, sessionTitle, sessionWhen } from '@/lib/sessionMeta'
import { clampCursor, moveCursor } from '@/lib/listCursor'
import { windowRange } from '@/components/workbench/fileTreeModel'
import { startNewSession } from '@/lib/sessionIntent'
import { focusRing, focusRingInset } from '@/lib/ui'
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
/** 行高固定才能用占位撑出滚动高度；>200 行启用窗口，DOM 只保留可见区。 */
const SESSION_ROW_H = 36
const SESSION_OVERSCAN = 8
const SESSION_WINDOW_THRESHOLD = 200

export function SessionDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const { sessions, sessionId, switchSession, deleteSession, historyHasMore, historyLoading, setHistoryQuery, loadMoreHistory } = useSessionStore()
  // allSessionStatuses 逐字段去重后引用稳定：只有真正状态变化才重渲染抽屉。
  // 原来订阅 version 每次 token bump 都重跑整列表。
  const statuses = useChatStore((s) => s.allSessionStatuses)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(480)
  const listRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const scrollRaf = useRef(0)
  const { mounted, state } = usePresence(open, 200)
  useFocusReturn(open, rootRef)

  const visible = useMemo(() => filterSessions(sessions, query), [sessions, query])
  const windowed = useMemo(
    () => windowRange(visible.length, scrollTop, viewportHeight, SESSION_ROW_H, SESSION_OVERSCAN, SESSION_WINDOW_THRESHOLD),
    [visible.length, scrollTop, viewportHeight],
  )
  const rows = windowed ? visible.slice(windowed.start, windowed.end) : visible

  useEffect(() => {
    if (!open) return
    const el = listRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight || 480)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [open])

  // 键盘光标走到窗口外时先滚动到该行；下一次渲染会把它纳入可见切片。
  useEffect(() => {
    if (!open || !windowed) return
    const el = listRef.current
    if (!el) return
    const top = cursor * SESSION_ROW_H
    if (top < el.scrollTop || top + SESSION_ROW_H > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 2)
      setScrollTop(el.scrollTop)
    }
  }, [cursor, open, windowed])

  // 打开就把光标放进搜索框：↑↓ 选行、回车打开这些键盘路径，此前得先用鼠标点进去
  // 才能用；对一抽屉会话来说，先点一下等于白给了一套快捷键。
  //
  // 2.8.28 修复：依赖里漏了 mounted。第一次 open 翻转时组件还没挂载（usePresence
  // 在下一帧才挂上 DOM），定时器回调跑到时 searchRef 还是 null，之后再没有任何
  // 依赖变化来重跑这个 effect——抽屉能开、键盘却始终进不去搜索框。真实 Electron
  // 视觉回归里正是 `focusedOnOpen:false` 把它抓了出来。
  // 2.8.28 修复：焦点被两件事挡住——
  //   1. 抽屉首次是懒加载：open 变 true 时组件还没挂载，依赖里漏了 mounted；
  //   2. usePresence 先以 closed 状态挂上 DOM（容器带 inert），要等下一帧才翻到
  //      open。以前 setTimeout(0) 抢在翻状态之前 focus，inert 容器里的输入框根本
  //      收不到焦点，之后再无重试。现在等 state === 'open' 再聚焦。
  useEffect(() => {
    if (!open || !mounted || state !== 'open') return
    const timer = window.setTimeout(() => {
      const target = searchRef.current ?? rootRef.current
      target?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open, mounted, state, sessions.length])

  // 换了搜索词、或刚打开时，游标回到第一行；行数变少时也不能停在不存在的那一行。
  useEffect(() => {
    setCursor((current) => clampCursor(current, visible.length))
  }, [visible.length, open])
  useEffect(() => {
    setCursor(0)
  }, [query])

  // S3：搜索走服务端（名字/预览/id，支持第 51 条以后的历史），250ms 防抖。
  // 本地 filterSessions 仍保留，用来即时过滤已加载的活跃会话，避免每个
  // 按键都打后端；服务端结果回来后 sessions 更新，本地过滤结果也会收敛。
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => { void setHistoryQuery(query) }, 250)
    return () => window.clearTimeout(timer)
  }, [query, open, setHistoryQuery])

  // 游标走动时把那一行拉进视口：列表比抽屉高时，↑↓ 才看得见选到哪。
  useEffect(() => {
    if (!open) return
    listRef.current
      ?.querySelector<HTMLElement>(`[data-session-index="${cursor}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [cursor, open])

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
  // 服务端搜索词也一起复位，否则下次打开只看到上次过滤后的历史。
  useEffect(() => {
    if (!open) {
      setQuery('')
      void setHistoryQuery('')
    }
  }, [open, setHistoryQuery])

  if (!mounted) return null

  const handleCreate = async () => {
    await startNewSession()
    onClose()
    void navigate('/')
  }
  const handleSwitch = async (id: string) => {
    if (id !== sessionId) await switchSession(id)
    if (useSessionStore.getState().sessionId !== id) return
    onClose()
    void navigate('/')
  }
  const handleDelete = async (id: string) => {
    if (!await confirmAction({ message: '确定删除这个会话？此操作不可撤销。', danger: true, confirmText: '删除' })) return
    await deleteSession(id)
  }

  const statusOf = (id: string) => {
    const st = statuses[id]
    if (!st) return null
    if (st.isStreaming) return '生成中'
    if (st.isAwaitingUser || st.streamPhase === 'awaiting_user') return '等待输入'
    return null
  }

  return (
    <div
      ref={rootRef}
      data-session-drawer="true"
      data-presence-state={state}
      aria-hidden={state !== 'open' ? true : undefined}
      inert={state !== 'open'}
      tabIndex={-1}
      className={cn(
        'motion-presence shrink-0 overflow-hidden transition-[width] duration-base ease-out-quint',
        state === 'open' ? 'w-64' : 'w-0',
      )}
    >
    <div className="motion-presence-drawer-left flex h-full w-64 shrink-0 flex-col border-r border-[var(--nd-rule-strong)] bg-background" aria-label="会话列表">
      <div className="flex h-14 items-center justify-between border-b border-[var(--nd-rule-strong)] px-4">
        <span className="font-mono text-micro text-muted-foreground">会话</span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" onClick={() => void handleCreate()} aria-label="新建会话"><Plus /></Button>
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="关闭会话列表"><X /></Button>
        </div>
      </div>

      {sessions.length > 0 && (
        <div className="border-b border-[var(--nd-rule)] px-3 py-3">
          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-3 size-3.5 text-muted-foreground" aria-hidden />
            <input
              ref={searchRef}
              value={query}
              placeholder="搜索会话…"
              aria-label="搜索会话"
              className={cn('w-full rounded-md border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] py-2 pr-9 pl-9 text-ui text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-brand', focusRing)}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setCursor((current) => moveCursor(current, 1, visible.length))
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setCursor((current) => moveCursor(current, -1, visible.length))
                  return
                }
                if (e.key === 'Enter') {
                  const target = visible[cursor]
                  if (!target) return
                  e.preventDefault()
                  void handleSwitch(target.session_id)
                  return
                }
                if (e.key !== 'Escape') return
                e.stopPropagation()
                // 两级 Esc：有搜索词时先清词，词已空就直接收起抽屉。
                // 以前光标在搜索框里时 Esc 只会清词，第二次按下去什么都不发生——
                // 键盘用户打开抽屉后就再也关不掉它，只能去点右上角的 ×。
                if (query) setQuery('')
                else onClose()
              }}
            />
            {query && (
              <button
                type="button"
                aria-label="清除搜索"
                className={cn('absolute right-1.5 flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast ease-standard hover:bg-accent hover:text-foreground', focusRing)}
                onClick={() => setQuery('')}
              >
                <X className="size-3" />
              </button>
            )}
          </label>
          {/* 搜索时把「命中几条 / 一共几条」摆出来：只看到三五条命中，人不知道是筛出来了还是丢了几条。 */}
          {query.trim() && (
            <div className="mt-2 px-0.5 font-mono text-micro text-muted-foreground tabular-nums">
              匹配 {visible.length} / 已加载 {sessions.length}{historyHasMore ? '+' : ''}
            </div>
          )}
        </div>
      )}

      <div
        ref={listRef}
        className="flex flex-1 flex-col overflow-y-auto scrollbar-thin"
        onScroll={(e) => {
          if (!windowed) return
          const top = e.currentTarget.scrollTop
          if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current)
          scrollRaf.current = requestAnimationFrame(() => setScrollTop(top))
        }}
      >
        {sessions.length === 0 && (
          <p className="px-3 py-6 text-caption text-muted-foreground">还没有会话。按 Ctrl N，或点上面的 + 开始第一条。</p>
        )}
        {sessions.length > 0 && visible.length === 0 && (
          <div className="px-3 py-6 text-ui text-muted-foreground">
            没有匹配「{query.trim()}」的会话
            <button type="button" className="mt-1 block text-caption text-foreground underline" onClick={() => setQuery('')}>
              清除搜索
            </button>
          </div>
        )}
        {windowed && windowed.start > 0 && <div aria-hidden style={{ height: windowed.start * SESSION_ROW_H, flexShrink: 0 }} />}
        {rows.map((s, rowIndex) => {
          const index = windowed ? windowed.start + rowIndex : rowIndex
          const active = s.session_id === sessionId
          const onCursor = index === cursor
          const status = statusOf(s.session_id)
          const when = formatSessionWhen(sessionWhen(s))
          return (
            <div
              key={s.session_id}
              data-session-index={index}
              data-session-id={s.session_id}
              style={{ height: SESSION_ROW_H, boxSizing: 'border-box' }}
              className={cn(
                'group flex items-center gap-2 border-b border-[var(--nd-rule)] py-2 pl-3 pr-2 transition-colors duration-fast ease-standard',
                active ? 'border-l-2 border-l-brand text-foreground' : 'border-l-2 border-l-transparent hover:bg-[var(--nd-paper-sunken)]',
                onCursor && !active && 'bg-foreground/[0.04]',
              )}
            >
              <button type="button" className={cn('flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left', focusRingInset)} onClick={() => handleSwitch(s.session_id)} title={sessionTitle(s)}>
                <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-ui">{sessionTitle(s)}</span>
              </button>
              {/* 时间与删除共用一个格子：悬停时时间让位，行宽不跳。 */}
              <div className="relative flex h-6 w-14 shrink-0 items-center justify-end">
                <span
                  className={cn('truncate font-mono text-micro text-muted-foreground tabular-nums transition-opacity duration-fast ease-standard group-hover:opacity-0 max-sm:opacity-0', status && 'pr-1')}
                  title={when || undefined}
                >
                  {status ?? when}
                </span>
                <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center opacity-0 transition-opacity duration-fast ease-standard group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 max-sm:pointer-events-auto max-sm:opacity-100">
                  <Button variant="ghost" size="icon-sm" onClick={() => void handleDelete(s.session_id)} aria-label={`删除会话 ${sessionTitle(s)}`}><Trash2 /></Button>
                </div>
              </div>
            </div>
          )
        })}
        {windowed && windowed.end < visible.length && (
          <div aria-hidden style={{ height: (visible.length - windowed.end) * SESSION_ROW_H, flexShrink: 0 }} />
        )}
        {historyHasMore && (
          <div className="px-2 py-2">
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-caption"
              disabled={historyLoading}
              onClick={() => void loadMoreHistory()}
            >
              {historyLoading ? '正在加载…' : '加载更多历史'}
            </Button>
          </div>
        )}
      </div>
    </div>
    </div>
  )
}
