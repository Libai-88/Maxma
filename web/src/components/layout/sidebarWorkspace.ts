import { FolderOpen, LibraryBig, PanelRight, Presentation } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { usePluginRegistryState } from '@/lib/pluginRegistry'
import { preloadRoute } from '@/lib/route-preload'
import { useSessionStore } from '@/stores/session'
import { useWorkbenchStore } from '@/stores/workbench'

const entries = [
  { id: 'files', label: '工作区文件', icon: FolderOpen },
  { id: 'materials', label: '会话资料', icon: LibraryBig },
  { id: 'workbench', label: '工作台', icon: PanelRight },
  { id: 'deck', label: '演示文稿', icon: Presentation },
] as const

export function useSidebarWorkspace() {
  const location = useLocation()
  const navigate = useNavigate()
  const sessionId = useSessionStore((state) => state.sessionId)
  const open = useWorkbenchStore((state) => state.isOpen)
  const tab = useWorkbenchStore((state) => state.sessionTabs[sessionId] ?? state.activeTab)
  const { disabledPanes } = usePluginRegistryState()

  if (!sessionId) return []
  const visible = entries.filter(({ id }) => {
    if (id === 'workbench') return true
    if (id === 'files' && !window.maxmaDesktop?.pickPath) return false
    return !disabledPanes.includes(id)
  })
  const activeEntry = visible.find(({ id }) => id === tab)?.id ?? 'workbench'
  return visible.map((entry) => ({
    ...entry,
    active: location.pathname === '/' && open && activeEntry === entry.id,
    activate: () => {
      const workbench = useWorkbenchStore.getState()
      if (entry.id !== 'workbench') workbench.setTab(entry.id, sessionId)
      workbench.open()
      if (location.pathname !== '/') void navigate('/')
    },
    preload: () => { void preloadRoute('/') },
  }))
}
