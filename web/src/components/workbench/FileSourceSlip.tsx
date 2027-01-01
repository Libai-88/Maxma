import type { ComponentProps, ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { BrandMark } from '@/components/common/BrandMark'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { showFileJourney, type FileJourney } from '@/stores/fileJourney'

export function ReturnToOriginal({ journey, ...props }: {
  journey: FileJourney
} & Pick<ComponentProps<typeof Button>, 'ref'>) {
  return (
    <Button {...props} variant="ghost" size="xs" onClick={() => showFileJourney({ ...journey, destination: 'files' })}>
      <ArrowLeft aria-hidden />返回原件
    </Button>
  )
}

export function FileSourceSlip({ journey, label, actions, detail, className, ...props }: {
  journey: FileJourney
  label: string
  actions: ReactNode
  detail?: ReactNode
} & ComponentProps<'div'>) {
  const directory = journey.file.path.split(/[\\/]/).slice(0, -1).filter(Boolean)
  const source = [journey.root.label, ...directory].filter(Boolean).join(' / ')
  return (
    <div {...props} className={cn(
      'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-s-2 border-y border-[var(--nd-rule)] border-s-[var(--nd-reference-color)] bg-[var(--nd-reference-paper)] py-1.5 pe-2 ps-2.5',
      className,
    )}>
      <div className="flex min-w-0 flex-[1_1_12rem] items-start gap-2">
        <BrandMark />
        <div className="min-w-0">
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-caption">
            <span className="shrink-0 font-medium text-[var(--nd-reference-ink)]">{label}</span>
            <span className="min-w-0 max-w-full truncate font-medium text-foreground" title={journey.file.name}>{journey.file.name}</span>
          </p>
          {(source || journey.pdfPosition) && (
            <p className="flex min-w-0 items-baseline gap-2 text-micro text-muted-foreground">
              {source && <span className="min-w-0 truncate" title={source}>{source}</span>}
              {journey.pdfPosition && <span className="shrink-0 tabular-nums">读到第 {journey.pdfPosition.page} 页</span>}
            </p>
          )}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1">{actions}</div>
      {detail && <div className="basis-full pl-6 text-caption text-muted-foreground">{detail}</div>}
    </div>
  )
}
