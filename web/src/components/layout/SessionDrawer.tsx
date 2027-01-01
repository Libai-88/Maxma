import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowUpRight, Plus, Search, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'

import { useSessionStore } from '@/stores/session'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { trapTabKey, useFocusReturn, usePresence } from '@/components/ui/presence'
import { filterSessions, sessionPreview, sessionTitle, sessionWhen } from '@/lib/sessionMeta'
import { clampCursor, moveCursor } from '@/lib/listCursor'
import { startNewSession } from '@/lib/sessionIntent'
import { playInterfaceCue } from '@/lib/interfaceSounds'
import { SESSION_ROW_H, SessionArchiveRow } from './SessionArchiveRow'

const SESSION_OVERSCAN = 8
const SESSION_WINDOW_THRESHOLD = 200

const fullDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeStyle: 'short' })

export function SessionDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const { sessions, sessionId, historyHasMore, historyLoading, setHistoryQuery, loadMoreHistory } = useSessionStore(useShallow((state) => ({
    sessions: state.sessions,
    sessionId: state.sessionId,
    historyHasMore: state.historyHasMore,
    historyLoading: state.historyLoading,
    setHistoryQuery: state.setHistoryQuery,
    loadMoreHistory: state.loadMoreHistory,
  })))
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ session: string; reason: string } | null>(null)
  const [scrollRow, setScrollRow] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(480)
  const [now, setNow] = useState(Date.now)
  const listRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const scrollRaf = useRef(0)
  const openingRef = useRef<string | null>(null)
  const openRef = useRef(open)
  const id = useId()
  const { mounted, state } = usePresence(open, 200)
  useFocusReturn(open, panelRef)

  useLayoutEffect(() => {
    openRef.current = open
    return () => { openRef.current = false }
  }, [open])

  const visible = useMemo(() => filterSessions(sessions, query), [sessions, query])
  const virtual = visible.length > SESSION_WINDOW_THRESHOLD
  const screenRows = Math.ceil(viewportHeight / SESSION_ROW_H) + 1
  const firstVisible = Math.min(scrollRow, Math.max(0, visible.length - screenRows + 1))
  const start = virtual ? Math.max(0, firstVisible - SESSION_OVERSCAN) : 0
  const end = virtual ? Math.min(visible.length, firstVisible + screenRows + SESSION_OVERSCAN) : visible.length
  const rows = useMemo(() => visible.slice(start, end), [visible, start, end])
  const selected = useMemo(
    () => (previewId ? visible.find((session) => session.session_id === previewId) : undefined) ?? visible[cursor],
    [previewId, visible, cursor],
  )
  const selectedTime = sessionWhen(selected)
  const selectedTitle = sessionTitle(selected)
  const excerpt = sessionPreview(selected?.preview).replace(/\s*[（(]$/u, '')

  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [open])

  useLayoutEffect(() => {
    if (open && mounted && virtual && listRef.current) {
      setScrollRow(Math.floor(listRef.current.scrollTop / SESSION_ROW_H))
    }
  }, [open, mounted, virtual])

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
    setScrollRow(0)
    setFailed(null)
    void setHistoryQuery('')
  }, [open, setHistoryQuery])

  useEffect(() => {
    if (!open || !listRef.current) return
    const el = listRef.current
    const top = cursor * SESSION_ROW_H
    if (top < el.scrollTop || top + SESSION_ROW_H > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - (top < el.scrollTop ? 0 : el.clientHeight - SESSION_ROW_H))
      setScrollRow(Math.floor(el.scrollTop / SESSION_ROW_H))
    }
  }, [cursor, open])

  const handleSwitch = useCallback(async (session: string) => {
    if (openingRef.current) return
    openingRef.current = session
    setOpening(session)
    setFailed((previous) => previous?.session === session ? previous : null)
    const state = useSessionStore.getState()
    let reason = ''
    try {
      if (session !== state.sessionId) await state.switchSession(session, (message) => { reason = message })
    } catch (error) {
      reason = error instanceof Error ? error.message : ''
    } finally {
      openingRef.current = null
      setOpening(null)
    }
    if (!openRef.current) return
    if (useSessionStore.getState().sessionId === session) {
      setFailed(null)
      onClose()
      void navigate('/')
    } else {
      setFailed({ session, reason })
      void playInterfaceCue('interrupted')
    }
  }, [navigate, onClose])

  const handleDelete = useCallback(async (session: string) => {
    if (!await confirmAction({ message: '确定删除这个会话？此操作不可撤销。', danger: true, confirmText: '删除' })) return
    await useSessionStore.getState().deleteSession(session)
  }, [])

  if (!mounted) return null

  const search = (value: string) => {
    setQuery(value)
    setCursor(0)
    setPreviewId(null)
    setScrollRow(0)
    if (listRef.current) listRef.current.scrollTop = 0
  }

  const handleCreate = async () => {
    await startNewSession()
    onClose()
    void navigate('/')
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
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          event.stopPropagation()
          if (query) {
            search('')
            searchRef.current?.focus()
          }
          else onClose()
        }}
      >
        <header className="session-archive-cover">
          <div className="session-archive-cover-copy">
            <h2 id={id}>会话档案</h2>
          </div>
          <div className="session-archive-cover-actions">
            <Button size="sm" disabled={Boolean(opening)} onClick={() => void handleCreate()} aria-label="新建会话"><Plus />新会话</Button>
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
            <div className="session-archive-index-caption">
              <p className="session-archive-matches" role="status">
                {opening ? '正在打开会话…' : query.trim() ? `匹配 ${visible.length} 条${historyLoading ? ' · 正在搜索' : ''}` : `这儿有 ${sessions.length} 段对话`}
              </p>
              <span className="session-archive-keys">↑ ↓ 浏览 · Enter 打开</span>
            </div>
            {failed && (
              <div className="session-archive-error">
                <p role="alert">
                  「{sessionTitle(sessions.find((session) => session.session_id === failed.session))}」没打开。
                  {failed.reason && <span className="block">{failed.reason}</span>}
                </p>
                <Button size="xs" variant="outline" aria-disabled={Boolean(opening)} onClick={() => void handleSwitch(failed.session)}>
                  {opening === failed.session ? '正在重试…' : '重试'}
                </Button>
              </div>
            )}
            <div
              ref={listRef}
              className="session-archive-list"
              aria-label="会话列表"
              onScroll={(event) => {
                if (!virtual) return
                const row = Math.floor(event.currentTarget.scrollTop / SESSION_ROW_H)
                cancelAnimationFrame(scrollRaf.current)
                scrollRaf.current = requestAnimationFrame(() => setScrollRow(row))
              }}
            >
              {visible.length === 0 && (
                <p className="session-archive-empty">
                  {historyLoading ? '正在读取会话…' : query.trim() ? '没找到这段对话，换个词试试。' : '这里还空着，聊过的对话会留在这儿。'}
                </p>
              )}
              {start > 0 && <div aria-hidden style={{ height: start * SESSION_ROW_H }} />}
              {rows.map((session, rowIndex) => (
                <SessionArchiveRow
                  key={session.session_id}
                  session={session}
                  index={start + rowIndex}
                  selected={selected?.session_id === session.session_id}
                  current={session.session_id === sessionId}
                  opening={session.session_id === opening}
                  now={now}
                  onPreview={setPreviewId}
                  onOpen={handleSwitch}
                  onDelete={handleDelete}
                />
              ))}
              {end < visible.length && (
                <div aria-hidden style={{ height: (visible.length - end) * SESSION_ROW_H }} />
              )}
              {historyHasMore && (
                <Button variant="ghost" size="sm" className="session-archive-more" disabled={historyLoading} onClick={() => void loadMoreHistory()}>
                  {historyLoading ? '正在加载…' : '加载更多历史'}
                </Button>
              )}
            </div>
          </div>

          {selected && (
            <aside className="session-archive-preview" aria-label="会话预览">
              <div key={selected.session_id} className="session-archive-sheet">
                {selectedTime !== null && <time dateTime={new Date(selectedTime).toISOString()}>{fullDate.format(selectedTime)}</time>}
                <h3>{selectedTitle}</h3>
                {excerpt && excerpt !== selectedTitle && <p className="session-archive-excerpt">{excerpt}</p>}
                <div className="session-archive-sheet-foot">
                  <span>{selected.message_count ?? 0} 条消息</span>
                  <Button variant="outline" size="sm" aria-disabled={Boolean(opening)} onClick={() => void handleSwitch(selected.session_id)}>
                    {selected.session_id === opening ? '正在打开…' : selected.session_id === sessionId ? '返回当前会话' : '打开会话'}<ArrowUpRight />
                  </Button>
                </div>
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  )
}
