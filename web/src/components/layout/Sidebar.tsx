import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { MessageSquare, Cpu, Brain, Blocks, Puzzle, Settings2, PanelLeft, PanelLeftClose, PanelLeftOpen, SquarePen, ClipboardList, Search } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { startNewSession } from '@/lib/sessionIntent'
import { useCapabilitiesStore } from '@/stores/capabilities'
import { useChatStore } from '@/stores/chat'
import { cn } from '@/lib/utils'
import { focusRing, interactive } from '@/lib/ui'
import { StatusDot } from '@/components/ui/status-dot'
import { useScrollFade } from '@/lib/useScrollFade'
import { useSidebarLayout } from './useSidebarLayout'
import { useSidebarWorkspace } from './sidebarWorkspace'

const COLLAPSE_KEY = 'maxma_sidebar_collapsed'

/** 一行导航。三处（工作/工具/系统）原本各手写一遍同样的类串，改一次要改三处。 */
function NavRow({ to, label, icon: Icon, active, collapsed }: {
  to: string
  label: string
  icon: typeof MessageSquare
  active: boolean
  collapsed?: boolean
}) {
  return (
    <NavLink
      to={to}
      aria-current={active ? 'page' : undefined}
      // 图标轨上文字不显示，名字必须挂在 aria-label 上，否则读出来只有一排图标。
      aria-label={label}
      title={collapsed ? label : undefined}
      className={cn(
        'group relative flex items-center gap-2.5 min-h-9 density-row text-ui',
        collapsed ? 'justify-center px-0' : 'px-5',
        interactive, focusRing,
        active
          ? 'text-[var(--link)]'
          : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
      )}
    >
      {/* The one state: a line of ink down the left edge of where you are.
          Hover gets a fainter one, so the row answers before it is pressed. */}
      <span
        aria-hidden="true"
        className={cn(
          'absolute inset-y-1.5 left-0 w-0.5 bg-[var(--clash-fill,var(--clash,var(--brand)))]',
          interactive,
          active ? 'opacity-100' : 'opacity-0 group-hover:opacity-30',
        )}
      />
      <Icon className="size-4 shrink-0" />
      {!collapsed && <span className="truncate">{label}</span>}
    </NavLink>
  )
}

type SidebarProps = { onToggleSessions: () => void; onOpenPalette: () => void }

export function Sidebar(props: SidebarProps) {
  const layout = useSidebarLayout(COLLAPSE_KEY, 767, 1099)
  const { mode } = layout
  const [open, setOpen] = useState(false)
  const location = useLocation()
  useEffect(() => setOpen(false), [location, mode])

  if (mode !== 'drawer') return <Navigation {...props} {...layout} />
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger aria-label="打开导航" className={cn('absolute top-1.5 left-1.5 z-30 grid size-9 place-items-center rounded-md hover:bg-accent', focusRing)}>
        <PanelLeft className="size-4" />
      </DialogTrigger>
      <DialogContent motionVariant="drawer-left" className="top-0 left-0 h-dvh w-[min(280px,84vw)] translate-x-0 translate-y-0 gap-0 rounded-none p-0">
        <DialogTitle className="sr-only">导航</DialogTitle>
        <Navigation {...props} {...layout} onDismiss={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  )
}

