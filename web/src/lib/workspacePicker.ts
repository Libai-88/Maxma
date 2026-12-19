import type { WorkspaceRoot } from '@/types/workspace'

export const DEFAULT_WORKSPACE_KEY = '__default__'
export const DEFAULT_WORKSPACE_LABEL = '应用目录（默认）'

export type WorkspaceOptionKind = 'default' | 'recent' | 'current'

export interface WorkspaceOption {
  key: string
  label: string
  path: string
  hint: string
  kind: WorkspaceOptionKind
  available: boolean
}

/**
 * 用于比较的工作区路径：统一分隔符、去掉尾部斜杠，Windows 风格忽略大小写。
 * 只用于前端判断“是否同一个目录”，真正创建会话时仍由后端做 realpath 校验。
 */
export function normalizeWorkspacePath(value: string): string {
  const raw = value.trim()
  if (!raw) return ''
  let normalized = raw.replace(/\\/g, '/').replace(/\/+/g, '/')
  if (normalized.length > 1 && !/^[A-Za-z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '')
  }
  const windowsStyle = /^[A-Za-z]:\//.test(normalized) || raw.includes('\\')
  return windowsStyle ? normalized.toLowerCase() : normalized
}

export function sameWorkspacePath(a?: string | null, b?: string | null): boolean {
  const left = normalizeWorkspacePath(a ?? '')
  const right = normalizeWorkspacePath(b ?? '')
  return left.length > 0 && left === right
}

export function workspaceName(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return DEFAULT_WORKSPACE_LABEL
  const parts = trimmed.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? trimmed
}

export function displayWorkspaceLabel(value: string, roots: WorkspaceRoot[] = []): string {
  if (!value.trim()) return DEFAULT_WORKSPACE_LABEL
  const matched = roots.find((root) => sameWorkspacePath(root.realpath, value) || sameWorkspacePath(root.path, value))
  return matched?.label?.trim() || workspaceName(value)
}

/**
 * 组装下拉菜单项：默认目录始终在最前，最近工作区按使用时间倒序；
 * 当前会话若位于尚未进入最近列表的目录，也补一项，避免选中状态丢失。
 */
export function buildWorkspaceOptions(
  workspaceRoot: string,
  roots: WorkspaceRoot[],
  sessionCwd: string,
  defaultCwd: string,
): WorkspaceOption[] {
  const options: WorkspaceOption[] = [{
    key: DEFAULT_WORKSPACE_KEY,
    label: DEFAULT_WORKSPACE_LABEL,
    path: '',
    hint: 'Maxma 应用目录（便携版使用解压目录）',
    kind: 'default',
    available: true,
  }]

  const seen = new Set<string>()
  const addOption = (option: WorkspaceOption) => {
    if (!option.path) return
    if (defaultCwd && sameWorkspacePath(option.path, defaultCwd)) return
    const key = normalizeWorkspacePath(option.path)
    if (!key || seen.has(key)) return
    seen.add(key)
    options.push(option)
  }

  const sortedRoots = [...roots].sort((a, b) => b.last_used_at - a.last_used_at)
  for (const root of sortedRoots) {
    const path = root.realpath || root.path
    addOption({
      key: path,
      label: root.label?.trim() || workspaceName(path),
      path,
      hint: root.available === false ? '文件夹不存在或不可访问' : root.path || path,
      kind: 'recent',
      available: root.available !== false,
    })
  }

  if (sessionCwd && !sameWorkspacePath(sessionCwd, defaultCwd)) {
    addOption({
      key: sessionCwd,
      label: workspaceName(sessionCwd),
      path: sessionCwd,
      hint: sessionCwd,
      kind: 'current',
      available: true,
    })
  }

  if (workspaceRoot && !sameWorkspacePath(workspaceRoot, defaultCwd)) {
    addOption({
      key: workspaceRoot,
      label: workspaceName(workspaceRoot),
      path: workspaceRoot,
      hint: workspaceRoot,
      kind: 'current',
      available: true,
    })
  }

  return options
}

export function currentWorkspaceKey(
  workspaceRoot: string,
  sessionCwd: string,
  defaultCwd: string,
  roots: WorkspaceRoot[] = [],
): string {
  if (sessionCwd) {
    if (defaultCwd && sameWorkspacePath(sessionCwd, defaultCwd)) return DEFAULT_WORKSPACE_KEY
    const matched = roots.find((root) =>
      sameWorkspacePath(root.realpath, sessionCwd) || sameWorkspacePath(root.path, sessionCwd))
    if (matched) return matched.realpath || matched.path
    if (workspaceRoot && sameWorkspacePath(workspaceRoot, sessionCwd)) return workspaceRoot
    return sessionCwd
  }
  return workspaceRoot || DEFAULT_WORKSPACE_KEY
}

export function workspaceLabelForKey(
  key: string,
  options: WorkspaceOption[],
  roots: WorkspaceRoot[] = [],
): { label: string; fullPath: string; isDefault: boolean } {
  if (key === DEFAULT_WORKSPACE_KEY) {
    return { label: DEFAULT_WORKSPACE_LABEL, fullPath: '', isDefault: true }
  }
  const option = options.find((item) => sameWorkspacePath(item.key, key))
  if (option) return { label: option.label, fullPath: option.path, isDefault: false }
  return { label: displayWorkspaceLabel(key, roots), fullPath: key, isDefault: false }
}
