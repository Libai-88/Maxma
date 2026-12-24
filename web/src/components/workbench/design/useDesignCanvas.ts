/**
 * 单个设计画布的 React 状态所有者：加载、撤销栈、按会话投影与防抖落盘。
 * 图片资源由 CanvasPane 通过 designCanvasStorage 单独管理。
 *
 * 选择态唯一真源是 `selectedIds: string[]`；`selectedId` 只是「恰好选中一个」
 * 的派生值，多选时是 `null`。收窄成这个语义是刻意的：多选时检查器必须显示
 * 聚合面板，而不是静默只改最后一个元素。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import type { ArtboardPreset, CanvasGradient, DesignAsset, DesignElement, DesignProject } from '@/types/designCanvas'
import {
  createDefaultProject,
  createImageElement,
  createShapeElement,
  createTextElement,
  presetProjectArtboard,
  pruneGroups,
  reorderElements,
} from './canvasModel'
import {
  alignPatch,
  alignSelectionPatch,
  distributePatches,
  expandSelection,
  stripGroup,
  toggleSelection,
  type AlignTarget,
  type DistributeAxis,
} from './canvasSelection'
import { isCanvasSessionDeleted, loadDesignProject, saveDesignProject, subscribeCanvasDeletion } from './designCanvasStorage'

const MAX_HISTORY = 30
const projectCache = new Map<string, DesignProject>()

export type DesignElementPatch = Partial<DesignElement>

interface HistoryState {
  undo: DesignProject[]
  redo: DesignProject[]
}

export interface DesignCanvasController {
  project: DesignProject | null
  projectKey: string
  loading: boolean
  /** 唯一真源：可能为空、一个或多个。 */
  selectedIds: string[]
  /** 派生值：恰好选中一个时是它，否则 `null`。 */
  selectedId: string | null
  canUndo: boolean
  canRedo: boolean
  select: (id: string | null) => void
  selectMany: (ids: readonly string[]) => void
  toggleSelected: (id: string) => void
  setProjectName: (name: string, options?: { history?: boolean }) => void
  applyPreset: (preset: ArtboardPreset) => void
  setArtboardSize: (width: number, height: number) => void
  setArtboardBackground: (color: string) => void
  setArtboardGradient: (gradient: CanvasGradient | undefined) => void
  addTextAt: (x: number, y: number) => DesignElement | null
  addShape: (type: 'rect' | 'ellipse' | 'line', x: number, y: number, width: number, height: number) => DesignElement | null
  addImage: (asset: DesignAsset, materialId?: string) => DesignElement | null
  addCardText: (text: string, title: string) => DesignElement | null
  updateElement: (id: string, patch: DesignElementPatch, options?: { history?: boolean }) => void
  updateMany: (patches: readonly { id: string; patch: DesignElementPatch }[], options?: { history?: boolean }) => void
  replaceElementImage: (id: string, asset: DesignAsset) => void
  removeElement: (id: string) => void
  removeSelected: () => void
  duplicateElement: (id: string) => void
  duplicateSelection: () => void
  reorder: (id: string, direction: 'up' | 'down') => void
  /** 成组：选区内至少两个元素。 */
  groupSelection: () => void
  /** 解组：对选区里的每个组标签逐一剥掉。 */
  ungroupSelection: () => void
  /** 对齐画板（多选时逐个元素各算一次）。 */
  alignSelection: (target: AlignTarget) => void
  /** 元素间对齐：对齐到选区包围盒的边或中线。 */
  alignSelectionToEachOther: (target: AlignTarget) => void
  /** 等距分布：至少三个元素，只动中间的。 */
  distributeSelection: (axis: DistributeAxis) => void
  /** Agent 批量操作入口：一次 recipe 只压一条撤销记录。 */
  commitProject: (
    recipe: (current: DesignProject) => DesignProject | null,
    options?: { history?: boolean; preserveTimestamp?: boolean },
  ) => DesignProject | null
  beginHistory: () => void
  undo: () => void
  redo: () => void
  reset: () => void
}

