/**
 * CanvasSidePanel — 画布右侧的图层 / 属性抽屉。
 *
 * 从 DesignCanvasPane 拆出来是为了体量：那个文件已到 800 行棘轮边缘，
 * 而这一段只是「按 panel 二选一渲染 + 关掉按钮」，没有自己的状态。
 */
import { X } from 'lucide-react'

import type { DesignElement, DesignProject } from '@/types/designCanvas'
import { CanvasInspector } from './CanvasInspector'
import { CanvasLayers } from './CanvasLayers'
import type { AlignTarget } from './canvasSelection'
import type { DesignCanvasController } from './useDesignCanvas'

export interface CanvasSidePanelProps {
  panel: 'layers' | 'inspector'
  onClose: () => void
  project: DesignProject
  selectedIds: string[]
  selectionCount: number
  selectedElement: DesignElement | null
  canvas: DesignCanvasController
  onPatch: (patch: Partial<DesignElement>) => void
  onAlign: (target: AlignTarget) => void
  onAlignEach: (target: AlignTarget) => void
  onDistribute: (axis: 'horizontal' | 'vertical') => void
  onReplaceImage: () => void
}

export function CanvasSidePanel({
  panel,
  onClose,
  project,
  selectedIds,
  selectionCount,
  selectedElement,
  canvas,
  onPatch,
  onAlign,
  onAlignEach,
  onDistribute,
  onReplaceImage,
}: CanvasSidePanelProps) {
  return (
    <aside className="elev-3 absolute inset-y-0 right-0 z-20 flex w-[min(264px,82%)] flex-col border-l border-border bg-background">
      <div className="flex shrink-0 items-center justify-between border-b border-border/60 px-2 py-1.5">
        <span className="text-caption font-medium text-foreground">{panel === 'layers' ? '图层' : '属性'}</span>
        <button
          type="button"
          aria-label="关闭侧栏"
          onClick={onClose}
          className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {panel === 'layers' ? (
          <CanvasLayers
            project={project}
            selectedIds={selectedIds}
            onSelect={(id, additive) => (additive ? canvas.toggleSelected(id) : canvas.select(id))}
            onGroup={canvas.groupSelection}
            onUngroup={canvas.ungroupSelection}
            onToggleHidden={(id) => {
              const element = project.elements.find((item) => item.id === id)
              if (element) canvas.updateElement(id, { hidden: !element.hidden })
            }}
            onToggleLocked={(id) => {
              const element = project.elements.find((item) => item.id === id)
              if (element) canvas.updateElement(id, { locked: !element.locked })
            }}
            onReorder={(id, direction) => canvas.reorder(id, direction === 'forward' ? 'up' : 'down')}
          />
        ) : (
          <CanvasInspector
            element={selectedElement}
            artboard={project.artboard}
            elementCount={project.elements.length}
            selectionCount={selectionCount}
            onGroup={canvas.groupSelection}
            onUngroup={canvas.ungroupSelection}
            onPatch={onPatch}
            onArtboardBackground={canvas.setArtboardBackground}
            onArtboardGradient={canvas.setArtboardGradient}
            onAlign={onAlign}
            onAlignEach={onAlignEach}
            onDistribute={onDistribute}
            onDelete={canvas.removeSelected}
            onDuplicate={canvas.duplicateSelection}
            onToggleHidden={() => {
              if (selectedElement) canvas.updateElement(selectedElement.id, { hidden: !selectedElement.hidden })
            }}
            onToggleLocked={() => {
              if (selectedElement) canvas.updateElement(selectedElement.id, { locked: !selectedElement.locked })
            }}
            onForward={() => {
              if (selectedElement) canvas.reorder(selectedElement.id, 'up')
            }}
            onBackward={() => {
              if (selectedElement) canvas.reorder(selectedElement.id, 'down')
            }}
            onReplaceImage={selectedElement?.type === 'image' ? onReplaceImage : undefined}
          />
        )}
      </div>
    </aside>
  )
}
