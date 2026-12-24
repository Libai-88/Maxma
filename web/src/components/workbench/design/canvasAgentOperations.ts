/**
 * 设计画布的 Agent 操作模型：纯函数、单事务、可单测。
 *
 * 这里只改项目数据结构，不碰 React/Konva/IndexedDB。图片资源由 bridge 先落成
 * DesignAsset，再以 `asset` 字段注入 add_image；这样撤销栈仍只保存元数据。
 */
import { generateUUID } from '@/utils/env'
import type {
  CanvasFontFamily,
  CanvasFontWeight,
  CanvasGradient,
  CanvasImageFit,
  CanvasShadow,
  CanvasTextAlign,
  DesignAsset,
  DesignElement,
  DesignProject,
} from '@/types/designCanvas'
import { alignSelectionPatch, distributePatches, type AlignTarget, type DistributeAxis } from './canvasSelection'
import {
  ARTBOARD_PRESETS,
  ELEMENT_MIN_SIZE,
  createImageElement,
  createShapeElement,
  createTextElement,
  normalizeDesignProject,
  normalizeGradient,
  normalizeShadow,
  reorderElements,
} from './canvasModel'

const MAX_OPERATIONS = 60
const MAX_ELEMENTS = 200
const MAX_TEXT_LENGTH = 20_000
const MAX_NAME_LENGTH = 80

const FONT_WEIGHTS: readonly CanvasFontWeight[] = [400, 500, 600, 700]
const FONT_FAMILIES: readonly CanvasFontFamily[] = ['sans', 'serif', 'mono']
const TEXT_ALIGNS: readonly CanvasTextAlign[] = ['left', 'center', 'right']
const IMAGE_FITS: readonly CanvasImageFit[] = ['cover', 'contain']
const SHAPES = ['rect', 'ellipse', 'line'] as const

/** 回执文案用的中文标签，与检查器按钮一致。 */
const ALIGN_LABELS: Record<'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom', string> = {
  left: '左边缘',
  hcenter: '水平中线',
  right: '右边缘',
  top: '上边缘',
  vcenter: '垂直中线',
  bottom: '下边缘',
}

type ShapeType = (typeof SHAPES)[number]

export type CanvasAgentOperation =
  | { op: 'rename'; name: string }
  | { op: 'preset'; preset: string }
  | { op: 'artboard'; width?: number; height?: number; background?: string; gradient?: CanvasGradient | null }
  | {
      op: 'add_text'
      text: string
      x?: number
      y?: number
      width?: number
      height?: number
      name?: string
      fontSize?: number
      fontWeight?: CanvasFontWeight
      fontFamily?: CanvasFontFamily
      color?: string
      align?: CanvasTextAlign
      lineHeight?: number
      letterSpacing?: number
      rotation?: number
      opacity?: number
    }
  | {
      op: 'add_shape'
      shape: ShapeType
      x?: number
      y?: number
      width?: number
      height?: number
      name?: string
      fill?: string
      stroke?: string
      strokeWidth?: number
      radius?: number
      rotation?: number
      opacity?: number
      gradient?: CanvasGradient
      shadow?: CanvasShadow
    }
  | {
      op: 'add_image'
      /** bridge 注入：图片已落成 IndexedDB 资源。 */
      asset?: DesignAsset
      x?: number
      y?: number
      width?: number
      height?: number
      name?: string
      fit?: CanvasImageFit
      radius?: number
      rotation?: number
      opacity?: number
      shadow?: CanvasShadow
      materialId?: string
    }
  | { op: 'update'; id: string; patch: Record<string, unknown> }
  | { op: 'remove'; id: string }
  | { op: 'duplicate'; id: string }
  | { op: 'reorder'; id: string; direction: 'up' | 'down' }
  | { op: 'select'; id?: string | string[] | null; ids?: string[] }
  | { op: 'group'; ids?: string[] }
  | { op: 'ungroup'; ids?: string[] }
  /** 元素间对齐：参考系是选区包围盒，不是画板。 */
  | { op: 'align'; target: AlignTarget; ids?: string[] }
  /** 等距分布：至少 3 个元素，首尾不动。 */
  | { op: 'distribute'; axis: DistributeAxis; ids?: string[] }
  | { op: 'clear' }
  | { op: 'undo' }
  | { op: 'redo' }

