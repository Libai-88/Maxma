/**
 * AnnotationComposer — 工作台选区/元素批注的紧凑输入框。
 *
 * 只负责收集评论并交给调用方创建批注；不会自动发送到对话，也不会修改文件。
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { MessageSquarePlus, Quote, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

export function AnnotationComposer({
  title,
  location,
  quote,
  placeholder = '说明要问 AI 或要修改什么…',
  submitLabel = '加入批注',
  allowEmpty = false,
  autoFocus = true,
  onCancel,
  onSubmit,
  onReference,
  extraActions,
}: {
  title: string
  location?: string
  quote?: string
  placeholder?: string
  submitLabel?: string
  allowEmpty?: boolean
  autoFocus?: boolean
  onCancel: () => void
  onSubmit: (comment: string) => void
  onReference?: () => void
  extraActions?: ReactNode
}) {
  const [comment, setComment] = useState('')
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const trimmed = comment.trim()
  const canSubmit = allowEmpty || trimmed.length > 0

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  function submit() {
    if (!canSubmit) return
    onSubmit(trimmed)
    setComment('')
  }

  return (
    <div className="rounded-lg border border-[var(--nd-rule-strong)] bg-[var(--nd-paper-raised)] p-2 elev-1">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-caption text-foreground">
            <MessageSquarePlus className="size-3.5 shrink-0 text-link" aria-hidden />
            <span className="truncate">{title}</span>
          </p>
          {location && <p className="mt-0.5 truncate text-micro text-muted-foreground">{location}</p>}
        </div>
        <Button variant="ghost" size="icon-xs" aria-label="关闭批注输入" onClick={onCancel}>
          <X className="size-3.5" />
        </Button>
      </div>
      {quote && (
        <blockquote className="mt-2 max-h-24 overflow-auto rounded-md border-l-2 border-link/50 bg-muted/40 px-2.5 py-1.5 text-caption text-foreground">
          <span className="mr-1 inline-flex align-middle text-muted-foreground"><Quote className="size-3" aria-hidden /></span>
          {quote}
        </blockquote>
      )}
      <Textarea
        ref={inputRef}
        value={comment}
        aria-label="批注内容"
        onChange={(event) => setComment(event.target.value)}
        placeholder={placeholder}
        maxLength={2_000}
        className="mt-2 min-h-16 resize-none text-caption"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            submit()
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
          }
        }}
      />
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        {extraActions}
        {onReference && (
          <Button variant="ghost" size="xs" onClick={onReference}>
            <Quote className="mr-1 size-3.5" />仅引用
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={onCancel}>取消</Button>
        <Button size="xs" disabled={!canSubmit} onClick={submit}>{submitLabel}</Button>
      </div>
    </div>
  )
}
