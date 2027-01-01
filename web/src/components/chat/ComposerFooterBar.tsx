import { memo } from 'react'
import { ChevronsUpDown } from 'lucide-react'
import { ComposerFooter, ComposerPick } from '@/components/ui/composer'
import { ModelPick } from '@/components/chat/ModelPick'
import { WorkspacePicker } from '@/components/chat/WorkspacePicker'
import type { ModelInfo } from '@/types/chat'
import { MODE_LABELS, MODE_SHORT_LABELS, useSessionPermissionMode } from '@/hooks/useSessionPermissionMode'
import { cn } from '@/lib/utils'
import { focusRing } from '@/lib/ui'

export interface ComposerFooterBarProps {
  /** 小窗紧凑态：只留模型下拉，其余次级控件收起（渐进式披露）。 */
  compact: boolean
  sessionId?: string
  providerId: string
  modelName: string
  models: ModelInfo[]
  thinkingLevel: string
  thinkingOptions: Array<{ value: string; label: string }>
  onThinkingChange: (value: string) => void
  onPick: (provider: string, name: string) => void
  cyclingModel: boolean
  onCycleModel: () => void
  /** 虚拟模型被选中时实际应答的物理模型；与 modelName 相同则不显示。 */
  routedModel: { provider: string; id: string; name: string } | null
}

/**
 * 输入框底部工具条：工作区、模型、模型循环、自动路由提示、权限。
 * 从 ChatInput 抽出，原因一是它已经把这一个文件顶到 800 行体量上限之上，
 * 原因二是这几项统一属于"次级控件"，compact 时整组收起正好是一个边界。
 */
export const ComposerFooterBar = memo(function ComposerFooterBar(props: ComposerFooterBarProps) {
  const {
    compact, sessionId, providerId, modelName, models,
    thinkingLevel, thinkingOptions, onThinkingChange, onPick,
    cyclingModel, onCycleModel, routedModel,
  } = props
  const permission = useSessionPermissionMode(sessionId)

  return (
    <ComposerFooter>
      {!compact && sessionId ? <WorkspacePicker sessionId={sessionId} align="start" /> : null}
      <ModelPick
        providerId={providerId}
        modelName={modelName}
        models={models}
        thinkingLevel={thinkingLevel}
        thinkingOptions={thinkingOptions}
        onThinkingChange={onThinkingChange}
        onPick={onPick}
      />
      {compact ? null : (
        <button
          type="button"
          aria-label="切换到下一个模型"
          title="切换到下一个可用模型（配置了模型范围时只在范围内循环）"
          disabled={!sessionId || cyclingModel}
          onClick={onCycleModel}
          className={cn('inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground disabled:opacity-40', focusRing)}
        >
          <ChevronsUpDown className={cyclingModel ? 'size-3.5 animate-pulse' : 'size-3.5'} />
        </button>
      )}
      {/* STATE-001：不显示的话，用户永远不知道自动路由把他发给了谁。 */}
      {!compact && routedModel && routedModel.id !== modelName ? (
        <span
          className="shrink-0 text-caption text-muted-foreground"
          title={`自动路由：实际由 ${routedModel.provider}/${routedModel.id} 应答`}
        >
          → {routedModel.name || routedModel.id}
        </span>
      ) : null}
      {!compact && sessionId && (
        <ComposerPick
          label="权限"
          shown={MODE_SHORT_LABELS[permission.current ?? 'ask']}
          value={permission.current ?? 'ask'}
          options={permission.modes.map((mode) => ({
            value: mode,
            label: MODE_SHORT_LABELS[mode],
            hint: MODE_LABELS[mode],
          }))}
          onValueChange={(v) => void permission.change(v as Parameters<typeof permission.change>[0])}
        />
      )}
    </ComposerFooter>
  )
})
