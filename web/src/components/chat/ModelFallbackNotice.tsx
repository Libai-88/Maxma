/**
 * components/chat/ModelFallbackNotice.tsx — 降级提示做成一张能动手的卡。
 *
 * 以前这条只是一句拼好的中文塞进轮次通知里：
 *   「本地模型不可用，已自动切换：A / x → B / y（本机模型不可达：…）」
 * 三个问题：一条长句读不出"谁挂了、现在用的谁"；原因和结论挤在一起；
 * 用户想让下一轮就用这条可用渠道，只能自己再翻模型菜单去挑。
 *
 * 现在拆成三段：结论（已切到哪）、原渠道（为什么切）、可折叠的原始原因，
 * 外加一个「改用这条渠道」——写进 modelSelection，输入框的 pill 立刻跟着变。
 */
import * as React from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Disclosure } from '@/components/ui/disclosure'
import { setModelSelection } from '@/lib/modelSelection'
import { type ModelFallbackData } from '@/lib/modelFallback'

export type { ChannelRef, ModelFallbackData } from '@/lib/modelFallback'
export { readModelFallback } from '@/lib/modelFallback'

export function ModelFallbackNotice({ data }: { data: ModelFallbackData }) {
  const [openReason, setOpenReason] = React.useState(false)
  const [applied, setApplied] = React.useState(false)

  const useChannel = () => {
    setModelSelection(data.to.providerId, data.to.model)
    setApplied(true)
    toast.success(`已改用 ${data.to.label}`, { description: data.to.model })
  }

  return (
    <div
      data-slot="model-fallback"
      className="border-l-2 border-[var(--nd-rule-strong)] py-2 pl-3 pr-3 text-caption"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted-foreground">已切换到</span>
        <span className="min-w-0 truncate font-medium text-foreground">{data.to.label}</span>
        <span className="min-w-0 truncate font-mono text-micro text-muted-foreground">{data.to.model}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <Button variant="outline" size="sm" disabled={applied} onClick={useChannel}>
            {applied ? '已改用' : '改用这条渠道'}
          </Button>
          {data.reason && (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={openReason}
              onClick={() => setOpenReason((v) => !v)}
            >
              原因
            </Button>
          )}
        </span>
      </div>
      <p className="mt-1 text-micro text-muted-foreground">
        原渠道 <span className="text-foreground">{data.from.label}</span>
        <span className="mx-1 font-mono">/ {data.from.model}</span>
        没有响应；本次回复改由上面的渠道生成。
      </p>
      {data.reason && (
        <Disclosure open={openReason}>
          <p className="mt-1 whitespace-pre-wrap break-words font-mono text-micro text-muted-foreground/90">
            {data.reason}
          </p>
        </Disclosure>
      )}
    </div>
  )
}