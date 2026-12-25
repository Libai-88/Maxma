/**
 * sky-step.ts — 把 desktop_observe / desktop_act 的工具调用翻译成一句"它在干什么"。
 *
 * 现状问题：语音让它操作电脑时，界面里只有一条和 shell 命令长得一样的工具行，
 * 用户看不出"它看了哪个窗口、点了哪个按钮、这一步花了多久"，因此完全没有
 * "它在替我干活"的实感。这里只做纯文本归纳，不碰 DOM，便于单测。
 *
 * 字段来源严格对齐 `bun-sidecar/src/tools/desktop.ts` 的真实入参：
 * action ∈ focus|invoke|click|scroll|type|press|wait|stop|open_app|maximize|restore|macro，
 * 另有 targetId / targetLabel / text / keys / appName / expectedWindow / riskLevel。
 */

export type SkyStepTone = 'observe' | 'act' | 'wait' | 'stop'

export interface SkyStepInfo {
  /** 动作词：观察 / 点击 / 输入 … */
  verb: string
  /** 作用对象，已经是可直接展示的中文短语 */
  target: string
  tone: SkyStepTone
  /** 高危动作（付款、删除等）需要用户在原生确认窗点头 */
  risky: boolean
}

const ACT_VERBS: Record<string, string> = {
  focus: '聚焦',
  invoke: '触发',
  click: '点击',
  scroll: '滚动',
  type: '输入',
  press: '按键',
  wait: '等待',
  stop: '急停',
  open_app: '打开',
  maximize: '最大化',
  restore: '还原',
  macro: '连续操作',
}

const RISKY_LEVELS = new Set(['high', 'danger', 'critical', 'payment', 'destructive'])

function pickString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function clip(text: string, max = 28): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function isSkyToolName(name?: string): boolean {
  return name === 'desktop_observe' || name === 'desktop_act'
}

export function skyStepInfo(toolName?: string, data?: Record<string, unknown>): SkyStepInfo {
  const d = data || {}
  const risky = RISKY_LEVELS.has(pickString(d.riskLevel).toLowerCase())

  if (toolName === 'desktop_observe') {
    const filter = pickString(d.filter)
    const window = (d.window || {}) as Record<string, unknown>
    const title = pickString(window.title) || pickString(d.expectedWindow)
    const target = filter ? `「${clip(filter)}」` : title ? `「${clip(title)}」` : '当前窗口'
    return { verb: '观察', target, tone: 'observe', risky: false }
  }

  const action = pickString(d.action).toLowerCase()
  const verb = ACT_VERBS[action] || '操作'

  let target = ''
  if (action === 'type') target = pickString(d.text) ? `「${clip(pickString(d.text))}」` : ''
  else if (action === 'press') target = pickString(d.keys) ? `「${clip(pickString(d.keys))}」` : ''
  else if (action === 'open_app') target = pickString(d.appName) ? `「${clip(pickString(d.appName))}」` : ''
  if (!target) target = pickString(d.targetLabel) ? `「${clip(pickString(d.targetLabel))}」` : ''
  if (!target) target = pickString(d.expectedWindow) ? `「${clip(pickString(d.expectedWindow))}」` : ''
  if (!target && !action) target = ''

  const tone: SkyStepTone = action === 'wait' ? 'wait' : action === 'stop' ? 'stop' : 'act'
  return { verb, target, tone, risky }
}

/** 一句话总结，例如「点击 「保存」」/「观察 当前窗口」。 */
export function skyStepText(info: SkyStepInfo): string {
  return info.target ? `${info.verb} ${info.target}` : info.verb
}
