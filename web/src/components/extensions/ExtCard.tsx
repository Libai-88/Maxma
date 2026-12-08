/**
 * components/extensions/ExtCard.tsx - 工具 / 技能的单行卡片。
 *
 * 从 `views/ExtensionView.tsx` 抽出(体量棘轮)。**逻辑未改**,只是搬家。
 */

import { cn } from '@/lib/utils'

export function ExtCard({
  name,
  source,
  sourceWarn,
  description,
}: {
  name: string
  source?: string
  sourceWarn?: boolean
  description?: string
}) {
  return (
    <div className="border-b border-[var(--nd-rule)] py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-ui font-medium text-foreground">{name}</span>
        {source && (
          <span className={cn('shrink-0 font-mono text-micro', sourceWarn ? 'text-destructive' : 'text-muted-foreground')}>{source}</span>
        )}
      </div>
      {description && <div className="mt-0.5 text-meta leading-relaxed text-muted-foreground">{description}</div>}
    </div>
  )
}
