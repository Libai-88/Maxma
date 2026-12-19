/**
 * WorkbenchHost — Workbench 2.0 的 Pane 容器。
 *
 * Pane 顺序、可用性由 `panes.ts` 单源声明；本文件只负责布局与挂载策略。
 * 已访问 Pane 保活（不因切 tab 丢草稿），关闭工作台也只隐藏不卸载。
 * 浏览器是原生 WebContentsView，非当前 tab 或浮层打开时必须先隐藏。
 */

import { Suspense, lazy, memo, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { ArrowLeft, Maximize2, Minimize2, Check, ChevronDown, Plus, Search, X } from 'lucide-react'

import type { ChatTurn } from '@/types'
import type { GoalChannelState } from '@/stores/chat'
import type { WorkbenchTab } from '@/types/workbench'
import { Button } from '@/components/ui/button'
import { Tag } from '@/components/ui/tag'
import { cn } from '@/lib/utils'
import { useWorkbenchStore, WORKBENCH_MAX_WIDTH, WORKBENCH_MIN_WIDTH } from '@/stores/workbench'
import type { WorkbenchPaneProps } from './paneProps'
import { WorkbenchPaneShell } from './WorkbenchPaneShell'
import {
  WORKBENCH_PANES,
  WORKBENCH_PANE_LABELS,
  availableWorkbenchTabs,
  groupedWorkbenchPanes,
  rememberVisitedPane,
  resolveWorkbenchTab,
} from './panes'

/** Pane 组件只在首次访问时动态加载；注册表是唯一来源。 */
const PANE_BY_ID = new Map(WORKBENCH_PANES.map((pane) => [pane.id, pane] as const))
// Pane 只依赖 WorkbenchPaneProps；props 稳定时跳过重渲染（切 tab 不重挂载其它面板）。
const PANE_COMPONENTS = new Map(
  WORKBENCH_PANES.map((pane) => [pane.id, memo(lazy(pane.load))] as const),
)

interface PaletteCommand {
  id: string
  label: string
  hint: string
  run: () => void
}

interface WorkbenchHostProps {
  /** 工作台是否可见；关闭时只隐藏，Pane 状态继续保留。 */
  isOpen: boolean
  onArtifactAction: (payload: { artifactId: string; actionId: string; token: string }) => void
  allTurns: ChatTurn[]
  sessionId?: string
  taskTrackerData: Record<string, unknown> | null
  goalState: GoalChannelState | null
}

function clampWidth(value: number): number {
  return Math.min(WORKBENCH_MAX_WIDTH, Math.max(WORKBENCH_MIN_WIDTH, Math.round(value)))
}

function CommandPalette({
  commands,
  onClose,
}: {
  commands: PaletteCommand[]
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const filtered = commands.filter((command) =>
    `${command.label} ${command.hint}`.toLowerCase().includes(query.trim().toLowerCase()),
  )

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    setIndex(0)
  }, [query])

  const choose = (command: PaletteCommand | undefined) => {
    if (!command) return
    onClose()
    command.run()
  }

  const keyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.length) setIndex((current) => (current + 1) % filtered.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length) setIndex((current) => (current - 1 + filtered.length) % filtered.length)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      choose(filtered[index])
    }
  }

  return (
    <div
      className="motion-overlay-in fixed inset-0 z-[80] flex items-start justify-center bg-background/60 px-4 pt-[16vh] backdrop-blur-sm"
      onPointerDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="motion-pop-in w-[min(440px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border bg-popover text-foreground"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={keyDown}
            aria-label="搜索命令"
            aria-controls="workbench-command-list"
            placeholder="输入命令…"
            className="h-6 min-w-0 flex-1 bg-transparent text-caption outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded-sm border border-border px-2 py-1.5 text-micro text-muted-foreground">Esc</kbd>
        </div>
        <div id="workbench-command-list" role="listbox" className="max-h-72 overflow-y-auto scrollbar-thin p-1">
          {filtered.length === 0 && <p className="px-3 py-6 text-center text-micro text-muted-foreground">没有匹配的命令</p>}
          {filtered.map((command, itemIndex) => (
            <button
              key={command.id}
              type="button"
              role="option"
              aria-selected={itemIndex === index}
              onMouseEnter={() => setIndex(itemIndex)}
              onClick={() => choose(command)}
              className={cn(
                'flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-caption',
                itemIndex === index ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
              )}
            >
              <span className="truncate">{command.label}</span>
              <span className="shrink-0 text-micro text-muted-foreground">{command.hint}</span>
            </button>
          ))}
        </div>
        <div className="border-t border-border px-3 py-1.5 text-micro text-muted-foreground">↑↓ 选择 · Enter 执行 · Esc 关闭</div>
      </div>
    </div>
  )
}

