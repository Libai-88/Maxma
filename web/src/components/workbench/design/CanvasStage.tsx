/**
 * CanvasStage — Konva 驱动的设计画板。
 *
 * 画板是世界坐标原点：Stage 的 x/y/scale 只负责视口平移缩放。
 * 元素拖动、按参考线吸附、Transformer 缩放/旋转都在这里完成；
 * 最终几何写回项目状态，由 useDesignCanvas 维护撤销栈。
 *
 * 选择态是多选的：`selectedIds` 可能为空、一个或多个。拖动任一选中元素时
 * 整个选区同位移，吸附按选区包围盒算；多选时关闭旋转（扁平结构下旋转过的
 * 元素做非等比缩放无法表达，Konva 会累积漂移）。
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { ClipboardEvent, DragEvent as ReactDragEvent } from 'react'
import { Ellipse, Group, Layer, Line, Rect, Stage, Transformer } from 'react-konva'
import type Konva from 'konva'
import type { KonvaEventObject } from 'konva/lib/Node'

import type { CanvasTool, CanvasView, DesignElement, DesignProject, DesignTextElement } from '@/types/designCanvas'
import {
  CANVAS_FONT_STACKS,
  DESIGN_ANCHOR_FILL,
  DESIGN_ANCHOR_STROKE,
  DESIGN_BOARD_SHADOW,
  DESIGN_DRAFT_FILL,
  DESIGN_GUIDE_COLOR,
  DESIGN_SELECTION_COLOR,
  ELEMENT_MIN_SIZE,
  computeFitView,
  konvaGradientFor,
  snapElementRect,
} from './canvasModel'
import { expandSelection, marqueeHits, selectionBounds } from './canvasSelection'
import { CanvasElementNode } from './CanvasElementNode'

export interface CanvasStageHandle {
  exportPng: () => Promise<string>
  exportSelectionPng: (selectedIds: readonly string[]) => Promise<string>
}

export interface CanvasStageProps {
  project: DesignProject
  images: Record<string, HTMLImageElement>
  width: number
  height: number
  view: CanvasView
  tool: CanvasTool
  selectedIds: string[]
  onViewChange: (view: CanvasView) => void
  onSelectionChange: (ids: string[]) => void
  onToggleSelection: (id: string) => void
  onBeginHistory: () => void
  onUpdateElement: (id: string, patch: Partial<DesignElement>, options?: { history?: boolean }) => void
  onUpdateMany: (patches: readonly { id: string; patch: Partial<DesignElement> }[], options?: { history?: boolean }) => void
  onAddText: (x: number, y: number) => void
  onAddShape: (type: 'rect' | 'ellipse' | 'line', x: number, y: number, width: number, height: number) => void
  onFiles: (files: FileList) => void
}

interface DraftRect {
  x: number
  y: number
  width: number
  height: number
}

interface EditBox {
  x: number
  y: number
  width: number
  height: number
}

interface DragSession {
  /** 被拖动的元素 id 与其起始坐标（元素坐标系）。 */
  lead: string
  leadStart: { x: number; y: number }
  /** 选区包围盒起始位置。 */
  boundsStart: { x: number; y: number; width: number; height: number }
  /** 参与本次拖动的元素起始坐标。 */
  starts: Map<string, { x: number; y: number }>
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function nodeRect(element: DesignElement, node: Konva.Node): { x: number; y: number } {
  return element.type === 'ellipse'
    ? { x: node.x() - element.width / 2, y: node.y() - element.height / 2 }
    : { x: node.x(), y: node.y() }
}

function normalizeDraft(startX: number, startY: number, currentX: number, currentY: number): DraftRect {
  return {
    x: Math.min(startX, currentX),
    y: Math.min(startY, currentY),
    width: Math.abs(currentX - startX),
    height: Math.abs(currentY - startY),
  }
}

