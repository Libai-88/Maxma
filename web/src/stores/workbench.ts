/**
 * 工作台状态管理 — zustand store（单例）。
 *
 * 职责：
 * - 管理 WorkbenchPanel 的展开/关闭、标签切换
 * - 管理 Canvas 卡片的增删
 *
 * 不管理 WS 通信，不持有对话数据。纯前端状态。
 */
import { create } from 'zustand'
import type {
  CanvasCard,
  CanvasCardType,
  CanvasWorkspaceTab,
  InteractiveArtifact,
  WorkbenchTab,
} from '@/types/workbench'
import {
  DEFAULT_PANE_ORDER,
  SPLIT_DEFAULTS,
  WORKBENCH_TAB_SET,
  clampSplitRatio,
  normalizePaneOrder,
  normalizeSplitLayouts,
  reorderPaneOrder,
  type FloatingRect,
  type SplitLayouts,
  type SplitMode,
  type SplitPaneId,
} from '@/lib/windowLayout'
import { generateUUID } from '@/utils/env'

const WORKSPACE_STORAGE_KEY = 'maxmahere.canvas-workspace.v1'
const WORKSPACE_UI_STORAGE_KEY = 'maxmahere.workbench-ui.v2'
const LEGACY_WORKSPACE_UI_STORAGE_KEY = 'maxmahere.canvas-ui-state.v1'
const MAX_PERSISTED_CARDS = 24
/** 单张卡片内容的最大长度（UTF-16 code units，非字节数）。 */
const MAX_CARD_CONTENT_LENGTH = 262_144
const WORKBENCH_TABS: ReadonlySet<WorkbenchTab> = WORKBENCH_TAB_SET
const MAX_SESSION_TABS = 32
const FORBIDDEN_SESSION_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
export const WORKBENCH_MIN_WIDTH = 320
export const WORKBENCH_MAX_WIDTH = 860
const WORKBENCH_DEFAULT_WIDTH = 380

const CARD_TYPES: ReadonlySet<CanvasCardType> = new Set([
  'code', 'table', 'summary', 'confirmation', 'choice', 'html', 'json', 'markdown',
])

interface PersistedWorkspace {
  cards: CanvasCard[]
  activeCardId: string | null
}

interface StoredWorkspaceSnapshot extends PersistedWorkspace {
  unpinned: string[]
  removed: Record<string, number>
}

const REMOVED_TTL_MS = 24 * 60 * 60 * 1000
const MAX_REMOVED = 200
const knownRemoved = new Map<string, number>()
const locallyRestoredIds = new Set<string>()

interface WorkbenchDerived {
  workspaceTabs: CanvasWorkspaceTab[]
  activeCard: CanvasCard | null
}

interface WorkbenchState extends WorkbenchDerived {
  isOpen: boolean
  activeTab: WorkbenchTab
  /** 每个会话最后停留的工作台 tab（并行会话切回来时不串台）。 */
  sessionTabs: Record<string, WorkbenchTab>
  openedPanes: ReadonlyMap<string, readonly WorkbenchTab[]>
  setOpenedPanes: (sessionId: string, tabs: readonly WorkbenchTab[]) => void
  width: number
  maximized: boolean
  splitLayouts: SplitLayouts
  paneOrder: WorkbenchTab[]
  floatingPane: { tab: WorkbenchTab; rect: FloatingRect } | null
  cards: CanvasCard[]
  activeCardId: string | null
  artifactResults: Map<string, { content: string; error?: string }>
  deckEvidenceTarget?: { sessionId: string; deckId: string; slideId: string; itemKey: string; noticeKey: string }
  open: () => void
  close: () => void
  toggle: () => void
  setTab: (tab: WorkbenchTab, sessionId?: string) => void
  setWidth: (width: number) => void
  toggleMaximized: () => void
  setSplitMode: (id: SplitPaneId, mode: SplitMode) => void
  setSplitRatio: (id: SplitPaneId, ratio: number) => void
  resetSplitLayout: (id: SplitPaneId) => void
  reorderPane: (source: WorkbenchTab, target: WorkbenchTab) => void
  floatPane: (tab: WorkbenchTab, rect: FloatingRect) => void
  setFloatingRect: (rect: FloatingRect) => void
  dockFloatingPane: () => void
  addCard: (params: {
    type: CanvasCardType
    title: string
    content: string
    sourceTool?: string
    sourceTurnId?: string
  }, sessionId?: string) => string
  addArtifact: (artifact: InteractiveArtifact, sessionId?: string) => boolean
  markArtifactActionSubmitted: (artifactId: string, actionId: string) => void
  revertArtifactAction: (artifactId: string, actionId: string) => void
  setArtifactResult: (artifactId: string, actionId: string, content: string, error?: string) => void
  getArtifactResult: (artifactId: string, actionId: string) => { content: string; error?: string } | undefined
  removeCard: (id: string) => void
  selectCard: (id: string) => void
  toggleCardPin: (id: string) => void
}

