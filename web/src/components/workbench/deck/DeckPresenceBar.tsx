/**
 * 演示面板底部的版本与规模提示：让用户知道当前文档状态与自动保存结果。
 */
import { CheckCircle2 } from 'lucide-react'
import type { RunbookSummary } from '@/lib/runbook'

export function DeckPresenceBar({ revision, slides, summary }: { revision: number; slides: number; summary?: RunbookSummary | null }) {
  const researchIds = summary?.researchIds ?? []
  const materialIds = summary?.researchMaterialIds ?? []
  const runIds = summary?.runIds ?? []
  return (
    <div className="flex flex-col items-end gap-0.5 text-micro text-muted-foreground" data-deck-revision={revision}>
      <p className="flex items-center gap-1">
        <CheckCircle2 className="size-3 text-link" aria-hidden />
        已自动保存 · {slides} 页 · 版本 {revision}
      </p>
      {(researchIds.length > 0 || materialIds.length > 0 || runIds.length > 0) && (
        <p className="max-w-[42vw] truncate font-mono text-micro" title={[...researchIds, ...materialIds, ...runIds].join('、')} data-artifact-identifiers>
          {researchIds.length > 0 && `researchId ${researchIds.slice(-2).join('、')} · `}
          {materialIds.length > 0 && `materialIds ${materialIds.slice(-2).join('、')} · `}
          {runIds.length > 0 && `runId ${runIds.slice(-2).join('、')}`}
        </p>
      )}
    </div>
  )
}
