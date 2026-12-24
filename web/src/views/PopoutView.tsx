/**
 * 独立 Electron 窗口里的单面板视图。
 * 与主窗口共享后端、localStorage 和上下文广播频道。
 */

import { Suspense, lazy, useEffect, useMemo } from 'react'

import type { WorkbenchTab } from '@/types/workbench'
import type { WorkbenchPaneProps } from '@/components/workbench/paneProps'
import { WorkbenchPaneShell } from '@/components/workbench/WorkbenchPaneShell'
import { WORKBENCH_PANES } from '@/components/workbench/panes'
import type { WorkbenchPaneComponent } from '@/components/workbench/panes'
import { disconnectSession, ensureConnected, useChat } from '@/hooks/useChat'
import { isValidSessionId } from '@/hooks/chatTurns'
import { useWorkbenchStore } from '@/stores/workbench'
import { POPOUT_PANE_SET } from '@/lib/windowLayout'

const PANE_COMPONENTS = new Map(
  WORKBENCH_PANES.map((pane) => [pane.id, lazy(pane.load)] as const),
)

const POPOUT_TABS: ReadonlySet<WorkbenchTab> = POPOUT_PANE_SET

function currentPane(): WorkbenchTab {
  if (typeof window === 'undefined') return 'files'
  const raw = new URLSearchParams(window.location.search).get('pane') as WorkbenchTab | null
  return raw && POPOUT_TABS.has(raw) ? raw : 'files'
}

function currentSession(): string {
  if (typeof window === 'undefined') return ''
  return new URLSearchParams(window.location.search).get('session') ?? ''
}

function PopoutPane({
  pane,
  props,
}: {
  pane: WorkbenchTab
  props: WorkbenchPaneProps
}) {
  const meta = WORKBENCH_PANES.find((item) => item.id === pane)
  const Pane = PANE_COMPONENTS.get(pane) as React.LazyExoticComponent<WorkbenchPaneComponent> | undefined
  if (!meta || !Pane) {
    return <div className="flex flex-1 items-center justify-center text-caption text-muted-foreground">不支持的面板</div>
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background">
      <WorkbenchPaneShell id={pane} active title={meta.label} className={meta.bodyClassName}>
        <Suspense
          fallback={(
            <div className="flex h-full items-center justify-center p-6 text-caption text-muted-foreground">
              正在加载面板…
            </div>
          )}
        >
          <Pane {...props} />
        </Suspense>
      </WorkbenchPaneShell>
    </div>
  )
}

function ChatBackedPopout({ pane, sessionId }: { pane: WorkbenchTab; sessionId: string }) {
  const chat = useChat(sessionId)
  const cards = useWorkbenchStore((state) => state.cards)
  const removeCard = useWorkbenchStore((state) => state.removeCard)
  const props = useMemo<WorkbenchPaneProps>(() => ({
    isOpen: true,
    activeTab: pane,
    visible: true,
    overlayOpen: false,
    sessionId,
    allTurns: chat.turns,
    taskTrackerData: chat.taskTrackerData,
    goalState: chat.goalState,
    cards,
    onArtifactAction: () => {},
    onRemoveCard: removeCard,
  }), [pane, sessionId, chat.turns, chat.taskTrackerData, chat.goalState, cards, removeCard])
  return <PopoutPane pane={pane} props={props} />
}

export function PopoutView() {
  const pane = currentPane()
  const sessionId = currentSession()
  const meta = WORKBENCH_PANES.find((item) => item.id === pane)
  const cards = useWorkbenchStore((state) => state.cards)
  const removeCard = useWorkbenchStore((state) => state.removeCard)
  const needsChat = pane === 'reasoning' || pane === 'tasks'
  const props = useMemo<WorkbenchPaneProps>(() => ({
    isOpen: true,
    activeTab: pane,
    visible: true,
    overlayOpen: false,
    sessionId,
    allTurns: [],
    taskTrackerData: null,
    goalState: null,
    cards,
    onArtifactAction: () => {},
    onRemoveCard: removeCard,
  }), [pane, sessionId, cards, removeCard])

  useEffect(() => {
    if (pane !== 'deck' || !isValidSessionId(sessionId)) return
    ensureConnected(sessionId, () => {}, true)
    return () => disconnectSession(sessionId)
  }, [pane, sessionId])

  useEffect(() => {
    document.title = `${meta?.label ?? '工作台'} - Maxma`
  }, [meta?.label])

  return (
    <div
      className="flex h-dvh min-h-0 flex-col gap-2 bg-background p-2 text-foreground"
      data-popout-pane={pane}
      data-popout-session={sessionId}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 px-1">
        <span className="text-caption font-medium text-foreground">工作台 · {meta?.label ?? '面板'}</span>
        <span className="text-micro text-muted-foreground">独立窗口</span>
      </header>
      {needsChat
        ? <ChatBackedPopout pane={pane} sessionId={sessionId} />
        : <PopoutPane pane={pane} props={props} />}
    </div>
  )
}
