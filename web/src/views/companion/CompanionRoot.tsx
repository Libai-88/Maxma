import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BrowserRouter } from 'react-router-dom'
import { AppContent } from '../../router'
import { ErrorBoundary } from '../../components/common/ErrorBoundary'
import { LiquidMorphStage, type LiquidMorphHandle, type MorphKind, type MorphMetrics } from '../../components/companion/LiquidMorphStage'
import { CompactView } from '../../components/companion/CompactView'
import { useSessionStore } from '../../stores/session'
import { showToast } from '../../lib/toast'
import type { CompanionMode, CompanionRect, CompanionState } from '../../types/desktop'

type PanelMode = 'compact' | 'full'

function reducedMotionEnabled(): boolean {
  try {
    if (localStorage.getItem('maxma_companion_reduced_motion') === '1') return true
  } catch { /* 隐私模式忽略 */ }
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function CompanionRoot() {
  const bridge = window.maxmaDesktop?.companion
  const [viewMode, setViewMode] = useState<PanelMode>('compact')
  const viewModeRef = useRef<PanelMode>('compact')
  viewModeRef.current = viewMode
  const [compactVisited, setCompactVisited] = useState(true)
  const [fullVisited, setFullVisited] = useState(false)
  const [pinned, setPinned] = useState(false)

  const stageRef = useRef<LiquidMorphHandle>(null)
  const baseLayerRef = useRef<HTMLDivElement>(null)
  const animatingRef = useRef(false)
  const nextModeRef = useRef<PanelMode>('compact')
  const handledMorphSeqRef = useRef(0)
  const seqCounterRef = useRef(0)
  const applyingRemoteSession = useRef(false)

  const applyMorphFromState = useCallback((s: CompanionState) => {
    const m = s.morph
    if (!m || m.seq === handledMorphSeqRef.current || m.toMode === 'orb') return
    const target: PanelMode = m.toMode
    handledMorphSeqRef.current = m.seq
    const reduced = reducedMotionEnabled()
    animatingRef.current = true
    nextModeRef.current = target
    viewModeRef.current = target
    setCompactVisited(true)
    setFullVisited(true)
    setViewMode(target)
    if (target === 'compact') document.title = 'Maxma 悬浮球'
    document.documentElement.dataset.companionSettledMode = 'morphing'
    document.documentElement.dataset.companionMode = target

    const fromRect: CompanionRect = {
      x: m.fromScreen.x - m.toScreen.x,
      y: m.fromScreen.y - m.toScreen.y,
      width: m.fromScreen.width,
      height: m.fromScreen.height,
    }
    const toRect: CompanionRect = { x: 0, y: 0, width: m.toScreen.width, height: m.toScreen.height }
    const kind: MorphKind = target === 'full'
      ? 'toFull'
      : m.fromMode === 'full' || m.fromScreen.width >= 800
        ? 'fromFullToCompact'
        : 'light'

    seqCounterRef.current = m.seq
    if (baseLayerRef.current) baseLayerRef.current.style.opacity = '0.5'
    stageRef.current?.startTransition({
      seq: m.seq,
      kind,
      fromRect,
      toRect,
      reduced,
      captureFrame: () => bridge?.captureFrame() ?? Promise.resolve(null),
    })
  }, [bridge])

  useEffect(() => {
    let alive = true
    void bridge?.getState().then((s) => {
      if (!alive) return
      setPinned(s.pinned)
      const initial: PanelMode = s.morph?.toMode === 'full' || s.morph?.toMode === 'compact' ? s.morph.toMode : s.mode === 'full' ? 'full' : 'compact'
      viewModeRef.current = initial
      setViewMode(initial)
      if (initial === 'full') setFullVisited(true)
      document.documentElement.dataset.companionMode = initial
      document.documentElement.dataset.companionSettledMode = initial
      document.title = initial === 'full' ? 'Maxma' : 'Maxma 悬浮球'
      if (s.morph && s.mode !== 'orb' && Date.now() - (s.morph.at || 0) < 3000) {
        applyMorphFromState(s)
      } else {
        handledMorphSeqRef.current = s.morph?.seq || 0
      }
    })

    void useSessionStore.getState().initIfNeeded().then(() => {
      const saved = localStorage.getItem('maxma_session_id')
      const cur = useSessionStore.getState().sessionId
      if (saved && saved !== cur) void useSessionStore.getState().switchSession(saved)
    })

    const onCompState = (s: CompanionState) => {
      if (!alive) return
      setPinned(s.pinned)
      if (!s.visible) window.dispatchEvent(new CustomEvent('maxma:voice-stop-dictation'))
      if (s.morph) { applyMorphFromState(s); return }
      if (!animatingRef.current && (s.mode === 'compact' || s.mode === 'full') && s.mode !== viewModeRef.current) {
        viewModeRef.current = s.mode
        setViewMode(s.mode)
        document.documentElement.dataset.companionSettledMode = s.mode
        document.documentElement.dataset.companionMode = s.mode
      }
    }
    const onCompNotice = (p: { type: string; message?: string }) => {
      if (p.type === 'hotkey-error' && p.message) showToast(p.message, 'warning')
      if (p.type === 'toggle-live') window.dispatchEvent(new CustomEvent('maxma:companion-toggle-live'))
    }
    const onCompSession = (sid: string) => {
      if (!sid || sid === useSessionStore.getState().sessionId) return
      applyingRemoteSession.current = true
      void useSessionStore.getState().switchSession(sid).finally(() => { applyingRemoteSession.current = false })
    }
    bridge?.onState(onCompState)
    bridge?.onNotice(onCompNotice)
    bridge?.onSessionSync(onCompSession)
    return () => {
      alive = false
      bridge?.offState(onCompState)
      bridge?.offSessionSync(onCompSession)
      bridge?.offNotice(onCompNotice)
    }
  }, [bridge, applyMorphFromState])

  const runTo = useCallback(async (target: CompanionMode) => {
    if (!bridge || animatingRef.current || (target !== 'compact' && target !== 'full')) return
    if (target === viewModeRef.current) return
    await bridge.setMode(target)
  }, [bridge])

  const onPhaseChange = useCallback((phase: string) => {
    const base = baseLayerRef.current
    if (!base) return
    if (phase === 'goo') base.style.opacity = '0.5'
    else if (phase === 'pop' || phase === 'shake' || phase === 'done') base.style.opacity = '1'
  }, [])

  const onMetrics = useCallback(async (m: MorphMetrics) => {
    if (m.cancelled || m.seq !== seqCounterRef.current) return
    ;(window as unknown as Record<string, unknown>).__maxmaCompanionLastMorph = m
    animatingRef.current = false
    const target = nextModeRef.current
    viewModeRef.current = target
    setViewMode(target)
    stageRef.current?.setIdleRect({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, 0, false)
    if (baseLayerRef.current) baseLayerRef.current.style.opacity = '1'
    document.documentElement.dataset.companionSettledMode = target
    document.documentElement.dataset.companionMode = target
  }, [])

  useEffect(() => {
    if (viewMode !== 'full') document.title = 'Maxma 悬浮球'
  }, [viewMode])

  // 空闲预热完整应用树（display:none 隐藏不卸载）：切全屏零 React 重挂载、会话 WS 不中断
  useEffect(() => {
    if (fullVisited) return
    const timer = setTimeout(() => setFullVisited(true), 60)
    return () => clearTimeout(timer)
  }, [fullVisited])

  useLayoutEffect(() => {
    if (animatingRef.current) return
    stageRef.current?.setIdleRect({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, 0, false)
  }, [viewMode])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key !== 'Escape') return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'TEXTAREA' || tag === 'INPUT' || (e.target as HTMLElement | null)?.isContentEditable) return
      if (animatingRef.current) return
      e.preventDefault()
      void bridge?.hideToTray()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])

  const handleSessionChange = (sid: string) => {
    if (!sid) return
    void useSessionStore.getState().switchSession(sid)
    if (!applyingRemoteSession.current) void bridge?.broadcastSession(sid)
  }

  return (
    <div className="relative size-full overflow-hidden" style={{ background: 'transparent', width: '100vw', height: '100vh' }} data-companion-root={viewMode}>
      <ErrorBoundary>
        <BrowserRouter>
          <div
            ref={baseLayerRef}
            style={{ position: 'absolute', inset: 0, zIndex: 1, overflow: 'hidden', opacity: 1, transition: 'opacity 200ms ease-out' }}
            data-companion-base-layer="true"
          >
            {compactVisited && (
              <div style={{ display: viewMode === 'compact' ? 'block' : 'none', position: 'absolute', inset: 0 }}>
                <CompactView
                  pinned={pinned}
                  onTogglePin={() => { void bridge?.setPinned(!pinned) }}
                  onExpandFull={() => { void runTo('full') }}
                  onCollapseOrb={() => { void bridge?.setMode('orb') }}
                  onSessionChange={handleSessionChange}
                />
              </div>
            )}
            {fullVisited && (
              <div style={{ display: viewMode === 'full' ? 'block' : 'none', position: 'absolute', inset: 0 }} data-companion-full-surface="true">
                <AppContent />
                <div className="fixed flex items-center gap-1 rounded-md border border-border bg-background p-2 elev-2" style={{ left: 12, bottom: 10, zIndex: 9999 }} data-companion-full-controls="true">
                  <button type="button" className="px-2 py-1 text-caption text-muted-foreground hover:text-foreground" aria-label="返回紧凑小窗" onClick={() => { void runTo('compact') }}>返回小窗</button>
                  <button type="button" className="px-2 py-1 text-caption text-muted-foreground hover:text-foreground" aria-label="收起为悬浮球" onClick={() => { void bridge?.setMode('orb') }}>收成球</button>
                </div>
              </div>
            )}
          </div>
        </BrowserRouter>
        <LiquidMorphStage ref={stageRef} soundEnabled={readSoundPref()} onPhaseChange={onPhaseChange} onMetrics={(m) => { void onMetrics(m) }} />
      </ErrorBoundary>
    </div>
  )
}

function readSoundPref(): boolean {
  try { return localStorage.getItem('maxma_companion_sound') !== '0' } catch { return true }
}