function deriveCards(cards: CanvasCard[], activeCardId: string | null): WorkbenchDerived {
  return {
    workspaceTabs: cards.map(card => ({
      id: `canvas-tab-${card.id}`,
      cardId: card.id,
      title: card.title,
      type: card.type,
      pinned: card.pinned === true,
      sourceTurnId: card.sourceTurnId,
    })),
    activeCard: cards.find(card => card.id === activeCardId) ?? cards[0] ?? null,
  }
}

export interface WorkbenchUiState {
  isOpen: boolean
  activeTab: WorkbenchTab
  width: number
  maximized: boolean
  splitLayouts: SplitLayouts
  paneOrder: WorkbenchTab[]
  /** v3 新增的可选字段：每会话最后停留的 tab（纯轻量字符串键值，不含正文/工具结果）。 */
  sessionTabs?: Record<string, WorkbenchTab>
}

interface StorageLike {
  getItem: (key: string) => string | null
}

function normalizeSessionTabs(raw: unknown): Record<string, WorkbenchTab> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, WorkbenchTab> = {}
  for (const [key, rawValue] of Object.entries(raw)) {
    if (Object.keys(out).length >= MAX_SESSION_TABS) break
    if (!key || key.length > 128 || FORBIDDEN_SESSION_KEYS.has(key)) continue
    const value = rawValue === 'assets' ? 'materials' : rawValue
    if (typeof value !== 'string' || !WORKBENCH_TABS.has(value as WorkbenchTab)) continue
    Object.defineProperty(out, key, { value: value as WorkbenchTab, enumerable: true, configurable: true, writable: true })
  }
  return out
}

/** 把持久化 JSON（v1/v2/v3 或缺省 version）归一化成 UI 状态；未知/损坏值一律回退。 */
export function parseWorkspaceUiState(value: unknown): WorkbenchUiState & { sessionTabs: Record<string, WorkbenchTab> } {
  const fallback = {
    isOpen: false,
    activeTab: 'reasoning' as WorkbenchTab,
    width: WORKBENCH_DEFAULT_WIDTH,
    maximized: false,
    splitLayouts: normalizeSplitLayouts(null),
    paneOrder: normalizePaneOrder(DEFAULT_PANE_ORDER),
    sessionTabs: {} as Record<string, WorkbenchTab>,
  }
  if (!value || typeof value !== 'object') return fallback
  const raw = value as {
    isOpen?: unknown
    activeTab?: unknown
    width?: unknown
    maximized?: unknown
    splitLayouts?: unknown
    paneOrder?: unknown
    sessionTabs?: unknown
  }
  const mappedActive = raw.activeTab === 'assets' ? 'materials' : raw.activeTab
  const activeTab = typeof mappedActive === 'string' && WORKBENCH_TABS.has(mappedActive as WorkbenchTab)
    ? mappedActive as WorkbenchTab
    : 'reasoning'
  const width = typeof raw.width === 'number' && Number.isFinite(raw.width)
    ? Math.min(WORKBENCH_MAX_WIDTH, Math.max(WORKBENCH_MIN_WIDTH, Math.round(raw.width)))
    : WORKBENCH_DEFAULT_WIDTH
  return {
    isOpen: raw.isOpen === true,
    activeTab,
    width,
    maximized: raw.maximized === true,
    splitLayouts: normalizeSplitLayouts(raw.splitLayouts),
    paneOrder: normalizePaneOrder(raw.paneOrder),
    sessionTabs: normalizeSessionTabs(raw.sessionTabs),
  }
}

