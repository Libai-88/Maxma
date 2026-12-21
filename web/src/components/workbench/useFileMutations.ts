/**
 * 文件树的写操作：新建 / 重命名 / 删除。
 *
 * 抽成 hook 而不是塞在 FilesPane 里，原因是面板本身已经接近体量上限，
 * 而这组逻辑与渲染无关：它只负责「问用户要名字 → 调 API → 报结果」。
 *
 * 所有操作都遵守同一条原则：**绝不静默覆盖**。同名已存在由后端返回 409，
 * 这里把错误原样呈现给用户，不自动改名或强制覆盖。
 */
import { useCallback } from 'react'

import type { WorkspaceRoot, WorkspaceTreeEntry } from '@/types/workspace'
import { api } from '@/api'
import { confirmAction } from '@/components/common/ConfirmDialog'
import { promptAction } from '@/components/common/PromptDialog'

export interface FileMutationDeps {
  activeRoot: WorkspaceRoot | null
  /** 写成功后让文件树重新拉取。 */
  onRefresh: () => void
  /** 行内错误提示。 */
  onError: (message: string) => void
  /** 成功提示。 */
  onNotice: (message: string) => void
  /** 删除文件后关掉对应标签页，避免指向不存在的文件。 */
  onFileRemoved: (path: string) => void
}

/** 只接受「名字」，不接受带路径分隔符的输入：路径由当前条目决定。 */
function normalizeName(raw: string): { ok: true; name: string } | { ok: false; reason: string } {
  const trimmed = raw.trim().replace(/^\/+/, '')
  if (!trimmed) return { ok: false, reason: '名称不能为空' }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return { ok: false, reason: '只填名称即可，不要带路径分隔符' }
  }
  if (trimmed === '.' || trimmed === '..') return { ok: false, reason: '名称不能是 . 或 ..' }
  return { ok: true, name: trimmed }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useFileMutations(deps: FileMutationDeps) {
  const { activeRoot, onRefresh, onError, onNotice, onFileRemoved } = deps

  const createInDirectory = useCallback(async (parentPath: string, kind: 'file' | 'dir') => {
    if (!activeRoot) return
    const label = kind === 'dir' ? '文件夹' : '文件名'
    const input = await promptAction({
      title: `新建${label}`,
      message: `在 ${parentPath || '工作区根目录'} 下新建${label}`,
      placeholder: kind === 'dir' ? 'components' : 'example.ts',
      confirmText: '创建',
    })
    if (input === null) return
    const normalized = normalizeName(input)
    if (!normalized.ok) { onError(normalized.reason); return }
    try {
      await api.workspaceCreateEntry(activeRoot.id, `${parentPath}${normalized.name}`, kind)
      onRefresh()
      onNotice(`已创建 ${normalized.name}`)
    } catch (error) {
      onError(errorText(error))
    }
  }, [activeRoot, onError, onNotice, onRefresh])

  const renameEntry = useCallback(async (entry: WorkspaceTreeEntry) => {
    if (!activeRoot) return
    const input = await promptAction({
      title: '重命名',
      message: `当前名称：${entry.name}`,
      defaultValue: entry.name,
      placeholder: entry.name,
      confirmText: '重命名',
    })
    if (input === null) return
    const normalized = normalizeName(input)
    if (!normalized.ok) { onError(normalized.reason); return }
    if (normalized.name === entry.name) return
    const parent = entry.path.replace(/[^/]*$/, '')
    try {
      await api.workspaceMoveEntry(activeRoot.id, entry.path, `${parent}${normalized.name}`)
      onRefresh()
      onNotice(`已重命名为 ${normalized.name}`)
    } catch (error) {
      onError(errorText(error))
    }
  }, [activeRoot, onError, onNotice, onRefresh])

  const deleteEntry = useCallback(async (entry: WorkspaceTreeEntry) => {
    if (!activeRoot) return
    const isDir = entry.type === 'dir'
    const confirmed = await confirmAction({
      message: isDir
        ? `确定删除空目录 ${entry.name}？非空目录需要先清空内容。`
        : `确定删除 ${entry.name}？此操作不可撤销。`,
      danger: true,
      confirmText: '删除',
    })
    if (!confirmed) return
    try {
      await api.workspaceDeleteEntry(activeRoot.id, entry.path)
      if (!isDir) onFileRemoved(entry.path)
      onRefresh()
      onNotice(`已删除 ${entry.name}`)
    } catch (error) {
      onError(errorText(error))
    }
  }, [activeRoot, onError, onFileRemoved, onNotice, onRefresh])

  return { createInDirectory, renameEntry, deleteEntry }
}
