import { thinkingLevelLabel } from '@/utils/thinkingLevels'

export type SettingsGroup = '对话' | '工作' | '系统'

export type SettingsSectionKey =
  | 'compaction'
  | 'model'
  | 'images'
  | 'retry'
  | 'interaction'
  | 'reasoning'
  | 'memory'
  | 'skills'
  | 'workspace'
  | 'subagent'
  | 'extension-updates'
  | 'voice'
  | 'maintenance'

export interface SettingsSectionMeta {
  key: SettingsSectionKey
  label: string
  group: SettingsGroup
  desc: string
  scope: string
  aliases: readonly string[]
}

export interface SettingDefinition {
  key: string
  section: SettingsSectionKey
  label: string
  defaultValue: string | number | boolean
  scope: string
  aliases?: readonly string[]
}

export type PlainSettings = Record<string, unknown>

export interface SettingsPanelSnapshot {
  subagent?: { enabled: boolean; max_concurrent: number; timeout_seconds: number }
  extUpdates?: {
    check_on_startup: boolean
    auto_update: boolean
    auto_update_scope: 'patch' | 'all'
    check_interval_minutes: number
  }
  tts?: { enabled: boolean; auto_read: boolean }
  thinkingLevel?: string
}

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    key: 'compaction',
    label: '上下文管理',
    group: '对话',
    desc: '长对话接近上限时，先压缩历史，再继续工作。',
    scope: '新会话生效',
    aliases: ['压缩', '上下文', 'token', '水位', '摘要'],
  },
  {
    key: 'model',
    label: '模型行为',
    group: '对话',
    desc: '缓存、默认思考档位，以及回答里呈现多少推理过程。',
    scope: '按项生效',
    aliases: ['预热', '思考', '推理过程', '下一轮', '提示', 'prompt'],
  },
  {
    key: 'images',
    label: '图片',
    group: '对话',
    desc: '控制发送前的缩放，以及图片是否进入模型。',
    scope: '新会话生效',
    aliases: ['图片', '缩放', '视觉', 'vis', 'vision'],
  },
  {
    key: 'retry',
    label: '容错',
    group: '对话',
    desc: '模型调用失败后，Maxma 是否自动重试，以及等待多久。',
    scope: '新会话生效',
    aliases: ['重试', '退避', '失败', 'backoff', 'retry'],
  },
  {
    key: 'interaction',
    label: '交互',
    group: '对话',
    desc: '连续发送和轮中追加时，消息如何排队与处理。',
    scope: '新会话生效',
    aliases: ['转向', '追补', '队列', '连续发送', 'steering', 'followup'],
  },
  {
    key: 'reasoning',
    label: '推理预算',
    group: '对话',
    desc: '当前会话的思考强度，以及新会话使用的各档 token 预算。',
    scope: '当前会话 + 新会话',
    aliases: ['思考', '推理', '预算', '档位', 'temperature', '输出上限'],
  },
  {
    key: 'memory',
    label: '记忆',
    group: '工作',
    desc: '对话停下来一段时间后，自动生成一段进展回顾。',
    scope: '保存后生效',
    aliases: ['回顾', '闲置', '总结', 'recap'],
  },
  {
    key: 'skills',
    label: '技能包',
    group: '工作',
    desc: '决定新会话能发现哪些随包与用户技能。',
    scope: '新会话生效',
    aliases: ['技能', 'skill', '目录', '发现'],
  },
  {
    key: 'workspace',
    label: '工作区',
    group: '工作',
    desc: 'Agent 执行命令与读写文件时默认使用的目录。',
    scope: '新会话生效',
    aliases: ['工作目录', '项目', '文件夹', '路径', 'cwd'],
  },
  {
    key: 'subagent',
    label: '子 Agent',
    group: '工作',
    desc: '把独立子任务并行委派给拥有独立上下文的子 Agent。',
    scope: '新会话生效',
    aliases: ['子代理', '并行', '委派', 'slot', 'subagent'],
  },
  {
    key: 'extension-updates',
    label: '扩展更新',
    group: '工作',
    desc: '决定市场扩展何时检查更新，以及是否自动安装。',
    scope: '保存后生效',
    aliases: ['扩展', '更新', '自动安装', '补丁', 'market'],
  },
  {
    key: 'voice',
    label: '语音',
    group: '系统',
    desc: '控制回复朗读，以及每轮完成后的自动朗读。',
    scope: '保存后生效',
    aliases: ['朗读', 'tts', '声音', '自动播放'],
  },
  {
    key: 'maintenance',
    label: '维护',
    group: '系统',
    desc: '备份和恢复本地数据，查看运行环境、诊断日志与上传缓存。',
    scope: '立即执行',
    aliases: ['日志', '缓存', '命令环境', 'bash', '重启', '诊断', '备份', '恢复', '迁移'],
  },
] as const

