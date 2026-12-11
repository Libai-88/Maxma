/**
 * ConnectionNoticeBar — 断线时唯一那条提示。
 *
 * 为什么不复用 `ChatWindow` 里那条：它只在 `hasMessages` 分支渲染，欢迎屏（新会话、
 * 刚建的空会话）不挂 ChatWindow，于是断线时用户只看到输入框变灰、一句
 * 「WS 未连接」，没有"正在重连第几次/已等多久/能不能手动重连"。
 *
 * 文案由 `lib/connectionNotice.ts` 决定（纯函数，可单测）；这里只负责渲染与点击。
 */

import { useEffect, useState } from 'react'
import { Loader2, PlugZap } from 'lucide-react'

import { connectionNotice } from '@/lib/connectionNotice'
import { cn } from '@/lib/utils'

export interface ConnectionNoticeBarProps {
  connected: boolean
  attempts: number
  disconnectedAt: number | null
  exhausted: boolean
  onRetry: () => void
}

export function ConnectionNoticeBar({ connected, attempts, disconnectedAt, exhausted, onRetry }: ConnectionNoticeBarProps) {
  // 每秒计时只重渲染这一条提示，不再把整棵对话树带着每秒刷一遍。
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (connected) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [connected])
  const notice = connectionNotice({ connected, attempts, disconnectedAt, now, exhausted })
  if (!notice.visible) return null

  return (
    <div
      role="status"
      aria-live="polite"
      data-slot="connection-notice"
      className={cn(
        'mx-4 mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-3 py-2 text-caption',
        exhausted
          ? 'border-destructive/40 bg-destructive/10 text-destructive'
          : 'border-border bg-card text-muted-foreground',
      )}
    >
      {exhausted
        ? <PlugZap className="size-3.5 shrink-0" aria-hidden="true" />
        : <Loader2 className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
      <span className="font-mono text-micro">{notice.text}</span>
      {notice.canRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 font-mono text-micro underline underline-offset-2 hover:text-foreground"
        >
          {exhausted ? '手动重连' : '立即重连'}
        </button>
      )}
    </div>
  )
}