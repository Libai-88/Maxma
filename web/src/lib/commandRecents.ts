/**
 * 命令面板的「最近使用」。
 *
 * 面板是给熟手用的：第二次打开往往是想把刚才那个动作再来一次，却还得在一屏
 * 分组里重新找一遍位置。记最近三次，空查询时置顶一组「最近使用」。
 *
 * 只存 id、不存文案：命令改名或下线后，老 id 找不到对应命令就自然消失，
 * 不会在面板里留下一条点不动的死项。
 */

export const RECENTS_LIMIT = 3
export const RECENTS_GROUP = '最近使用'

export function parseRecents(raw: string | null, limit = RECENTS_LIMIT): string[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    const ids = parsed.filter((value): value is string => typeof value === 'string' && value.length > 0)
    return Array.from(new Set(ids)).slice(0, limit)
  } catch {
    return []
  }
}

export function pushRecent(ids: string[], id: string, limit = RECENTS_LIMIT): string[] {
  if (!id) return ids
  return [id, ...ids.filter((item) => item !== id)].slice(0, limit)
}

/** 把最近用过的命令提到最前，并统一挂到「最近使用」分组；找不到的命令自动跳过。 */
export function withRecents<T extends { id: string; group: string }>(commands: T[], recentIds: string[]): T[] {
  const recent = recentIds
    .map((id) => commands.find((command) => command.id === id))
    .filter((command): command is T => Boolean(command))
  if (recent.length === 0) return commands
  const rest = commands.filter((command) => !recentIds.includes(command.id))
  return [...recent.map((command) => ({ ...command, group: RECENTS_GROUP })), ...rest]
}