/** 读 v2 键；只有 v2 缺失时才读旧 v1 键，避免升级后工作台回到推理页。 */
export function readWorkspaceUiState(storage?: StorageLike | null): WorkbenchUiState {
  const source = storage ?? (typeof localStorage === 'undefined' ? null : localStorage)
  if (!source) return parseWorkspaceUiState(null)
  try {
    const raw = source.getItem(WORKSPACE_UI_STORAGE_KEY)
      ?? source.getItem(LEGACY_WORKSPACE_UI_STORAGE_KEY)
    return parseWorkspaceUiState(JSON.parse(raw ?? 'null'))
  } catch {
    return parseWorkspaceUiState(null)
  }
}

function loadUiState(): WorkbenchUiState {
  return readWorkspaceUiState()
}

function parseStoredSnapshot(value: unknown): StoredWorkspaceSnapshot {
  const empty: StoredWorkspaceSnapshot = { cards: [], activeCardId: null, unpinned: [], removed: {} }
  if (!value || typeof value !== 'object' || !Array.isArray((value as { cards?: unknown }).cards)) return empty
  const raw = value as { cards: unknown[]; activeCardId?: unknown; unpinned?: unknown; removed?: unknown }
  const now = Date.now()
  const removed: Record<string, number> = {}
  if (raw.removed && typeof raw.removed === 'object' && !Array.isArray(raw.removed)) {
    for (const [id, ts] of Object.entries(raw.removed as Record<string, unknown>)) {
      if (typeof id !== 'string' || id.length === 0 || id.length > 128) continue
      if (typeof ts !== 'number' || !Number.isFinite(ts) || now - ts > REMOVED_TTL_MS) continue
      removed[id] = ts
    }
  }
  const rawCards = raw.cards.slice(0, MAX_PERSISTED_CARDS).filter(isStoredCanvasCard)
  const unpinnedFromCards = rawCards.filter(card => card.pinned === false).map(card => card.id)
  const cards = rawCards
    .filter(card => card.pinned !== false && !removed[card.id])
    .map(card => ({ ...card, pinned: true }))
  const rawUnpinned = Array.isArray(raw.unpinned)
    ? raw.unpinned.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128)
    : []
  const unpinned = [...new Set([...rawUnpinned, ...unpinnedFromCards])].filter(id => !removed[id])
  const requestedActive = raw.activeCardId
  const activeCardId = typeof requestedActive === 'string' && cards.some(card => card.id === requestedActive)
    ? requestedActive
    : cards[0]?.id ?? null
  return { cards, activeCardId, unpinned, removed }
}

function readStoredSnapshot(): StoredWorkspaceSnapshot {
  if (typeof localStorage === 'undefined') return { cards: [], activeCardId: null, unpinned: [], removed: {} }
  try {
    return parseStoredSnapshot(JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY) ?? 'null'))
  } catch {
    return { cards: [], activeCardId: null, unpinned: [], removed: {} }
  }
}

function pruneRemoved(now = Date.now()): void {
  for (const [id, ts] of knownRemoved) {
    if (now - ts > REMOVED_TTL_MS) knownRemoved.delete(id)
  }
  while (knownRemoved.size > MAX_REMOVED) {
    const oldest = [...knownRemoved.entries()].sort((a, b) => a[1] - b[1])[0]
    if (!oldest) break
    knownRemoved.delete(oldest[0])
  }
}

function restoreWorkspace(): PersistedWorkspace {
  const snapshot = readStoredSnapshot()
  knownRemoved.clear()
  for (const [id, ts] of Object.entries(snapshot.removed)) knownRemoved.set(id, ts)
  pruneRemoved()
  locallyRestoredIds.clear()
  return { cards: snapshot.cards, activeCardId: snapshot.activeCardId }
}

function isStoredCanvasCard(value: unknown): value is CanvasCard {
  if (!value || typeof value !== 'object') return false
  const card = value as Partial<CanvasCard>
  return typeof card.id === 'string' && card.id.length > 0 && card.id.length <= 128
    && typeof card.title === 'string' && card.title.length > 0 && card.title.length <= 240
    && typeof card.content === 'string' && card.content.length <= MAX_CARD_CONTENT_LENGTH
    && typeof card.type === 'string' && CARD_TYPES.has(card.type as CanvasCardType)
    && typeof card.createdAt === 'number' && Number.isFinite(card.createdAt)
    && (card.sourceTool === undefined || typeof card.sourceTool === 'string')
    && (card.sourceTurnId === undefined || typeof card.sourceTurnId === 'string')
}

