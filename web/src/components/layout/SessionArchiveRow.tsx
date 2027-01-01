import { memo, useMemo } from 'react'
import { Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { formatSessionWhen, sessionPreview, sessionTitle, sessionWhen } from '@/lib/sessionMeta'
import { useChatStore } from '@/stores/chat'
import type { SessionInfo } from '@/types'

export const SESSION_ROW_H = 64

export const SessionArchiveRow = memo(function SessionArchiveRow({
  session,
  index,
  selected,
  current,
  opening,
  now,
  onPreview,
  onOpen,
  onDelete,
}: {
  session: SessionInfo
  index: number
  selected: boolean
  current: boolean
  opening: boolean
  now: number
  onPreview: (id: string) => void
  onOpen: (id: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
}) {
  const id = session.session_id
  const live = useChatStore((state) => {
    const status = state.allSessionStatuses[id]
    if (status?.isAwaitingUser || status?.streamPhase === 'awaiting_user') return '等待输入'
    if (status?.isStreaming) return '生成中'
    return ''
  })
  const { title, excerpt, time } = useMemo(() => {
    const title = sessionTitle(session)
    const excerpt = sessionPreview(session.preview)
    return { title, excerpt: excerpt === title ? '' : excerpt, time: sessionWhen(session) }
  }, [session])
  const when = formatSessionWhen(time, now)

  return (
    <div
      className="session-archive-row"
      data-session-index={index}
      data-session-id={id}
      data-previewed={selected || undefined}
      data-current={current || undefined}
      style={{ height: SESSION_ROW_H }}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') onPreview(id) }}
    >
      <button
        type="button"
        className="session-archive-row-link"
        title={title}
        aria-current={current ? 'page' : undefined}
        aria-busy={opening || undefined}
        onFocus={() => onPreview(id)}
        onClick={() => void onOpen(id)}
      >
        <span className="session-archive-row-copy">
          <span className="session-archive-row-title">{title}</span>
          {excerpt && <span className="session-archive-row-detail">{excerpt}</span>}
        </span>
        <span className="session-archive-row-meta">
          {when && <span>{when}</span>}
          {opening || live || current ? <span className="session-archive-live">{opening ? '正在打开' : live || '当前会话'}</span> : null}
        </span>
      </button>
      <Button variant="ghost" size="icon-sm" className="session-archive-delete" disabled={opening} onClick={() => void onDelete(id)} aria-label={`删除会话 ${title}`}><Trash2 /></Button>
    </div>
  )
})
