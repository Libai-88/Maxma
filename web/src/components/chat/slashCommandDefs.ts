export const STANDARD_THINKING_VALUES = new Set(['off', 'minimal', 'low', 'medium', 'high'])

export interface SlashCommandDef {
  name: string
  description: string
  usage?: string
  /** PROMPT-TPL-001 / EXT-CMD-001：来源标记。`template` = pi 提示词模板，
   * `extension` = pi 扩展 registerCommand 注册的命令，`skill` = pi 技能命令。 */
  source?: 'local' | 'template' | 'extension' | 'skill'
}

/** 与旧 useSlashCommands.ts 同一份清单（执行器在 ChatView）。 */
export const SLASH_COMMANDS: SlashCommandDef[] = [
  { name: 'help', description: '显示全部斜杠命令', usage: '/help' },
  { name: 'plan', description: '切换计划模式（先规划后执行）', usage: '/plan' },
  { name: 'goal', description: '设置/替换目标；子命令 pause/resume/drop', usage: '/goal <目标> | pause | resume | drop' },
  { name: 'checkpoint', description: '创建检查点；restore 回到检查点', usage: '/checkpoint [restore]' },
  { name: 'undo', description: '撤回上一轮对话', usage: '/undo' },
  { name: 'retry', description: '重试最后一轮', usage: '/retry' },
  { name: 'compact', description: '压缩上下文历史；可附加摘要要求', usage: '/compact [摘要要求]' },
  { name: 'abort-compact', description: '取消正在进行的上下文压缩', usage: '/abort-compact' },
  { name: 'clear', description: '清空当前会话消息', usage: '/clear' },
  { name: 'private', description: '切换私密模式', usage: '/private' },
  { name: 'auto', description: '切换自动执行（免确认）', usage: '/auto' },
  { name: 'copy', description: '复制最后一条回答', usage: '/copy' },
  { name: 'shell', description: '直接执行 shell 命令（等价 !cmd；--no-context 等价 !!cmd）', usage: '/shell [--no-context] <命令>' },
]
