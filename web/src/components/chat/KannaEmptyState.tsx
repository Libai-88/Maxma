import { useEffect, useState } from 'react'
import { Cpu } from 'lucide-react'

import { getModelSelection, subscribeModelSelection, type ModelSelection } from '@/lib/modelSelection'
import { useChatStore } from '@/stores/chat'

export function EmptyHeroHeading({ kanna }: { kanna: boolean }) {
  if (kanna) {
    return (
      <div className="empty-hero-heading shrink-0">
        <div className="empty-hero-art" aria-hidden="true" />
        <div className="empty-hero-copy">
          <h2>今天，<br />想弄清楚什么？</h2>
          <p>写下目标和约束，Maxma 会与你一起梳理。</p>
          <EmptyContext />
        </div>
      </div>
    )
  }
  return (
    <h2 className="mx-auto mb-5 w-[calc(100%-2rem)] max-w-[min(960px,calc(100%-2rem))] shrink-0 text-left font-heading text-title font-semibold tracking-[-0.01em] max-sm:text-display">今天想弄清楚什么？</h2>
  )
}

export function EmptyContext() {
  const availableModels = useChatStore((s) => s.availableModels)
  const [modelSelection, setModelSelection] = useState<ModelSelection>(getModelSelection)
  useEffect(() => subscribeModelSelection(setModelSelection), [])

  const model = availableModels.find(
    (item) => item.provider === modelSelection.providerId && item.name === modelSelection.modelName,
  ) ?? (!modelSelection.providerId ? availableModels[0] : undefined)
  const rawLabel = model ? (model.displayName || model.name) : modelSelection.modelName
  const selectedModelLabel = rawLabel ? rawLabel.split('/').pop()?.split('::').pop() || rawLabel : ''

  return (
    <div className="empty-context">
      {selectedModelLabel ? (
        <span className="empty-context-item" title="当前模型">
          <Cpu className="size-3.5 shrink-0" aria-hidden />
          <span>{selectedModelLabel}</span>
        </span>
      ) : null}
    </div>
  )
}