export interface CanvasAgentApplyResult {
  project: DesignProject
  changed: boolean
  /** 恰好选中一个时是它，否则 null（与前端 controller.selectedId 同语义）。 */
  selectedId: string | null
  /** 完整选区，可能为空、一个或多个。 */
  selectedIds: string[]
  addedIds: string[]
  changedIds: string[]
  removedIds: string[]
  messages: string[]
  history: boolean
}

export interface CanvasAgentElementSummary {
  id: string
  type: DesignElement['type']
  name: string
  x: number
  y: number
  width: number
  height: number
  rotation: number
  opacity: number
  locked: boolean
  hidden: boolean
  [key: string]: unknown
}

export interface CanvasAgentProjectSummary {
  name: string
  artboard: DesignProject['artboard']
  elementCount: number
  elements: CanvasAgentElementSummary[]
  selectedId: string | null
  selectedIds: string[]
  updatedAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readString(value: unknown, fallback: string, maxLength: number): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLength) : fallback
}

function readNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function readColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  return value.trim().slice(0, 40) || fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function clampElementBox(
  element: DesignElement,
  artboard: DesignProject['artboard'],
): DesignElement {
  const width = clamp(Math.round(element.width), ELEMENT_MIN_SIZE, artboard.width)
  const height = clamp(
    Math.round(element.height),
    element.type === 'line' ? 1 : ELEMENT_MIN_SIZE,
    artboard.height,
  )
  return {
    ...element,
    width,
    height,
    x: Math.round(clamp(element.x, 0, Math.max(0, artboard.width - width))),
    y: Math.round(clamp(element.y, 0, Math.max(0, artboard.height - height))),
  }
}

function findElement(project: DesignProject, id: string): DesignElement {
  const element = project.elements.find((item) => item.id === id)
  if (!element) throw new Error(`找不到元素 ${id}`)
  return element
}

function applyTextSize(
  element: DesignElement,
  artboard: DesignProject['artboard'],
  op: Record<string, unknown>,
): DesignElement {
  const fallbackWidth = Math.min(720, Math.round(artboard.width * 0.86))
  const width = clamp(Math.round(readNumber(op.width, fallbackWidth)), ELEMENT_MIN_SIZE, artboard.width)
  const fallbackHeight = Math.min(220, Math.round(artboard.height * 0.2))
  const height = clamp(Math.round(readNumber(op.height, fallbackHeight)), ELEMENT_MIN_SIZE, artboard.height)
  return {
    ...element,
    width,
    height,
    x: Math.round(readNumber(op.x, artboard.width * 0.07)),
    y: Math.round(readNumber(op.y, artboard.height * 0.09)),
    rotation: readNumber(op.rotation, 0),
    opacity: clamp(readNumber(op.opacity, 1), 0, 1),
  }
}

function appendElement(
  project: DesignProject,
  element: DesignElement,
  addedIds: string[],
): DesignProject {
  if (project.elements.length >= MAX_ELEMENTS) {
    throw new Error(`画布元素超过上限 ${MAX_ELEMENTS}`)
  }
  addedIds.push(element.id)
  return { ...project, elements: [...project.elements, element] }
}

