import { AlertTriangle, Check, Clock, Loader2, Monitor, MousePointerClick } from 'lucide-react'
import type { Step } from '@/components/ui/tool-steps'
import { formatDuration } from '@/lib/datetime'
import { skyStepInfo, skyStepText, type SkyStepTone } from '@/lib/sky-step'

const TONE_ICON: Record<SkyStepTone, typeof Monitor> = {
  observe: Monitor,
  act: MousePointerClick,
  wait: Clock,
  stop: AlertTriangle,
}

/**
 * 桌面操控的专用步骤行（DEC-12）。
 * 普通工具行只说"观察桌面控件/原生操作桌面"，说不出"点了哪个按钮、花了多久"，
 * 语音控电脑时用户完全看不出它在替自己做什么。这里把动作、目标、耗时、
 * 失败后的补救提示都摊在同一行里。
 */
export function SkyStepRow({ step }: { step: Step }) {
  const info = skyStepInfo(step.toolName, step.toolData)
  const ToneIcon = TONE_ICON[info.tone]
  const running = step.status === 'running'
  const failed = step.status === 'error'
  const elapsed = typeof step.elapsed === 'number' && step.elapsed > 0
    ? formatDuration(step.elapsed * 1000)
    : null
  const detail = failed ? (step.error || step.detail || '') : (step.detail || '')

  return (
    <div className="sky-step" data-status={step.status} data-tone={info.tone}>
      <span className="sky-step-icon" aria-hidden="true">
        <ToneIcon className="size-3.5" />
      </span>
      <span className="sky-step-main">
        <span className="sky-step-text">{skyStepText(info)}</span>
        {info.risky && !failed ? <span className="sky-step-risk">需确认</span> : null}
        {detail ? <span className="sky-step-detail">{detail}</span> : null}
      </span>
      {elapsed ? <span className="sky-step-elapsed">{elapsed}</span> : null}
      <span className="sky-step-status" aria-label={running ? '进行中' : failed ? '失败' : '完成'}>
        {running ? <Loader2 className="size-3 animate-spin" /> : failed ? <AlertTriangle className="size-3" /> : <Check className="size-3" />}
      </span>
    </div>
  )
}

export function isSkyStep(step: Step): boolean {
  return step.toolName === 'desktop_observe' || step.toolName === 'desktop_act'
}