export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  { key: 'compaction.enabled', section: 'compaction', label: '启用上下文压缩', defaultValue: true, scope: '新会话生效' },
  { key: 'compaction.reserveTokens', section: 'compaction', label: '压缩触发余量', defaultValue: 16384, scope: '新会话生效' },
  { key: 'compaction.keepRecentTokens', section: 'compaction', label: '压缩后保留', defaultValue: 20000, scope: '新会话生效' },
  {
    key: 'branchSummary.skipPrompt',
    section: 'compaction',
    label: '分支摘要处理',
    defaultValue: false,
    scope: '保存后生效',
    aliases: ['分支摘要', '不询问', '先询问', '跳过确认'],
  },

  { key: 'cacheWarming', section: 'model', label: '缓存预热', defaultValue: 'idle', scope: '新会话生效', aliases: ['缓存', '计费'] },
  { key: 'defaultThinkingLevel', section: 'model', label: '默认思考档位', defaultValue: 'medium', scope: '新会话生效' },
  { key: 'hideThinkingBlock', section: 'model', label: '回答里的思考过程', defaultValue: false, scope: '即时更新界面', aliases: ['展示过程', '只显示结论'] },
  { key: 'nextPromptSuggestions', section: 'model', label: '下一轮提示', defaultValue: true, scope: '即时更新界面' },

  { key: 'images.autoResize', section: 'images', label: '自动缩放', defaultValue: true, scope: '新会话生效' },
  { key: 'images.blockImages', section: 'images', label: '禁止发送图片', defaultValue: false, scope: '新会话生效' },

  { key: 'retry.enabled', section: 'retry', label: '自动重试', defaultValue: true, scope: '新会话生效' },
  { key: 'retry.maxRetries', section: 'retry', label: '最大重试次数', defaultValue: 3, scope: '新会话生效' },
  { key: 'retry.baseDelayMs', section: 'retry', label: '基础退避', defaultValue: 2000, scope: '新会话生效' },

  { key: 'steeringMode', section: 'interaction', label: '转向模式', defaultValue: 'one-at-a-time', scope: '新会话生效' },
  { key: 'followUpMode', section: 'interaction', label: '追补模式', defaultValue: 'one-at-a-time', scope: '新会话生效' },

  { key: 'thinkingBudgets.minimal', section: 'reasoning', label: '思考预算 · 极简', defaultValue: 1024, scope: '新会话生效' },
  { key: 'thinkingBudgets.low', section: 'reasoning', label: '思考预算 · 低', defaultValue: 2048, scope: '新会话生效' },
  { key: 'thinkingBudgets.medium', section: 'reasoning', label: '思考预算 · 中', defaultValue: 8192, scope: '新会话生效' },
  { key: 'thinkingBudgets.high', section: 'reasoning', label: '思考预算 · 高', defaultValue: 16384, scope: '新会话生效' },

  { key: 'recap.enabled', section: 'memory', label: '闲置回顾', defaultValue: true, scope: '保存后生效' },
  { key: 'recap.idleSeconds', section: 'memory', label: '闲置阈值', defaultValue: 240, scope: '保存后生效' },

  { key: 'skills.enabled', section: 'skills', label: '启用技能', defaultValue: true, scope: '新会话生效' },
  { key: 'workspace.root', section: 'workspace', label: 'Agent 工作目录', defaultValue: '', scope: '新会话生效' },
] as const

