import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowUpRight } from 'lucide-react'
import { BrandMark } from '@/components/common/BrandMark'
import { Button } from '@/components/ui/button'
import { useCoworkStore } from '@/stores/cowork'
import { useSessionStore } from '@/stores/session'

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

export function DeliveryTime({ value }: { value: string }) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  return <time dateTime={date.toISOString()}>生成于 {dateFormat.format(date)}</time>
}

export function DeliveryRecord({ taskId, taskTitle, sourceSessionId, createdAt }: {
  taskId: string
  taskTitle: string
  sourceSessionId?: string | null
  createdAt?: string
}) {
  const navigate = useNavigate()
  const [opening, setOpening] = useState(false)

  async function openSource() {
    if (!sourceSessionId || opening) return
    setOpening(true)
    try {
      await useSessionStore.getState().switchSession(sourceSessionId)
      if (useSessionStore.getState().sessionId === sourceSessionId && useCoworkStore.getState().detail?.task.id === taskId) {
        void navigate('/')
      }
    } finally {
      setOpening(false)
    }
  }

  return (
    <div data-delivery-record className="flex flex-wrap items-center gap-x-2 gap-y-1 border-s-2 border-y border-[var(--nd-rule)] border-s-[var(--nd-delivery-color)] bg-[var(--nd-delivery-paper)] px-2.5 py-1.5 text-caption text-muted-foreground">
      <BrandMark />
      <span className="min-w-0 flex-[1_1_12rem] truncate" title={taskTitle}><span className="font-medium text-[var(--nd-delivery-ink)]">来自任务</span> · {taskTitle}</span>
      {createdAt && <DeliveryTime value={createdAt} />}
      {sourceSessionId && (
        <Button variant="ghost" size="xs" disabled={opening} onClick={() => void openSource()}>
          {opening ? '正在打开…' : '打开来源会话'} <ArrowUpRight aria-hidden />
        </Button>
      )}
    </div>
  )
}
