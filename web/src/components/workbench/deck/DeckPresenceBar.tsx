/**
 * 演示面板底部的版本与规模提示：让用户知道当前文档状态与自动保存结果。
 */
import { CheckCircle2 } from 'lucide-react'

export function DeckPresenceBar({ revision, slides }: { revision: number; slides: number }) {
  return (
    <p className="flex items-center gap-1 text-micro text-muted-foreground" data-deck-revision={revision}>
      <CheckCircle2 className="size-3 text-link" aria-hidden />
      已自动保存 · {slides} 页 · 版本 {revision}
    </p>
  )
}
