import { MODE_LABELS, MODE_ORDER, MODE_SHORT_LABELS } from '@/hooks/useSessionPermissionMode'
import type { PermissionMode } from '@/types'
import type { CoworkModelProfile, CoworkModelRouteSummary } from '@/types/cowork'

export type HandoffPanel = 'workspace' | 'permission' | 'model'
export type HandoffTarget = 'title' | 'objective' | 'workspace' | 'model' | 'consent'

export interface HandoffBlocker {
  target: HandoffTarget | null
  text: string
}

export interface HandoffBlockerInput {
  title: string
  objective: string
  workspaceProblem: string
  routePending: boolean
  routeError: string
  hasRoute: boolean
  requiresConsent: boolean
  cloudConsent: boolean
}

export interface TaskTemplate {
  id: string
  label: string
  title: string
  objective: string
}

export const TASK_TEMPLATES: TaskTemplate[] = [
  {
    id: 'weekly',
    label: '整理周报',
    title: '整理本周工作周报',
    objective: [
      '目标',
      '读取工作区里的本周记录，整理成一份汇报给老师的周报。',
      '',
      '交付物',
      '一份结构清晰的中文周报，包含本周进展、遇到的问题和下周计划。',
      '',
      '完成标准',
      '关键进展能对应工作区里的记录，没有明显遗漏，语气适合直接汇报。',
    ].join('\n'),
  },
  {
    id: 'paper',
    label: '论文摘要',
    title: '读论文并写摘要',
    objective: [
      '目标',
      '阅读工作区里的论文，提炼研究问题、方法、关键结果与局限。',
      '',
      '交付物',
      '一篇约 800 字的中文摘要，关键结论标注对应页码或章节。',
      '',
      '完成标准',
      '摘要覆盖研究问题、方法、结果和局限，引用位置可以回查原文。',
    ].join('\n'),
  },
  {
    id: 'table',
    label: '表格汇总',
    title: '汇总实验数据表',
    objective: [
      '目标',
      '读取工作区里的实验数据表，合并同类记录并检查缺失值。',
      '',
      '交付物',
      '一份带说明的汇总表，保留数据来源和缺失值处理记录。',
      '',
      '完成标准',
      '汇总结果能追溯到原始表格，缺失值和异常值都有明确说明。',
    ].join('\n'),
  },
]

export const PROFILE_OPTIONS: Array<{
  value: CoworkModelProfile
  label: string
  detail: string
}> = [
  {
    value: 'private',
    label: '隐私优先',
    detail: '只用本机模型。本机不可用时直接失败，不切换到云端。',
  },
  {
    value: 'balanced',
    label: '平衡',
    detail: '优先本机。本机不可用且项目允许云端时，再切换到云端。',
  },
  {
    value: 'quality',
    label: '质量优先',
    detail: '优先云端。没有云端渠道时回落本机，可能产生费用。',
  },
]

function permissionDetail(mode: PermissionMode): string {
  const full = MODE_LABELS[mode]
  const short = MODE_SHORT_LABELS[mode]
  const prefix = `${short}（`
  if (full.startsWith(prefix) && full.endsWith('）')) return full.slice(prefix.length, -1)
  return full
}

export const PERMISSION_OPTIONS = MODE_ORDER.map((value) => ({
  value,
  label: MODE_SHORT_LABELS[value],
  detail: permissionDetail(value),
}))

/** 从目标首句推导短标题。规则保持确定，不调用模型。 */
export function deriveTaskTitle(objective: string): string {
  const firstLine = objective.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''
  const firstSentence = firstLine.split(/[。！？!?]/)[0]?.trim() ?? firstLine
  const condensed = firstSentence.replace(/\s+/g, ' ')
  if (!condensed) return ''
  return Array.from(condensed)
    .slice(0, 24)
    .join('')
    .replace(/[，,、：:\-—\s]+$/u, '')
}

/** 保留锚点和末级目录，避免长路径只露出开头或结尾。 */
export function compactPath(path: string, limit = 34): string {
  const value = path.trim()
  if (!value || Array.from(value).length <= limit) return value
  const separator = value.includes('\\') ? '\\' : '/'
  const parts = value.split(/[\\/]+/).filter(Boolean)
  let root = ''
  if (/^[A-Za-z]:[\\/]/.test(value)) root = `${value.slice(0, 2)}${separator}`
  else if (value.startsWith('\\\\')) root = '\\\\'
  else if (value.startsWith('/')) root = '/'
  if (parts.length === 0) return value
  return `${root}…${separator}${parts.slice(-2).join(separator)}`
}

function collapsePathSegments(value: string): string {
  const absolute = value.startsWith('/')
  const segments = value.split('/')
  const stack: string[] = []
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') stack.pop()
    else stack.push(segment)
  }
  return `${absolute ? '/' : ''}${stack.join('/')}`
}

function normalizePath(value: string): string {
  let normalized = collapsePathSegments(value.trim().replace(/\\/g, '/'))
  normalized = normalized.replace(/\/+$/u, '')
  if (/^[A-Za-z]:/u.test(normalized)) normalized = normalized.toLowerCase()
  return normalized
}

export function isAbsoluteWorkspacePath(path: string): boolean {
  const value = path.trim()
  return /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('/') || value.startsWith('\\\\')
}

export function isWorkspaceInsideRoots(path: string, roots: string[]): boolean {
  if (!isAbsoluteWorkspacePath(path)) return false
  if (roots.length === 0) return true
  const target = normalizePath(path)
  return roots.some((root) => {
    const base = normalizePath(root)
    if (!base) return false
    return target === base || target.startsWith(`${base}/`)
  })
}

export function workspaceProblem(path: string, roots: string[], hasProject: boolean): string {
  if (!path.trim()) return '还需要选择工作区'
  if (!isAbsoluteWorkspacePath(path)) return '请输入绝对路径'
  if (hasProject && !isWorkspaceInsideRoots(path, roots)) {
    return '工作区必须位于项目允许的目录内'
  }
  return ''
}

export function routeCostText(route: CoworkModelRouteSummary | null): string {
  if (!route) return ''
  if (route.location === 'local') return '无 API 费用'
  if (route.cost.estimated_usd === null) return '价格未知'
  return `约 $${route.cost.estimated_usd.toFixed(4)}（估算）`
}

export function routeIdentity(route: CoworkModelRouteSummary | null): string {
  if (!route) return ''
  return [route.location, route.provider_id, route.model].join('\u0000')
}

export function getHandoffBlocker(input: HandoffBlockerInput): HandoffBlocker {
  if (!input.objective.trim()) return { target: 'objective', text: '先写下要交付的结果' }
  if (!input.title.trim()) return { target: 'title', text: '还需要一个任务标题' }
  if (input.workspaceProblem) return { target: 'workspace', text: input.workspaceProblem }
  if (input.routePending) return { target: 'model', text: '正在核对模型路线' }
  if (input.routeError) return { target: 'model', text: '模型路线需要重新检查' }
  if (!input.hasRoute) return { target: 'model', text: '当前没有可用的模型路线' }
  if (input.requiresConsent && !input.cloudConsent) {
    return { target: 'consent', text: '确认本次云端使用范围' }
  }
  return { target: null, text: '边界明确，可以交给 Maxma' }
}