export const SUBAGENT_DEFAULTS = {
  enabled: false,
  max_concurrent: 3,
  timeout_seconds: 120,
} as const

export const EXTENSION_UPDATE_DEFAULTS = {
  check_on_startup: false,
  auto_update: false,
  auto_update_scope: 'patch' as const,
  check_interval_minutes: 0,
} as const

export const TTS_DEFAULTS = {
  enabled: false,
  provider: 'system' as const,
  voice: '',
  speed: 1.0,
  pitch: 1.0,
  auto_read: false,
} as const

const DEFINITION_BY_KEY = new Map(SETTING_DEFINITIONS.map((item) => [item.key, item]))
const SECTION_BY_KEY = new Map(SETTINGS_SECTIONS.map((item) => [item.key, item]))

export const SETTINGS_GROUP_ORDER: readonly SettingsGroup[] = ['对话', '工作', '系统']

export function settingDefinition(key: string): SettingDefinition | undefined {
  return DEFINITION_BY_KEY.get(key)
}

export function sectionMeta(key: SettingsSectionKey): SettingsSectionMeta {
  return SECTION_BY_KEY.get(key)!
}

export function settingDefault<T extends string | number | boolean>(key: string, fallback: T): T {
  return (DEFINITION_BY_KEY.get(key)?.defaultValue as T | undefined) ?? fallback
}

/** 未写入后端的键按默认值参与界面状态计算。 */
export function effectiveSetting<T>(settings: PlainSettings, key: string, fallback: T): T {
  const value = settings[key]
  return value === undefined || value === null ? fallback : (value as T)
}

export function isSettingModified(settings: PlainSettings, definition: SettingDefinition): boolean {
  const value = settings[definition.key]
  if (value === undefined || value === null) return false
  return !Object.is(value, definition.defaultValue)
}

