/**
 * WorkbenchHost — Workbench 2.0 的 Pane 容器。
 *
 * Pane 顺序、可用性由 `panes.ts` 单源声明；本文件负责布局、拖拽吸附、
 * 最大化/专注过渡、应用内悬浮窗口、面板顺序以及原生浏览器让位。
 * 未关闭的页签切换时保活；关闭页签或工作台立即卸载并移除图标。
 */

import { Suspense, lazy, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { AppWindow, ArrowLeft, Maximize2, Minimize2, PictureInPicture2, Search, X } from 'lucide-react'

import type { ChatTurn } from '@/types'
import type { GoalChannelState } from '@/stores/chat'
import type { WorkbenchTab } from '@/types/workbench'
import { Button } from '@/components/ui/button'
import { Tag } from '@/components/ui/tag'
import { cn } from '@/lib/utils'
import { pluginRegistryStore, usePluginRegistryState } from '@/lib/pluginRegistry'
import { useWorkbenchStore, WORKBENCH_MAX_WIDTH, WORKBENCH_MIN_WIDTH } from '@/stores/workbench'
import {
  POPOUT_PANE_SET,
  SPLIT_PANE_IDS,
  WORKBENCH_MAXIMIZE_PULL,
  clampFloatingRect,
  defaultFloatingRect,
  snapWorkbenchWidth,
  type FloatingRect,
  type ViewportSize,
} from '@/lib/windowLayout'
import {
  FileReadingLayoutContext,
  WorkbenchLiveDataContext,
  paneConsumesTurnStream,
  selectPanePropsForTab,
  type WorkbenchBasePaneProps,
  type WorkbenchDecisionPayload,
  type WorkbenchPaneProps,
  type FileReadingMode,
} from './paneProps'
import { WorkbenchPaneSkeleton } from './WorkbenchPaneSkeleton'
import { WorkbenchPaneShell } from './WorkbenchPaneShell'
import { PaneOrderStrip } from './PaneOrderStrip'
import { createWorkbenchPresenceReporter } from '@/lib/workbenchPresence'
import { RuntimeStatusStrip } from './RuntimeStatusStrip'
import { RuntimeDiagnosticsDrawer } from './RuntimeDiagnosticsDrawer'
import { CommandPalette, PanePicker, type PaletteCommand, type PaneGroup, type PickerSource } from './WorkbenchOverlays'
import {
  WORKBENCH_PANES,
  WORKBENCH_PANE_LABELS,
  availableWorkbenchTabs,
  closeOpenPane,
  groupedWorkbenchPanes,
  rememberVisitedPane,
  resolveWorkbenchTab,
} from './panes'

/** Pane 组件只在首次访问时动态加载；注册表是唯一来源。 */
const PANE_BY_ID = new Map(WORKBENCH_PANES.map((pane) => [pane.id, pane] as const))
const PANE_COMPONENTS = new Map(
  WORKBENCH_PANES.map((pane) => [pane.id, memo(lazy(pane.load))] as const),
)
const POPOUT_SUPPORTED: ReadonlySet<WorkbenchTab> = POPOUT_PANE_SET
const MIN_DOCKED_CHAT_WIDTH = 620
const MIN_DOCKED_DOCUMENT_WIDTH = 660

const dockFloatingAction = () => useWorkbenchStore.getState().dockFloatingPane()

/** 仅推理/任务 Pane 读取上下文里的实时聊天数据；context 更新只穿透这一层，不动外壳与其它 Pane。 */
const LiveStreamPaneContent = memo(function LiveStreamPaneContent({
  tab,
  baseProps,
  active,
}: {
  tab: WorkbenchTab
  baseProps: WorkbenchBasePaneProps
  active: boolean
}) {
  const live = useContext(WorkbenchLiveDataContext)
  const Pane = PANE_COMPONENTS.get(tab)!
  const props: WorkbenchPaneProps = selectPanePropsForTab(baseProps, tab, { active }, live)
  return <Pane {...props} />
})

interface PaneSlotProps {
  tab: WorkbenchTab
  active: boolean
  isFloating: boolean
  floatingRect: FloatingRect | null
  viewport: ViewportSize
  baseProps: WorkbenchBasePaneProps
  browserActiveTab: WorkbenchTab
  browserOverlayOpen: boolean
  onFloatingRectChange: (rect: FloatingRect) => void
  onFloatingPreview: () => void
}

/** 单个已挂载 Pane 的保活槽位：props 浅相等时跳过重绘，切换 tab 不重新挂载 Pane。 */
const WorkbenchPaneSlot = memo(function WorkbenchPaneSlot({
  tab,
  active,
  isFloating,
  floatingRect,
  viewport,
  baseProps,
  browserActiveTab,
  browserOverlayOpen,
  onFloatingRectChange,
  onFloatingPreview,
}: PaneSlotProps) {
  const Pane = PANE_COMPONENTS.get(tab)!
  const meta = PANE_BY_ID.get(tab)!
  const localProps = useMemo(
    () => selectPanePropsForTab(baseProps, tab, { active: active || (isFloating && (tab === 'browser' || tab === 'materials' || tab === 'files')), browserActiveTab, browserOverlayOpen }),
    [baseProps, tab, active, isFloating, browserActiveTab, browserOverlayOpen],
  )
  return (
    <WorkbenchPaneShell
      id={tab}
      active={active}
      className={meta.bodyClassName}
      title={meta.label}
      floatingRect={isFloating ? floatingRect : null}
      viewport={isFloating ? viewport : undefined}
      onDockFloating={dockFloatingAction}
      onFloatingRectChange={isFloating ? onFloatingRectChange : undefined}
      onFloatingPreview={isFloating ? onFloatingPreview : undefined}
    >
      <Suspense fallback={<WorkbenchPaneSkeleton />}>
        {paneConsumesTurnStream(tab)
          ? <LiveStreamPaneContent tab={tab} baseProps={baseProps} active={active} />
          : <Pane {...localProps} />}
      </Suspense>
    </WorkbenchPaneShell>
  )
})

interface WorkbenchHostProps {
  isOpen: boolean
  onArtifactAction: (payload: { artifactId: string; actionId: string; token: string }) => void
  allTurns: ChatTurn[]
  sessionId?: string
  taskTrackerData: Record<string, unknown> | null
  goalState: GoalChannelState | null
  onDecisionAction?: (payload: WorkbenchDecisionPayload) => boolean | void
}

function clampWidth(value: number, maxWidth: number): number {
  return Math.min(maxWidth, Math.max(WORKBENCH_MIN_WIDTH, Math.round(value)))
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

export const WorkbenchHost = memo(function WorkbenchHost({ isOpen, onArtifactAction, allTurns, sessionId, taskTrackerData, goalState, onDecisionAction }: WorkbenchHostProps) {
  // 窄 selector 订阅：卡片选中/结果变化、其它会话的 sessionTabs 变化不会重绘宿主。
  const globalActiveTab = useWorkbenchStore((state) => state.activeTab)
  const sessionTab = useWorkbenchStore((state) => (sessionId ? state.sessionTabs[sessionId] : undefined))
  const storedWidth = useWorkbenchStore((state) => state.width)
  const maximized = useWorkbenchStore((state) => state.maximized)
  const paneOrder = useWorkbenchStore((state) => state.paneOrder)
  const floating = useWorkbenchStore((state) => state.floatingPane)
  const cards = useWorkbenchStore((state) => state.cards)
  const activeCardId = useWorkbenchStore((state) => state.activeCardId)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerSource, setPickerSource] = useState<PickerSource>('switch')
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const pickerTriggerRef = useRef<HTMLButtonElement>(null)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [dragMaxIntent, setDragMaxIntent] = useState(false)
  const [animating, setAnimating] = useState(false)
  const resizeFrameRef = useRef(0)
  const pendingWidthRef = useRef<number | null>(null)
  const [viewport, setViewport] = useState<ViewportSize>(() => (
    typeof window === 'undefined' ? { width: 1440, height: 960 } : { width: window.innerWidth, height: window.innerHeight }
  ))
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null)
  const paneRef = useRef<HTMLElement>(null)
  const wasOpenRef = useRef(false)
  const dragRef = useRef<{ startX: number; startWidth: number; current: number } | null>(null)
  const flipRef = useRef<DOMRect | null>(null)
  const hasDesktopBridge = typeof window !== 'undefined' && Boolean(window.maxmaDesktop?.pickPath)
  const hasBrowser = typeof window !== 'undefined' && Boolean(window.maxmaDesktop?.browser)
  const canPopoutBridge = typeof window !== 'undefined' && Boolean(window.maxmaDesktop?.openPopout)
  const disabledPanes = usePluginRegistryState().disabledPanes
  useEffect(() => {
    void pluginRegistryStore.load()
  }, [])
  const tabs = useMemo(
    () => availableWorkbenchTabs({ desktop: hasDesktopBridge, browser: hasBrowser }, disabledPanes),
    [hasDesktopBridge, hasBrowser, disabledPanes],
  )
  const activeTab = resolveWorkbenchTab(tabs, sessionTab ?? globalActiveTab)
  const paneGroups: PaneGroup[] = useMemo(
    () => groupedWorkbenchPanes(tabs).map((group) => ({
      ...group,
      panes: [...group.panes].sort((a, b) => paneOrder.indexOf(a.id) - paneOrder.indexOf(b.id)),
    })),
    [tabs, paneOrder],
  )
  const activeLabel = WORKBENCH_PANE_LABELS[activeTab]
  const sessionKey = sessionId ?? 'global'
  const openedPanes = useWorkbenchStore((state) => state.openedPanes.get(sessionKey))
  const [filePaneSession, setFilePaneSession] = useState<string | null>(null)
  useEffect(() => {
    if (isOpen && activeTab === 'files') setFilePaneSession(sessionKey)
  }, [activeTab, isOpen, sessionKey])
  useEffect(() => {
    if (!isOpen || openedPanes?.includes(activeTab)) return
    useWorkbenchStore.getState().setOpenedPanes(sessionKey, rememberVisitedPane(openedPanes ?? [], activeTab))
  }, [activeTab, isOpen, openedPanes, sessionKey])

  useEffect(() => {
    setDiagnosticsOpen(false)
  }, [sessionId, isOpen])

  const openTabs = isOpen ? (openedPanes?.filter((tab) => tabs.includes(tab)) ?? []) : []
  const mountedTabs = isOpen
    ? (openTabs.includes(activeTab) ? openTabs : [...openTabs, activeTab])
    : []
  const renderedTabs: readonly WorkbenchTab[] = !isOpen && filePaneSession === sessionKey && openedPanes?.includes('files')
    ? ['files']
    : mountedTabs
  const availableDockWidth = (layoutWidth ?? viewport.width) - MIN_DOCKED_CHAT_WIDTH
  const maxDockWidth = clampWidth(availableDockWidth, WORKBENCH_MAX_WIDTH)
  const [fileReading, setFileReading] = useState<FileReadingMode | null>(null)
  const reading = isOpen && activeTab === 'files' && floating?.tab !== 'files' ? fileReading : null
  const canCompareDocument = availableDockWidth >= MIN_DOCKED_DOCUMENT_WIDTH
  const documentFocus = reading !== null && (reading === 'focus' || !canCompareDocument)
  const minDockWidth = reading === 'compare' ? MIN_DOCKED_DOCUMENT_WIDTH : WORKBENCH_MIN_WIDTH
  const width = Math.min(Math.max(dragWidth ?? storedWidth, minDockWidth), maxDockWidth)
  const narrowOverlay = viewport.width < 1000 || availableDockWidth < WORKBENCH_MIN_WIDTH
  const fullBleed = documentFocus || narrowOverlay || (reading === null && maximized)
  const revealChat = useCallback(() => {
    if (fullBleed) useWorkbenchStore.getState().close()
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('maxma:focus-composer')))
  }, [fullBleed])
  const fileLayout = useMemo(() => ({
    canCompare: canCompareDocument && floating?.tab !== 'files',
    setReading: setFileReading,
    revealChat,
  }), [canCompareDocument, floating?.tab, revealChat])
  const canPopout = canPopoutBridge && POPOUT_SUPPORTED.has(activeTab)
  const dragging = dragWidth !== null

  useLayoutEffect(() => {
    const layout = paneRef.current?.parentElement
    if (!layout) return
    const measure = () => setLayoutWidth(layout.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(layout)
    return () => observer.disconnect()
  }, [])

  const clearResize = useCallback(() => {
    dragRef.current = null
    if (resizeFrameRef.current) window.cancelAnimationFrame(resizeFrameRef.current)
    resizeFrameRef.current = 0
    pendingWidthRef.current = null
    setDragWidth(null)
    setDragMaxIntent(false)
    document.body.style.cursor = ''
  }, [])

  useLayoutEffect(() => {
    if ((!isOpen || fullBleed) && dragRef.current) clearResize()
  }, [isOpen, fullBleed, clearResize])

  useLayoutEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isOpen
    if (!isOpen || !fullBleed) return
    const pane = paneRef.current
    const chat = pane?.previousElementSibling
    if (!pane || !(chat instanceof HTMLElement)) return
    const previous = document.activeElement
    chat.inert = true
    const needsFocus = !wasOpen || chat.contains(previous) || previous === document.body
    if (needsFocus && !pane.contains(previous)) pane.querySelector('button')?.focus({ preventScroll: true })
    return () => {
      chat.inert = false
      const focus = document.activeElement
      if (focus !== document.body && (!pane.inert || !pane.contains(focus))) return
      if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected && !pane.contains(previous)) {
        previous.focus({ preventScroll: true })
      } else if (!pane.inert) {
        pane.querySelector<HTMLButtonElement>('button[aria-label="命令面板"]')?.focus({ preventScroll: true })
      }
    }
  }, [isOpen, fullBleed])

  useEffect(() => {
    if (!isOpen) setPickerOpen(false)
  }, [isOpen])

  useEffect(() => {
    setPickerOpen(false)
  }, [activeTab, sessionId])

  useEffect(() => {
    if (!sessionId) return
    const reporter = createWorkbenchPresenceReporter({ sessionId })
    const pushPresence = () => {
      const selectedText = typeof window.getSelection === 'function' ? window.getSelection()?.toString().trim() : ''
      reporter.update({
        pane: isOpen ? activeTab : null,
        ...((activeTab === 'deck' || activeTab === 'canvas') ? { objectId: `${activeTab}:${sessionId}` } : {}),
        ...(activeCardId ? { selectedIds: [activeCardId] } : {}),
        ...(selectedText ? { selectionText: selectedText.slice(0, 500) } : {}),
      })
    }
    pushPresence()
    document.addEventListener('selectionchange', pushPresence)
    return () => {
      document.removeEventListener('selectionchange', pushPresence)
      reporter.stop()
    }
  }, [sessionId, activeTab, activeCardId, isOpen])

  useEffect(() => {
    const onResize = () => {
      const next = { width: window.innerWidth, height: window.innerHeight }
      setViewport(next)
      const current = useWorkbenchStore.getState().floatingPane
      if (current) {
        const clamped = clampFloatingRect(current.rect, next)
        if (clamped.x !== current.rect.x || clamped.y !== current.rect.y || clamped.width !== current.rect.width || clamped.height !== current.rect.height) {
          useWorkbenchStore.getState().setFloatingRect(clamped)
        }
      }
    }
    onResize()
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
        return
      }
      if (event.key !== 'Escape') return
      if (dragRef.current) {
        event.preventDefault()
        clearResize()
        return
      }
      if (paletteOpen || pickerOpen) return
      if (document.querySelector('[role="alertdialog"], [role="dialog"][aria-modal="true"], [data-slot="dialog-content"]')) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return
      const state = useWorkbenchStore.getState()
      if (state.floatingPane) {
        event.preventDefault()
        state.dockFloatingPane()
        return
      }
      const split = SPLIT_PANE_IDS.includes(activeTab as typeof SPLIT_PANE_IDS[number])
        ? state.splitLayouts[activeTab as typeof SPLIT_PANE_IDS[number]]
        : null
      if (!reading && split && split.mode !== 'split') {
        event.preventDefault()
        state.setSplitMode(activeTab as typeof SPLIT_PANE_IDS[number], 'split')
        return
      }
      if (documentFocus) {
        event.preventDefault()
        revealChat()
        return
      }
      if (state.maximized && !reading) {
        event.preventDefault()
        const el = paneRef.current
        if (el && !prefersReducedMotion()) {
          flipRef.current = el.getBoundingClientRect()
          void window.maxmaDesktop?.browser?.hide()
        }
        state.toggleMaximized()
        return
      }
      if (narrowOverlay) {
        event.preventDefault()
        state.close()
        return
      }
      const focusInside = paneRef.current?.contains(document.activeElement) || document.activeElement === document.body
      if (focusInside) {
        event.preventDefault()
        state.close()
      }
    }
    window.addEventListener('keydown', keyDown)
    return () => window.removeEventListener('keydown', keyDown)
  }, [isOpen, paletteOpen, pickerOpen, activeTab, narrowOverlay, reading, documentFocus, revealChat, clearResize])

  useEffect(() => {
    return () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      if (resizeFrameRef.current) {
        window.cancelAnimationFrame(resizeFrameRef.current)
        resizeFrameRef.current = 0
      }
    }
  }, [])

  useLayoutEffect(() => {
    const before = flipRef.current
    if (!before) return
    flipRef.current = null
    const el = paneRef.current
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return
    const after = el.getBoundingClientRect()
    if (after.width < 1 || after.height < 1) return
    const dx = before.left - after.left
    const dy = before.top - after.top
    const sx = before.width / after.width
    const sy = before.height / after.height
    if (Math.abs(dx) + Math.abs(dy) + Math.abs(1 - sx) + Math.abs(1 - sy) < 0.01) return
    setAnimating(true)
    const animation = el.animate([
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, transformOrigin: 'top left' },
      { transform: 'translate(0, 0) scale(1, 1)', transformOrigin: 'top left' },
    ], { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
    const finish = () => setAnimating(false)
    animation.addEventListener('finish', finish, { once: true })
    animation.addEventListener('cancel', finish, { once: true })
    return () => animation.cancel()
  }, [maximized, narrowOverlay])

  const prepareGeometryTransition = useCallback(() => {
    const el = paneRef.current
    if (!el || prefersReducedMotion()) return
    if (useWorkbenchStore.getState().floatingPane) {
      void window.maxmaDesktop?.browser?.hide()
      return
    }
    flipRef.current = el.getBoundingClientRect()
    void window.maxmaDesktop?.browser?.hide()
  }, [])

  const toggleMaximizedAnimated = useCallback(() => {
    prepareGeometryTransition()
    useWorkbenchStore.getState().toggleMaximized()
  }, [prepareGeometryTransition])

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (fullBleed || reading || dragging) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { startX: event.clientX, startWidth: width, current: width }
    document.body.style.cursor = 'col-resize'
    setDragWidth(width)
    setDragMaxIntent(false)
  }

  function moveResize(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag) return
    const raw = drag.startWidth + (drag.startX - event.clientX)
    const intent = raw >= maxDockWidth + WORKBENCH_MAXIMIZE_PULL
    const snapped = clampWidth(snapWorkbenchWidth(raw), maxDockWidth)
    drag.current = snapped
    setDragMaxIntent((current) => (current === intent ? current : intent))
    pendingWidthRef.current = snapped
    if (!resizeFrameRef.current) {
      resizeFrameRef.current = window.requestAnimationFrame(() => {
        resizeFrameRef.current = 0
        if (pendingWidthRef.current !== null) setDragWidth(pendingWidthRef.current)
      })
    }
  }

  function endResize(event: ReactPointerEvent<HTMLDivElement>, cancelled = false) {
    const drag = dragRef.current
    if (!drag) return
    clearResize()
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (cancelled) return
    useWorkbenchStore.getState().setWidth(Math.min(drag.current, maxDockWidth))
    const raw = drag.startWidth + (drag.startX - event.clientX)
    if (raw >= maxDockWidth + WORKBENCH_MAXIMIZE_PULL) toggleMaximizedAnimated()
  }

  const commands: PaletteCommand[] = useMemo(() => [
    ...tabs.map((tab) => ({
      id: `tab-${tab}`,
      label: `切到${WORKBENCH_PANE_LABELS[tab]}`,
      hint: '工作台标签',
      icon: PANE_BY_ID.get(tab)?.icon ?? Search,
      run: () => useWorkbenchStore.getState().setTab(tab, sessionId),
    })),
    {
      id: 'maximize',
      label: maximized ? '还原工作台' : '最大化工作台',
      hint: '布局',
      icon: maximized ? Minimize2 : Maximize2,
      run: toggleMaximizedAnimated,
    },
    {
      id: 'close',
      label: '关闭工作台',
      hint: '布局',
      icon: X,
      run: () => useWorkbenchStore.getState().close(),
    },
  ].filter((command) => !((narrowOverlay || reading) && command.id === 'maximize')), [tabs, sessionId, maximized, narrowOverlay, reading, toggleMaximizedAnimated])

  const openPicker = (source: PickerSource, trigger: HTMLButtonElement) => {
    pickerTriggerRef.current = trigger
    setPickerSource(source)
    setPickerOpen(true)
  }

  const closePicker = useCallback(() => {
    setPickerOpen(false)
    requestAnimationFrame(() => pickerTriggerRef.current?.focus())
  }, [])

  const selectPane = useCallback((tab: WorkbenchTab) => {
    useWorkbenchStore.getState().setTab(tab, sessionId)
    closePicker()
  }, [sessionId, closePicker])

  function closePane(tab: WorkbenchTab) {
    const { openTabs: nextOpen, nextActive } = closeOpenPane(mountedTabs, tab, activeTab)
    if (floating?.tab === tab) useWorkbenchStore.getState().dockFloatingPane()
    useWorkbenchStore.getState().setOpenedPanes(sessionKey, nextOpen)
    if (nextActive === null) {
      useWorkbenchStore.getState().close()
    } else if (nextActive !== activeTab) {
      useWorkbenchStore.getState().setTab(nextActive, sessionId)
    }
  }

  function toggleFloating() {
    if (floating?.tab === activeTab) {
      useWorkbenchStore.getState().dockFloatingPane()
      return
    }
    paneRef.current?.getAnimations().forEach((animation) => animation.cancel())
    const rect: FloatingRect = defaultFloatingRect(viewport)
    useWorkbenchStore.getState().floatPane(activeTab, rect)
  }

  function popoutActivePane() {
    if (!canPopout || !window.maxmaDesktop?.openPopout) return
    void window.maxmaDesktop.openPopout({ pane: activeTab, sessionId: sessionId ?? '', title: activeLabel }).catch(() => {})
  }

  const notifyWorkbenchMove = useCallback(() => {
    window.dispatchEvent(new CustomEvent('maxma:workbench-move'))
  }, [])

  const moveFloatingRect = useCallback((rect: FloatingRect) => {
    useWorkbenchStore.getState().setFloatingRect(rect)
    notifyWorkbenchMove()
  }, [notifyWorkbenchMove])

  const handleRemoveCard = useCallback((id: string) => {
    useWorkbenchStore.getState().removeCard(id)
  }, [])

  const basePaneProps: WorkbenchBasePaneProps = useMemo(() => ({
    isOpen,
    sessionId,
    cards,
    onArtifactAction,
    onRemoveCard: handleRemoveCard,
    ...(onDecisionAction ? { onDecisionAction } : {}),
  }), [isOpen, sessionId, cards, onArtifactAction, handleRemoveCard, onDecisionAction])

  const liveData = useMemo(() => ({ allTurns, taskTrackerData, goalState }), [allTurns, taskTrackerData, goalState])
  const browserOverlayOpen = paletteOpen || pickerOpen || animating

  return (
    <>
      <aside
        ref={paneRef}
        className={cn(
          'flex min-w-0 flex-col overflow-hidden',
          isOpen && 'border-l border-border',
          fullBleed ? 'absolute inset-0 z-20 w-auto bg-background' : 'relative shrink-0 bg-[var(--nd-paper-sunken)]',
          !fullBleed && !dragging && 'transition-[width] duration-base ease-out-quint',
          narrowOverlay && 'transition-[transform,opacity] duration-base ease-out-quint',
          narrowOverlay && isOpen && 'workbench-sheet-in',
          narrowOverlay && !isOpen && 'pointer-events-none translate-x-8 opacity-0',
          fullBleed && !narrowOverlay && isOpen && 'animate-fade-in',
          dragging && 'select-none',
          fullBleed && !narrowOverlay && !isOpen && 'hidden',
        )}
        style={fullBleed ? undefined : { width: isOpen ? width : 0, maxWidth: `calc(100% - ${MIN_DOCKED_CHAT_WIDTH}px)` }}
        aria-label="工作台"
        inert={!isOpen}
        data-maximized={maximized ? 'true' : 'false'}
        data-narrow-overlay={narrowOverlay ? 'true' : 'false'}
        data-reading-mode={documentFocus ? 'focus' : reading === 'compare' ? 'compare' : undefined}
        data-workbench-dragging={dragging ? 'true' : 'false'}
        data-workbench-animating={animating ? 'true' : 'false'}
        data-has-floating={floating ? 'true' : 'false'}
      >
        {!fullBleed && !reading && isOpen && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整工作台宽度"
            aria-valuemin={WORKBENCH_MIN_WIDTH}
            aria-valuemax={maxDockWidth}
            aria-valuenow={Math.round(width)}
            tabIndex={0}
            title="拖动调整宽度，双击最大化；聚焦后可用 ←/→ 调整，Esc 取消拖动"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={(event) => endResize(event, false)}
            onPointerCancel={(event) => endResize(event, true)}
            onLostPointerCapture={(event) => endResize(event, true)}
            onDoubleClick={toggleMaximizedAnimated}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault()
                const delta = event.key === 'ArrowLeft' ? 24 : -24
                const nextWidth = clampWidth(width + delta, maxDockWidth)
                if (nextWidth !== width) useWorkbenchStore.getState().setWidth(nextWidth)
              } else if (event.key === 'Home') {
                event.preventDefault()
                useWorkbenchStore.getState().setWidth(WORKBENCH_MIN_WIDTH)
              } else if (event.key === 'End') {
                event.preventDefault()
                useWorkbenchStore.getState().setWidth(maxDockWidth)
              } else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                toggleMaximizedAnimated()
              }
            }}
            className={cn(
              'group absolute inset-y-0 left-0 z-20 flex w-2 cursor-col-resize touch-none items-center justify-center outline-none',
              dragging && 'bg-primary/5',
            )}
          >
            <span className={cn(
              'h-full w-px bg-border transition-colors duration-fast group-hover:bg-primary/50 group-focus-visible:bg-primary/60',
              dragging && 'bg-primary/60',
            )} />
            <span className={cn(
              'pointer-events-none absolute h-10 w-1 rounded-full bg-border transition-colors duration-fast group-hover:bg-primary/50 group-focus-visible:bg-primary/60',
              dragging && 'bg-primary/60',
            )} />
          </div>
        )}
        {dragMaxIntent && (
          <div role="status" aria-live="polite" className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-background/45 p-4">
            <span className="rounded-md border border-border bg-popover px-3 py-2 text-caption text-popover-foreground elev-2">
              松开以最大化工作台
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
          <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
            {narrowOverlay || documentFocus ? (
              <Button variant="ghost" size="sm" onClick={revealChat}><ArrowLeft /> 返回对话</Button>
            ) : '工作台'}
            {!narrowOverlay && !reading && maximized && <span className="text-micro font-normal text-muted-foreground">已最大化</span>}
          </span>
          <div className="flex items-center gap-1">
            {cards.length > 0 && <Tag title="画布卡片">{cards.length}</Tag>}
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
            <Button
              variant={floating?.tab === activeTab ? 'secondary' : 'ghost'}
              size="icon-sm"
              onClick={toggleFloating}
              aria-label={floating?.tab === activeTab ? '停靠回工作台' : '浮出为应用内窗口'}
              title={floating?.tab === activeTab ? '停靠回工作台' : '浮出为应用内窗口'}
              aria-pressed={floating?.tab === activeTab}
            >
              <PictureInPicture2 className="size-3.5" />
            </Button>
            {canPopout && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={popoutActivePane}
                aria-label="独立窗口打开"
                title="独立窗口打开"
              >
                <AppWindow className="size-3.5" />
              </Button>
            )}
            {!narrowOverlay && !reading && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={toggleMaximizedAnimated}
                aria-label={maximized ? '还原工作台' : '最大化工作台'}
                title={maximized ? '还原工作台' : '最大化工作台'}
              >
                {maximized ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
              </Button>
            )}
            {!narrowOverlay && (
              <Button variant="ghost" size="icon-sm" onClick={() => useWorkbenchStore.getState().close()} aria-label="关闭工作台">
                <X className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
        {!documentFocus && <RuntimeStatusStrip
          sessionId={sessionId}
          isOpen={isOpen}
          onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        />}
        <div className="relative shrink-0 border-b border-border px-2 py-1.5">
          <PaneOrderStrip
            tabs={mountedTabs.filter((tab) => tabs.includes(tab))}
            activeTab={activeTab}
            pickerOpen={pickerOpen}
            onOpenPicker={(trigger) => openPicker('switch', trigger)}
            onAdd={(trigger) => openPicker('add', trigger)}
            onSelect={selectPane}
            onClose={closePane}
          />
          <PanePicker
            open={pickerOpen}
            groups={paneGroups}
            activeTab={activeTab}
            source={pickerSource}
            onSelect={selectPane}
            onClose={closePicker}
          />
        </div>
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col',
            PANE_BY_ID.get(activeTab)?.bodyClassName ?? 'overflow-y-auto scrollbar-thin p-2',
          )}
        >
          {floating?.tab === activeTab && (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-caption text-muted-foreground">
              <p>{activeLabel}已浮出为应用内窗口</p>
              <Button variant="secondary" size="xs" onClick={() => useWorkbenchStore.getState().dockFloatingPane()}>停靠回工作台</Button>
            </div>
          )}
          <FileReadingLayoutContext.Provider value={fileLayout}>
            <WorkbenchLiveDataContext.Provider value={liveData}>
              {renderedTabs.filter((tab) => tabs.includes(tab)).map((tab) => {
                if (!PANE_BY_ID.has(tab)) return null
                const isFloating = floating?.tab === tab
                return (
                  <WorkbenchPaneSlot
                    key={tab}
                    tab={tab}
                    active={isOpen && activeTab === tab}
                    isFloating={isFloating}
                    floatingRect={isFloating ? floating.rect : null}
                    viewport={viewport}
                    baseProps={basePaneProps}
                    browserActiveTab={activeTab}
                    browserOverlayOpen={browserOverlayOpen}
                    onFloatingRectChange={moveFloatingRect}
                    onFloatingPreview={notifyWorkbenchMove}
                  />
                )
              })}
            </WorkbenchLiveDataContext.Provider>
          </FileReadingLayoutContext.Provider>
        </div>
        <RuntimeDiagnosticsDrawer
          open={diagnosticsOpen}
          sessionId={sessionId}
          onClose={() => setDiagnosticsOpen(false)}
        />
      </aside>
      <CommandPalette open={paletteOpen} commands={commands} onClose={() => setPaletteOpen(false)} />
    </>
  )
})
