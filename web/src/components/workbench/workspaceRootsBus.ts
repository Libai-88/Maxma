/**
 * workspaceRootsBus.ts — 工作区根列表变更通知。
 *
 * 文件、变更、命令面板各自保存根选择；文件面板增删改根后广播事件，
 * 其它面板据此重取列表，避免保活的 Pane 继续显示已移除或旧的根。
 */
const WORKSPACE_ROOTS_CHANGED_EVENT = 'maxma:workspace-roots-changed'

export function notifyWorkspaceRootsChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(WORKSPACE_ROOTS_CHANGED_EVENT))
}

export function subscribeWorkspaceRootsChanged(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const listener = () => handler()
  window.addEventListener(WORKSPACE_ROOTS_CHANGED_EVENT, listener)
  return () => window.removeEventListener(WORKSPACE_ROOTS_CHANGED_EVENT, listener)
}
