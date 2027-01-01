/**
 * 输入框底部那枚模型 pill。
 *
 * 单独拎出来（而不是留在 ChatInput 里）有两个原因：
 * 1. ChatInput 已经贴着 800 行的体量上限，任何新逻辑都该往外长；
 * 2. 「换了渠道要提示一次」属于选择器自己的语义，不该由输入框代管——渠道不同，
 *    计费、可用性、能不能出图都不一样，静默切换是上一轮真机上踩到的坑。
 */

import { useMemo, type CSSProperties } from 'react'
import { toast } from 'sonner'

import type { ModelInfo } from '@/types/chat'
import { buildModelOptions, modelTriggerLabels } from '@/lib/modelOptions'
import { SearchablePick } from '@/components/ui/searchable-pick'
import { thinkingLevelLabel } from '@/utils/thinkingLevels'
import { Button } from '@/components/ui/button'

function ThinkingSlider({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: string; label: string }>
  value: string
  onChange: (value: string) => void
}) {
  const index = Math.max(0, options.findIndex((option) => option.value === value))
  const max = Math.max(0, options.length - 1)
  const current = options[index]
  const progress = max === 0 ? 0 : (index / max) * 100

  return (
    <div className="thinking-control">
      <div className="thinking-control-head">
        <span>思考强度</span>
        <span className="thinking-control-value">{current?.label ?? thinkingLevelLabel(value)}</span>
      </div>
      <div
        className="thinking-slider-wrap"
        style={{ '--thinking-progress': `${progress}%` } as CSSProperties}
      >
        <input
          type="range"
          min={0}
          max={max}
          step={1}
          value={index}
          disabled={options.length <= 1}
          aria-label="思考强度"
          aria-valuetext={current?.label ?? value}
          onChange={(event) => {
            const next = options[Number(event.target.value)]
            if (next) onChange(next.value)
          }}
        />
      </div>
      <div className="thinking-ticks" aria-hidden="true">
        {options.map((option, tickIndex) => (
          <span
            key={option.value}
            className={tickIndex <= index ? 'is-reached' : undefined}
            title={option.label}
          />
        ))}
      </div>
    </div>
  )
}

export function ModelPick({
  providerId,
  modelName,
  models,
  onPick,
  thinkingLevel,
  thinkingOptions,
  onThinkingChange,
  cycle,
}: {
  providerId: string
  modelName: string
  models: ModelInfo[]
  onPick: (provider: string, name: string) => void
  thinkingLevel: string
  thinkingOptions: Array<{ value: string; label: string }>
  onThinkingChange: (value: string) => void
  cycle?: { disabled: boolean; run: () => void }
}) {
  const options = useMemo(() => buildModelOptions(models), [models])
  const value = providerId && modelName ? `${providerId}::${modelName}` : (options[0]?.value ?? '')
  const labels = modelTriggerLabels(value, options)
  const thinkingLabel = thinkingLevelLabel(thinkingLevel)
  const showThinking = thinkingLevel !== 'off'

  return (
    <SearchablePick
      label="选择模型"
      value={value}
      options={options}
      shown={showThinking ? `${labels.short} · ${thinkingLabel}` : labels.short}
      triggerContent={
        <>
          <span className="min-w-0 truncate">{labels.short}</span>
          {showThinking && <span className="shrink-0 font-medium">· {thinkingLabel}</span>}
        </>
      }
      title={`${labels.full} · 思考 ${thinkingLabel}`}
      footer={
        <details className="px-2.5 py-2">
          <summary className="cursor-pointer text-caption text-muted-foreground">思考强度与更多选项</summary>
          <ThinkingSlider options={thinkingOptions} value={thinkingLevel} onChange={onThinkingChange} />
          {cycle && <Button size="xs" variant="ghost" disabled={cycle.disabled} onClick={cycle.run}>切换到下一个模型</Button>}
        </details>
      }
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