export function useDesignCanvas(sessionId: string | undefined): DesignCanvasController {
  const key = sessionId ?? 'global'
  const [project, setProject] = useState<DesignProject | null>(null)
  const [projectKey, setProjectKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [history, setHistory] = useState<HistoryState>({ undo: [], redo: [] })
  const projectRef = useRef<DesignProject | null>(null)
  const keyRef = useRef<string>('')
  const selectedRef = useRef<string[]>([])

  useEffect(() => {
    selectedRef.current = selectedIds
  }, [selectedIds])

  const publish = useCallback((next: DesignProject) => {
    projectRef.current = next
    if (keyRef.current === 'global') projectCache.set(keyRef.current, next)
    setProject(next)
  }, [])

  useEffect(() => {
    const previousKey = keyRef.current
    const previousProject = projectRef.current
    if (previousKey && previousKey !== key && previousProject) {
      void saveDesignProject(previousKey, previousProject)
    }
    keyRef.current = key

    let cancelled = false
    projectRef.current = null
    setProject(null)
    setProjectKey('')
    setLoading(true)
    setSelectedIds([])
    setHistory({ undo: [], redo: [] })

    const unsubscribe = subscribeCanvasDeletion((deletedKey) => {
      projectCache.delete(deletedKey)
      if (deletedKey !== key) return
      cancelled = true
      projectRef.current = null
      selectedRef.current = []
      setProject(null)
      setProjectKey('')
      setSelectedIds([])
      setHistory({ undo: [], redo: [] })
      setLoading(false)
    })
    const cleanup = () => { cancelled = true; unsubscribe() }
    if (isCanvasSessionDeleted(key)) {
      setLoading(false)
      return cleanup
    }

    const cached = key === 'global' ? projectCache.get(key) : undefined
    if (cached) {
      projectRef.current = cached
      setProject(cached)
      setProjectKey(key)
      setLoading(false)
      return cleanup
    }

    void loadDesignProject(key).then((stored) => {
      if (cancelled) return
      const next = stored ?? createDefaultProject()
      if (key === 'global') projectCache.set(key, next)
      projectRef.current = next
      setProject(next)
      setProjectKey(key)
      setLoading(false)
    })
    return cleanup
  }, [key])

  useEffect(() => {
    if (!project || loading) return
    const timer = window.setTimeout(() => {
      if (keyRef.current === key && projectRef.current === project) void saveDesignProject(key, project)
    }, 420)
    return () => window.clearTimeout(timer)
  }, [project, loading, key])

  useEffect(() => {
    return () => {
      const latest = projectRef.current
      const latestKey = keyRef.current
      if (latest && latestKey) void saveDesignProject(latestKey, latest)
    }
  }, [])

  const mutate = useCallback((
    recipe: (current: DesignProject) => DesignProject | null,
    pushHistory: boolean,
    preserveTimestamp = false,
  ): DesignProject | null => {
    const current = projectRef.current
    if (!current) return null
    const produced = recipe(current)
    if (!produced || produced === current) return null
    const next = preserveTimestamp ? produced : {
      ...produced,
      updatedAt: Math.max(Date.now(), current.updatedAt + 1),
    }
    if (pushHistory) {
      setHistory((state) => ({
        undo: [...state.undo.slice(-(MAX_HISTORY - 1)), current],
        redo: [],
      }))
    }
    publish(next)
    return next
  }, [publish])

  const beginHistory = useCallback(() => {
    const current = projectRef.current
    if (!current) return
    setHistory((state) => ({
      undo: [...state.undo.slice(-(MAX_HISTORY - 1)), current],
      redo: [],
    }))
  }, [])

  const commitProject = useCallback((
    recipe: (current: DesignProject) => DesignProject | null,
    options?: { history?: boolean; preserveTimestamp?: boolean },
  ) => mutate(recipe, options?.history !== false, options?.preserveTimestamp), [mutate])

  const select = useCallback((id: string | null) => {
    setSelectedIds(id ? [id] : [])
  }, [])

  /** 选一组 id：自动展开到完整组、去重、按文档顺序排列。 */
  const selectMany = useCallback((ids: readonly string[]) => {
    const current = projectRef.current
    if (!current || ids.length === 0) {
      setSelectedIds([])
      return
    }
    setSelectedIds(expandSelection(current.elements, ids))
  }, [])

  const toggleSelected = useCallback((id: string) => {
    const current = projectRef.current
    if (!current) return
    setSelectedIds((previous) => toggleSelection(current.elements, previous, id))
  }, [])

  const setProjectName = useCallback((name: string, options?: { history?: boolean }) => {
    const trimmed = name.trim().slice(0, 80) || '未命名设计'
    mutate((current) => (
      current.name === trimmed ? current : { ...current, name: trimmed }
    ), options?.history ?? false)
  }, [mutate])

  const applyPreset = useCallback((preset: ArtboardPreset) => {
    mutate((current) => presetProjectArtboard(current, preset), true)
  }, [mutate])

  const setArtboardSize = useCallback((width: number, height: number) => {
    mutate((current) => ({
      ...current,
      artboard: {
        ...current.artboard,
        width: Math.min(4096, Math.max(64, Math.round(width))),
        height: Math.min(4096, Math.max(64, Math.round(height))),
      },
    }), true)
  }, [mutate])

  const setArtboardBackground = useCallback((color: string) => {
    mutate((current) => ({ ...current, artboard: { ...current.artboard, background: color } }), true)
  }, [mutate])

  const setArtboardGradient = useCallback((gradient: CanvasGradient | undefined) => {
    mutate((current) => {
      const { gradient: _drop, ...rest } = current.artboard
      return {
        ...current,
        artboard: gradient ? { ...rest, gradient } : rest,
      }
    }, true)
  }, [mutate])

  const addTextAt = useCallback((x: number, y: number) => {
    const current = projectRef.current
    if (!current) return null
    const element = createTextElement(x, y, current.elements)
    element.x = Math.round(Math.min(Math.max(0, element.x), Math.max(0, current.artboard.width - element.width)))
    element.y = Math.round(Math.min(Math.max(0, element.y), Math.max(0, current.artboard.height - element.height)))
    const next = mutate((state) => ({ ...state, elements: [...state.elements, element] }), true)
    if (next) setSelectedIds([element.id])
    return next ? element : null
  }, [mutate])

  const addShape = useCallback((type: 'rect' | 'ellipse' | 'line', x: number, y: number, width: number, height: number) => {
    const current = projectRef.current
    if (!current) return null
    const element = { ...createShapeElement(type, x, y, width, height, current.elements) }
    const next = mutate((state) => ({ ...state, elements: [...state.elements, element] }), true)
    if (next) setSelectedIds([element.id])
    return next ? element : null
  }, [mutate])

  const addImage = useCallback((asset: DesignAsset, materialId?: string) => {
    const current = projectRef.current
    if (!current) return null
    const element = createImageElement(asset, current.artboard, current.elements, materialId)
    const next = mutate((state) => ({ ...state, elements: [...state.elements, element] }), true)
    if (next) setSelectedIds([element.id])
    return next ? element : null
  }, [mutate])

  const addCardText = useCallback((text: string, title: string) => {
    const current = projectRef.current
    if (!current) return null
    const base = createTextElement(
      Math.round(current.artboard.width * 0.1),
      Math.round(current.artboard.height * 0.1),
      current.elements,
    )
    const element: DesignElement = {
      ...base,
      name: title.slice(0, 80) || base.name,
      width: Math.round(current.artboard.width * 0.8),
      height: Math.round(current.artboard.height * 0.72),
      fontSize: 36,
      fontWeight: 400,
      lineHeight: 1.6,
      text: text.slice(0, 20_000),
    }
    const next = mutate((state) => ({ ...state, elements: [...state.elements, element] }), true)
    if (next) setSelectedIds([element.id])
    return next ? element : null
  }, [mutate])

  const updateElement = useCallback((id: string, patch: DesignElementPatch, options?: { history?: boolean }) => {
    mutate((current) => ({
      ...current,
      elements: current.elements.map((element) => (
        element.id === id ? ({ ...element, ...patch } as DesignElement) : element
      )),
    }), options?.history !== false)
  }, [mutate])

  /** 一次写多个元素：拖一组、多选统一改属性都走这里，只产生一条撤销记录。 */
  const updateMany = useCallback((
    patches: readonly { id: string; patch: DesignElementPatch }[],
    options?: { history?: boolean },
  ) => {
    if (patches.length === 0) return
    const byId = new Map(patches.map((item) => [item.id, item.patch]))
    mutate((current) => ({
      ...current,
      elements: current.elements.map((element) => {
        const patch = byId.get(element.id)
        return patch ? ({ ...element, ...patch } as DesignElement) : element
      }),
    }), options?.history !== false)
  }, [mutate])

  const replaceElementImage = useCallback((id: string, asset: DesignAsset) => {
    mutate((current) => ({
      ...current,
      elements: current.elements.map((element) => (
        element.id === id && element.type === 'image'
          ? { ...element, assetId: asset.id, alt: asset.name.replace(/\.[^.]+$/, '') }
          : element
      )),
    }), true)
  }, [mutate])

  const removeElement = useCallback((id: string) => {
    mutate((current) => ({
      ...current,
      elements: pruneGroups(current.elements.filter((element) => element.id !== id)),
    }), true)
    setSelectedIds((current) => current.filter((item) => item !== id))
  }, [mutate])

  const removeSelected = useCallback(() => {
    const ids = new Set(selectedRef.current)
    if (ids.size === 0) return
    mutate((current) => ({
      ...current,
      elements: pruneGroups(current.elements.filter((element) => !ids.has(element.id))),
    }), true)
    setSelectedIds([])
  }, [mutate])

  const duplicateElement = useCallback((id: string) => {
    const current = projectRef.current
    if (!current) return
    const source = current.elements.find((element) => element.id === id)
    if (!source) return
    const copy: DesignElement = {
      ...source,
      id: `${source.id}-copy-${Date.now().toString(36)}`,
      name: `${source.name} 副本`,
      x: source.x + 24,
      y: source.y + 24,
    }
    const next = mutate((state) => ({ ...state, elements: [...state.elements, copy] }), true)
    if (next) setSelectedIds([copy.id])
  }, [mutate])

  /** 复制整个选区：保持相对位置，组标签一起复制（复制品自己成为一组）。 */
  const duplicateSelection = useCallback(() => {
    const current = projectRef.current
    if (!current) return
    const ids = new Set(selectedRef.current)
    const sources = current.elements.filter((element) => ids.has(element.id))
    if (sources.length === 0) return
    const stamp = Date.now().toString(36)
    const groupRemap = new Map<string, string>()
    const copies = sources.map((source): DesignElement => {
      let groupId = source.groupId
      if (groupId) {
        if (!groupRemap.has(groupId)) groupRemap.set(groupId, `${groupId}-copy-${stamp}`)
        groupId = groupRemap.get(groupId)
      }
      return {
        ...source,
        id: `${source.id}-copy-${stamp}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${source.name} 副本`,
        x: source.x + 24,
        y: source.y + 24,
        ...(groupId ? { groupId } : {}),
      }
    })
    const next = mutate((state) => ({ ...state, elements: [...state.elements, ...copies] }), true)
    if (next) setSelectedIds(copies.map((copy) => copy.id))
  }, [mutate])

  const reorder = useCallback((id: string, direction: 'up' | 'down') => {
    mutate((current) => ({ ...current, elements: reorderElements(current.elements, id, direction) }), true)
  }, [mutate])

  const groupSelection = useCallback(() => {
    const ids = selectedRef.current
    if (ids.length < 2) return
    const groupId = `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const picked = new Set(ids)
    mutate((current) => ({
      ...current,
      elements: current.elements.map((element) => (
        picked.has(element.id) ? { ...element, groupId } : element
      )),
    }), true)
  }, [mutate])

  const ungroupSelection = useCallback(() => {
    const ids = new Set(selectedRef.current)
    if (ids.size === 0) return
    mutate((current) => ({
      ...current,
      elements: current.elements.map((element) => (
        ids.has(element.id) && element.groupId ? stripGroup(element) : element
      )),
    }), true)
  }, [mutate])

  const alignSelection = useCallback((target: AlignTarget) => {
    const current = projectRef.current
    if (!current) return
    const ids = new Set(selectedRef.current)
    if (ids.size === 0) return
    mutate((state) => ({
      ...state,
      elements: state.elements.map((element) => (
        ids.has(element.id) ? { ...element, ...alignPatch(element, state.artboard, target) } : element
      )),
    }), true)
  }, [mutate])

  const alignSelectionToEachOther = useCallback((target: AlignTarget) => {
    const current = projectRef.current
    if (!current) return
    const ids = new Set(selectedRef.current)
    const picked = current.elements.filter((element) => ids.has(element.id))
    const patches = alignSelectionPatch(picked, target)
    if (patches.length === 0) return
    const byId = new Map(patches.map((item) => [item.id, item.patch]))
    mutate((state) => ({
      ...state,
      elements: state.elements.map((element) => {
        const patch = byId.get(element.id)
        return patch ? { ...element, ...patch } : element
      }),
    }), true)
  }, [mutate])

  const distributeSelection = useCallback((axis: DistributeAxis) => {
    const current = projectRef.current
    if (!current) return
    const ids = new Set(selectedRef.current)
    const picked = current.elements.filter((element) => ids.has(element.id))
    const patches = distributePatches(picked, axis)
    if (patches.length === 0) return
    const byId = new Map(patches.map((item) => [item.id, item.patch]))
    mutate((state) => ({
      ...state,
      elements: state.elements.map((element) => {
        const patch = byId.get(element.id)
        return patch ? { ...element, ...patch } : element
      }),
    }), true)
  }, [mutate])

  /** 撤销/重做后把选择收窄到仍然存在的元素，避免悬空 id。 */
  const pruneSelection = useCallback((nextProject: DesignProject) => {
    const alive = new Set(nextProject.elements.map((element) => element.id))
    setSelectedIds((current) => {
      const kept = current.filter((id) => alive.has(id))
      return kept.length === current.length ? current : kept
    })
  }, [])

  const undo = useCallback(() => {
    setHistory((state) => {
      const previous = state.undo[state.undo.length - 1]
      const current = projectRef.current
      if (!previous || !current) return state
      publish({ ...previous, updatedAt: Math.max(Date.now(), current.updatedAt + 1) })
      pruneSelection(previous)
      return { undo: state.undo.slice(0, -1), redo: [...state.redo.slice(-(MAX_HISTORY - 1)), current] }
    })
  }, [publish, pruneSelection])

  const redo = useCallback(() => {
    setHistory((state) => {
      const nextProject = state.redo[state.redo.length - 1]
      const current = projectRef.current
      if (!nextProject || !current) return state
      publish({ ...nextProject, updatedAt: Math.max(Date.now(), current.updatedAt + 1) })
      pruneSelection(nextProject)
      return { undo: [...state.undo.slice(-(MAX_HISTORY - 1)), current], redo: state.redo.slice(0, -1) }
    })
  }, [publish, pruneSelection])

  const reset = useCallback(() => {
    mutate(() => createDefaultProject(), true)
    setSelectedIds([])
  }, [mutate])

  return {
    project,
    projectKey,
    loading,
    selectedIds,
    selectedId: selectedIds.length === 1 ? selectedIds[0]! : null,
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0,
    select,
    selectMany,
    toggleSelected,
    setProjectName,
    applyPreset,
    setArtboardSize,
    setArtboardBackground,
    setArtboardGradient,
    addTextAt,
    addShape,
    addImage,
    addCardText,
    updateElement,
    updateMany,
    replaceElementImage,
    removeElement,
    removeSelected,
    duplicateElement,
    duplicateSelection,
    reorder,
    groupSelection,
    ungroupSelection,
    alignSelection,
    alignSelectionToEachOther,
    distributeSelection,
    commitProject,
    beginHistory,
    undo,
    redo,
    reset,
  }
}
