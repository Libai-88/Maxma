import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowUpRight, Plus, Search, Trash2, X } from 'lucide-react'

import { useSessionStore } from '@/stores/session'
import { useChatStore } from '@/stores/chat'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { trapTabKey, useFocusReturn, usePresence } from '@/components/ui/presence'
import { filterSessions, formatSessionWhen, sessionPreview, sessionTitle, sessionWhen } from '@/lib/sessionMeta'
import { clampCursor, moveCursor } from '@/lib/listCursor'
import { windowRange } from '@/components/workbench/fileTreeModel'
import { startNewSession } from '@/lib/sessionIntent'

const SESSION_ROW_H = 56
const SESSION_OVERSCAN = 8
const SESSION_WINDOW_THRESHOLD = 200

const fullDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeStyle: 'short' })

export function SessionDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const { sessions, sessionId, switchSession, deleteSession, historyHasMore, historyLoading, setHistoryQuery, loadMoreHistory } = useSessionStore()
  const statuses = useChatStore((s) => s.allSessionStatuses)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(480)
  const listRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const scrollRaf = useRef(0)
  const id = useId()
  const { mounted, state } = usePresence(open, 200)
  useFocusReturn(open, panelRef)

  const visible = useMemo(() => filterSessions(sessions, query), [sessions, query])
  const windowed = useMemo(
    () => windowRange(visible.length, scrollTop, viewportHeight, SESSION_ROW_H, SESSION_OVERSCAN, SESSION_WINDOW_THRESHOLD),
    [visible.length, scrollTop, viewportHeight],
  )
  const rows = windowed ? visible.slice(windowed.start, windowed.end) : visible
  const selected = visible.find((session) => session.session_id === previewId) ?? visible[cursor]
  const selectedTime = sessionWhen(selected)
  const selectedTitle = sessionTitle(selected)
  const excerpt = sessionPreview(selected?.preview).replace(/\s*[（(]$/u, '')

  useEffect(() => {
    if (!open || !mounted) return
    const el = listRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight || 480)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(scrollRaf.current)
    }
  }, [open, mounted])

  useEffect(() => {
    if (open && state === 'open') searchRef.current?.focus({ preventScroll: true })
  }, [open, state])

  useEffect(() => {
    setCursor((current) => clampCursor(current, visible.length))
  }, [visible.length])

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => { void setHistoryQuery(query) }, 250)
    return () => window.clearTimeout(timer)
  }, [query, open, setHistoryQuery])

  useEffect(() => {
    if (open) return
    setQuery('')
    setCursor(0)
    setPreviewId(null)
    setScrollTop(0)
    void setHistoryQuery('')
  }, [open, setHistoryQuery])

  useEffect(() => {
    if (!open || !listRef.current) return
    const el = listRef.current
    const top = cursor * SESSION_ROW_H
    if (top < el.scrollTop || top + SESSION_ROW_H > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - (top < el.scrollTop ? 0 : el.clientHeight - SESSION_ROW_H))
      setScrollTop(el.scrollTop)
    }
  }, [cursor, open])

  if (!mounted) return null

  const search = (value: string) => {
    setQuery(value)
    setCursor(0)
    setPreviewId(null)
    setScrollTop(0)
    if (listRef.current) listRef.current.scrollTop = 0
  }

  const handleCreate = async () => {
    await startNewSession()
    onClose()
    void navigate('/')
  }
  const handleSwitch = async (session: string) => {
    if (session !== sessionId) await switchSession(session)
    if (useSessionStore.getState().sessionId !== session) return
    onClose()
    void navigate('/')
  }
  const handleDelete = async (session: string) => {
    if (!await confirmAction({ message: '确定删除这个会话？此操作不可撤销。', danger: true, confirmText: '删除' })) return
    await deleteSession(session)
  }

  return (
    <div className="session-archive-host" data-presence-state={state} inert={!open || state !== 'open'}>
      <button className="session-archive-veil" type="button" tabIndex={-1} aria-label="关闭会话档案" onMouseDown={(event) => event.preventDefault()} onClick={onClose} />
      <div
        ref={panelRef}
        className="session-archive"
        data-session-drawer="true"
        data-presence-state={state}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        onKeyDown={(event) => {
          trapTabKey(event, panelRef.current)
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          if (query) search('')
          else onClose()
        }}
      >
        <header className="session-archive-cover">
          <div className="session-archive-art" aria-hidden="true" />
          <div className="session-archive-cover-copy">
            <h2 id={id}>会话档案</h2>
            <p>已载入 {sessions.length} 条会话</p>
          </div>
          <div className="session-archive-cover-actions">
            <Button variant="outline" size="sm" onClick={() => void handleCreate()} aria-label="新建会话"><Plus />新会话</Button>
            <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="关闭会话列表"><X /></Button>
          </div>
        </header>

        <div className="session-archive-body">
          <div className="session-archive-index">
            <div className="session-archive-search">
              <label>
                <Search className="size-4" aria-hidden />
                <input
                  ref={searchRef}
                  value={query}
                  placeholder="搜索会话…"
                  aria-label="搜索会话"
                  onChange={(event) => search(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault()
                      setPreviewId(null)
                      setCursor((current) => moveCursor(
                        previewId && selected ? visible.indexOf(selected) : current,
                        event.key === 'ArrowDown' ? 1 : -1,
                        visible.length,
                      ))
                    } else if (event.key === 'Enter' && selected) {
                      event.preventDefault()
                      void handleSwitch(selected.session_id)
                    }
                  }}
                />
              </label>
              {query && (
                <Button variant="ghost" size="icon-xs" aria-label="清除搜索" onClick={() => { search(''); searchRef.current?.focus() }}>
                  <X />
                </Button>
              )}
            </div>
            {query.trim() && <p className="session-archive-matches" role="status">匹配 {visible.length} 条{historyLoading ? ' · 正在搜索' : ''}</p>}
            <div
              ref={listRef}
              className="session-archive-list"
              aria-label="会话列表"
              onScroll={(event) => {
                if (!windowed) return
                const top = event.currentTarget.scrollTop
                cancelAnimationFrame(scrollRaf.current)
                scrollRaf.current = requestAnimationFrame(() => setScrollTop(top))
              }}
            >
              {visible.length === 0 && (
                <p className="session-archive-empty">
                  {historyLoading ? '正在读取会话…' : query.trim() ? '没有匹配的会话。' : '还没有会话。'}
                </p>
              )}
              {windowed && windowed.start > 0 && <div aria-hidden style={{ height: windowed.start * SESSION_ROW_H }} />}
              {rows.map((session, rowIndex) => {
                const index = (windowed?.start ?? 0) + rowIndex
                const time = sessionWhen(session)
                const date = time === null ? null : new Date(time)
                const when = formatSessionWhen(time)
                const title = sessionTitle(session)
                const status = statuses[session.session_id]
                const live = status?.isStreaming ? '生成中'
                  : status?.isAwaitingUser || status?.streamPhase === 'awaiting_user' ? '等待输入' : ''
                return (
                  <div
                    key={session.session_id}
                    className="session-archive-row"
                    data-session-index={index}
                    data-session-id={session.session_id}
                    data-previewed={selected?.session_id === session.session_id || undefined}
                    style={{ height: SESSION_ROW_H }}
                    onPointerEnter={(event) => { if (event.pointerType === 'mouse') setPreviewId(session.session_id) }}
                  >
                    <button
                      type="button"
                      className="session-archive-row-link"
                      title={title}
                      aria-current={session.session_id === sessionId ? 'page' : undefined}
                      onFocus={() => setPreviewId(session.session_id)}
                      onClick={() => void handleSwitch(session.session_id)}
                    >
                      <span className="session-archive-date" aria-hidden="true">
                        {date && <><span>{String(date.getDate()).padStart(2, '0')}</span><span>{date.getMonth() + 1}月</span></>}
                      </span>
                      <span className="session-archive-row-copy">
                        <span className="session-archive-row-title">{title}</span>
                        <span className="session-archive-row-detail">
                          {live ? <span className="session-archive-live">{live}</span> : when}
                        </span>
                      </span>
                    </button>
                    <Button variant="ghost" size="icon-sm" className="session-archive-delete" onClick={() => void handleDelete(session.session_id)} aria-label={`删除会话 ${title}`}><Trash2 /></Button>
                  </div>
                )
              })}
              {windowed && windowed.end < visible.length && (
                <div aria-hidden style={{ height: (visible.length - windowed.end) * SESSION_ROW_H }} />
              )}
              {historyHasMore && (
                <Button variant="ghost" size="sm" className="session-archive-more" disabled={historyLoading} onClick={() => void loadMoreHistory()}>
                  {historyLoading ? '正在加载…' : '加载更多历史'}
                </Button>
              )}
            </div>
          </div>

          <aside className="session-archive-preview" aria-label="会话预览">
            {selected && (
              <div key={selected.session_id} className="session-archive-sheet">
                {selectedTime !== null && <time dateTime={new Date(selectedTime).toISOString()}>{fullDate.format(selectedTime)}</time>}
                <h3>{selectedTitle}</h3>
                {excerpt && excerpt !== selectedTitle && <p className="session-archive-excerpt">{excerpt}</p>}
                <div className="session-archive-sheet-foot">
                  <span>{selected.message_count ?? 0} 条消息</span>
                  <Button variant="outline" size="sm" onClick={() => void handleSwitch(selected.session_id)}>
                    {selected.session_id === sessionId ? '返回当前会话' : '打开会话'}<ArrowUpRight />
                  </Button>
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  )
}