function isInteractiveArtifact(value: InteractiveArtifact): boolean {
  if (value.version !== 1 || !/^[a-f0-9]{32}$/.test(value.id)) return false
  if (value.type !== 'confirmation' && value.type !== 'choice') return false
  if (typeof value.title !== 'string' || typeof value.body !== 'string') return false
  if (value.title.length === 0 || value.title.length > 160 || value.body.length === 0 || value.body.length > 4000) return false
  if (/[<>]/.test(value.title) || /[<>]/.test(value.body)) return false
  if (!Array.isArray(value.actions) || value.actions.length < 2 || value.actions.length > 6) return false
  const actionIds = new Set(value.actions.map(action => action.id))
  if (actionIds.size !== value.actions.length) return false
  if (value.type === 'confirmation' && !(actionIds.has('approve') && actionIds.has('reject') && actionIds.size === 2)) return false
  return value.actions.every(action =>
    /^[a-z][a-z0-9_-]{0,31}$/.test(action.id)
    && typeof action.label === 'string'
    && action.label.length > 0
    && action.label.length <= 80
    && !/[<>]/.test(action.label)
    && typeof action.token === 'string'
    && action.token.length >= 32
    && ['primary', 'secondary', 'danger'].includes(action.style),
  )
}

export const useWorkbenchStore = create<WorkbenchState>()((set, get) => {
  const _uiState = loadUiState()
  const restored = restoreWorkspace()

  // 统一 set：cards/activeCardId 变化时重算 workspaceTabs/activeCard（computed 以值形式暴露）。
  function patch(p: Partial<WorkbenchState>) {
    set((s) => {
      const cards = p.cards ?? s.cards
      const activeCardId = p.activeCardId !== undefined ? p.activeCardId : s.activeCardId
      return { ...p, ...deriveCards(cards, activeCardId) }
    })
  }

  // R4-UI-PERSIST-001：面板开关/标签持久化（与画布卡片分开的轻量键）。
  function persistUiState() {
    try {
      localStorage.setItem(WORKSPACE_UI_STORAGE_KEY, JSON.stringify({
        version: 3,
        isOpen: get().isOpen,
        activeTab: get().activeTab,
        width: get().width,
        maximized: get().maximized,
        splitLayouts: get().splitLayouts,
        paneOrder: get().paneOrder,
        sessionTabs: get().sessionTabs,
      }))
    } catch {
      // 配额异常时静默——面板状态丢失可接受
    }
  }

  function persistWorkspace() {
    if (typeof localStorage === 'undefined') return
    const stored = readStoredSnapshot()
    for (const [id, ts] of Object.entries(stored.removed)) {
      if (locallyRestoredIds.has(id)) continue
      const existing = knownRemoved.get(id) ?? 0
      if (ts > existing) knownRemoved.set(id, ts)
    }
    let merged = get().cards
    if (knownRemoved.size > 0) {
      const next = merged.filter(card => card.artifact || !knownRemoved.has(card.id))
      if (next.length !== merged.length) merged = next
    }
    const unpinnedIncoming = new Set(stored.unpinned.filter(id => !locallyRestoredIds.has(id)))
    if (unpinnedIncoming.size > 0) {
      let changed = false
      const next = merged.map(card => {
        if (card.artifact || card.pinned !== true || !unpinnedIncoming.has(card.id)) return card
        changed = true
        return { ...card, pinned: false }
      })
      if (changed) merged = next
    }
    const currentIds = new Set(merged.map(card => card.id))
    const additions = stored.cards.filter(
      card => !knownRemoved.has(card.id) && !unpinnedIncoming.has(card.id) && !currentIds.has(card.id),
    )
    if (additions.length > 0) merged = [...merged, ...additions]
    if (merged !== get().cards) {
      const active = get().activeCardId
      const activeCardId = merged.some(card => card.id === active) ? active : merged[0]?.id ?? null
      patch({ cards: merged, activeCardId })
    }
    pruneRemoved()
    // Signed actions belong to the active server session. Never retain them in
    // browser storage, even if the card happened to be pinned.
    const cards = get().cards
    const persistedCards = cards
      .filter(card => card.pinned === true && !card.artifact)
      .slice(0, MAX_PERSISTED_CARDS)
      .map((card) => {
        const copy = { ...card }
        delete copy.artifact
        return copy
      })
    const unpinned = [...new Set(
      cards.filter(card => !card.artifact && card.pinned !== true).map(card => card.id),
    )]
    try {
      localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({
        version: 2,
        cards: persistedCards,
        activeCardId: persistedCards.some(card => card.id === get().activeCardId)
          ? get().activeCardId
          : persistedCards[0]?.id ?? null,
        unpinned,
        removed: Object.fromEntries(knownRemoved),
      }))
      locallyRestoredIds.clear()
    } catch {
      // Storage quota or privacy mode must not make the workbench unusable.
    }
  }

  function open() {
    patch({ isOpen: true })
    persistUiState()
  }

  function close() {
    patch({ isOpen: false, ...(get().floatingPane ? { floatingPane: null } : {}) })
    persistUiState()
  }

  function toggle() {
    const closing = get().isOpen
    patch({ isOpen: !closing, ...(closing && get().floatingPane ? { floatingPane: null } : {}) })
    persistUiState()
  }

  function setTab(tab: WorkbenchTab, sessionId?: string) {
    patch({
      activeTab: tab,
      ...(sessionId ? { sessionTabs: { ...get().sessionTabs, [sessionId]: tab } } : {}),
    })
    persistUiState()
  }

  function setWidth(width: number) {
    const clamped = Math.min(WORKBENCH_MAX_WIDTH, Math.max(WORKBENCH_MIN_WIDTH, Math.round(width)))
    patch({ width: clamped, maximized: false })
    persistUiState()
  }

  function toggleMaximized() {
    patch({ maximized: !get().maximized })
    persistUiState()
  }

  function setSplitMode(id: SplitPaneId, mode: SplitMode) {
    const current = get().splitLayouts
    if (current[id].mode === mode) return
    patch({ splitLayouts: { ...current, [id]: { ...current[id], mode } } })
    persistUiState()
  }

  function setSplitRatio(id: SplitPaneId, ratio: number) {
    const current = get().splitLayouts
    const next = clampSplitRatio(id, ratio)
    if (current[id].ratio === next) return
    patch({ splitLayouts: { ...current, [id]: { ...current[id], ratio: next } } })
    persistUiState()
  }

  function resetSplitLayout(id: SplitPaneId) {
    const current = get().splitLayouts
    const fallback = SPLIT_DEFAULTS[id]
    if (current[id].mode === fallback.mode && current[id].ratio === fallback.ratio) return
    patch({ splitLayouts: { ...current, [id]: { ...fallback } } })
    persistUiState()
  }

  function reorderPane(source: WorkbenchTab, target: WorkbenchTab) {
    const current = get().paneOrder
    const next = reorderPaneOrder(current, source, target)
    if (next.every((tab, index) => tab === current[index])) return
    patch({ paneOrder: next })
    persistUiState()
  }

  function floatPane(tab: WorkbenchTab, rect: FloatingRect) {
    patch({ floatingPane: { tab, rect } })
  }

  function setFloatingRect(rect: FloatingRect) {
    const floating = get().floatingPane
    if (!floating) return
    patch({ floatingPane: { ...floating, rect } })
  }

  function dockFloatingPane() {
    if (!get().floatingPane) return
    patch({ floatingPane: null })
  }

  function addCard(params: {
    type: CanvasCardType
    title: string
    content: string
    sourceTool?: string
    sourceTurnId?: string
  }, sessionId?: string): string {
    const card: CanvasCard = {
      id: generateUUID(),
      type: params.type,
      title: params.title,
      content: params.content,
      sourceTool: params.sourceTool,
      sourceTurnId: params.sourceTurnId,
      createdAt: Date.now(),
      pinned: true,
    }
    knownRemoved.delete(card.id)
    locallyRestoredIds.delete(card.id)
    patch({ cards: [card, ...get().cards], activeCardId: card.id })
    persistWorkspace()
    open()
    setTab('canvas', sessionId)
    return card.id
  }

  function removeCard(id: string) {
    const cards = get().cards
    const index = cards.findIndex(card => card.id === id)
    const removed = cards[index]
    if (removed && !removed.artifact) {
      knownRemoved.set(id, Date.now())
      locallyRestoredIds.delete(id)
      pruneRemoved()
    }
    const next = cards.filter(c => c.id !== id)
    const activeCardId = get().activeCardId === id
      ? (next[index]?.id ?? next[index - 1]?.id ?? null)
      : get().activeCardId
    patch({ cards: next, activeCardId })
    persistWorkspace()
  }

  function selectCard(id: string) {
    if (!get().cards.some(card => card.id === id)) return
    patch({ activeCardId: id })
    persistWorkspace()
  }

  function toggleCardPin(id: string) {
    let changed = false
    const next = get().cards.map(card => {
      if (card.id !== id) return card
      changed = true
      const pinned = card.pinned !== true
      if (!card.artifact) {
        if (pinned) {
          knownRemoved.delete(id)
          locallyRestoredIds.add(id)
        } else {
          locallyRestoredIds.delete(id)
        }
      }
      return { ...card, pinned }
    })
    if (changed) {
      patch({ cards: next })
      persistWorkspace()
    }
  }

  function addArtifact(artifact: InteractiveArtifact, sessionId?: string) {
    if (!isInteractiveArtifact(artifact)) return false
    if (get().cards.some(card => card.id === artifact.id)) return false
    patch({
      cards: [{
        id: artifact.id,
        type: artifact.type,
        title: artifact.title,
        content: artifact.body,
        createdAt: Date.now(),
        pinned: true,
        artifact,
      }, ...get().cards],
      activeCardId: artifact.id,
    })
    open()
    setTab('canvas', sessionId)
    return true
  }

  function markArtifactActionSubmitted(artifactId: string, actionId: string) {
    patch({
      cards: get().cards.map(card => {
        if (card.id !== artifactId || !card.artifact) return card
        return {
          ...card,
          artifact: {
            ...card.artifact,
            actions: card.artifact.actions.map(action => ({
              ...action,
              style: action.id === actionId ? 'secondary' : action.style,
            })),
          },
        }
      }),
    })
    persistWorkspace()
  }

  /** ARTIFACT-ACK-001：后端 artifact_result 失败时回滚乐观标记（动作从未执行，
   *  UI 不能永久显示"已提交"）。恢复 primary 样式并移除已提交标记。 */
  function revertArtifactAction(artifactId: string, actionId: string) {
    patch({
      cards: get().cards.map(card => {
        if (card.id !== artifactId || !card.artifact) return card
        return {
          ...card,
          artifact: {
            ...card.artifact,
            actions: card.artifact.actions.map(action => ({
              ...action,
              style: action.id === actionId ? (action.style === 'secondary' ? 'primary' : action.style) : action.style,
            })),
          },
        }
      }),
    })
    persistWorkspace()
  }

  /** ARTIFACT-RESULT-001：artifact 动作执行结果（"预览"的文件内容等）。 */
  function setArtifactResult(artifactId: string, actionId: string, content: string, error?: string) {
    const next = new Map(get().artifactResults)
    next.set(`${artifactId}:${actionId}`, { content, error })
    patch({ artifactResults: next })
  }

  function getArtifactResult(artifactId: string, actionId: string) {
    return get().artifactResults.get(`${artifactId}:${actionId}`)
  }

  return {
    isOpen: _uiState.isOpen,
    activeTab: _uiState.activeTab,
    sessionTabs: _uiState.sessionTabs ?? {},
    openedPanes: new Map(),
    setOpenedPanes: (sessionId, tabs) => set((state) => {
      const openedPanes = new Map(state.openedPanes)
      openedPanes.delete(sessionId)
      if (tabs.length) openedPanes.set(sessionId, tabs)
      if (openedPanes.size > MAX_SESSION_TABS) {
        const oldest = openedPanes.keys().next().value
        if (oldest !== undefined) openedPanes.delete(oldest)
      }
      return { openedPanes }
    }),
    width: _uiState.width,
    maximized: _uiState.maximized,
    splitLayouts: _uiState.splitLayouts,
    paneOrder: _uiState.paneOrder,
    floatingPane: null,
    cards: restored.cards,
    activeCardId: restored.activeCardId,
    artifactResults: new Map<string, { content: string; error?: string }>(),
    ...deriveCards(restored.cards, restored.activeCardId),
    open,
    close,
    toggle,
    setTab,
    setWidth,
    toggleMaximized,
    setSplitMode,
    setSplitRatio,
    resetSplitLayout,
    reorderPane,
    floatPane,
    setFloatingRect,
    dockFloatingPane,
    addCard,
    addArtifact,
    markArtifactActionSubmitted,
    revertArtifactAction,
    setArtifactResult,
    getArtifactResult,
    removeCard,
    selectCard,
    toggleCardPin,
  }
})

