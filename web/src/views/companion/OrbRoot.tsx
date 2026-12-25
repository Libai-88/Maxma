import { useCallback, useEffect, useRef, useState } from 'react'
import { OrbView } from '../../components/companion/OrbView'

export function OrbRoot() {
  const bridge = window.maxmaDesktop?.companion
  const [orbAnchor, setOrbAnchor] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [voiceStatus, setVoiceStatus] = useState<'idle' | 'listening' | 'speaking'>('idle')
  // 实时声压（0..1）：由 voice-service 每 100ms 广播的 level 事件驱动，直接喂给云体做鼓起/光晕度量。
  const [voiceLevel, setVoiceLevel] = useState(0)
  const anchorRef = useRef(orbAnchor)
  anchorRef.current = orbAnchor
  const lastEmitRef = useRef(0)

  useEffect(() => {
    let alive = true
    void bridge?.getState().then((s) => {
      if (!alive) return
      anchorRef.current = s.orbAnchor
      setOrbAnchor(s.orbAnchor)
      document.documentElement.dataset.companionMode = 'orb'
    })
    const onState = (s: { orbAnchor?: { x: number; y: number }; visible?: boolean }) => {
      if (!alive) return
      if (s.orbAnchor) { anchorRef.current = s.orbAnchor; setOrbAnchor(s.orbAnchor) }
      if (s.visible === false) window.dispatchEvent(new CustomEvent('maxma:voice-stop-dictation'))
    }
    bridge?.onState(onState)
    const voiceBridge = window.maxmaDesktop?.voice
    const onVoice = (ev: { live?: boolean; kind?: string; state?: string; rms?: number }) => {
      if (!ev.live) return
      if (ev.kind === 'level') {
        setVoiceLevel(typeof ev.rms === 'number' && Number.isFinite(ev.rms) ? Math.max(0, Math.min(1, ev.rms)) : 0)
        return
      }
      if (ev.state === 'speaking') setVoiceStatus('speaking')
      else if (ev.state === 'listening') setVoiceStatus('listening')
      else if (ev.state === 'idle' || ev.state === 'paused') {
        setVoiceStatus('idle')
        setVoiceLevel(0)
      }
    }
    voiceBridge?.onEvent(onVoice)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      void bridge?.hideToTray()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      alive = false
      bridge?.offState(onState)
      voiceBridge?.offEvent(onVoice)
      window.removeEventListener('keydown', onKey)
    }
  }, [bridge])

  const moveTo = useCallback((x: number, y: number) => {
    const next = { x, y }
    anchorRef.current = next
    setOrbAnchor(next)
    void bridge?.setOrbAnchor(next)
  }, [bridge])

  if (!bridge) return <div style={{ position: 'fixed', inset: 0, background: 'transparent' }} />

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }} data-companion-orb-root="true">
      <OrbView
        status={voiceStatus}
        level={voiceLevel}
        orbAnchor={orbAnchor}
        onExpand={() => { void bridge.setMode('compact') }}
        onHoldLive={() => { void bridge.startLive?.() }}
        onMenu={() => { void bridge.showOrbMenu?.() }}
        onDragMoveNative={(x, y) => {
          const now = Date.now()
          if (now - lastEmitRef.current < 32) return
          lastEmitRef.current = now
          moveTo(x, y)
        }}
        onDragEnd={(x, y, moved) => { if (moved) moveTo(x, y) }}
      />
    </div>
  )
}
