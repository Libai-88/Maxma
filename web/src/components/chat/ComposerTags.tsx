import { Layers, X } from 'lucide-react'
import type { ParsedRef } from '@/utils/references'
import type { ContextItem } from '@/context/contextItems'

export function ComposerTags({
  refs,
  contextItems,
  onRemoveRef,
  onRemoveContext,
}: {
  refs: ParsedRef[]
  contextItems: ContextItem[]
  onRemoveRef: (index: number) => void
  onRemoveContext: (id: string) => void
}) {
  return (
    <>
      {refs.map((r, i) => (
        <span key={`ref-${i}`} className="inline-flex items-center gap-2 rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper-raised)] py-1.5 pr-2 pl-3 text-caption text-muted-foreground">
          {r.label}
          <button type="button" onClick={() => onRemoveRef(i)} aria-label={`移除 ${r.label}`} className="rounded-sm p-0.5 hover:bg-accent hover:text-foreground"><X className="size-3" /></button>
        </span>
      ))}
      {contextItems.map((item) => (
        <span key={item.id} className="inline-flex items-center gap-2 rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper-raised)] py-1.5 pr-2 pl-3 text-caption text-muted-foreground" title={item.kind}>
          <Layers className="size-3" />
          {item.label}
          <button type="button" onClick={() => onRemoveContext(item.id)} aria-label={`移除 ${item.label}`} className="rounded-sm p-0.5 hover:bg-accent hover:text-foreground"><X className="size-3" /></button>
        </span>
      ))}
    </>
  )
}