// MULTI-WINDOW-003：跨窗口画布同步。完整快照包含 pinned 卡片、unpinned 标记
// 与删除墓碑；storage 事件按快照对账，移除/取消置顶会同步到其它窗口。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === WORKSPACE_UI_STORAGE_KEY) {
      try {
        const parsed = parseWorkspaceUiState(event.newValue ? JSON.parse(event.newValue) : null)
        useWorkbenchStore.setState((current) => ({
          isOpen: parsed.isOpen,
          activeTab: parsed.activeTab,
          width: parsed.width,
          maximized: parsed.maximized,
          splitLayouts: parsed.splitLayouts,
          paneOrder: parsed.paneOrder,
          // 其它窗口升级前写入的旧快照不带 sessionTabs 时，保留本窗口已知会话映射。
          sessionTabs: Object.keys(parsed.sessionTabs ?? {}).length > 0 ? parsed.sessionTabs! : current.sessionTabs,
        }))
      } catch {
        // 忽略损坏的跨窗口 UI 状态
      }
      return
    }
    if (event.key !== WORKSPACE_STORAGE_KEY || !event.newValue) return
    try {
      const incoming = parseStoredSnapshot(JSON.parse(event.newValue))
      for (const [id, ts] of Object.entries(incoming.removed)) {
        if (locallyRestoredIds.has(id)) continue
        const existing = knownRemoved.get(id) ?? 0
        if (ts > existing) knownRemoved.set(id, ts)
      }
      pruneRemoved()
      useWorkbenchStore.setState((s) => {
        const removedIds = new Set(knownRemoved.keys())
        const unpinnedIds = new Set(incoming.unpinned.filter(id => !locallyRestoredIds.has(id)))
        const incomingMap = new Map(
          incoming.cards
            .filter(card => !removedIds.has(card.id) && !unpinnedIds.has(card.id))
            .map(card => [card.id, card] as const),
        )
        const nextCards: CanvasCard[] = []
        const seen = new Set<string>()
        for (const card of s.cards) {
          if (seen.has(card.id)) continue
          if (card.artifact) {
            nextCards.push(card)
            seen.add(card.id)
            continue
          }
          if (removedIds.has(card.id)) {
            seen.add(card.id)
            continue
          }
          if (unpinnedIds.has(card.id)) {
            nextCards.push({ ...card, pinned: false })
            seen.add(card.id)
            continue
          }
          const incomingCard = incomingMap.get(card.id)
          if (incomingCard) {
            nextCards.push(incomingCard)
            seen.add(card.id)
            incomingMap.delete(card.id)
            continue
          }
          if (card.pinned === true) {
            seen.add(card.id)
            continue
          }
          nextCards.push(card)
          seen.add(card.id)
        }
        for (const card of incomingMap.values()) {
          if (seen.has(card.id)) continue
          nextCards.push(card)
          seen.add(card.id)
        }
        let activeCardId = s.activeCardId
        if (!nextCards.some(card => card.id === activeCardId)) {
          activeCardId = incoming.activeCardId && nextCards.some(card => card.id === incoming.activeCardId)
            ? incoming.activeCardId
            : nextCards[0]?.id ?? null
        }
        return { cards: nextCards, activeCardId, ...deriveCards(nextCards, activeCardId) }
      })
    } catch {
      // 忽略损坏的跨窗口载荷
    }
  })
}
