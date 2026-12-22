import { useMemo, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import { ChevronDown, Plus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { WorkbenchTab } from '@/types/workbench'
import { useWorkbenchStore } from '@/stores/workbench'
import { WORKBENCH_PANE_LABELS, WORKBENCH_PANES } from './panes'

const PANE_META = new Map(WORKBENCH_PANES.map((pane) => [pane.id, pane] as const))

export function PaneOrderStrip({
  tabs,
  activeTab,
  pickerOpen,
  onOpenPicker,
  onAdd,
  onSelect,
}: {
  tabs: WorkbenchTab[]
  activeTab: WorkbenchTab
  pickerOpen: boolean
  onOpenPicker: (trigger: HTMLButtonElement) => void
  onAdd: (trigger: HTMLButtonElement) => void
  onSelect: (tab: WorkbenchTab) => void
}) {
  const paneOrder = useWorkbenchStore((state) => state.paneOrder)
  const reorderPane = useWorkbenchStore((state) => state.reorderPane)
  const [dragging, setDragging] = useState<WorkbenchTab | null>(null)
  const [over, setOver] = useState<WorkbenchTab | null>(null)
  const ordered = useMemo(
    () => [...tabs].sort((a, b) => paneOrder.indexOf(a) - paneOrder.indexOf(b)),
    [tabs, paneOrder],
  )
  const activeMeta = PANE_META.get(activeTab)
  const ActiveIcon = activeMeta?.icon
  const activeLabel = WORKBENCH_PANE_LABELS[activeTab]

  function onDragStart(event: ReactDragEvent<HTMLElement>, tab: WorkbenchTab) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', tab)
    setDragging(tab)
    setOver(null)
  }

  function onDragOver(event: ReactDragEvent<HTMLElement>, tab: WorkbenchTab) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (dragging && dragging !== tab) setOver(tab)
  }

  function onDrop(event: ReactDragEvent<HTMLElement>, tab: WorkbenchTab) {
    event.preventDefault()
    const raw = event.dataTransfer.getData('text/plain')
    const source = (raw || dragging || '') as WorkbenchTab
    if (source && source !== tab) reorderPane(source, tab)
    setDragging(null)
    setOver(null)
  }

  function endDrag() {
    setDragging(null)
    setOver(null)
  }

  return (
    <div className="flex min-w-0 items-center gap-1">
      <div role="tablist" aria-label="当前工作台面板" className="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-thin">
        {ordered.map((tab) => {
          const meta = PANE_META.get(tab)
          const Icon = meta?.icon
          const label = WORKBENCH_PANE_LABELS[tab]
          if (!meta || !Icon) return null
          const active = tab === activeTab
          const dragClass = cn(
            dragging === tab && 'opacity-45',
            over === tab && dragging !== tab && 'ring-2 ring-link/50',
          )
          if (active) {
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected="true"
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                aria-controls="workbench-pane-picker"
                aria-label={`${activeLabel}，展开面板列表`}
                data-workbench-pane-switcher="true"
                data-pane-chip={tab}
                draggable
                onDragStart={(event) => onDragStart(event, tab)}
                onDragOver={(event) => onDragOver(event, tab)}
                onDrop={(event) => onDrop(event, tab)}
                onDragEnd={endDrag}
                className={cn(
                  'inline-flex h-7 min-w-0 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-secondary px-2 text-ui font-medium text-secondary-foreground transition-colors duration-fast hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  dragClass,
                )}
                title={`${label} · 拖动可调整顺序，点击展开面板列表`}
                onPointerEnter={() => void meta.load()}
                onFocus={() => void meta.load()}
                onClick={(event) => onOpenPicker(event.currentTarget)}
              >
                {ActiveIcon && <ActiveIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                <span className="truncate">{activeLabel}</span>
                <ChevronDown
                  className={cn('size-3 shrink-0 text-muted-foreground transition-transform duration-base ease-out-quint', pickerOpen && 'rotate-180')}
                  aria-hidden="true"
                />
              </button>
            )
          }
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected="false"
              aria-label={`切换到${label}`}
              data-pane-chip={tab}
              draggable
              onDragStart={(event) => onDragStart(event, tab)}
              onDragOver={(event) => onDragOver(event, tab)}
              onDrop={(event) => onDrop(event, tab)}
              onDragEnd={endDrag}
              title={`${label} · 拖动调整顺序`}
              onPointerEnter={() => void meta.load()}
              onFocus={() => void meta.load()}
              onClick={() => onSelect(tab)}
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                dragClass,
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              <span className="sr-only">{label}</span>
            </button>
          )
        })}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        aria-label="添加工作台面板"
        title="打开更多面板"
        onClick={(event) => onAdd(event.currentTarget)}
      >
        <Plus className="size-3.5" />
      </Button>
    </div>
  )
}
