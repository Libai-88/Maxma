/**
 * AnnotationTray — 当前文件/页面/画布关联的批注侧车列表。
 *
 * 展示待发送与已回复批注；批注只通过输入框进入对话，不在这里直接调用 Agent。
 */
import { useEffect, useMemo } from 'react'
import { Check, Crosshair, MessageSquareText, RotateCcw, Send, Trash2 } from 'lucide-react'

import {
  annotationStatusLabel,
  annotationSurfaceLabel,
  annotationToContextItem,
  type AnnotationSurface,
  type WorkbenchAnnotation,
} from '@/context/annotations'
import { emitContextItem } from '@/context/contextBus'
import { useAnnotationStore } from '@/stores/annotations'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

type TrayFilter = {
  path?: string
  url?: string
  rootId?: string
  surface?: AnnotationSurface
}

const EMPTY_ANNOTATIONS: WorkbenchAnnotation[] = []

function matches(annotation: WorkbenchAnnotation, filter: TrayFilter): boolean {
  if (filter.surface && annotation.target.surface !== filter.surface) return false
  if (filter.rootId && annotation.target.rootId && annotation.target.rootId !== filter.rootId) return false
  if (filter.path && annotation.target.path !== filter.path) return false
  if (filter.url && annotation.target.url !== filter.url) return false
  return true
}

function statusTone(status: WorkbenchAnnotation['status']): string {
  if (status === 'resolved') return 'text-muted-foreground'
  if (status === 'review') return 'text-destructive'
  if (status === 'sent') return 'text-link'
  return 'text-foreground'
}

export function AnnotationTray({
  sessionId,
  filter,
  title = '批注',
  onNotice,
  onRebind,
  className,
}: {
  sessionId?: string
  filter: TrayFilter
  title?: string
  onNotice?: (message: string) => void
  onRebind?: (annotation: WorkbenchAnnotation) => void
  className?: string
}) {
  const sid = sessionId ?? ''
  const all = useAnnotationStore((state) => state.bySession[sid] ?? EMPTY_ANNOTATIONS)
  const removeAnnotation = useAnnotationStore((state) => state.removeAnnotation)
  const setStatus = useAnnotationStore((state) => state.setAnnotationStatus)
  const hydrateSession = useAnnotationStore((state) => state.hydrateSession)
  const items = useMemo(() => all.filter((item) => matches(item, filter)), [all, filter])

  useEffect(() => {
    if (sid) void hydrateSession(sid)
  }, [sid, hydrateSession])

  function push(itemsToPush: WorkbenchAnnotation[]) {
    let count = 0
    for (const annotation of itemsToPush) {
      const item = annotationToContextItem(annotation)
      if (!item) continue
      emitContextItem(item)
      count += 1
    }
    if (count > 0) onNotice?.(`已把 ${count} 条批注加入输入框`)
  }

  if (items.length === 0) return null

  return (
    <section className={cn('flex max-h-64 shrink-0 flex-col rounded-lg border border-border bg-[var(--nd-paper)]', className)} aria-label={title}>
      <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-1.5">
        <p className="flex items-center gap-1.5 text-caption text-foreground">
          <MessageSquareText className="size-3.5 text-link" aria-hidden />
          {title}（{items.length}）
        </p>
        <Button variant="ghost" size="xs" onClick={() => push(items.filter((item) => item.status !== 'resolved'))}>
          <Send className="mr-1 size-3" />全部加入
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto scrollbar-thin px-2 py-1.5">
        <ul className="flex flex-col gap-2">
          {items.map((annotation) => (
            <li key={annotation.id} className="rounded-md border border-border/70 bg-background/60 p-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-caption text-foreground">{annotation.target.label}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-micro text-muted-foreground">
                    <span className={cn('font-medium', statusTone(annotation.status))}>{annotationStatusLabel(annotation.status)}</span>
                    {annotation.target.surface === 'deck' && <span>{annotationSurfaceLabel(annotation.target.surface)}</span>}
                    {annotation.target.meta && Object.entries(annotation.target.meta)
                      .filter(([key]) => key !== '文件版本')
                      .slice(0, 4)
                      .map(([key, value]) => <span key={key}>{key}：{value}</span>)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {onRebind && annotation.status !== 'resolved' && (
                    <Button variant="ghost" size="icon-xs" aria-label="重新绑定选区" title="重新绑定选区" onClick={() => onRebind(annotation)}>
                      <Crosshair className="size-3.5" />
                    </Button>
                  )}
                  {(annotation.status === 'sent' || annotation.status === 'review') && (
                    <Button variant="ghost" size="icon-xs" aria-label="标记已解决" title="标记已解决" onClick={() => setStatus(sid, annotation.id, 'resolved')}>
                      <Check className="size-3.5" />
                    </Button>
                  )}
                  {annotation.status === 'resolved' && (
                    <Button variant="ghost" size="icon-xs" aria-label="重新打开批注" title="重新打开" onClick={() => setStatus(sid, annotation.id, 'queued')}>
                      <RotateCcw className="size-3.5" />
                    </Button>
                  )}
                  <Button variant="ghost" size="icon-xs" aria-label="删除批注" title="删除批注" onClick={() => removeAnnotation(sid, annotation.id)}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
              {annotation.target.quote && (
                <blockquote className="mt-1.5 line-clamp-2 border-l-2 border-link/40 pl-2 text-micro text-muted-foreground">
                  {annotation.target.quote}
                </blockquote>
              )}
              <p className="mt-1.5 text-caption text-foreground">{annotation.comment}</p>
              {annotation.messages.filter((message) => message.role === 'assistant').map((message) => (
                <div key={message.id} className="mt-1.5 rounded-md bg-muted/45 px-2 py-1.5 text-caption text-muted-foreground">
                  <span className="mr-1 font-mono text-micro text-link">AI</span>
                  {message.content}
                  {message.meta?.files && message.meta.files.length > 0 && (
                    <p className="mt-1 break-all text-micro text-muted-foreground">已修改文件：{message.meta.files.join('、')}</p>
                  )}
                  {message.meta?.tools && message.meta.tools.length > 0 && (
                    <p className="mt-0.5 break-all text-micro text-muted-foreground">调用工具：{message.meta.tools.join('、')}</p>
                  )}
                </div>
              ))}
              {annotation.status === 'review' && (
                <p className="mt-1.5 text-micro text-destructive">文件已更新：请核对选区后再加入对话。</p>
              )}
              <div className="mt-1.5 flex justify-end">
                <Button variant="ghost" size="xs" disabled={annotation.status === 'resolved'} onClick={() => push([annotation])}>
                  <Send className="mr-1 size-3" />加入对话
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
