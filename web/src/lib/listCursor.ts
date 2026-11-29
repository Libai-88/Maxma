/**
 * 列表里的「↑↓ 选中」：会话抽屉这种一屏几十行的列表，手不离键盘才看得快。
 *
 * 只做一件事——把当前游标往前/往后挪一格，到头回绕，空列表永远停在 0。
 * 抽成纯函数是因为回绕和空列表这两个边界最容易写错，而它们在界面上很难点出来。
 */
export function moveCursor(index: number, delta: number, total: number): number {
  if (total <= 0) return 0
  const base = Number.isFinite(index) ? Math.trunc(index) : 0
  const next = (base + delta) % total
  return next < 0 ? next + total : next
}

/** 游标落在不在列表里的位置（换了搜索词、行数变少）时，夹回最近的合法行。 */
export function clampCursor(index: number, total: number): number {
  if (total <= 0) return 0
  if (!Number.isFinite(index) || index < 0) return 0
  return Math.min(Math.trunc(index), total - 1)
}
