import { useCallback, useEffect, useRef, useState } from 'react'
import { BrowserRouter } from 'react-router-dom'
import { AppContent } from '../../router'
import { ErrorBoundary } from '../../components/common/ErrorBoundary'
import { CompactView } from '../../components/companion/CompactView'
import { buildStageMorphSpec, morphStageFrameAt } from '../../lib/surface-morph'
import { useSessionStore } from '../../stores/session'
import { showToast } from '../../lib/toast'
import type { CompanionMode, CompanionState } from '../../types/desktop'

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

  const surfaceRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef(0)
  const animatingRef = useRef(false)
  const handledMorphSeqRef = useRef(0)
  const applyingRemoteSession = useRef(false)

  const stopStageLoop = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }, [])

  const resetStageStyle = useCallback(() => {
    const stage = stageRef.current
    if (stage) {
      stage.style.width = ''
      stage.style.height = ''
      stage.style.transform = ''
      stage.style.opacity = ''
    }
  }, [])

  /**
   * 形态切换渲染契约（v2.8.31 固定舞台等比缩放）：
   * - 原生窗口几何由主进程补间（唯一形变来源）；
   * - 目标布局以目标尺寸一次性排版到固定舞台内，按当前窗口/目标尺寸做 GPU 等比缩放（≤1），
   *   全程不触发逐帧 DOM 重排、不穿过移动端断点、不把文字挤压折叠；
   * - 打断时直接用主进程给的新 fromScreen（等于当前真实窗口矩形）重算起点帧，C0 无缝接续。
   */
  const applyMorphFromState = useCallback((s: CompanionState) => {
    const m = s.morph
    if (!m || m.seq === handledMorphSeqRef.current) return
    handledMorphSeqRef.current = m.seq
    stopStageLoop()

    const toOrb = m.toMode === 'orb'
    const target: PanelMode = m.toMode === 'full' ? 'full' : 'compact'
    const reduced = reducedMotionEnabled()
    const spec = buildStageMorphSpec(m, reduced)

    animatingRef.current = true
    if (!toOrb) {
      viewModeRef.current = target
      setCompactVisited(true)
      setFullVisited(true)
      setViewMode(target)
      document.title = target === 'compact' ? 'Maxma 悬浮球' : 'Maxma'
      document.documentElement.dataset.companionMode = target
    }
    document.documentElement.dataset.companionSettledMode = 'morphing'
    if (!toOrb) document.documentElement.dataset.companionMorphing = target

    const startedAt = performance.now()
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      stopStageLoop()
      resetStageStyle()
      animatingRef.current = false
      const settledLabel = toOrb ? viewModeRef.current : target
      document.documentElement.dataset.companionSettledMode = settledLabel
      delete document.documentElement.dataset.companionMorphing
      ;(window as unknown as Record<string, unknown>).__maxmaCompanionLastMorph = {
        seq: m.seq, toMode: m.toMode, fromMode: m.fromMode, durationMs: spec.durationMs, reduced,
        actualDurationMs: Math.max(0, performance.now() - startedAt),
      }
    }

    if (spec.durationMs <= 0 || reduced) {
      finish()
      return
    }

    const writeFrame = (elapsed: number) => {
      const stage = stageRef.current
      const frame = morphStageFrameAt(elapsed, spec)
      if (stage) {
        stage.style.width = `${spec.stageWidth}px`
        stage.style.height = `${spec.stageHeight}px`
        stage.style.transform = `translate3d(${frame.x.toFixed(2)}px, ${frame.y.toFixed(2)}px, 0) scale(${frame.scale.toFixed(5)})`
        stage.style.opacity = frame.opacity.toFixed(4)
      }
    }

    const tick = () => {
      const elapsed = performance.now() - startedAt
      if (elapsed >= spec.durationMs) {
        finish()
        return
      }
      writeFrame(elapsed)
      rafRef.current = requestAnimationFrame(tick)
    }
    writeFrame(0)
    rafRef.current = requestAnimationFrame(tick)
  }, [resetStageStyle, stopStageLoop])

  useEffect(() => () => stopStageLoop(), [stopStageLoop])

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
    }).catch(() => { /* IPC 瞬时异常时保留默认 compact 渲染，不阻塞初始化 */ })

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
      if (p.type === 'start-live') window.dispatchEvent(new CustomEvent('maxma:companion-start-live'))
      if (p.type === 'voice-release') window.dispatchEvent(new CustomEvent('maxma:companion-voice-release'))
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

  // 形变进行中点击「展开/缩小」不再吞点击：随时从当前真实几何位置平滑接管。
  const runTo = useCallback(async (target: CompanionMode) => {
    if (!bridge || (target !== 'compact' && target !== 'full')) return
    if (!animatingRef.current && target === viewModeRef.current) return
    await bridge.setMode(target)
  }, [bridge])

  useEffect(() => {
    if (viewMode !== 'full') document.title = 'Maxma 悬浮球'
  }, [viewMode])

  // 空闲预热完整应用树（display:none 隐藏不卸载）：切全屏零 React 重挂载、会话 WS 不中断
  useEffect(() => {
    if (fullVisited) return
    const timer = setTimeout(() => setFullVisited(true), 60)
    return () => clearTimeout(timer)
  }, [fullVisited])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key !== 'Escape') return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'TEXTAREA' || tag === 'INPUT' || (e.target as HTMLElement | null)?.isContentEditable) return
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
            ref={surfaceRef}
            style={{ position: 'absolute', inset: 0, zIndex: 1, overflow: 'hidden', opacity: 1 }}
            data-companion-surface="true"
          >
            <div
              ref={stageRef}
              style={{ position: 'absolute', inset: 0, zIndex: 1, transformOrigin: '0 0', willChange: 'transform' }}
              data-companion-stage="true"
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
                  <div className="companion-full-controls fixed" style={{ left: 12, bottom: 10, zIndex: 9999 }} data-companion-full-controls="true">
                    <button type="button" aria-label="返回紧凑小窗" onClick={() => { void runTo('compact') }}>返回小窗</button>
                    <button type="button" aria-label="收起为悬浮球" onClick={() => { void bridge?.setMode('orb') }}>收成球</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </BrowserRouter>
      </ErrorBoundary>
    </div>
  )
}
