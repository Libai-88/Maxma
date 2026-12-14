/**
 * 输入框底部那枚模型 pill。
 *
 * 单独拎出来（而不是留在 ChatInput 里）有两个原因：
 * 1. ChatInput 已经贴着 800 行的体量上限，任何新逻辑都该往外长；
 * 2. 「换了渠道要提示一次」属于选择器自己的语义，不该由输入框代管——渠道不同，
 *    计费、可用性、能不能出图都不一样，静默切换是上一轮真机上踩到的坑。
 */

import { useMemo } from 'react'
import { toast } from 'sonner'

import type { ModelInfo } from '@/types/chat'
import { buildModelOptions, modelTriggerLabels } from '@/lib/modelOptions'
import { SearchablePick } from '@/components/ui/searchable-pick'

export function ModelPick({
  providerId,
  modelName,
  models,
  onPick,
}: {
  providerId: string
  modelName: string
  models: ModelInfo[]
  onPick: (provider: string, name: string) => void
}) {
  const options = useMemo(() => buildModelOptions(models), [models])
  const value = providerId && modelName ? `${providerId}::${modelName}` : (options[0]?.value ?? '')
  const labels = modelTriggerLabels(value, options)

  return (
    <SearchablePick
      label="模型"
      value={value}
      options={options}
      shown={labels.short}
      title={labels.full}
      onValueChange={(next) => {
        const [provider, name] = next.split('::')
        if (!provider || !name) return
        // 同渠道内换模型不必打扰；跨渠道才提示一句，让人知道自己在哪条通道上。
        if (provider !== providerId) {
          const group = options.find((option) => option.value === next)?.group ?? provider
          void toast.success(`已切换到 ${group}`, { description: name })
        }
        onPick(provider, name)
      }}
    />
  )
}