export const CanvasStage = forwardRef<CanvasStageHandle, CanvasStageProps>(function CanvasStage({
  project,
  images,
  width,
  height,
  view,
  tool,
  selectedIds,
  onViewChange,
  onSelectionChange,
  onToggleSelection,
  onBeginHistory,
  onUpdateElement,
  onUpdateMany,
  onAddText,
  onAddShape,
  onFiles,
}, ref) {
  const stageRef = useRef<Konva.Stage>(null)
  const transformerRef = useRef<Konva.Transformer>(null)
  const nodeRefs = useRef<Map<string, Konva.Node>>(new Map())
  const draftStartRef = useRef<{ x: number; y: number } | null>(null)
  const draftRef = useRef<DraftRect | null>(null)
  const dragRef = useRef<DragSession | null>(null)
  const marqueeRef = useRef<{ start: { x: number; y: number }; additive: boolean; base: string[] } | null>(null)
  const marqueeRectRef = useRef<DraftRect | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const cancelEditingRef = useRef(false)
  const [draft, setDraft] = useState<DraftRect | null>(null)
  const [marquee, setMarquee] = useState<DraftRect | null>(null)
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingText, setEditingText] = useState('')
  const [editBox, setEditBox] = useState<EditBox | null>(null)
  const drawing = draft !== null

  const registerNode = useCallback((id: string, node: Konva.Node | null) => {
    if (node) nodeRefs.current.set(id, node)
    else nodeRefs.current.delete(id)
  }, [])

  const findElement = useCallback((id: string): DesignElement | undefined => (
    project.elements.find((element) => element.id === id)
  ), [project.elements])

  const selectionKey = selectedIds.join(',')

  useEffect(() => {
    const transformer = transformerRef.current
    if (!transformer) return
    const usable = selectedIds
      .map((id) => findElement(id))
      .filter((element): element is DesignElement => Boolean(element) && !element!.hidden && !element!.locked)
    const nodes = tool === 'select' && !editingId
      ? usable.map((element) => nodeRefs.current.get(element.id)).filter((node): node is Konva.Node => Boolean(node))
      : []
    transformer.nodes(nodes)
    transformer.visible(nodes.length > 0)
    transformer.rotateEnabled(nodes.length <= 1)
    transformer.keepRatio(nodes.length > 1)
    transformer.getLayer()?.batchDraw()
  }, [selectionKey, selectedIds, tool, editingId, project.elements, findElement])

  useEffect(() => {
    if (!editingId) {
      setEditBox(null)
      return
    }
    const element = findElement(editingId)
    const node = nodeRefs.current.get(editingId)
    if (!element || element.type !== 'text' || !node) {
      setEditingId(null)
      return
    }
    const position = node.getAbsolutePosition()
    setEditBox({
      x: position.x,
      y: position.y,
      width: element.width * view.scale,
      height: element.height * view.scale,
    })
  }, [editingId, findElement, view])

  useEffect(() => {
    if (!editingId) return
    const textarea = textareaRef.current
    textarea?.focus()
    textarea?.select()
  }, [editingId])

  useEffect(() => {
    if (tool !== 'select' && editingId) {
      setEditingId(null)
    }
  }, [tool, editingId])

  useEffect(() => {
    if (!drawing) return
    const finish = () => {
      const start = draftStartRef.current
      const rect = draftRef.current
      if (!start || !rect) {
        setDraft(null)
        draftRef.current = null
        draftStartRef.current = null
        return
      }
      const activeTool = tool === 'rect' || tool === 'ellipse' || tool === 'line' ? tool : 'rect'
      if (activeTool === 'line') {
        onAddShape('line', start.x, start.y, Math.max(32, rect.width), 4)
      } else if (rect.width < ELEMENT_MIN_SIZE && rect.height < ELEMENT_MIN_SIZE) {
        onAddShape(activeTool, start.x, start.y, 240, 140)
      } else {
        onAddShape(activeTool, rect.x, rect.y, Math.max(ELEMENT_MIN_SIZE, rect.width), Math.max(ELEMENT_MIN_SIZE, rect.height))
      }
      setDraft(null)
      draftRef.current = null
      draftStartRef.current = null
    }
    window.addEventListener('pointerup', finish, { once: true })
    return () => window.removeEventListener('pointerup', finish)
  }, [drawing, tool, onAddShape])

  // 框选：指针可能在画板外释放，所以统一挂 window。
  useEffect(() => {
    if (!marquee) return
    const finish = () => {
      const session = marqueeRef.current
      const rect = marqueeRectRef.current
      marqueeRef.current = null
      marqueeRectRef.current = null
      setMarquee(null)
      if (!session || !rect) return
      if (rect.width < 2 && rect.height < 2) return
      const hits = marqueeHits(project.elements, rect)
      const merged = session.additive
        ? expandSelection(project.elements, [...session.base, ...hits])
        : hits
      onSelectionChange(merged)
    }
    window.addEventListener('pointerup', finish, { once: true })
    return () => window.removeEventListener('pointerup', finish)
  }, [marquee, project.elements, onSelectionChange])

  const startEditing = (event: KonvaEventObject<MouseEvent>, element: DesignTextElement) => {
    if (tool !== 'select' || element.locked) return
    event.cancelBubble = true
    onSelectionChange([element.id])
    cancelEditingRef.current = false
    setEditingId(element.id)
    setEditingText(element.text)
  }

  const commitEditing = () => {
    if (!editingId) return
    if (cancelEditingRef.current) {
      cancelEditingRef.current = false
      setEditingId(null)
      return
    }
    onUpdateElement(editingId, { text: editingText })
    setEditingId(null)
  }

  const handlePointerDown = (event: KonvaEventObject<MouseEvent>, id: string) => {
    if (tool !== 'select') return
    event.cancelBubble = true
    const additive = event.evt.shiftKey || event.evt.metaKey || event.evt.ctrlKey
    if (additive) {
      onToggleSelection(id)
      return
    }
    // 已选中的元素保持选区不变，否则多选后一按就塌成单选，拖不动整组。
    if (selectedIds.includes(id)) return
    onSelectionChange(expandSelection(project.elements, [id]))
  }

  const handleDragStart = (id: string) => {
    onBeginHistory()
    const element = findElement(id)
    if (!element) return
    // 拖一个未选中的元素时，选区先变成它（组则整组）。
    const ids = selectedIds.includes(id) ? selectedIds : expandSelection(project.elements, [id])
    const picked = ids
      .map((item) => findElement(item))
      .filter((item): item is DesignElement => Boolean(item) && !item!.hidden && !item!.locked)
    const bounds = selectionBounds(picked)
    if (!bounds) return
    const starts = new Map<string, { x: number; y: number }>()
    for (const item of picked) starts.set(item.id, { x: item.x, y: item.y })
    dragRef.current = {
      lead: id,
      leadStart: { x: element.x, y: element.y },
      boundsStart: bounds,
      starts,
    }
  }

  const handleDragMove = (event: KonvaEventObject<DragEvent>, element: DesignElement) => {
    const session = dragRef.current
    if (!session) return
    const raw = nodeRect(element, event.target)
    const delta = { x: raw.x - session.leadStart.x, y: raw.y - session.leadStart.y }
    const moved = {
      x: session.boundsStart.x + delta.x,
      y: session.boundsStart.y + delta.y,
      width: session.boundsStart.width,
      height: session.boundsStart.height,
    }
    const others = project.elements.filter((item) => !session.starts.has(item.id))
    const snapped = snapElementRect(moved, project.artboard, others, 8 / view.scale)
    const applied = { x: snapped.x - session.boundsStart.x, y: snapped.y - session.boundsStart.y }
    setGuides((previous) => (
      previous.x === snapped.guides.x && previous.y === snapped.guides.y ? previous : snapped.guides
    ))
    for (const [id, start] of session.starts) {
      const node = nodeRefs.current.get(id)
      const item = findElement(id)
      if (!node || !item) continue
      node.position(item.type === 'ellipse'
        ? { x: start.x + applied.x + item.width / 2, y: start.y + applied.y + item.height / 2 }
        : { x: start.x + applied.x, y: start.y + applied.y })
    }
  }

  const handleDragEnd = (_event: KonvaEventObject<DragEvent>, _element: DesignElement) => {
    const session = dragRef.current
    dragRef.current = null
    setGuides({})
    if (!session) return
    const patches: { id: string; patch: Partial<DesignElement> }[] = []
    for (const [id, start] of session.starts) {
      const node = nodeRefs.current.get(id)
      const item = findElement(id)
      if (!node || !item) continue
      const rect = nodeRect(item, node)
      const x = Math.round(rect.x)
      const y = Math.round(rect.y)
      if (x !== Math.round(start.x) || y !== Math.round(start.y)) patches.push({ id, patch: { x, y } })
    }
    if (patches.length > 0) onUpdateMany(patches, { history: false })
  }

  const handleTransformEnd = () => {
    const patches: { id: string; patch: Partial<DesignElement> }[] = []
    for (const id of selectedIds) {
      const node = nodeRefs.current.get(id)
      const element = findElement(id)
      if (!node || !element || element.hidden || element.locked) continue
      const scaleX = node.scaleX()
      const scaleY = node.scaleY()
      node.scaleX(1)
      node.scaleY(1)
      const width = Math.max(ELEMENT_MIN_SIZE, Math.round(element.width * scaleX))
      const height = Math.max(element.type === 'line' ? 1 : ELEMENT_MIN_SIZE, Math.round(element.height * scaleY))
      const x = element.type === 'ellipse' ? Math.round(node.x() - width / 2) : Math.round(node.x())
      const y = element.type === 'ellipse' ? Math.round(node.y() - height / 2) : Math.round(node.y())
      patches.push({
        id,
        patch: { x, y, width, height, rotation: Math.round(node.rotation() * 10) / 10 },
      })
    }
    if (patches.length > 0) onUpdateMany(patches, { history: false })
  }

  const handleStageDown = (event: KonvaEventObject<MouseEvent>) => {
    const stage = stageRef.current
    if (!stage) return
    const targetName = event.target.name?.() ?? ''
    const onEmpty = event.target === stage || targetName === 'artboard'
    if (tool === 'select') {
      if (!onEmpty) return
      const additive = event.evt.shiftKey || event.evt.metaKey || event.evt.ctrlKey
      if (!additive) onSelectionChange([])
      const point = stage.getRelativePointerPosition()
      if (!point) return
      const rect = { x: point.x, y: point.y, width: 0, height: 0 }
      marqueeRef.current = { start: { x: point.x, y: point.y }, additive, base: selectedIds }
      marqueeRectRef.current = rect
      setMarquee(rect)
      return
    }
    if (!onEmpty) return
    const point = stage.getRelativePointerPosition()
    if (!point) return
    if (tool === 'text') {
      onAddText(Math.round(point.x), Math.round(point.y))
      return
    }
    if (tool === 'image') return
    const start = { x: Math.round(point.x), y: Math.round(point.y) }
    draftStartRef.current = start
    draftRef.current = { ...start, width: 0, height: 0 }
    setDraft({ ...start, width: 0, height: 0 })
  }

  const handleStageMove = () => {
    const stage = stageRef.current
    if (!stage) return
    const point = stage.getRelativePointerPosition()
    if (!point) return
    if (marqueeRef.current) {
      const start = marqueeRef.current.start
      const rect = normalizeDraft(start.x, start.y, point.x, point.y)
      marqueeRectRef.current = rect
      setMarquee(rect)
      return
    }
    const start = draftStartRef.current
    if (!start || !drawing) return
    const rect = normalizeDraft(start.x, start.y, point.x, point.y)
    draftRef.current = rect
    setDraft(rect)
  }

  const handleWheel = (event: KonvaEventObject<WheelEvent>) => {
    event.evt.preventDefault()
    const stage = stageRef.current
    if (!stage) return
    const pointer = stage.getPointerPosition()
    if (!pointer) return
    if (event.evt.ctrlKey || event.evt.metaKey) {
      const world = {
        x: (pointer.x - view.x) / view.scale,
        y: (pointer.y - view.y) / view.scale,
      }
      const nextScale = Math.min(4, Math.max(0.05, view.scale * (event.evt.deltaY > 0 ? 0.9 : 1.1)))
      onViewChange({
        x: pointer.x - world.x * nextScale,
        y: pointer.y - world.y * nextScale,
        scale: nextScale,
      })
      return
    }
    onViewChange({
      x: view.x - event.evt.deltaX,
      y: view.y - event.evt.deltaY,
      scale: view.scale,
    })
  }

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (event.dataTransfer.files.length) onFiles(event.dataTransfer.files)
  }

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const files = Array.from(event.clipboardData.files)
    if (files.length) {
      event.preventDefault()
      const transfer = new DataTransfer()
      files.forEach((file) => transfer.items.add(file))
      onFiles(transfer.files)
    }
  }

  useImperativeHandle(ref, () => ({
    exportSelectionPng: async (selectedIds) => {
      const stage = stageRef.current
      if (!stage) throw new Error('画布尚未就绪')
      const selected = project.elements.filter((element) => selectedIds.includes(element.id))
      if (!selected.length) throw new Error('先在画布上选中元素')
      if (selected.some((element) => element.hidden)) throw new Error('选区包含隐藏元素，无法保存')
      const transformer = transformerRef.current
      const previous = { x: stage.x(), y: stage.y(), scaleX: stage.scaleX(), scaleY: stage.scaleY() }
      const selectedNodes = selected.map((element) => nodeRefs.current.get(element.id)).filter((node): node is Konva.Node => Boolean(node))
      const clientBounds = selectedNodes.reduce<{ x: number; y: number; right: number; bottom: number } | null>((current, node) => {
        const rect = node.getClientRect({ relativeTo: stage })
        const next = { x: rect.x, y: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height }
        return current
          ? { x: Math.min(current.x, next.x), y: Math.min(current.y, next.y), right: Math.max(current.right, next.right), bottom: Math.max(current.bottom, next.bottom) }
          : next
      }, null)
      if (!clientBounds || selectedNodes.length !== selected.length) throw new Error('选区内容尚未渲染')
      const visibility = new Map<string, boolean>()
      for (const element of project.elements) {
        const node = nodeRefs.current.get(element.id)
        if (node) {
          visibility.set(element.id, node.visible())
          node.visible(selectedIds.includes(element.id) && !element.hidden)
        }
      }
      const overlays = stage.find('.canvas-export-overlay')
      const overlayVisibility = overlays.map((node) => node.visible())
      const board = stage.findOne('.artboard')
      const boardWasVisible = board?.visible() ?? false
      const transformerWasVisible = transformer?.visible() ?? false
      board?.visible(false)
      transformer?.visible(false)
      overlays.forEach((node) => node.visible(false))
      stage.scale({ x: 1, y: 1 })
      stage.position({ x: 0, y: 0 })
      stage.batchDraw()
      try {
        const x = Math.max(0, clientBounds.x)
        const y = Math.max(0, clientBounds.y)
        const right = Math.min(project.artboard.width, clientBounds.right)
        const bottom = Math.min(project.artboard.height, clientBounds.bottom)
        if (right <= x || bottom <= y) throw new Error('选中内容位于画布之外')
        return stage.toDataURL({ x, y, width: right - x, height: bottom - y, pixelRatio: 1, mimeType: 'image/png' })
      } finally {
        for (const [id, visible] of visibility) nodeRefs.current.get(id)?.visible(visible)
        overlays.forEach((node, index) => node.visible(overlayVisibility[index] ?? true))
        board?.visible(boardWasVisible)
        stage.scale({ x: previous.scaleX, y: previous.scaleY })
        stage.position({ x: previous.x, y: previous.y })
        transformer?.visible(transformerWasVisible)
        stage.batchDraw()
      }
    },
    exportPng: async () => {
      const stage = stageRef.current
      if (!stage) throw new Error('画布尚未就绪')
      const transformer = transformerRef.current
      const previous = { x: stage.x(), y: stage.y(), scaleX: stage.scaleX(), scaleY: stage.scaleY() }
      const transformerWasVisible = transformer?.visible() ?? false
      const fit = computeFitView(project.artboard, width, height, 0)
      transformer?.visible(false)
      stage.scale({ x: fit.scale, y: fit.scale })
      stage.position({ x: fit.x, y: fit.y })
      stage.batchDraw()
      await nextFrame()
      try {
        return stage.toDataURL({
          x: fit.x,
          y: fit.y,
          width: project.artboard.width * fit.scale,
          height: project.artboard.height * fit.scale,
          pixelRatio: 1 / fit.scale,
          mimeType: 'image/png',
        })
      } finally {
        stage.scale({ x: previous.scaleX, y: previous.scaleY })
        stage.position({ x: previous.x, y: previous.y })
        transformer?.visible(transformerWasVisible)
        stage.batchDraw()
        await nextFrame()
      }
    },
  }), [project.artboard, project.elements, width, height])

  const editingElement = editingId ? findElement(editingId) : undefined
  const cursorClass = tool === 'pan'
    ? 'cursor-grab active:cursor-grabbing'
    : tool === 'select'
      ? 'cursor-default'
      : 'cursor-crosshair'

  const boardGradient = konvaGradientFor(project.artboard.gradient, project.artboard.width, project.artboard.height)

  return (
    <div
      className={`absolute inset-0 touch-none outline-none ${cursorClass}`}
      tabIndex={0}
      role="application"
      aria-label="设计画布"
      data-design-stage="true"
      onDrop={handleDrop}
      onDragOver={(event) => event.preventDefault()}
      onPaste={handlePaste}
    >
      <Stage
        ref={stageRef}
        width={width}
        height={height}
        x={view.x}
        y={view.y}
        scaleX={view.scale}
        scaleY={view.scale}
        draggable={tool === 'pan'}
        onDragEnd={(event) => onViewChange({ x: event.target.x(), y: event.target.y(), scale: view.scale })}
        onMouseDown={handleStageDown}
        onMouseMove={handleStageMove}
        onWheel={handleWheel}
      >
        <Layer>
          <Rect
            name="artboard"
            x={0}
            y={0}
            width={project.artboard.width}
            height={project.artboard.height}
            {...(boardGradient
              ? {
                  fillPriority: 'linear-gradient',
                  fillLinearGradientStartPoint: boardGradient.start,
                  fillLinearGradientEndPoint: boardGradient.end,
                  fillLinearGradientColorStops: boardGradient.colorStops,
                }
              : { fill: project.artboard.background })}
            shadowColor={DESIGN_BOARD_SHADOW}
            shadowBlur={36}
            shadowOffsetY={18}
            shadowOpacity={0.7}
          />
          <Group clipX={0} clipY={0} clipWidth={project.artboard.width} clipHeight={project.artboard.height}>
            {project.elements.map((element) => (
              <CanvasElementNode
                key={element.id}
                element={element}
                images={images}
                editingId={editingId}
                selectable={tool === 'select'}
                registerNode={registerNode}
                onPointerDown={handlePointerDown}
                onDragStart={handleDragStart}
                onDragMove={handleDragMove}
                onDragEnd={handleDragEnd}
                onDoubleClick={startEditing}
              />
            ))}
          </Group>

          {guides.x !== undefined && (
            <Line
              name="canvas-export-overlay"
              points={[guides.x, 0, guides.x, project.artboard.height]}
              stroke={DESIGN_GUIDE_COLOR}
              strokeWidth={1 / view.scale}
              dash={[8 / view.scale, 6 / view.scale]}
              listening={false}
            />
          )}
          {guides.y !== undefined && (
            <Line
              name="canvas-export-overlay"
              points={[0, guides.y, project.artboard.width, guides.y]}
              stroke={DESIGN_GUIDE_COLOR}
              strokeWidth={1 / view.scale}
              dash={[8 / view.scale, 6 / view.scale]}
              listening={false}
            />
          )}

          {draft && tool !== 'text' && tool !== 'image' && tool !== 'select' && (
            tool === 'ellipse' ? (
              <Ellipse
                name="canvas-export-overlay"
                x={draft.x + draft.width / 2}
                y={draft.y + draft.height / 2}
                radiusX={draft.width / 2}
                radiusY={draft.height / 2}
                fill={DESIGN_DRAFT_FILL}
                stroke={DESIGN_SELECTION_COLOR}
                strokeWidth={1 / view.scale}
                dash={[6 / view.scale, 4 / view.scale]}
                listening={false}
              />
            ) : tool === 'line' ? (
              <Line
                name="canvas-export-overlay"
                points={[draft.x, draft.y, draft.x + draft.width, draft.y]}
                stroke={DESIGN_SELECTION_COLOR}
                strokeWidth={2 / view.scale}
                listening={false}
              />
            ) : (
              <Rect
                name="canvas-export-overlay"
                x={draft.x}
                y={draft.y}
                width={draft.width}
                height={draft.height}
                fill={DESIGN_DRAFT_FILL}
                stroke={DESIGN_SELECTION_COLOR}
                strokeWidth={1 / view.scale}
                dash={[6 / view.scale, 4 / view.scale]}
                listening={false}
              />
            )
          )}

          {marquee && (
            <Rect
              name="canvas-export-overlay"
              x={marquee.x}
              y={marquee.y}
              width={marquee.width}
              height={marquee.height}
              fill={DESIGN_DRAFT_FILL}
              stroke={DESIGN_SELECTION_COLOR}
              strokeWidth={1 / view.scale}
              dash={[4 / view.scale, 4 / view.scale]}
              listening={false}
            />
          )}

          <Transformer
            ref={transformerRef}
            rotateEnabled
            flipEnabled={false}
            keepRatio={false}
            anchorSize={8}
            anchorCornerRadius={4}
            anchorFill={DESIGN_ANCHOR_FILL}
            anchorStroke={DESIGN_ANCHOR_STROKE}
            borderStroke={DESIGN_SELECTION_COLOR}
            borderStrokeWidth={1.5}
            padding={2}
            boundBoxFunc={(oldBox, nextBox) => (
              nextBox.width < ELEMENT_MIN_SIZE || nextBox.height < ELEMENT_MIN_SIZE ? oldBox : nextBox
            )}
            onTransformStart={onBeginHistory}
            onTransformEnd={handleTransformEnd}
            visible={false}
          />
        </Layer>
      </Stage>

      {editingId && editingElement?.type === 'text' && editBox && (
        <textarea
          ref={textareaRef}
          value={editingText}
          onChange={(event) => setEditingText(event.target.value)}
          onBlur={commitEditing}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Escape') {
              event.preventDefault()
              cancelEditingRef.current = true
              setEditingId(null)
            }
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault()
              commitEditing()
            }
          }}
          aria-label="编辑画布文字"
          className="absolute z-20 resize-none overflow-hidden rounded-sm ring-1 ring-link/60 bg-transparent p-0 outline-none"
          style={{
            left: editBox.x,
            top: editBox.y,
            width: editBox.width,
            height: editBox.height,
            color: editingElement.color,
            fontFamily: CANVAS_FONT_STACKS[editingElement.fontFamily],
            fontSize: editingElement.fontSize * view.scale,
            fontWeight: editingElement.fontWeight,
            lineHeight: editingElement.lineHeight,
            letterSpacing: editingElement.letterSpacing * view.scale,
            textAlign: editingElement.align,
            background: project.artboard.background,
            transform: editingElement.rotation ? `rotate(${editingElement.rotation}deg)` : undefined,
            transformOrigin: 'left top',
          }}
        />
      )}
    </div>
  )
})