function Navigation({ onToggleSessions, onOpenPalette, mode, collapsed, toggleCollapsed, onDismiss }: SidebarProps & ReturnType<typeof useSidebarLayout> & {
  onDismiss?: () => void
}) {
  const capabilities = useCapabilitiesStore((s) => s.capabilities)
  const hasStreaming = useChatStore((s) => Array.from(s.channels.values()).some((c) => c.isStreaming))
  const location = useLocation()
  const navigate = useNavigate()
  const navScrollRef = useScrollFade<HTMLElement>()
  const workspace = useSidebarWorkspace()

  const hasFeature = (name?: string) => {
    if (!name) return true
    // 清单未加载时，既有入口乐观放行（与旧 Dock 一致）；Cowork 需等清单确认，
    // 避免 MAXMA_COWORK=0 时先闪出一个实际不可用的“任务”入口。
    if (!capabilities) return name !== 'cowork'
    const cfg = capabilities.features?.[name]
    return !cfg || cfg.enabled !== false
  }

  const action = cn('flex min-h-10 items-center gap-2.5 rounded-lg text-ui', collapsed ? 'justify-center' : 'px-3', interactive, focusRing)
  const isActive = (to: string) => to === '/' ? location.pathname === '/' : location.pathname === to || location.pathname.startsWith(`${to}/`)

  return (
    <aside
      onClick={(e) => { if ((e.target as Element).closest('a,button')) onDismiss?.() }}
      className={cn(
        // 不加 overflow-hidden：焦点环画在行外侧，会被裁成一条边。
        // 收窄时文字本来就已卸载，没有需要裁的东西。
        'flex h-full shrink-0 flex-col border-r border-[var(--nd-rule)] bg-background',
        'transition-[width] duration-(--motion-layout-duration) ease-out-quint motion-reduce:transition-none',
        mode === 'drawer' ? 'w-full' : collapsed ? 'w-16' : 'w-[204px]',
      )}
      aria-label="主导航"
    >
      <div className={cn('flex h-12 shrink-0 items-center border-b border-[var(--nd-rule)]', collapsed ? 'justify-center px-0' : 'gap-2.5 px-4')}>
        {/* The mark, not a placeholder square: the ink of the brand, a stroke
            that reads as an M at 24px and as a glyph at 16px. */}
        <div className="nd-mark flex size-7 shrink-0 items-center justify-center" title={collapsed ? 'Maxma' : undefined}>
          <svg viewBox="0 0 16 16" className="size-3.5 text-brand" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 12V4.5l4.5 4 4.5-4V12" />
          </svg>
        </div>
        {!collapsed && <span className="font-heading text-section font-semibold tracking-[-0.02em]">Maxma</span>}
      </div>

      <nav ref={navScrollRef} className="flex flex-col flex-1 density-stack overflow-y-auto scrollbar-thin scroll-fade px-0 py-4" aria-label="页面导航">
        <div className="flex flex-col gap-1" role="group" aria-label="工作">
          <button type="button" className={cn(action, 'mx-2 bg-primary text-primary-foreground hover:bg-primary/90')}
            aria-label="新对话" title="新对话（Ctrl/⌘+N）" onClick={() => void startNewSession().then(() => navigate('/'))}>
            <SquarePen className="size-4" />
            {!collapsed && <>新对话<kbd className="ml-auto font-mono text-micro opacity-75">Ctrl N</kbd></>}
          </button>
          <button type="button" onClick={onToggleSessions} aria-label="会话列表" title="会话列表"
            className={cn(action, 'mx-2 hover:bg-accent', isActive('/') && 'bg-accent text-link')}>
            <MessageSquare className="size-4" />
            {!collapsed && '会话'}
            {hasStreaming && <StatusDot tone="primary" pulse label="正在生成" />}
          </button>
          <NavRow to="/" label="当前会话" icon={MessageSquare} active={isActive('/')} collapsed={collapsed} />
          {hasFeature('cowork') && <NavRow to="/cowork" label="项目任务" icon={ClipboardList} active={isActive('/cowork')} collapsed={collapsed} />}
          {workspace.map(({ id, label, icon: Icon, active, activate, preload }) => (
            <button key={id} type="button" aria-label={label} title={collapsed ? label : undefined}
              aria-current={active ? 'location' : undefined} onClick={activate} onFocus={preload} onPointerEnter={preload}
              className={cn(action, 'mx-2 hover:bg-accent', active && 'bg-accent text-link')}>
              <Icon className="size-4 shrink-0" aria-hidden />
              {!collapsed && <span className="truncate">{label}</span>}
            </button>
          ))}
        </div>
        <div className="flex flex-col border-t border-[var(--nd-rule)] pt-3" role="group" aria-label="模型与工具">
          <NavRow to="/providers" label="模型" icon={Cpu} active={isActive('/providers')} collapsed={collapsed} />
          {hasFeature('memory') && <NavRow to="/memory" label="记忆与偏好" icon={Brain} active={isActive('/memory') || isActive('/evolution')} collapsed={collapsed} />}
          <NavRow to="/extensions" label="工具与扩展" icon={Blocks} active={isActive('/extensions')} collapsed={collapsed} />
          {hasFeature('plugins') && <NavRow to="/plugins" label="插件" icon={Puzzle} active={isActive('/plugins')} collapsed={collapsed} />}
        </div>
      </nav>

      <div className="flex flex-col border-t border-[var(--nd-rule)] py-3" role="group" aria-label="系统">
        <button
          type="button"
          onClick={onOpenPalette}
          aria-label="打开命令面板"
          aria-keyshortcuts="Control+K Meta+K"
          title="命令面板（Ctrl/⌘+K）"
          className={cn(
            'flex items-center gap-2.5 py-2 text-left text-ui text-muted-foreground',
            collapsed ? 'justify-center px-0' : 'px-4',
            interactive, focusRing,
            'hover:bg-foreground/[0.04] hover:text-foreground',
          )}
        >
          <Search className="size-3.5 shrink-0" />
          {!collapsed && <span className="truncate">命令</span>}
          {!collapsed && <kbd className="ml-auto shrink-0 font-mono text-micro text-muted-foreground/70">Ctrl K</kbd>}
        </button>
        <NavRow to="/settings" label="设置" icon={Settings2} active={isActive('/settings')} collapsed={collapsed} />
        {mode !== 'drawer' && (
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
          title={collapsed ? '展开侧栏' : '收起侧栏'}
          className={cn(
            'mt-1 flex items-center gap-2.5 py-2 text-left text-ui text-muted-foreground',
            collapsed ? 'justify-center px-0' : 'px-4',
            interactive, focusRing,
            'hover:bg-foreground/[0.04] hover:text-foreground',
          )}
        >
          {collapsed ? <PanelLeftOpen className="size-3.5 shrink-0" /> : <PanelLeftClose className="size-3.5 shrink-0" />}
          {!collapsed && <span className="truncate">收起侧栏</span>}
        </button>
        )}
      </div>
    </aside>
  )
}
