/**
 * HistoryImage — 历史大图的按需加载。
 *
 * HISTORY-IMAGE-001：get_messages 不再把整段 base64 塞进每次历史响应，
 * 只回 message/block 下标；这里在气泡真正渲染时取一次原图。
 * 取回失败只显示占位，不把一轮对话整体拖垮。
 */

import { useEffect, useState } from 'react'

import { api } from '@/api'
import type { ChatImageRef } from '@/types'

export function HistoryImage({ imageRef, alt = '随消息发送的图片' }: { imageRef: ChatImageRef; alt?: string }) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    setSrc(null)
    setFailed(false)
    void api.getMessageImage(imageRef.sessionId, imageRef.message, imageRef.block)
      .then((res) => {
        if (cancelled) return
        setSrc(`data:${res.mimeType || imageRef.mimeType};base64,${res.data}`)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => { cancelled = true }
  }, [imageRef.sessionId, imageRef.message, imageRef.block, imageRef.mimeType])

  if (failed) {
    return (
      <div className="flex h-24 min-w-32 items-center justify-center rounded-[6px] border border-dashed border-[var(--nd-rule-strong)] px-3 font-mono text-micro text-muted-foreground">
        历史图片加载失败
      </div>
    )
  }

  if (!src) {
    return (
      <div className="flex h-24 min-w-32 items-center justify-center rounded-[6px] border border-[var(--nd-rule)] px-3 font-mono text-micro text-muted-foreground">
        正在加载图片…
      </div>
    )
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      className="max-h-56 max-w-full rounded-[6px] border border-[var(--nd-rule)] object-contain"
    />
  )
}