/** 把 Agent 操作应用到项目快照；一个 operations 数组只产生一次撤销记录。 */
export function applyDesignOperations(
  source: DesignProject,
  operations: readonly CanvasAgentOperation[],
  currentSelectedId: string | null = null,
  currentSelectedIds: readonly string[] = [],
): CanvasAgentApplyResult {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error('operations 不能为空')
  }
  if (operations.length > MAX_OPERATIONS) {
    throw new Error(`一次最多提交 ${MAX_OPERATIONS} 个操作`)
  }

  let project = source
  let selectedIds = currentSelectedIds.length > 0
    ? [...currentSelectedIds]
    : currentSelectedId
      ? [currentSelectedId]
      : []
  let changed = false
  const addedIds: string[] = []
  const changedIds: string[] = []
  const removedIds: string[] = []
  const messages: string[] = []

  /** 取本次操作的作用对象：显式 ids 优先，否则用当前选区。 */
  const resolveTargets = (
    current: DesignProject,
    raw: Record<string, unknown>,
    fallback: readonly string[],
  ): DesignElement[] => {
    const rawIds = (raw as { ids?: unknown }).ids
    const requested = Array.isArray(rawIds)
      ? rawIds.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 128))
      : [...fallback]
    if (requested.length === 0) return []
    return current.elements.filter((element) => requested.includes(element.id))
  }

  for (const raw of operations) {
    if (!isRecord(raw) || typeof raw.op !== 'string') throw new Error('operation 必须是带 op 的对象')
    const op = raw.op

    if (op === 'rename') {
      const name = readString(raw.name, '', MAX_NAME_LENGTH)
      if (!name) throw new Error('rename 需要非空 name')
      project = { ...project, name }
      changed = true
      changedIds.push('project')
      continue
    }

    if (op === 'preset') {
      const key = readString(raw.preset, '', 80)
      const preset = ARTBOARD_PRESETS.find((item) => item.id === key || item.label === key)
      if (!preset) throw new Error(`未知画板预设 ${key}`)
      project = {
        ...project,
        artboard: { ...project.artboard, width: preset.width, height: preset.height },
      }
      changed = true
      changedIds.push('artboard')
      messages.push(`画板切换为 ${preset.label} ${preset.width}×${preset.height}`)
      continue
    }

    if (op === 'artboard') {
      const width = clamp(Math.round(readNumber(raw.width, project.artboard.width)), 64, 4096)
      const height = clamp(Math.round(readNumber(raw.height, project.artboard.height)), 64, 4096)
      const background = readColor(raw.background, project.artboard.background)
      // 未传 gradient 时沿用旧值；显式传 null 才是清掉。
      const gradient = raw.gradient === undefined
        ? project.artboard.gradient
        : normalizeGradient(raw.gradient)
      project = {
        ...project,
        artboard: { width, height, background, ...(gradient ? { gradient } : {}) },
      }
      changed = true
      changedIds.push('artboard')
      continue
    }

    if (op === 'add_text') {
      const text = readString(raw.text, '', MAX_TEXT_LENGTH)
      if (!text) throw new Error('add_text 需要非空 text')
      const base = createTextElement(
        readNumber(raw.x, project.artboard.width * 0.07),
        readNumber(raw.y, project.artboard.height * 0.09),
        project.elements,
      )
      const sized = applyTextSize(base, project.artboard, raw)
      const element: DesignElement = {
        ...sized,
        type: 'text',
        text,
        name: readString(raw.name, base.name, MAX_NAME_LENGTH),
        fontSize: clamp(readNumber(raw.fontSize, base.fontSize), 6, 600),
        fontWeight: FONT_WEIGHTS.includes(raw.fontWeight as CanvasFontWeight)
          ? raw.fontWeight as CanvasFontWeight
          : base.fontWeight,
        fontFamily: FONT_FAMILIES.includes(raw.fontFamily as CanvasFontFamily)
          ? raw.fontFamily as CanvasFontFamily
          : base.fontFamily,
        color: readColor(raw.color, base.color),
        align: TEXT_ALIGNS.includes(raw.align as CanvasTextAlign)
          ? raw.align as CanvasTextAlign
          : base.align,
        lineHeight: clamp(readNumber(raw.lineHeight, base.lineHeight), 0.6, 4),
        letterSpacing: clamp(readNumber(raw.letterSpacing, base.letterSpacing), -20, 120),
      }
      project = appendElement(project, clampElementBox(element, project.artboard), addedIds)
      selectedIds = [element.id]
      changed = true
      continue
    }

    if (op === 'add_shape') {
      const shape = SHAPES.includes(raw.shape as ShapeType) ? raw.shape as ShapeType : null
      if (!shape) throw new Error('add_shape 的 shape 必须是 rect/ellipse/line')
      const fallbackWidth = Math.min(320, Math.round(project.artboard.width * 0.42))
      const fallbackHeight = shape === 'line' ? 4 : Math.min(220, Math.round(project.artboard.height * 0.24))
      const base = createShapeElement(
        shape,
        readNumber(raw.x, project.artboard.width * 0.08),
        readNumber(raw.y, project.artboard.height * 0.12),
        readNumber(raw.width, fallbackWidth),
        readNumber(raw.height, fallbackHeight),
        project.elements,
      )
      const gradient = normalizeGradient(raw.gradient)
      const shadow = normalizeShadow(raw.shadow)
      const element: DesignElement = {
        ...base,
        type: shape,
        name: readString(raw.name, base.name, MAX_NAME_LENGTH),
        fill: readColor(raw.fill, base.fill),
        stroke: readColor(raw.stroke, base.stroke),
        strokeWidth: clamp(readNumber(raw.strokeWidth, base.strokeWidth), 0, 240),
        radius: shape === 'rect' ? clamp(readNumber(raw.radius, base.radius), 0, 4096) : 0,
        rotation: readNumber(raw.rotation, 0),
        opacity: clamp(readNumber(raw.opacity, 1), 0, 1),
        ...(gradient ? { gradient } : {}),
        ...(shadow ? { shadow } : {}),
      }
      project = appendElement(project, clampElementBox(element, project.artboard), addedIds)
      selectedIds = [element.id]
      changed = true
      continue
    }

    if (op === 'add_image') {
      const assetRaw = raw.asset
      if (
        !isRecord(assetRaw)
        || typeof assetRaw.id !== 'string'
        || typeof assetRaw.name !== 'string'
        || typeof assetRaw.width !== 'number'
        || typeof assetRaw.height !== 'number'
        || typeof assetRaw.dataUrl !== 'string'
      ) {
        throw new Error('add_image 缺少已落盘的图片 asset')
      }
      const asset = assetRaw as unknown as DesignAsset
      const base = createImageElement(asset, project.artboard, project.elements)
      const requestedWidth = raw.width === undefined ? undefined : Math.round(readNumber(raw.width, base.width))
      const requestedHeight = raw.height === undefined ? undefined : Math.round(readNumber(raw.height, base.height))
      let width = requestedWidth ?? base.width
      let height = requestedHeight ?? base.height
      if (requestedWidth !== undefined && requestedHeight === undefined) {
        height = Math.round((requestedWidth * asset.height) / Math.max(1, asset.width))
      } else if (requestedHeight !== undefined && requestedWidth === undefined) {
        width = Math.round((requestedHeight * asset.width) / Math.max(1, asset.height))
      }
      const shadow = normalizeShadow(raw.shadow)
      const element: DesignElement = {
        ...base,
        width,
        height,
        x: Math.round(readNumber(raw.x, base.x)),
        y: Math.round(readNumber(raw.y, base.y)),
        name: readString(raw.name, base.name, MAX_NAME_LENGTH),
        fit: IMAGE_FITS.includes(raw.fit as CanvasImageFit) ? raw.fit as CanvasImageFit : base.fit,
        radius: clamp(readNumber(raw.radius, base.radius), 0, 4096),
        ...(typeof raw.materialId === 'string' && raw.materialId.trim()
          ? { materialId: raw.materialId.trim().slice(0, 160) }
          : {}),
        rotation: readNumber(raw.rotation, 0),
        opacity: clamp(readNumber(raw.opacity, 1), 0, 1),
        ...(shadow ? { shadow } : {}),
      }
      project = appendElement(project, clampElementBox(element, project.artboard), addedIds)
      selectedIds = [element.id]
      changed = true
      continue
    }

    if (op === 'update') {
      const id = readString(raw.id, '', 128)
      if (!id) throw new Error('update 需要 id')
      const patch = raw.patch
      if (!isRecord(patch)) throw new Error('update 的 patch 必须是对象')
      const target = findElement(project, id)
      if (patch.type !== undefined && patch.type !== target.type) {
        throw new Error('update 不允许改变元素 type')
      }
      project = {
        ...project,
        elements: project.elements.map((item) => (
          item.id === id ? { ...item, ...patch, id, type: target.type } as DesignElement : item
        )),
      }
      changed = true
      changedIds.push(id)
      continue
    }

    if (op === 'remove') {
      const id = readString(raw.id, '', 128)
      if (!id) throw new Error('remove 需要 id')
      findElement(project, id)
      project = { ...project, elements: project.elements.filter((item) => item.id !== id) }
      removedIds.push(id)
      selectedIds = selectedIds.filter((item) => item !== id)
      changed = true
      continue
    }

    if (op === 'duplicate') {
      const id = readString(raw.id, '', 128)
      if (!id) throw new Error('duplicate 需要 id')
      const source = findElement(project, id)
      const copy: DesignElement = {
        ...source,
        id: generateUUID(),
        name: `${source.name.slice(0, 74)} 副本`,
        x: source.x + 24,
        y: source.y + 24,
      }
      project = appendElement(project, copy, addedIds)
      selectedIds = [copy.id]
      changed = true
      continue
    }

    if (op === 'reorder') {
      const id = readString(raw.id, '', 128)
      const direction = raw.direction === 'down' ? 'down' : raw.direction === 'up' ? 'up' : null
      if (!id || !direction) throw new Error('reorder 需要 id 与 direction(up/down)')
      findElement(project, id)
      project = { ...project, elements: reorderElements(project.elements, id, direction) }
      changed = true
      changedIds.push(id)
      continue
    }

    if (op === 'select') {
      // 兼容两种写法：`id` 单个（可为 null 清空）与 `ids` 数组。
      const rawIds = (raw as { ids?: unknown }).ids
      const single = (raw as { id?: unknown }).id
      const list = Array.isArray(rawIds)
        ? rawIds
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim().slice(0, 128))
        : single === null
          ? []
          : Array.isArray(single)
            ? single.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 128))
            : typeof single === 'string' && single.trim()
              ? [single.trim().slice(0, 128)]
              : []
      for (const id of list) findElement(project, id)
      selectedIds = list
      continue
    }

    if (op === 'group') {
      const rawIds = (raw as { ids?: unknown }).ids
      const requested = Array.isArray(rawIds)
        ? rawIds.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 128))
        : [...selectedIds]
      if (requested.length < 2) throw new Error('group 至少需要选中 2 个元素')
      for (const id of requested) findElement(project, id)
      const groupId = `group-${generateUUID()}`
      const picked = new Set(requested)
      project = {
        ...project,
        elements: project.elements.map((item) => (
          picked.has(item.id) ? { ...item, groupId } : item
        )),
      }
      selectedIds = requested
      changed = true
      for (const id of requested) changedIds.push(id)
      messages.push(`已把 ${requested.length} 个元素成组`)
      continue
    }

    if (op === 'ungroup') {
      const rawIds = (raw as { ids?: unknown }).ids
      const requested = Array.isArray(rawIds)
        ? rawIds.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 128))
        : [...selectedIds]
      if (requested.length === 0) throw new Error('ungroup 需要指定元素')
      // 传组里任一成员即解整组：先收集这些元素所属的组标签。
      const groups = new Set<string>()
      for (const id of requested) {
        const element = findElement(project, id)
        if (element.groupId) groups.add(element.groupId)
      }
      if (groups.size === 0) throw new Error('ungroup 的选区里没有成组的元素')
      project = {
        ...project,
        elements: project.elements.map((item) => {
          if (!item.groupId || !groups.has(item.groupId)) return item
          const { groupId: _drop, ...rest } = item
          return rest as DesignElement
        }),
      }
      changed = true
      for (const id of requested) changedIds.push(id)
      messages.push(`已解散 ${groups.size} 个组`)
      continue
    }

    if (op === 'align') {
      const target = raw.target
      if (target !== 'left' && target !== 'hcenter' && target !== 'right'
        && target !== 'top' && target !== 'vcenter' && target !== 'bottom') {
        throw new Error('align 的 target 必须是 left/hcenter/right/top/vcenter/bottom')
      }
      const list = resolveTargets(project, raw, selectedIds)
      if (list.length === 0) throw new Error('align 需要至少一个元素')
      const patches = alignSelectionPatch(list, target)
      const byId = new Map(patches.map((item) => [item.id, item.patch]))
      project = {
        ...project,
        elements: project.elements.map((item) => {
          const patch = byId.get(item.id)
          return patch ? { ...item, ...patch } : item
        }),
      }
      changed = true
      for (const item of list) changedIds.push(item.id)
      messages.push(`已按${ALIGN_LABELS[target]}对齐 ${list.length} 个元素`)
      continue
    }

    if (op === 'distribute') {
      const axis = raw.axis === 'vertical' ? 'vertical' : raw.axis === 'horizontal' ? 'horizontal' : null
      if (!axis) throw new Error('distribute 的 axis 必须是 horizontal 或 vertical')
      const list = resolveTargets(project, raw, selectedIds)
      if (list.length < 3) throw new Error('distribute 至少需要 3 个元素')
      const patches = distributePatches(list, axis)
      const byId = new Map(patches.map((item) => [item.id, item.patch]))
      project = {
        ...project,
        elements: project.elements.map((item) => {
          const patch = byId.get(item.id)
          return patch ? { ...item, ...patch } : item
        }),
      }
      changed = true
      for (const patch of patches) changedIds.push(patch.id)
      messages.push(`已${axis === 'horizontal' ? '水平' : '垂直'}等距分布 ${list.length} 个元素`)
      continue
    }

    if (op === 'clear') {
      for (const item of project.elements) removedIds.push(item.id)
      project = { ...project, elements: [] }
      selectedIds = []
      changed = true
      continue
    }

    if (op === 'undo' || op === 'redo') {
      throw new Error(`${op} 不能和其他操作混在一次 canvas_apply 中`)
    }

    throw new Error(`未知 operation ${op}`)
  }

  const normalized = normalizeDesignProject({ ...project, updatedAt: Date.now() })
  if (normalized.elements.length !== project.elements.length) {
    messages.push('部分元素被归一化丢弃（缺少图片资源或元素数量超过上限）')
  }
  const normalizedSelection = selectedIds.filter((id) => normalized.elements.some((item) => item.id === id))
  return {
    project: normalized,
    changed,
    selectedId: normalizedSelection.length === 1 ? normalizedSelection[0]! : null,
    selectedIds: normalizedSelection,
    addedIds,
    changedIds,
    removedIds,
    messages,
    history: changed,
  }
}

