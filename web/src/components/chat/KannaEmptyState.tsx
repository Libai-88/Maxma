import { useEffect, useState } from 'react'
import { Cpu, FolderOpen } from 'lucide-react'

import { useSetting } from '@/hooks/useSetting'
import { getModelSelection, subscribeModelSelection, type ModelSelection } from '@/lib/modelSelection'
import { useChatStore } from '@/stores/chat'

export function EmptyHeroHeading({ kanna }: { kanna: boolean }) {
  if (kanna) {
    return (
      <div className="empty-hero-heading shrink-0">
        <h2>今天想弄清楚什么？</h2>
        <p>把目标、约束和验收标准说清楚，Maxma 会陪你一步步完成。</p>
      </div>
    )
  }
  return (
    <h2 className="mx-auto mb-5 w-[calc(100%-2rem)] max-w-[760px] shrink-0 text-left font-heading text-title font-semibold tracking-[-0.01em] max-sm:text-display">今天想弄清楚什么？</h2>
  )
}

export function EmptyContext() {
  const workspaceRoot = useSetting<string>('workspace.root', '')
  const availableModels = useChatStore((s) => s.availableModels)
  const [modelSelection, setModelSelection] = useState<ModelSelection>(getModelSelection)
  useEffect(() => subscribeModelSelection(setModelSelection), [])

  const workspaceLabel = workspaceRoot
    ? workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || workspaceRoot
    : '默认工作区'
  const model = availableModels.find(
    (item) => item.provider === modelSelection.providerId && item.name === modelSelection.modelName,
  ) ?? (!modelSelection.providerId ? availableModels[0] : undefined)
  const rawLabel = model ? (model.displayName || model.name) : modelSelection.modelName
  const selectedModelLabel = rawLabel ? rawLabel.split('/').pop()?.split('::').pop() || rawLabel : ''

  return (
    <div className="empty-context">
      <span className="empty-context-item" title={workspaceRoot || '使用默认工作区'}>
        <FolderOpen className="size-3.5 shrink-0" aria-hidden />
        <span>{workspaceLabel}</span>
      </span>
      {selectedModelLabel ? (
        <span className="empty-context-item" title="当前模型">
          <Cpu className="size-3.5 shrink-0" aria-hidden />
          <span>{selectedModelLabel}</span>
        </span>
      ) : null}
    </div>
  )
}
