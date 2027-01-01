import { memo, type ReactNode } from 'react'
import {
  AlertCircle,
  FileText,
  Folder,
  Globe,
  Image as ImageIcon,
  Layers,
  LoaderCircle,
  MessageSquareText,
  Quote,
  Wrench,
  X,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import type { ParsedRef } from '@/utils/references'
import type { ContextItem } from '@/context/contextItems'
import type { PendingAttachment, RefMeta } from './useComposerAttachments'

function formatBytes(bytes: number | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function refIcon(type: ParsedRef['type']) {
  if (type === 'file') return FileText
  if (type === 'folder') return Folder
  if (type === 'web_link') return Globe
  if (type === 'image') return ImageIcon
  if (type === 'cite' || type === 'selection') return Quote
  if (type === 'tool') return Wrench
  return Layers
}

function describeRef(ref: ParsedRef, meta: RefMeta | undefined): string {
  if (ref.type === 'image') return meta?.mime ? meta.mime.replace(/^image\//, '').toUpperCase() : '图片'
  if (ref.type === 'file') {
    const kind = meta?.mime ? meta.mime.split('/').pop() || '文件' : '文件'
    return [kind, formatBytes(meta?.size)].filter(Boolean).join(' · ')
  }
  if (ref.type === 'folder') return '文件夹'
  if (ref.type === 'web_link') return ref.domain || '链接'
  if (ref.type === 'cite' || ref.type === 'selection') return '文本引用'
  if (ref.type === 'context') return ref.kind || '上下文'
  if (ref.type === 'tool') return '工具'
  return ''
}

function TagShell({
  icon,
  preview,
  title,
  subtitle,
  tone = 'default',
  removeLabel,
  onRemove,
}: {
  icon?: ReactNode
  preview?: string
  title: string
  subtitle?: string
  tone?: 'default' | 'error'
  removeLabel?: string
  onRemove?: () => void
}) {
  return (
    <span
      data-slot="composer-tag"
      data-tone={tone}
      title={title}
      className={cn(
        'inline-flex min-w-0 max-w-full items-center gap-2 rounded-xl border border-[var(--nd-rule)] bg-[var(--nd-paper-raised)] py-1 pr-1 pl-1.5 text-caption text-muted-foreground transition-colors duration-fast ease-standard',
        tone === 'error' && 'border-destructive/35 bg-destructive/5 text-destructive',
      )}
    >
      {preview ? (
        <img src={preview} alt="" decoding="async" className="size-7 shrink-0 rounded-lg border border-[var(--nd-rule)] object-cover" />
      ) : (
        <span
          aria-hidden
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--nd-paper-sunken)] text-muted-foreground',
            tone === 'error' && 'bg-destructive/10 text-destructive',
          )}
        >
          {icon}
        </span>
      )}
      <span className="flex min-w-0 max-w-[180px] flex-col leading-tight">
        <span className={cn('truncate text-ui text-foreground', tone === 'error' && 'text-destructive')}>{title}</span>
        {subtitle && (
          <span className={cn('truncate text-micro text-muted-foreground', tone === 'error' && 'text-destructive/80')}>
            {subtitle}
          </span>
        )}
      </span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel ?? `移除 ${title}`}
          className="ml-0.5 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast ease-standard hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45 focus-visible:outline-none"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  )
}

export const ComposerTags = memo(function ComposerTags({
  refs,
  contextItems,
  pending = [],
  refMeta,
  onRemoveRef,
  onRemovePending,
  onRemoveContext,
}: {
  refs: ParsedRef[]
  contextItems: ContextItem[]
  pending?: PendingAttachment[]
  refMeta?: WeakMap<ParsedRef, RefMeta>
  onRemoveRef: (ref: ParsedRef) => void
  onRemovePending?: (id: string) => void
  onRemoveContext: (id: string) => void
}) {
  return [
      ...refs.map((ref, index) => {
        const meta = refMeta?.get(ref)
        const Icon = refIcon(ref.type)
        return (
          <TagShell
            key={meta?.attachmentId ?? `ref-${index}-${ref.type}-${ref.label}`}
            icon={<Icon className="size-3.5" />}
            preview={ref.type === 'image' ? meta?.preview ?? ref.preview : undefined}
            title={ref.label || '未命名'}
            subtitle={describeRef(ref, meta)}
            onRemove={() => onRemoveRef(ref)}
          />
        )
      }),
      ...pending.map((item) => {
        const uploading = item.status === 'uploading'
        const error = item.status === 'error'
        return (
          <TagShell
            key={item.id}
            tone={error ? 'error' : 'default'}
            icon={uploading
              ? <LoaderCircle className="size-3.5 animate-spin" />
              : <AlertCircle className="size-3.5" />}
            preview={item.kind === 'image' ? item.preview : undefined}
            title={item.label}
            subtitle={error
              ? `上传失败${item.error ? ` · ${item.error}` : ''}`
              : `上传中…${item.size ? ` · ${formatBytes(item.size)}` : ''}`}
            onRemove={error && onRemovePending ? () => onRemovePending(item.id) : undefined}
          />
        )
      }),
      ...contextItems.map((item) => (
        <TagShell
          key={item.id}
          icon={item.annotation ? <MessageSquareText className="size-3.5" /> : <Layers className="size-3.5" />}
          title={item.label}
          subtitle={item.annotation ? `批注 · ${item.annotation.comment.slice(0, 42)}` : item.kind}
          onRemove={() => onRemoveContext(item.id)}
        />
      )),
  ]
})
