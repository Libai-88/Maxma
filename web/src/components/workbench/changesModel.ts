/**
 * changesModel.ts — 变更面板的纯函数辅助。
 */
import type { GitFileStatus } from '@/types/workspace'

/** 后端单次 git add/reset 的路径上限是 200；每次 100 条留足余量（重命名会占两条）。 */
export const STAGE_PATH_BATCH = 100

/**
 * 暂存/取消暂存一个变更所需的路径：
 * - 仅有工作区变更的未跟踪/重命名要把旧路径一起 add，否则旧文件删除不会进入索引；
 * - 已经暂存的重命名只需再 add 当前路径，取消暂存则需要同时还原旧路径与当前路径。
 */
export function changePaths(file: GitFileStatus, mode: 'stage' | 'unstage' = 'stage'): string[] {
  const includeOld = mode === 'unstage' || !file.staged
  if (!includeOld || !file.oldPath || file.oldPath === file.path) return [file.path]
  return [file.oldPath, file.path]
}

export function chunkPaths<T>(paths: readonly T[], size = STAGE_PATH_BATCH): T[][] {
  if (paths.length === 0) return []
  const step = Math.max(1, size)
  const chunks: T[][] = []
  for (let index = 0; index < paths.length; index += step) {
    chunks.push(paths.slice(index, index + step))
  }
  return chunks
}

export interface DiffLine {
  text: string
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'context'
  oldLine?: number
  newLine?: number
  hunk?: string
  anchor: string
}

function hunkStart(header: string, marker: '+' | '-'): number {
  const pattern = marker === '+' ? /\+([0-9]+)(?:,[0-9]+)?/ : /-([0-9]+)(?:,[0-9]+)?/
  const match = pattern.exec(header)
  return match ? Number(match[1]) : 0
}

/** 把 unified diff 拆成可批注行；行号从 hunk 头恢复，文件头不参与行号。 */
export function parseDiffLines(patch: string): DiffLine[] {
  let oldLine = 0
  let newLine = 0
  let hunk = ''
  const lines: DiffLine[] = []
  for (const text of patch.split('\n')) {
    if (text.startsWith('@@')) {
      oldLine = hunkStart(text, '-')
      newLine = hunkStart(text, '+')
      hunk = text
      lines.push({ text, kind: 'hunk', hunk, anchor: text })
      continue
    }
    if (text.startsWith('+++') || text.startsWith('---') || text.startsWith('diff ') || text.startsWith('index ') || text.startsWith('new file') || text.startsWith('deleted file')) {
      lines.push({ text, kind: 'meta', anchor: text })
      continue
    }
    if (text.startsWith('+')) {
      lines.push({ text, kind: 'add', newLine, hunk, anchor: `+${newLine}` })
      newLine += 1
    } else if (text.startsWith('-')) {
      lines.push({ text, kind: 'del', oldLine, hunk, anchor: `-${oldLine}` })
      oldLine += 1
    } else {
      lines.push({ text, kind: 'context', oldLine, newLine, hunk, anchor: ` ${newLine || oldLine}` })
      oldLine += 1
      newLine += 1
    }
  }
  return lines
}