type PaneGroup = ReturnType<typeof groupedWorkbenchPanes>[number]
type PickerSource = 'switch' | 'add'

function PanePicker({
  groups,
  activeTab,
  source,
  onSelect,
  onClose,
}: {
  groups: PaneGroup[]
  activeTab: WorkbenchTab
  source: PickerSource
  onSelect: (tab: WorkbenchTab) => void
  onClose: () => void
}) {
  const firstItemRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    firstItemRef.current?.focus()
  }, [])

  const keyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onClose()
  }

  return (
    <>
      <div className="fixed inset-0 z-40" aria-hidden="true" onPointerDown={onClose} />
      <div
        id="workbench-pane-picker"
        role="dialog"
        aria-label="工作台面板"
        className="motion-pop-in absolute inset-x-2 top-full z-50 mt-1 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground elev-3"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={keyDown}
      >
        <div className="border-b border-border px-3 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-caption font-medium">{source === 'add' ? '打开面板' : '切换面板'}</p>
              <p className="mt-0.5 text-micro text-muted-foreground">按用途分组，当前面板会保持挂载</p>
            </div>
            <Button variant="ghost" size="icon-sm" className="-mr-1 -mt-1 shrink-0" aria-label="关闭面板列表" onClick={onClose}>
              <X className="size-3.5" />
            </Button>
          </div>
        </div>
        <div className="max-h-[min(540px,calc(100dvh-220px))] overflow-y-auto scrollbar-thin p-1.5">
          {groups.map((group, groupIndex) => (
            <div key={group.id} role="group" aria-labelledby={`workbench-pane-group-${group.id}`}>
              <div
                id={`workbench-pane-group-${group.id}`}
                className={cn(
                  'px-2 pb-1 text-micro font-medium text-muted-foreground',
                  groupIndex === 0 ? 'pt-1' : 'pt-3',
                )}
              >
                {group.label}
              </div>
              {group.panes.map((pane, paneIndex) => {
                const PaneIcon = pane.icon
                const active = pane.id === activeTab
                return (
                  <button
                    key={pane.id}
                    ref={groupIndex === 0 && paneIndex === 0 ? firstItemRef : undefined}
                    type="button"
                    data-workbench-pane={pane.id}
                    aria-label={`${active ? '当前面板' : '打开面板'}：${pane.label}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onSelect(pane.id)}
                    className={cn(
                      'flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left outline-none transition-colors',
                      'focus-visible:ring-2 focus-visible:ring-ring',
                      active ? 'bg-secondary text-secondary-foreground' : 'hover:bg-accent/60',
                    )}
                  >
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-background/60">
                      <PaneIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-caption font-medium">{pane.label}</span>
                      <span className="mt-0.5 block text-micro leading-relaxed text-muted-foreground">{pane.summary}</span>
                    </span>
                    {active && <Check className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <div className="border-t border-border px-3 py-1.5 text-micro text-muted-foreground">Tab 浏览 · Esc 关闭</div>
      </div>
    </>
  )
}

export function WorkbenchHost({ isOpen, onArtifactAction, allTurns, sessionId, taskTrackerData, goalState }: WorkbenchHostProps) {
  const workbench = useWorkbenchStore()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerSource, setPickerSource] = useState<PickerSource>('switch')
  const pickerTriggerRef = useRef<HTMLButtonElement>(null)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [viewportWidth, setViewportWidth] = useState(() => typeof window === 'undefined' ? 1440 : window.innerWidth)
  const dragRef = useRef<{ startX: number; startWidth: number; current: number } | null>(null)
  // 文件/命令 Pane 依赖原生 preload；浏览器还要 WebContentsView 桥。纯 Web
  // 形态不能放出点了没反应的死入口，因此可用 tab 由真实桥能力生成。
  const hasDesktopBridge = typeof window !== 'undefined' && Boolean(window.maxmaDesktop?.pickPath)
  const hasBrowser = typeof window !== 'undefined' && Boolean(window.maxmaDesktop?.browser)
  const tabs = availableWorkbenchTabs({ desktop: hasDesktopBridge, browser: hasBrowser })
  const activeTab = resolveWorkbenchTab(
    tabs,
    (sessionId ? workbench.sessionTabs[sessionId] : undefined) ?? workbench.activeTab,
  )
  const activeMeta = PANE_BY_ID.get(activeTab)
  const ActivePaneIcon = activeMeta?.icon
  const paneGroups = groupedWorkbenchPanes(tabs)
  const activeLabel = WORKBENCH_PANE_LABELS[activeTab]
  const sessionKey = sessionId ?? 'global'
  // Pane 一经访问就保持挂载：切到浏览器再切回文件，FileEditor 的未保存草稿
  // 和 CommandPane 的运行输出还在。按会话隔离，换会话不会把上一个会话的
  // Pane 状态串过来；切回原会话时恢复它自己的已访问集合。
  const [visitedBySession, setVisitedBySession] = useState<Record<string, WorkbenchTab[]>>({})
  const visitedTabs = visitedBySession[sessionKey] ?? [activeTab]
  useEffect(() => {
    setVisitedBySession((current) => {
      const previous = current[sessionKey] ?? [activeTab]
      const next = rememberVisitedPane(previous, activeTab)
      if (next.length === previous.length && next.every((tab, index) => tab === previous[index])) return current
      return { ...current, [sessionKey]: next }
    })
  }, [activeTab, sessionKey])
  const mountedTabs = visitedTabs.includes(activeTab) ? visitedTabs : [...visitedTabs, activeTab]
  const width = Math.min(
    dragWidth ?? workbench.width,
    // 给聊天区留约 400px（视口较宽时）；真正挤不下时走下面的整宽覆盖。
    Math.max(WORKBENCH_MIN_WIDTH, viewportWidth - 620),
  )
  const maximized = workbench.maximized
  // 窄窗里再挤出 320px 给工作台，聊天区只剩两百多像素，欢迎卡会竖排。
  // 此时工作台改为覆盖聊天区的整宽面板，关掉就回到完整对话。
  const narrowOverlay = viewportWidth < 1000
  const fullBleed = maximized || narrowOverlay
  const paneRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!isOpen || !fullBleed) return
    const chat = paneRef.current?.previousElementSibling
    if (!(chat instanceof HTMLElement)) return
    const previous = document.activeElement
    chat.inert = true
    paneRef.current?.querySelector('button')?.focus()
    return () => {
      chat.inert = false
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [isOpen, fullBleed])

  useEffect(() => {
    if (!isOpen) setPickerOpen(false)
  }, [isOpen])

  useEffect(() => {
    setPickerOpen(false)
  }, [activeTab, sessionId])

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!isOpen) return
    const keyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return
      const key = event.key.toLowerCase()
      if ((event.ctrlKey || event.metaKey) && key === 'p') {
        event.preventDefault()
        setPickerOpen(false)
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', keyDown)
    return () => window.removeEventListener('keydown', keyDown)
  }, [isOpen])

  useEffect(() => {
    return () => {
      document.body.style.cursor = ''
    }
  }, [])

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (maximized) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { startX: event.clientX, startWidth: width, current: width }
    document.body.style.cursor = 'col-resize'
    setDragWidth(width)
  }

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    const next = clampWidth(dragRef.current.startWidth + (dragRef.current.startX - event.clientX))
    dragRef.current.current = next
    setDragWidth(next)
  }

  const endResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    const finalWidth = dragRef.current.current
    dragRef.current = null
    setDragWidth(null)
    document.body.style.cursor = ''
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    workbench.setWidth(finalWidth)
  }

  const commands: PaletteCommand[] = [
    ...tabs.map((tab) => ({
      id: `tab-${tab}`,
      label: `切到${WORKBENCH_PANE_LABELS[tab]}`,
      hint: '工作台标签',
      run: () => workbench.setTab(tab, sessionId),
    })),
    {
      id: 'maximize',
      label: maximized ? '还原工作台' : '最大化工作台',
      hint: '布局',
      run: () => workbench.toggleMaximized(),
    },
    {
      id: 'close',
      label: '关闭工作台',
      hint: '布局',
      run: () => workbench.close(),
    },
  ].filter((command) => !(narrowOverlay && command.id === 'maximize'))

  const openPicker = (source: PickerSource, trigger: HTMLButtonElement) => {
    pickerTriggerRef.current = trigger
    setPickerSource(source)
    setPickerOpen(true)
  }

  const closePicker = () => {
    setPickerOpen(false)
    requestAnimationFrame(() => pickerTriggerRef.current?.focus())
  }

  const selectPane = (tab: WorkbenchTab) => {
    workbench.setTab(tab, sessionId)
    closePicker()
  }

  const paneProps: WorkbenchPaneProps = useMemo(() => ({
    isOpen,
    activeTab,
    overlayOpen: paletteOpen || pickerOpen,
    sessionId,
    allTurns,
    taskTrackerData,
    goalState,
    cards: workbench.cards,
    onArtifactAction,
    onRemoveCard: workbench.removeCard,
  }), [
    isOpen,
    activeTab,
    paletteOpen,
    pickerOpen,
    sessionId,
    allTurns,
    taskTrackerData,
    goalState,
    workbench.cards,
    workbench.removeCard,
    onArtifactAction,
  ])

  return (
    <>
      <aside ref={paneRef}
        className={cn(
          'flex min-w-0 flex-col overflow-hidden',
          isOpen && 'border-l border-border',
          fullBleed ? 'absolute inset-0 z-20 w-auto bg-background' : 'relative shrink-0 bg-[var(--nd-paper-sunken)]',
          !fullBleed && 'transition-[width] duration-base ease-out-quint',
          /* 窄窗/最大化时是盖住对话的整块覆层，没有宽度可过渡；不给它一个入场淡入，
             点开就是"啪"地糊上来。 */
          fullBleed && isOpen && 'animate-fade-in',
          dragWidth !== null && 'select-none',
          fullBleed && !isOpen && 'hidden',
        )}
        /* 关闭时宽度收到 0 而不是 `hidden`：`hidden` 会让主区瞬间变宽，400–860px
           的跳变是整页最扎眼的一次位移。拖拽期间必须关掉过渡，否则手感是"拖橡皮筋"。 */
        style={fullBleed ? undefined : { width: isOpen ? width : 0, transition: dragWidth !== null ? 'none' : undefined }}
        aria-label="工作台"
        aria-hidden={isOpen ? undefined : 'true'}
        inert={!isOpen}
        /* 状态交给 data 属性：`aria-maximized` 不是合法 aria 属性（React 会在控制台告警）。 */
        data-maximized={maximized ? 'true' : 'false'}
        data-narrow-overlay={narrowOverlay ? 'true' : 'false'}
      >
        {!fullBleed && isOpen && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整工作台宽度"
            aria-valuemin={WORKBENCH_MIN_WIDTH}
            aria-valuemax={WORKBENCH_MAX_WIDTH}
            aria-valuenow={workbench.width}
            tabIndex={0}
            title="拖动调整宽度，双击最大化；聚焦后可用 ←/→ 调整"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              const delta = event.key === 'ArrowLeft' ? 24 : -24
              workbench.setWidth(workbench.width + delta)
            }}
            onDoubleClick={() => workbench.toggleMaximized()}
            className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize touch-none outline-none hover:bg-primary/30 focus-visible:bg-primary/30 focus-visible:ring-2 focus-visible:ring-ring"
          />
        )}
        <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
          <span className="flex items-center gap-2 text-sm font-medium">
            {narrowOverlay ? (
              <Button variant="ghost" size="sm" onClick={() => workbench.close()}><ArrowLeft /> 返回对话</Button>
            ) : '工作台'}
            {!narrowOverlay && maximized && <span className="text-micro font-normal text-muted-foreground">已最大化</span>}
          </span>
          <div className="flex items-center gap-1">
            {workbench.cards.length > 0 && (
              <Tag title="画布卡片">{workbench.cards.length}</Tag>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                setPickerOpen(false)
                setPaletteOpen(true)
              }}
              aria-label="命令面板"
              title="命令面板（Ctrl/⌘+P）"
            >
              <Search className="size-3.5" />
            </Button>
            {!narrowOverlay && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => workbench.toggleMaximized()}
                aria-label={maximized ? '还原工作台' : '最大化工作台'}
                title={maximized ? '还原工作台' : '最大化工作台'}
              >
                {maximized ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
              </Button>
            )}
            {!narrowOverlay && (
              <Button variant="ghost" size="icon-sm" onClick={() => workbench.close()} aria-label="关闭工作台">
                <X className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
        <div className="relative shrink-0 border-b border-border px-2 py-1.5">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div role="tablist" aria-label="当前工作台面板" className="min-w-0">
              <Button
                role="tab"
                aria-selected="true"
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                aria-controls="workbench-pane-picker"
                aria-label={`${activeLabel}，展开面板列表`}
                data-workbench-pane-switcher="true"
                variant="secondary"
                size="sm"
                className="h-7 min-w-0 max-w-full justify-start gap-1.5 px-2"
                title="展开面板列表"
                onClick={(event) => openPicker('switch', event.currentTarget)}
              >
                {ActivePaneIcon && <ActivePaneIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                <span className="truncate">{activeLabel}</span>
                <ChevronDown
                  className={cn('size-3 shrink-0 text-muted-foreground transition-transform duration-base ease-out-quint', pickerOpen && 'rotate-180')}
                  aria-hidden="true"
                />
              </Button>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              aria-label="添加工作台面板"
              title="打开更多面板"
              onClick={(event) => openPicker('add', event.currentTarget)}
            >
              <Plus className="size-3.5" />
            </Button>
          </div>
          {pickerOpen && (
            <PanePicker
              groups={paneGroups}
              activeTab={activeTab}
              source={pickerSource}
              onSelect={selectPane}
              onClose={closePicker}
            />
          )}
        </div>
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col',
            PANE_BY_ID.get(activeTab)?.bodyClassName ?? 'overflow-y-auto scrollbar-thin p-2',
          )}
        >
          {mountedTabs.filter((tab) => tabs.includes(tab)).map((tab) => {
            const Pane = PANE_COMPONENTS.get(tab)
            const meta = PANE_BY_ID.get(tab)
            if (!Pane || !meta) return null
            return (
              <WorkbenchPaneShell
                key={tab}
                id={tab}
                active={activeTab === tab}
                className={meta.bodyClassName}
              >
                <Suspense
                  fallback={(
                    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                      <p className="text-micro text-muted-foreground">正在加载面板…</p>
                    </div>
                  )}
                >
                  <Pane {...paneProps} />
                </Suspense>
              </WorkbenchPaneShell>
            )
          })}
        </div>
      </aside>
      {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
    </>
  )
}
