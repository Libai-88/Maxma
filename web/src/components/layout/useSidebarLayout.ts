import { useEffect, useState } from 'react'
import { safeGetItem, safeSetItem } from '@/lib/storage'

function viewportMode(drawer: MediaQueryList, rail: MediaQueryList) {
  return drawer.matches ? 'drawer' : rail.matches ? 'rail' : 'desktop'
}

export function useSidebarLayout(storageKey: string, drawerWidth: number, railWidth: number) {
  const [mode, setMode] = useState(() => viewportMode(
    window.matchMedia(`(max-width: ${drawerWidth}px)`),
    window.matchMedia(`(max-width: ${railWidth}px)`),
  ))
  const [desktopCollapsed, setDesktopCollapsed] = useState(() => safeGetItem(storageKey) === '1')
  const [railExpanded, setRailExpanded] = useState(false)

  useEffect(() => {
    const drawer = window.matchMedia(`(max-width: ${drawerWidth}px)`)
    const rail = window.matchMedia(`(max-width: ${railWidth}px)`)
    const update = () => {
      setMode(viewportMode(drawer, rail))
      setRailExpanded(false)
    }
    drawer.addEventListener('change', update)
    rail.addEventListener('change', update)
    return () => {
      drawer.removeEventListener('change', update)
      rail.removeEventListener('change', update)
    }
  }, [drawerWidth, railWidth])

  const collapsed = mode === 'desktop' ? desktopCollapsed : mode === 'rail' && !railExpanded
  function toggleCollapsed() {
    if (mode === 'rail') setRailExpanded(!railExpanded)
    if (mode === 'desktop') {
      safeSetItem(storageKey, desktopCollapsed ? '0' : '1')
      setDesktopCollapsed(!desktopCollapsed)
    }
  }

  return { mode, collapsed, toggleCollapsed }
}