export function searchSettingsSections(query: string): SettingsSectionMeta[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return [...SETTINGS_SECTIONS]

  return SETTINGS_SECTIONS.filter((section) => {
    const definitions = SETTING_DEFINITIONS.filter((item) => item.section === section.key)
    const haystack = [
      section.label,
      section.desc,
      section.scope,
      ...section.aliases,
      ...definitions.flatMap((item) => [item.label, ...(item.aliases ?? [])]),
    ].join(' ').toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}

export interface RetryDelayPoint {
  attempt: number
  delayMs: number
}

/** 与已安装 Pi 的 retryDelayMs 保持一致，并保留引擎的 60 秒封顶。 */
export function retryDelaySchedule(maxRetries: number, baseDelayMs: number, capMs = 60000): RetryDelayPoint[] {
  const count = Math.max(0, Math.min(10, Math.floor(maxRetries)))
  const base = Math.max(0, Math.floor(baseDelayMs))
  const cap = Math.max(0, Math.floor(capMs))
  return Array.from({ length: count }, (_, index) => ({
    attempt: index + 1,
    delayMs: Math.min(base * 2 ** index, cap),
  }))
}

export function formatDelayShort(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`
}

export function formatIdleDuration(seconds: number): string {
  const value = Math.max(0, Math.round(seconds))
  if (value < 60) return `${value} 秒`
  if (value % 3600 === 0) return `${value / 3600} 小时`
  if (value % 60 === 0) return `${value / 60} 分钟`
  return `${Math.floor(value / 60)} 分 ${value % 60} 秒`
}

export function formatTokenCompact(tokens: number): string {
  if (tokens >= 1000) {
    const value = tokens / 1000
    return `${Number.isInteger(value) ? value : value.toFixed(1)}k`
  }
  return String(tokens)
}

export function formatTokenExact(tokens: number): string {
  return Math.round(tokens).toLocaleString('en-US')
}

export function workspaceDisplayName(root: string): string {
  const trimmed = root.trim().replace(/[\\/]+$/, '')
  if (!trimmed) return '应用目录'
  return trimmed.split(/[\\/]/).filter(Boolean).at(-1) ?? trimmed
}

export function summarizeSection(
  key: SettingsSectionKey,
  settings: PlainSettings,
  panels: SettingsPanelSnapshot = {},
): string {
  const value = <T extends string | number | boolean>(settingKey: string) =>
    effectiveSetting(settings, settingKey, settingDefault(settingKey, undefined as unknown as T))

  switch (key) {
    case 'compaction':
      if (!value<boolean>('compaction.enabled')) return '已关闭'
      return `保留 ${formatTokenCompact(value<number>('compaction.keepRecentTokens'))} · 余量 ${formatTokenCompact(value<number>('compaction.reserveTokens'))}`
    case 'model': {
      const warming = value<string>('cacheWarming')
      const warmingLabel = warming === 'idle' ? '空闲也预热' : warming === 'off' ? '关闭预热' : '运行中预热'
      return `${warmingLabel} · 默认 ${thinkingLevelLabel(value<string>('defaultThinkingLevel'))}`
    }
    case 'images':
      if (value<boolean>('images.blockImages')) return '仅留在本地'
      return value<boolean>('images.autoResize') ? '发送前缩到 2000px 内' : '原图发送'
    case 'retry':
      if (!value<boolean>('retry.enabled')) return '已关闭'
      return `最多 ${value<number>('retry.maxRetries')} 次 · ${formatDelayShort(value<number>('retry.baseDelayMs'))} 起步`
    case 'interaction': {
      const steering = value<string>('steeringMode') === 'all' ? '全部接受' : '逐条'
      const followUp = value<string>('followUpMode') === 'all' ? '全部接受' : '逐条'
      return `转向 ${steering} · 追补 ${followUp}`
    }
    case 'reasoning':
      return panels.thinkingLevel
        ? `当前 ${thinkingLevelLabel(panels.thinkingLevel)} · 中档 ${formatTokenCompact(value<number>('thinkingBudgets.medium'))}`
        : `中档预算 ${formatTokenCompact(value<number>('thinkingBudgets.medium'))}`
    case 'memory':
      return value<boolean>('recap.enabled')
        ? `闲置 ${formatIdleDuration(value<number>('recap.idleSeconds'))}`
        : '已关闭'
    case 'skills':
      return value<boolean>('skills.enabled') ? '随包 + 用户目录' : '已关闭'
    case 'workspace':
      return workspaceDisplayName(String(settings['workspace.root'] ?? ''))
    case 'subagent': {
      const cfg = panels.subagent ?? SUBAGENT_DEFAULTS
      return cfg.enabled ? `并行 ${cfg.max_concurrent} · ${cfg.timeout_seconds}s` : '已关闭'
    }
    case 'extension-updates': {
      const cfg = panels.extUpdates ?? EXTENSION_UPDATE_DEFAULTS
      if (cfg.auto_update) {
        return `${cfg.auto_update_scope === 'all' ? '任意版本' : '仅补丁'}自动更新`
      }
      return cfg.check_on_startup ? '仅启动检查' : '全部关闭'
    }
    case 'voice': {
      const cfg = panels.tts ?? TTS_DEFAULTS
      if (!cfg.enabled) return '已关闭'
      return cfg.auto_read ? '每轮自动朗读' : '手动朗读'
    }
    case 'maintenance':
      return '环境 · 日志 · 服务'
  }
}
