/**
 * 单份演示文稿的 React 状态所有者：加载、撤销栈、自动保存与 Agent 控制器。
 * 纯文档规则在 lib/deck*.ts；这里只负责把状态、持久化与协作入口接起来。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  DeckAspect,
  DeckDoc,
  DeckSlide,
  DeckSummary,
  DeckThemeId,
} from '@/types/deck'
import { DECK_MAX_SLIDES } from '@/types/deck'
import type { RunbookState } from '@/lib/runbook'
import { buildDeckFromCreate } from '@/lib/deckCreate'
import { sessionDeckSync, type DeckSyncStatus } from './deckSync'
import { advanceDeckReplacement, hasRunbookChange } from './deckRevision'
import {
  applyDeckTheme,
  createDeckDoc,
  deckStageSize,
  normalizeDeckDoc,
  slideTitle,
} from '@/lib/deckLayouts'
import { slideFromTemplate } from '@/lib/deckTemplateRuntime'
import type { DeckTemplatePack } from '@/types/deckTemplate'
import { api } from '@/api'
import {
  applyDeckOperations,
  summarizeDeck,
  type DeckApplyResult,
} from '@/lib/deckOperations'
import {
  deckExportName,
  deleteDeck,
  isDeckSessionDeleted,
  listDecks,
  loadActiveDeckId,
  loadDeck,
  onDeckSessionDeleted,
  saveActiveDeckId,
  saveDeck,
} from '@/lib/deckStorage'

const MAX_HISTORY = 40
const deckCache = new Map<string, DeckDoc>()
const slideSelections = new Map<string, { deckId: string; slideId: string }>()
onDeckSessionDeleted((sessionKey) => {
  deckCache.delete(sessionKey)
  slideSelections.delete(sessionKey)
})

function deckSyncFor(key: string) {
  return sessionDeckSync(key, {
    get: () => api.getDocument('deck', key),
    put: (deck, baseRevision) => api.putDocument('deck', key, deck as unknown as Record<string, unknown>, baseRevision, deck.revision),
    save: (deck) => saveDeck(deck, key),
  })
}

interface HistoryState {
  undo: DeckDoc[]
  redo: DeckDoc[]
}

export interface DeckAgentController {
  getDeck: () => DeckDoc | null
  getSelectedSlideId: () => string | null
  getSelectedElementId: () => string | null
  createDeck: (params: Record<string, unknown>) => { deck: DeckDoc; summary: DeckSummary }
  importDeck: (raw: unknown) => { deck: DeckDoc; summary: DeckSummary }
  applyOperations: (
    operations: unknown,
    options?: number | { baseRevision?: number; history?: boolean },
  ) => DeckApplyResult & { deck: DeckDoc; summary: DeckSummary }
  updaterunbook: (runbook: RunbookState) => DeckDoc
  exportSnapshot: () => { deck: DeckDoc; suggestedName: string }
  flushCanonical: (deck: DeckDoc) => Promise<void>
  commitRemote: (deck: DeckDoc, baseUpdatedAt?: number | null) => boolean
  selectSlide: (slideId: string) => void
}

export interface DeckController {
  deck: DeckDoc | null
  loading: boolean
  deckKey: string
  syncStatus: DeckSyncStatus
  acceptRemote: () => Promise<boolean>
  decks: DeckSummary[]
  selectedSlideId: string | null
  selectedElementId: string | null
  canUndo: boolean
  canRedo: boolean
  selectSlide: (slideId: string) => void
  selectElement: (elementId: string | null) => void
  setTitle: (title: string) => void
  setTheme: (themeId: DeckThemeId) => void
  setAspect: (aspect: DeckAspect) => void
  addSlide: (seed?: Record<string, unknown>, afterSlideId?: string) => DeckSlide | null
  duplicateSlide: (slideId?: string) => void
  removeSlide: (slideId?: string) => void
  moveSlide: (slideId: string, toIndex: number) => void
  updateSlide: (slideId: string, patch: Record<string, unknown>) => void
  addElement: (element: Record<string, unknown>, slideId?: string) => string | null
  updateElement: (elementId: string, patch: Record<string, unknown>, slideId?: string) => void
  removeElement: (elementId: string, slideId?: string) => void
  applyOperations: (operations: unknown, options?: { history?: boolean; baseRevision?: number }) => DeckApplyResult | null
  commitCanonicalEdit: (base: DeckDoc, result: DeckDoc) => Promise<boolean>
  commit: (
    recipe: (current: DeckDoc) => DeckDoc | null,
    options?: { history?: boolean },
  ) => DeckDoc | null
  beginHistory: () => void
  undo: () => void
  redo: () => void
  newDeck: (params?: { title?: string; subtitle?: string; themeId?: DeckThemeId; aspect?: DeckAspect; templateId?: string }) => DeckDoc
  applyTemplatePage: (pack: DeckTemplatePack, pageIndex: number, options?: { afterSlideId?: string; title?: string }) => DeckSlide | null
  switchDeck: (deckId: string) => Promise<void>
  importDeckDoc: (raw: unknown, sourcePath?: string) => DeckDoc
  deleteCurrentDeck: () => Promise<void>
  refreshDecks: () => Promise<void>
  agentController: DeckAgentController
}

function clip(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

function upsertSummary(list: DeckSummary[], deck: DeckDoc): DeckSummary[] {
  const next: DeckSummary = {
    deckId: deck.id,
    title: deck.title,
    aspect: deck.aspect,
    themeId: deck.themeId,
    revision: deck.revision,
    updatedAt: deck.updatedAt,
    slideCount: deck.slides.length,
    slides: [],
  }
  return [next, ...list.filter((item) => item.deckId !== deck.id)]
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function useDeck(sessionKey: string): DeckController {
  const key = sessionKey || 'global'
  const [deck, setDeck] = useState<DeckDoc | null>(null)
  const [deckKey, setDeckKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [syncStatus, setSyncStatus] = useState<DeckSyncStatus>('idle')
  const [decks, setDecks] = useState<DeckSummary[]>([])
  const [selectedSlideId, setSelectedSlideId] = useState<string | null>(null)
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null)
  const [history, setHistory] = useState<HistoryState>({ undo: [], redo: [] })

  const deckRef = useRef<DeckDoc | null>(null)
  const scopeRef = useRef<{ key: string; sync: ReturnType<typeof deckSyncFor> } | null>(null)
  const confirmingScope = useRef<typeof scopeRef.current>(null)
  const isConfirming = useCallback(() => confirmingScope.current !== null && confirmingScope.current === scopeRef.current, [])
  const selectedSlideRef = useRef<string | null>(null)
  const selectedElementRef = useRef<string | null>(null)
  const historyRef = useRef<HistoryState>({ undo: [], redo: [] })

  useEffect(() => { selectedSlideRef.current = selectedSlideId }, [selectedSlideId])
  useEffect(() => { selectedElementRef.current = selectedElementId }, [selectedElementId])

  const setHistoryState = useCallback((next: HistoryState) => {
    historyRef.current = next
    setHistory(next)
  }, [])

  const rememberSlide = useCallback((deckId: string, slideId: string | null) => {
    const scope = scopeRef.current
    if (!scope) return
    if (slideId) slideSelections.set(scope.key, { deckId, slideId })
    else slideSelections.delete(scope.key)
    selectedSlideRef.current = slideId
    setSelectedSlideId(slideId)
  }, [])

  const publish = useCallback((next: DeckDoc, options?: { keepSelection?: boolean; remote?: boolean }) => {
    const scope = scopeRef.current
    if (!scope) return
    if (!options?.remote) scope.sync.edit(next)
    deckRef.current = next
    deckCache.set(scope.key, next)
    setDeck(next)
    if (!options?.keepSelection) {
      const slideId = selectedSlideRef.current
      const exists = slideId && next.slides.some((slide) => slide.id === slideId)
      const nextSlideId = exists ? slideId : next.slides[0]?.id ?? null
      if (nextSlideId !== selectedSlideRef.current) {
        rememberSlide(next.id, nextSlideId)
      }
      const elementId = selectedElementRef.current
      const slide = next.slides.find((item) => item.id === nextSlideId)
      const elementExists = elementId && slide?.elements.some((element) => element.id === elementId)
      if (!elementExists && elementId) {
        selectedElementRef.current = null
        setSelectedElementId(null)
      }
    }
    setDecks((current) => upsertSummary(current, next))
  }, [rememberSlide])

  const selectSlide = useCallback((slideId: string) => {
    const current = deckRef.current
    if (isConfirming() || !current || !current.slides.some((slide) => slide.id === slideId)) return
    rememberSlide(current.id, slideId)
    selectedElementRef.current = null
    setSelectedElementId(null)
  }, [isConfirming, rememberSlide])

  const selectElement = useCallback((elementId: string | null) => {
    selectedElementRef.current = elementId
    setSelectedElementId(elementId)
  }, [])

  const pushHistory = useCallback((current: DeckDoc) => {
    const state = historyRef.current
    setHistoryState({
      undo: [...state.undo.slice(-(MAX_HISTORY - 1)), current],
      redo: [],
    })
  }, [setHistoryState])

  const beginHistory = useCallback(() => {
    if (!isConfirming() && deckRef.current) pushHistory(deckRef.current)
  }, [isConfirming, pushHistory])

  const mutate = useCallback((
    recipe: (current: DeckDoc) => DeckDoc | null,
    options?: { history?: boolean; revisioned?: boolean },
  ): DeckDoc | null => {
    const current = deckRef.current
    if (!current || isConfirming()) return null
    const produced = recipe(current)
    if (!produced || produced === current) return null
    const next = options?.revisioned
      ? { ...produced, updatedAt: Date.now() }
      : {
          ...produced,
          revision: current.revision + 1,
          updatedAt: Date.now(),
        }
    if (options?.history !== false) pushHistory(current)
    publish(next)
    return next
  }, [isConfirming, publish, pushHistory])

  const commit = useCallback((
    recipe: (current: DeckDoc) => DeckDoc | null,
    options?: { history?: boolean },
  ) => mutate(recipe, options), [mutate])

  const loadDeckIntoState = useCallback((next: DeckDoc, selection?: string | null) => {
    const scope = scopeRef.current
    if (!scope) return
    deckRef.current = next
    deckCache.set(scope.key, next)
    saveActiveDeckId(scope.key, next.id)
    setDeck(next)
    setDeckKey(scope.key)
    setLoading(false)
    const remembered = slideSelections.get(scope.key)
    const preferred = selection ?? (remembered?.deckId === next.id ? remembered.slideId : null)
    const slideId = preferred && next.slides.some((slide) => slide.id === preferred)
      ? preferred
      : next.slides[0]?.id ?? null
    rememberSlide(next.id, slideId)
    selectedElementRef.current = null
    setSelectedElementId(null)
    setHistoryState({ undo: [], redo: [] })
    setDecks((current) => upsertSummary(current, next))
  }, [rememberSlide, setHistoryState])

  useEffect(() => {
    const scope = { key, sync: deckSyncFor(key) }
    scopeRef.current = scope
    const isCurrent = () => scopeRef.current === scope && !isDeckSessionDeleted(key)
    deckRef.current = null
    selectedSlideRef.current = null
    setDeck(null)
    setDeckKey('')
    setLoading(true)
    setSelectedSlideId(null)
    setSelectedElementId(null)
    setHistoryState({ undo: [], redo: [] })

    const invalidate = (deletedKey: string) => {
      if (deletedKey !== key || scopeRef.current !== scope) return
      scopeRef.current = null
      deckRef.current = null
      selectedSlideRef.current = null
      selectedElementRef.current = null
      setDeck(null)
      setDeckKey(key)
      setLoading(false)
      setDecks([])
      setSelectedSlideId(null)
      setSelectedElementId(null)
      setHistoryState({ undo: [], redo: [] })
    }
    const unsubscribe = onDeckSessionDeleted(invalidate)
    if (isDeckSessionDeleted(key)) {
      invalidate(key)
      return unsubscribe
    }
    const refreshSyncStatus = () => {
      if (isCurrent()) setSyncStatus(scope.sync.getStatus())
    }
    const unsubscribeSync = scope.sync.subscribe(refreshSyncStatus)
    refreshSyncStatus()

    void (async () => {
      const activeId = loadActiveDeckId(key)
      let local = deckCache.get(key) ?? (activeId ? await loadDeck(activeId) : null)
      if (!local && key === 'global') {
        const list = await listDecks()
        if (list.length > 0) local = await loadDeck(list[0]!.deckId)
      }
      if (!isCurrent() || deckRef.current) return
      if (local) loadDeckIntoState(local)
      const unchanged = () => isCurrent() && deckRef.current === local
      const loaded = await scope.sync.load(local, unchanged, loadDeckIntoState)
      if (unchanged()) {
        const next = loaded ?? createDeckDoc()
        if (!loaded) scope.sync.seed(next)
        if (next !== local) loadDeckIntoState(next)
        else if (scope.sync.isDirty()) void scope.sync.save(next)
      }
      const items = await listDecks()
      if (isCurrent() && deckRef.current) setDecks(upsertSummary(items, deckRef.current))
    })()
    return () => {
      unsubscribe()
      unsubscribeSync()
      if (!isCurrent()) return
      const latest = deckRef.current
      scopeRef.current = null
      deckRef.current = null
      if (latest) void scope.sync.save(latest)
    }
  }, [key, loadDeckIntoState, setHistoryState])

  useEffect(() => {
    const scope = scopeRef.current
    if (!scope || scope.key !== deckKey || !deck || loading) return
    const saveCurrent = () => {
      if (scopeRef.current === scope && deckRef.current === deck) void scope.sync.save(deck)
    }
    const timer = window.setTimeout(saveCurrent, 420)
    window.addEventListener('online', saveCurrent)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', saveCurrent)
    }
  }, [deck, deckKey, loading])

  const titleHistoryAtRef = useRef(0)

  const setTitle = useCallback((title: string) => {
    const next = clip(title, 160)
    if (!next) return
    // 连续打字只在第一次压历史：否则撤销要按 30 次才回到原标题。
    const now = Date.now()
    const groupHistory = now - titleHistoryAtRef.current > 800
    if (groupHistory) titleHistoryAtRef.current = now
    mutate(
      (current) => (current.title === next ? null : { ...current, title: next }),
      { history: groupHistory },
    )
  }, [mutate])

  const setTheme = useCallback((themeId: DeckThemeId) => {
    mutate((current) => applyDeckTheme(current, themeId), { history: true })
  }, [mutate])

  const setAspect = useCallback((aspect: DeckAspect) => {
    mutate((current) => {
      if (current.aspect === aspect) return null
      // 保持逻辑坐标不变，仅切换画布比例；需要重排的页面由用户或 Agent 调整。
      return { ...current, aspect, slides: current.slides.map((slide) => ({ ...slide })) }
    }, { history: true })
  }, [mutate])

  const applyOperations = useCallback((
    operations: unknown,
    options?: { history?: boolean; baseRevision?: number },
  ): DeckApplyResult | null => {
    const current = deckRef.current
    if (!current || isConfirming()) return null
    const result = applyDeckOperations(current, operations, {
      ...(typeof options?.baseRevision === 'number' ? { baseRevision: options.baseRevision } : {}),
      defaultSlideId: selectedSlideRef.current,
    })
    if (!result.changed) return result
    if (options?.history !== false) pushHistory(current)
    const next = { ...result.deck, updatedAt: Date.now() }
    if (result.selectedSlideId && next.slides.some((slide) => slide.id === result.selectedSlideId)) {
      rememberSlide(next.id, result.selectedSlideId)
    }
    const addedElementId = result.addedElementIds[result.addedElementIds.length - 1]
    if (addedElementId) {
      selectedElementRef.current = addedElementId
      setSelectedElementId(addedElementId)
    }
    publish(next)
    return { ...result, deck: next }
  }, [isConfirming, publish, pushHistory, rememberSlide])

  const addSlide = useCallback((seed?: Record<string, unknown>, afterSlideId?: string): DeckSlide | null => {
    const current = deckRef.current
    if (!current) return null
    try {
      const result = applyOperations([{
        op: 'add_slide',
        ...(seed ?? {}),
        ...(afterSlideId ? { afterSlideId } : {}),
      }])
      const slideId = result?.addedSlideIds[0]
      return result?.deck.slides.find((slide) => slide.id === slideId) ?? null
    } catch {
      return null
    }
  }, [applyOperations])

  const duplicateSlide = useCallback((slideId?: string) => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return
    try { applyOperations([{ op: 'duplicate_slide', slideId: target }]) } catch { /* noop */ }
  }, [applyOperations])

  const removeSlide = useCallback((slideId?: string) => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return
    try { applyOperations([{ op: 'remove_slide', slideId: target }]) } catch { /* noop */ }
  }, [applyOperations])

  const moveSlide = useCallback((slideId: string, toIndex: number) => {
    try { applyOperations([{ op: 'move_slide', slideId, toIndex }]) } catch { /* noop */ }
  }, [applyOperations])

  const updateSlide = useCallback((slideId: string, patch: Record<string, unknown>) => {
    try { applyOperations([{ op: 'update_slide', slideId, patch }]) } catch { /* noop */ }
  }, [applyOperations])

  const addElement = useCallback((element: Record<string, unknown>, slideId?: string): string | null => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return null
    try {
      const result = applyOperations([{ op: 'add_element', slideId: target, element }])
      const id = result?.addedElementIds[0] ?? null
      if (id) selectElement(id)
      return id
    } catch {
      return null
    }
  }, [applyOperations, selectElement])

  const updateElement = useCallback((elementId: string, patch: Record<string, unknown>, slideId?: string) => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return
    try { applyOperations([{ op: 'update_element', slideId: target, elementId, patch }]) } catch { /* noop */ }
  }, [applyOperations])

  const removeElement = useCallback((elementId: string, slideId?: string) => {
    const target = slideId ?? selectedSlideRef.current
    if (!target) return
    try {
      applyOperations([{ op: 'remove_element', slideId: target, elementId }])
      if (selectedElementRef.current === elementId) selectElement(null)
    } catch { /* noop */ }
  }, [applyOperations, selectElement])

  const undo = useCallback(() => {
    const current = deckRef.current
    const state = historyRef.current
    const previous = state.undo[state.undo.length - 1]
    if (!current || !previous || isConfirming()) return
    setHistoryState({ undo: state.undo.slice(0, -1), redo: [...state.redo.slice(-(MAX_HISTORY - 1)), current] })
    publish({ ...previous, revision: current.revision + 1, updatedAt: Date.now() })
  }, [isConfirming, publish, setHistoryState])

  const redo = useCallback(() => {
    const current = deckRef.current
    const state = historyRef.current
    const next = state.redo[state.redo.length - 1]
    if (!current || !next || isConfirming()) return
    setHistoryState({ undo: [...state.undo.slice(-(MAX_HISTORY - 1)), current], redo: state.redo.slice(0, -1) })
    publish({ ...next, revision: current.revision + 1, updatedAt: Date.now() })
  }, [isConfirming, publish, setHistoryState])

  const activateDeck = useCallback((next: DeckDoc): DeckDoc => {
    const scope = scopeRef.current
    if (!scope) return next
    if (isConfirming()) throw new Error('正在应用排版，请稍候。')
    const current = deckRef.current
    const replacement = advanceDeckReplacement(current, next)
    if (current) void scope.sync.save(current)
    scope.sync.edit(replacement)
    loadDeckIntoState(replacement)
    void scope.sync.save(replacement)
    return replacement
  }, [isConfirming, loadDeckIntoState])

  const switchDeck = useCallback(async (deckId: string) => {
    const scope = scopeRef.current
    const currentId = deckRef.current?.id
    if (!scope || !deckId || deckId === currentId) return
    const loaded = await loadDeck(deckId)
    if (!loaded || isConfirming() || scopeRef.current !== scope || deckRef.current?.id !== currentId) return
    activateDeck(loaded)
  }, [activateDeck, isConfirming])

  const newDeck = useCallback((params?: {
    title?: string
    subtitle?: string
    themeId?: DeckThemeId
    aspect?: DeckAspect
    templateId?: string
  }) => {
    // 带模板时走 buildDeckFromCreate：它会按模板铺开整份页面。
    const next = params?.templateId
      ? buildDeckFromCreate(params as Record<string, unknown>)
      : createDeckDoc(params ?? {})
    return activateDeck(next)
  }, [activateDeck])

  /**
   * 把模板页插到当前页之后。
   *
   * 走 commit 而不是直接改 slides：模板页同样是普通 DeckSlide，插入后立刻进入
   * 撤销栈与自动保存，用户能一键撤回。文本槽用当前页标题兜底，避免插进来一整页
   * 占位文案。
   */
  const applyTemplatePage = useCallback((
    pack: DeckTemplatePack,
    pageIndex: number,
    options?: { afterSlideId?: string; title?: string },
  ): DeckSlide | null => {
    const page = pack.pages[pageIndex]
    if (!page) return null
    const current = deckRef.current
    if (!current) return null
    const afterSlideId = options?.afterSlideId ?? selectedSlideRef.current ?? undefined
    const title = clip(options?.title, 220) || undefined
    const slide = slideFromTemplate(page, {
      aspect: current.aspect,
      themeId: current.themeId,
      sourceAspect: pack.aspect,
      ...(title ? { title } : {}),
    })
    const next = commit((deckNow) => {
      if (deckNow.slides.length >= DECK_MAX_SLIDES) return null
      const slides = [...deckNow.slides]
      let insertAt = slides.length
      if (afterSlideId) {
        const found = slides.findIndex((item) => item.id === afterSlideId)
        if (found >= 0) insertAt = found + 1
      }
      slides.splice(insertAt, 0, slide)
      return { ...deckNow, slides, revision: deckNow.revision + 1 }
    })
    if (!next) return null
    selectSlide(slide.id)
    return slide
  }, [commit, selectSlide])

  const importDeckDoc = useCallback((raw: unknown, sourcePath?: string): DeckDoc => {
    const normalized = normalizeDeckDoc(raw)
    const next: DeckDoc = {
      ...normalized,
      revision: normalized.revision + 1,
      updatedAt: Date.now(),
      ...(sourcePath ? { sourcePath } : {}),
    }
    return activateDeck(next)
  }, [activateDeck])

  const deleteCurrentDeck = useCallback(async () => {
    const scope = scopeRef.current
    const current = deckRef.current
    if (!scope || !current || isConfirming()) return
    const localWrites = scope.sync.discard(current)
    deckRef.current = null
    deckCache.delete(scope.key)
    slideSelections.delete(scope.key)
    setDeck(null)
    saveActiveDeckId(scope.key, '')
    // A session must not replace its deleted deck with another session's local deck.
    if (scope.key !== 'global') activateDeck(createDeckDoc())
    await localWrites
    await deleteDeck(current.id)
    const remaining = await listDecks()
    if (scopeRef.current !== scope) return
    if (scope.key === 'global' && !deckRef.current) {
      const loaded = remaining[0] ? await loadDeck(remaining[0].deckId) : null
      if (scopeRef.current !== scope || deckRef.current) return
      activateDeck(loaded ?? createDeckDoc())
    }
    setDecks((items) => items.filter((item) => item.deckId !== current.id))
  }, [activateDeck, isConfirming])

  const refreshDecks = useCallback(async () => {
    const scope = scopeRef.current
    const items = await listDecks()
    if (scopeRef.current === scope) setDecks(deckRef.current ? upsertSummary(items, deckRef.current) : items)
  }, [])

  const flushCanonical = useCallback(async (candidate: DeckDoc) => {
    const scope = scopeRef.current
    if (!scope || scope.key !== key || deckRef.current !== candidate) throw new Error('演示文稿已切换，请重试')
    const status = await scope.sync.flushCanonical(candidate)
    if (scopeRef.current !== scope) throw new Error('演示文稿已切换，请重试')
    switch (status) {
      case 'synced': return
      case 'read_only': throw new Error('当前演示文稿来自只读旧快照，Agent 修改未确认写入')
      case 'offline': throw new Error('统一文档服务不可用，Agent 修改未确认写入')
      case 'conflict': throw new Error('演示文稿版本冲突，Agent 修改保留在本地草稿中')
      case 'deleted': throw new Error('演示文稿会话已删除')
      case 'superseded': throw new Error('演示文稿已变更，Agent 修改未确认写入')
      case 'disabled': throw new Error('演示文稿未启用统一文档写入')
    }
  }, [key])

  const commitCanonicalEdit = useCallback(async (base: DeckDoc, result: DeckDoc) => {
    const scope = scopeRef.current
    if (!scope || scope.key !== key || isConfirming()) return false
    const next = { ...result, revision: base.revision + 1, updatedAt: Date.now() }
    confirmingScope.current = scope
    try {
      return await scope.sync.commitCanonical(base, next, () => scopeRef.current === scope && deckRef.current === base, (canonical) => {
        pushHistory(base)
        publish(canonical, { remote: true })
      })
    } finally {
      if (confirmingScope.current === scope) confirmingScope.current = null
    }
  }, [isConfirming, key, publish, pushHistory])

  // Agent 控制器：始终读取 ref，避免异步命令拿到旧 React 闭包。
  const controllerRef = useRef<DeckAgentController>({
    getDeck: () => deckRef.current,
    getSelectedSlideId: () => selectedSlideRef.current,
    getSelectedElementId: () => selectedElementRef.current,
    createDeck: (params) => {
      const deck = activateDeck(buildDeckFromCreate(params))
      return { deck, summary: summarizeDeck(deck, selectedSlideRef.current) }
    },
    importDeck: (raw) => {
      const deck = activateDeck(importDeckDoc(raw))
      return { deck, summary: summarizeDeck(deck, selectedSlideRef.current) }
    },
    applyOperations: (operations, baseRevisionOrOptions) => {
      const options = typeof baseRevisionOrOptions === 'number'
        ? { baseRevision: baseRevisionOrOptions }
        : (baseRevisionOrOptions ?? {})
      const result = applyOperations(operations, {
        // 分批投影时只有第一批压撤销：一次工具调用 = 一条撤销记录。
        history: options.history !== false,
        ...(typeof options.baseRevision === 'number' ? { baseRevision: options.baseRevision } : {}),
      })
      if (!result) throw new Error('演示文稿尚未加载')
      return { ...result, summary: summarizeDeck(result.deck, selectedSlideRef.current) }
    },
    updaterunbook: (runbook) => {
      const current = deckRef.current
      if (!current) throw new Error('演示文稿尚未加载')
      if (isConfirming()) throw new Error('正在应用排版，请稍候。')
      if (!hasRunbookChange(current.runbook, runbook)) return current
      const updated: DeckDoc = {
        ...current,
        runbook,
        revision: current.revision + 1,
        updatedAt: Date.now(),
      }
      publish(updated)
      return updated
    },
    exportSnapshot: () => {
      const current = deckRef.current
      if (!current) throw new Error('演示文稿尚未加载')
      return { deck: current, suggestedName: deckExportName(current) }
    },
    flushCanonical,
    commitRemote: (candidate, baseUpdatedAt) => {
      const scope = scopeRef.current
      const current = deckRef.current
      if (!scope || scope.sync.isDirty() || !current || !candidate) return false
      if (typeof baseUpdatedAt === 'number' && Number.isFinite(baseUpdatedAt)) {
        if (current.updatedAt !== baseUpdatedAt) return false
      } else if (candidate.updatedAt <= current.updatedAt || candidate.revision <= current.revision) {
        return false
      }
      const isCurrent = () => scopeRef.current === scope && deckRef.current === current && !scope.sync.isDirty()
      void scope.sync.follow(candidate, isCurrent, (canonical) => publish(canonical, { remote: true }))
      return true
    },
    selectSlide,
  })

  useEffect(() => {
    controllerRef.current = {
      ...controllerRef.current,
      flushCanonical,
      selectSlide,
    }
  }, [flushCanonical, selectSlide])

  const acceptRemote = useCallback(async () => {
    const scope = scopeRef.current
    const draft = deckRef.current
    if (!scope || scope.key !== key || !draft) return false
    return scope.sync.acceptRemote(draft, () => scopeRef.current === scope && deckRef.current === draft, loadDeckIntoState)
  }, [key, loadDeckIntoState])

  const canUndo = history.undo.length > 0
  const canRedo = history.redo.length > 0

  return {
    deck: deckKey === key ? deck : null,
    loading: loading || deckKey !== key,
    deckKey,
    syncStatus: deckKey === key && deck ? syncStatus : 'idle',
    acceptRemote,
    decks,
    selectedSlideId,
    selectedElementId,
    canUndo,
    canRedo,
    selectSlide,
    selectElement,
    setTitle,
    setTheme,
    setAspect,
    addSlide,
    duplicateSlide,
    removeSlide,
    moveSlide,
    updateSlide,
    addElement,
    updateElement,
    removeElement,
    applyOperations,
    commit,
    commitCanonicalEdit,
    beginHistory,
    undo,
    redo,
    newDeck,
    applyTemplatePage,
    switchDeck,
    importDeckDoc,
    deleteCurrentDeck,
    refreshDecks,
    agentController: controllerRef.current,
  }
}

export { deckStageSize, slideTitle }
