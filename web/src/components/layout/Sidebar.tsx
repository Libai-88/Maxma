import { NavLink, useLocation } from 'react-router-dom'
import { useState } from 'react'
import { MessageSquare, Cpu, Brain, Compass, BarChart3, Blocks, Puzzle, Activity, Settings2, PanelLeft, PanelLeftClose, PanelLeftOpen, Moon, ClipboardList, Search } from 'lucide-react'
import { useCapabilitiesStore } from '@/stores/capabilities'
import { useChatStore } from '@/stores/chat'
import { cn } from '@/lib/utils'
import { focusRing, interactive } from '@/lib/ui'
import { safeGetItem, safeSetItem } from '@/lib/storage'
import { StatusDot } from '@/components/ui/status-dot'
import { useScrollFade } from '@/lib/useScrollFade'

/** 收起成图标轨后留在本地：829 这种窄窗口每次启动都要手动收一次太烦。 */
const COLLAPSE_KEY = 'maxma_sidebar_collapsed'

export interface NavItem { to: string; label: string; icon: typeof MessageSquare; feature?: string }
export interface NavGroup { key: string; label: string; items: NavItem[] }

/** Sidebar and the global command palette read the same navigation model. */
export const NAV_GROUPS: NavGroup[] = [
  {
    key: 'work', label: '工作', items: [
      { to: '/', label: '对话', icon: MessageSquare },
      { to: '/cowork', label: '任务', icon: ClipboardList, feature: 'cowork' },
      { to: '/providers', label: '模型', icon: Cpu },
      { to: '/memory', label: '记忆', icon: Brain, feature: 'memory' },
      { to: '/evolution', label: '偏好', icon: Compass, feature: 'memory' },
    ],
  },
  {
    key: 'tools', label: '工具', items: [
      { to: '/metrics', label: '运行指标', icon: BarChart3 },
      { to: '/extensions', label: '工具与扩展', icon: Blocks },
      { to: '/plugins', label: '插件', icon: Puzzle, feature: 'plugins' },
      { to: '/activity', label: '活动', icon: Activity },
    ],
  },
]

/** 一行导航。三处（工作/工具/系统）原本各手写一遍同样的类串，改一次要改三处。 */
function NavRow({ to, label, icon: Icon, active, trailing, collapsed }: {
  to: string
  label: string
  icon: typeof MessageSquare
  active: boolean
  trailing?: React.ReactNode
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
        'group relative flex items-center gap-2.5 density-row text-ui',
        collapsed ? 'justify-center px-0' : 'px-4',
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
      <Icon className="size-3.5 shrink-0" />
      {!collapsed && <span className="truncate">{label}</span>}
      {!collapsed && trailing}
    </NavLink>
  )
}

export function Sidebar({ onToggleSessions, onOpenPalette }: { onToggleSessions: () => void; onOpenPalette: () => void }) {
  const capabilities = useCapabilitiesStore((s) => s.capabilities)
  const channels = useChatStore((s) => s.channels)
  const version = useChatStore((s) => s.version)
  void version
  const hasStreaming = Array.from(channels.values()).some((c) => c.isStreaming)
  const location = useLocation()
  const navScrollRef = useScrollFade<HTMLElement>()
  const [collapsed, setCollapsed] = useState(() => safeGetItem(COLLAPSE_KEY) === '1')
  const toggleCollapsed = () => {
    setCollapsed((value) => {
      safeSetItem(COLLAPSE_KEY, value ? '0' : '1')
      return !value
    })
  }

  const hasFeature = (name?: string) => {
    if (!name) return true
    // 清单未加载时，既有入口乐观放行（与旧 Dock 一致）；Cowork 需等清单确认，
    // 避免 MAXMA_COWORK=0 时先闪出一个实际不可用的“任务”入口。
    if (!capabilities) return name !== 'cowork'
    const cfg = capabilities.features?.[name]
    return !cfg || cfg.enabled !== false
  }

  const visibleGroups = NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((i) => hasFeature(i.feature)) }))
    .filter((g) => g.items.length > 0)

  const isActive = (to: string) => to === '/' ? location.pathname === '/' : location.pathname === to || location.pathname.startsWith(`${to}/`)

  return (
    <aside
      className={cn(
        // 不加 overflow-hidden：焦点环画在行外侧，会被裁成一条边。
        // 收窄时文字本来就已卸载，没有需要裁的东西。
        'flex h-full shrink-0 flex-col border-r border-[var(--nd-rule)] bg-background',
        'transition-[width] duration-base ease-out-quint',
        collapsed ? 'w-16' : 'w-[232px]',
      )}
      aria-label="主导航"
    >
      <div className={cn('flex h-16 shrink-0 items-center border-b border-[var(--nd-rule)]', collapsed ? 'justify-center px-0' : 'gap-2.5 px-4')}>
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
        {visibleGroups.map((group) => (
          <div key={group.key} role="group" aria-label={group.label}>
            {/* 收起时组标题换成一条细分隔线：图标轨上留一行「工作 / 工具」，
                既占宽度又读不出层级。 */}
            {collapsed
              ? <span aria-hidden="true" className="mx-3 mb-1.5 block border-t border-[var(--nd-rule)]" />
              : <p className="px-4 pb-1.5 font-mono text-micro text-muted-foreground">{group.label}</p>}
            <div className="flex flex-col">
              {group.items.map((item) => (
                <NavRow
                  key={item.to}
                  to={item.to}
                  label={item.label}
                  icon={item.icon}
                  active={isActive(item.to)}
                  collapsed={collapsed}
                  trailing={item.to === '/' && hasStreaming
                    ? <StatusDot className="ml-auto" tone="primary" pulse label="正在生成" />
                    : null}
                />
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="flex flex-col border-t border-[var(--nd-rule-strong)] py-3" role="group" aria-label="系统">
        {collapsed
          ? <span aria-hidden="true" className="mx-3 mb-1.5 block border-t border-[var(--nd-rule)]" />
          : <p className="px-4 pb-1.5 font-mono text-micro text-muted-foreground">系统</p>}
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
        {/* 会话不是路由，是一个抽屉，所以它不是一个 NavRow：同样的形状，
            同样的焦点环，只是没有“当前页”。 */}
        <button
          type="button"
          onClick={onToggleSessions}
          aria-label="会话列表"
          title={collapsed ? '会话列表' : undefined}
          className={cn(
            'flex items-center gap-2.5 py-2 text-left text-ui text-muted-foreground',
            collapsed ? 'justify-center px-0' : 'px-4',
            interactive, focusRing,
            'hover:bg-foreground/[0.04] hover:text-foreground',
          )}
        >
          <PanelLeft className="size-3.5 shrink-0" />
          {!collapsed && <span className="truncate">会话</span>}
        </button>
        <NavRow to="/settings" label="设置" icon={Settings2} active={isActive('/settings')} collapsed={collapsed} />
        <NavRow to="/appearance" label="外观" icon={Moon} active={isActive('/appearance')} collapsed={collapsed} />
        {/* 收起/展开固定在最后一行：位置不变，肌肉记忆才不会每次重找。 */}
        <button
          type="button"
          onClick={toggleCollapsed}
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
      </div>
    </aside>
  )
}
