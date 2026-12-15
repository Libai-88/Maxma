import { useState } from 'react'
import { Button } from '@/components/ui/button'

export interface CollaborationControlsProps {
  queued?: { steering: string[]; followUp: string[] }
  onClearQueue: () => Promise<number> | number | void
  disabled: boolean
  onAdjust: (mode: 'steer' | 'follow_up') => void
}

export function CollaborationControls({ queued, onClearQueue, disabled, onAdjust }: CollaborationControlsProps) {
  const [clearing, setClearing] = useState(false)
  const messages = queued ? [...queued.steering, ...queued.followUp] : []

  async function clear() {
    setClearing(true)
    try {
      await onClearQueue()
    } finally {
      setClearing(false)
    }
  }

  return (
    <div role="group" aria-label="实时调整" className="mt-1 flex flex-wrap items-center justify-end gap-1 text-meta">
      {queued && messages.length > 0 && (
        <div className="flex min-w-0 flex-1 basis-72 items-center gap-2 text-muted-foreground">
          <details className="min-w-0 flex-1">
            <summary className="cursor-pointer py-2">排队中 · 立即调整 {queued.steering.length} · 稍后处理 {queued.followUp.length}</summary>
            <ul className="max-h-[15dvh] overflow-auto [overflow-wrap:anywhere]">
              {messages.map((message, index) => <li key={index}>{message}</li>)}
            </ul>
          </details>
          <Button variant="ghost" size="sm" disabled={clearing} onClick={clear} title="清空排队并将内容放回输入框">清空排队</Button>
        </div>
      )}
      <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onAdjust('follow_up')}>稍后处理</Button>
      <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onAdjust('steer')}>立即调整</Button>
    </div>
  )
}