function textPreview(text: string): string {
  return text.length > 320 ? `${text.slice(0, 320)}…` : text
}

/** 给模型读的状态：保留定位/编辑所需字段，长文本只给预览。 */
export function summarizeDesignProject(
  project: DesignProject,
  selectedId: string | null = null,
  selectedIds: readonly string[] = [],
): CanvasAgentProjectSummary {
  const elements: CanvasAgentElementSummary[] = project.elements.map((element) => {
    const base = {
      id: element.id,
      type: element.type,
      name: element.name,
      x: Math.round(element.x),
      y: Math.round(element.y),
      width: Math.round(element.width),
      height: Math.round(element.height),
      rotation: element.rotation,
      opacity: element.opacity,
      locked: element.locked,
      hidden: element.hidden,
      ...(element.groupId ? { groupId: element.groupId } : {}),
    }
    if (element.type === 'text') {
      return {
        ...base,
        text: textPreview(element.text),
        fontSize: element.fontSize,
        fontWeight: element.fontWeight,
        fontFamily: element.fontFamily,
        color: element.color,
        align: element.align,
        lineHeight: element.lineHeight,
        letterSpacing: element.letterSpacing,
      }
    }
    if (element.type === 'image') {
      return {
        ...base,
        assetId: element.assetId,
        ...(element.materialId ? { materialId: element.materialId } : {}),
        alt: element.alt,
        fit: element.fit,
        radius: element.radius,
        ...(element.shadow ? { shadow: element.shadow } : {}),
      }
    }
    return {
      ...base,
      fill: element.fill,
      stroke: element.stroke,
      strokeWidth: element.strokeWidth,
      radius: element.radius,
      ...(element.gradient ? { gradient: element.gradient } : {}),
      ...(element.shadow ? { shadow: element.shadow } : {}),
    }
  })
  return {
    name: project.name,
    artboard: project.artboard,
    elementCount: elements.length,
    elements,
    selectedId,
    selectedIds: selectedIds.length > 0
      ? [...selectedIds]
      : selectedId
        ? [selectedId]
        : [],
    updatedAt: project.updatedAt,
  }
}

export function normalizeAgentOperations(value: unknown): CanvasAgentOperation[] {
  if (!Array.isArray(value)) throw new Error('operations 必须是数组')
  return value as CanvasAgentOperation[]
}
