import { forwardRef, useEffect, useId, useImperativeHandle, useRef } from 'react'
import {
  COMPANION_MOTION_SPEC,
  fullMorphFrameAt,
  lightMorphFrameAt,
  playPopSound,
  reverseMorphFrameAt,
  blobPathAt,
  type Rect,
} from '../../lib/companion-motion'
import { LiquidWaveLayer } from './liquid-waves'

export type MorphKind = 'toFull' | 'toCompact' | 'toOrb' | 'fromFullToCompact' | 'fromFullToOrb' | 'light'

export interface StartMorphOptions {
  seq: number
  kind: MorphKind
  fromRect: Rect
  toRect: Rect
  reduced?: boolean
  captureFrame?: () => Promise<{ bgra: Uint8Array; width: number; height: number; previewUrl?: string } | null>
}

export interface MorphMetrics {
  seq: number
  kind: MorphKind
  reduced: boolean
  durationMs: number
  overshootRatio: number
  dropletPhaseSeen: boolean
  waveActiveFrames: number
  waveDrawnFrames: number
  waveFallback: string
  shakeMaxX: number
  shakeMinX: number
  soundPlayed: boolean
  finalTransform: string
  cancelled: boolean
  actualDurationMs?: number
  frameP95Ms?: number
  frameMedianMs?: number
  frameCount?: number
  textureReadyMs?: number
}

export interface LiquidMorphHandle {
  startTransition: (opts: StartMorphOptions) => void
  setIdleRect: (rect: Rect, borderRadiusPx: number, shadow?: boolean) => void
  cancel: () => void
}

interface Props {
  soundEnabled?: boolean
  onPhaseChange?: (phase: 'idle' | 'goo' | 'pop' | 'shake' | 'done', seq: number) => void
  onMetrics?: (metrics: MorphMetrics) => void
}

interface ActiveRun {
  seq: number
  rafId: number
  cancelled: boolean
}

/** 借鉴开源液态动效思路：只改 SVG path d / opacity 与 GPU transform，不用全屏 SVG blur filter，也不逐帧改 width/height。 */
export const LiquidMorphStage = forwardRef<LiquidMorphHandle, Props>(function LiquidMorphStage(
  { soundEnabled = true, onPhaseChange, onMetrics },
  ref,
) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const shellRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const blobWrapRef = useRef<SVGGElement>(null)
  const clipPathRef = useRef<SVGPathElement>(null)
  const rimGlowRef = useRef<SVGPathElement>(null)
  const rimPathRef = useRef<SVGPathElement>(null)
  const sheenRef = useRef<SVGRectElement>(null)
  const snapImgRef = useRef<SVGImageElement>(null)
  const circleRefs = useRef<Array<SVGCircleElement | null>>([])
  const waveBoxRef = useRef<HTMLDivElement>(null)
  const waveRef = useRef<LiquidWaveLayer | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const activeRef = useRef<ActiveRun | null>(null)
  const phaseCbRef = useRef(onPhaseChange)
  phaseCbRef.current = onPhaseChange
  const metricsCbRef = useRef(onMetrics)
  metricsCbRef.current = onMetrics

  const hideShell = (shell: HTMLDivElement | null) => {
    if (!shell) return
    shell.style.opacity = '0'
    shell.style.visibility = 'hidden'
    shell.style.pointerEvents = 'none'
    shell.style.transform = 'none'
  }

  const cancelActive = (markCancelled: boolean) => {
    const cur = activeRef.current
    if (!cur) return
    cur.cancelled = true
    cancelAnimationFrame(cur.rafId)
    activeRef.current = null
    if (markCancelled) {
      hideShell(shellRef.current)
      const inner = innerRef.current
      if (inner) { inner.style.transform = 'none'; inner.dataset.morphPhase = 'idle'; inner.dataset.morphSeq = String(cur.seq) }
      waveRef.current?.hide()
    }
  }

  useImperativeHandle(ref, () => ({
    cancel: () => cancelActive(true),
    setIdleRect: () => {
      cancelActive(true)
      hideShell(shellRef.current)
      const inner = innerRef.current
      if (inner) { inner.style.transform = 'none'; inner.dataset.morphPhase = 'idle' }
      waveRef.current?.hide()
    },
    startTransition: (opts: StartMorphOptions) => {
      cancelActive(true)
      const shell = shellRef.current
      const inner = innerRef.current
      if (!shell || !inner) return

      const vw = Math.max(64, opts.toRect.width)
      const vh = Math.max(64, opts.toRect.height)
      const toClient: Rect = { x: 0, y: 0, width: vw, height: vh }
      shell.style.left = '0px'
      shell.style.top = '0px'
      shell.style.width = `${vw}px`
      shell.style.height = `${vh}px`
      shell.style.visibility = 'visible'
      shell.style.opacity = '1'
      shell.style.transform = 'none'
      inner.style.transform = 'none'
      svgRef.current?.setAttribute('viewBox', `0 0 ${vw} ${vh}`)

      const waveBox = waveBoxRef.current
      const layer = waveRef.current
      if (layer && waveBox && layer.canvas.parentElement !== waveBox) layer.attach(waveBox)
      layer?.hide()

      const waveSnap = { textureReadyMs: 0 }
      const run: ActiveRun = { seq: opts.seq, rafId: 0, cancelled: false }
      activeRef.current = run
      const startWall = performance.now()
      let start = 0

      // 全程只抓一次屏：同一份像素既做液团内部的真实画面填充，又上传为拍 3 WebGL 波浪贴图。
      // 消除两次 capturePage 与二次编码在拍 2 峰值期争抢主线程导致的掉帧与贴图迟到。
      if (!opts.reduced && opts.captureFrame) {
        void opts.captureFrame().then((raw) => {
          if (run.cancelled || !raw) return
          const img = snapImgRef.current
          if (img) {
            if (raw.previewUrl) { img.setAttribute('href', raw.previewUrl); img.style.display = '' }
            else { img.removeAttribute('href'); img.style.display = 'none' }
          }
          if (layer?.supported && layer.uploadRawFrame(raw) && !waveSnap.textureReadyMs) {
            waveSnap.textureReadyMs = Math.max(1, Math.round(performance.now() - startWall))
          }
        }).catch(() => {})
      }

      const totalMs = opts.reduced
        ? COMPANION_MOTION_SPEC.reducedDurationMs
        : opts.kind === 'toFull'
          ? COMPANION_MOTION_SPEC.fullDurationMs
          : opts.kind === 'fromFullToCompact' || opts.kind === 'fromFullToOrb'
            ? COMPANION_MOTION_SPEC.reverseDurationMs
            : COMPANION_MOTION_SPEC.morphLightDurationMs

      const metrics: MorphMetrics = {
        seq: opts.seq, kind: opts.kind, reduced: Boolean(opts.reduced), durationMs: totalMs,
        overshootRatio: 1, dropletPhaseSeen: false, waveActiveFrames: 0, waveDrawnFrames: 0,
        waveFallback: layer?.supported ? '' : (layer?.fallbackReason || 'webgl-unavailable'),
        shakeMaxX: 0, shakeMinX: 0, soundPlayed: false, finalTransform: '', cancelled: false,
      }

      const frameIntervals: number[] = []
      let lastFrameT: number | null = null
      let phase: string = ''
      const setPhase = (p: 'idle' | 'goo' | 'pop' | 'shake' | 'done') => {
        if (phase === p) return
        phase = p
        inner.dataset.morphPhase = p
        inner.dataset.morphSeq = String(opts.seq)
        shell.dataset.morphPhase = p
        shell.dataset.morphSeq = String(opts.seq)
        phaseCbRef.current?.(p, opts.seq)
      }

      const tick = (nowMs: number) => {
        if (run.cancelled || activeRef.current !== run) return
        if (!start) start = nowMs
        const t = nowMs - start
        if (lastFrameT !== null && t > lastFrameT) frameIntervals.push(t - lastFrameT)
        lastFrameT = t

        const frame = opts.reduced
          ? fullMorphFrameAt(t, opts.fromRect, toClient, { reduced: true })
          : opts.kind === 'toFull'
            ? fullMorphFrameAt(t, opts.fromRect, toClient)
            : opts.kind === 'fromFullToCompact' || opts.kind === 'fromFullToOrb'
              ? reverseMorphFrameAt(t, opts.fromRect, toClient)
              : lightMorphFrameAt(t, opts.fromRect, toClient)

        metrics.shakeMaxX = Math.max(metrics.shakeMaxX, frame.shake.x)
        metrics.shakeMinX = Math.min(metrics.shakeMinX, frame.shake.x)

        const shakeX = frame.shake.x
        const shakeY = frame.shake.y
        inner.style.transform = shakeX || shakeY
          ? `translate3d(${shakeX.toFixed(2)}px, ${shakeY.toFixed(2)}px, 0)`
          : 'none'

        // 液态轮廓：客户端坐标直接求值，无需缩放壳层（避免每帧重排与图像拉伸错位）
        const svg = svgRef.current
        const blobWrap = blobWrapRef.current
        if (svg && blobWrap) {
          if (opts.reduced) {
            blobWrap.setAttribute('opacity', '0')
          } else {
            const isFullMorph = opts.kind === 'toFull'
            const d = blobPathAt(isFullMorph ? t : t * 0.9, opts.fromRect, toClient)
            clipPathRef.current?.setAttribute('d', d)
            rimPathRef.current?.setAttribute('d', d)
            rimGlowRef.current?.setAttribute('d', d)
            const rect = frame.rect
            if (snapImgRef.current) {
              snapImgRef.current.setAttribute('x', String(rect.x))
              snapImgRef.current.setAttribute('y', String(rect.y))
              snapImgRef.current.setAttribute('width', String(Math.max(1, rect.width)))
              snapImgRef.current.setAttribute('height', String(Math.max(1, rect.height)))
            }
            // 拍 1 银白液态感最强，拍 2 后段透出真实上一帧 UI 拉伸感，拍 3 前 240ms 渐隐露出底层真实应用
            const fadeOut = isFullMorph
              ? (t < 540 ? 1 : Math.max(0, 1 - (t - 540) / 220))
              : (t < totalMs * 0.55 ? 1 : Math.max(0, 1 - (t - totalMs * 0.55) / (totalMs * 0.45)))
            blobWrap.setAttribute('opacity', fadeOut.toFixed(3))
            if (sheenRef.current) {
              const silverBoost = t < 260 ? 0.55 : Math.max(0.08, 0.55 * (1 - (t - 260) / 260))
              sheenRef.current.setAttribute('opacity', silverBoost.toFixed(3))
            }
            const goo = frame.gooeyActive || (opts.kind !== 'toFull' && t < 240)
            svg.style.opacity = fadeOut > 0.001 ? '1' : '0'
            if (goo && t < 380) {
              metrics.dropletPhaseSeen = true
              // 液滴紧贴当前液团轮廓外扩内收（像液态触手融合在主液团上），不做脱离主体的孤立散点
              const cxB = rect.x + rect.width / 2
              const cyB = rect.y + rect.height / 2
              const rxB = Math.max(opts.fromRect.width, rect.width) * 0.42
              const ryB = Math.max(opts.fromRect.height, rect.height) * 0.42
              const rB = Math.max(8, Math.min(44, Math.min(rect.width, rect.height) * 0.13 + 12))
              const dropFade = Math.max(0, Math.min(1, (360 - t) / 120))
              for (let i = 0; i < 6; i++) {
                const c = circleRefs.current[i]
                if (!c) continue
                const angle = (i / 6) * Math.PI * 2 + Math.sin(t * 0.016 + i * 1.7) * 0.38
                const pulse = 0.86 + 0.22 * Math.sin(t * 0.03 + i * 2.1)
                c.setAttribute('cx', (cxB + Math.cos(angle) * rxB * pulse).toFixed(1))
                c.setAttribute('cy', (cyB + Math.sin(angle) * ryB * pulse).toFixed(1))
                c.setAttribute('r', (rB * (0.8 + 0.25 * Math.cos(t * 0.025 + i))).toFixed(1))
                c.setAttribute('opacity', dropFade.toFixed(3))
              }
            } else {
              for (let i = 0; i < 6; i++) circleRefs.current[i]?.setAttribute('opacity', '0')
            }
          }
        }

        if (opts.kind === 'toFull' && !opts.reduced) {
          if (layer && frame.waveAmp > 0) {
            const waveFade = t > 850 ? Math.max(0, 1 - (t - 850) / 110) : 1
            layer.render({
              opacity: waveFade * 0.96,
              amp: Math.min(1, frame.waveAmp * 1.25),
              age1: t >= 560 ? (t - 560) / 1000 : -1,
              age2: t >= 745 ? (t - 745) / 1000 : -1,
              p1: [0.42, 0.5],
              p2: [0.58, 0.5],
            })
            if (layer.textureUploaded && t >= 540) metrics.waveActiveFrames++
            metrics.waveDrawnFrames = layer.drawnFrames
            metrics.waveFallback = metrics.waveFallback || layer.fallbackReason || ''
          } else {
            layer?.hide()
          }
          if (!opts.reduced && !metrics.soundPlayed && t >= COMPANION_MOTION_SPEC.soundAtMs) {
            metrics.soundPlayed = true
            try {
              if (!audioCtxRef.current) audioCtxRef.current = new AudioContext()
              playPopSound(audioCtxRef.current, soundEnabled, false)
            } catch { /* 音效降级忽略 */ }
          }
        }

        const targetW = opts.kind.startsWith('fromFull') ? opts.fromRect.width : toClient.width
        if (!opts.kind.startsWith('fromFull') && frame.rect.width > targetW * 1.005) {
          metrics.overshootRatio = Math.max(metrics.overshootRatio, frame.rect.width / Math.max(1, targetW))
        }

        if (opts.kind === 'toFull') {
          if (t < COMPANION_MOTION_SPEC.gooEndMs) setPhase('goo')
          else if (t < COMPANION_MOTION_SPEC.shakeStartMs) setPhase('pop')
          else setPhase('shake')
        } else {
          setPhase(t < totalMs * 0.5 ? 'goo' : 'pop')
        }

        if (t >= totalMs || frame.done) {
          setPhase('done')
          waveRef.current?.hide()
          hideShell(shell)
          inner.style.transform = 'none'
          if (svg) svg.style.opacity = '0'
          activeRef.current = null
          metrics.finalTransform = getComputedStyle(shell).transform
          metrics.actualDurationMs = Math.round(t)
          const sorted = [...frameIntervals].sort((a, b) => a - b)
          metrics.frameP95Ms = sorted.length ? Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!.toFixed(2)) : 0
          metrics.frameMedianMs = sorted.length ? Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(2)) : 0
          metrics.frameCount = frameIntervals.length + 1
          metrics.textureReadyMs = waveSnap.textureReadyMs
          metrics.waveDrawnFrames = layer?.drawnFrames ?? 0
          metrics.waveFallback = metrics.waveFallback || layer?.fallbackReason || ''
          metricsCbRef.current?.(metrics)
          return
        }
        run.rafId = requestAnimationFrame(tick)
      }
      run.rafId = requestAnimationFrame(tick)
    },
  }), [soundEnabled])

  useEffect(() => {
    return () => {
      cancelActive(true)
      waveRef.current?.dispose()
      waveRef.current = null
      if (audioCtxRef.current) void audioCtxRef.current.close().catch(() => {})
      audioCtxRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!waveRef.current && waveBoxRef.current) {
      waveRef.current = new LiquidWaveLayer(document, () => { waveRef.current?.hide() })
      waveRef.current.attach(waveBoxRef.current)
    }
  }, [])

  const gid = (name: string) => `${name}-${uid}`

  return (
    <div className="fixed inset-0 overflow-hidden" style={{ pointerEvents: 'none', zIndex: 40 }} data-companion-stage="true">
      <div
        ref={shellRef}
        data-companion-shell="true"
        data-morph-phase="idle"
        style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', pointerEvents: 'none', visibility: 'hidden', opacity: 0, overflow: 'hidden' }}
      >
        <div ref={innerRef} data-morph-phase="idle" style={{ position: 'absolute', inset: 0, transformOrigin: '50% 50%', willChange: 'transform' }}>
          <svg ref={svgRef} width="100%" height="100%" viewBox="0 0 100 100" style={{ position: 'absolute', inset: 0, overflow: 'hidden', opacity: 0 }} aria-hidden="true">
            <defs>
              <linearGradient id={gid('mobLiq')} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" style={{ stopColor: 'var(--mob-liquid-hi)' }} />
                <stop offset="48%" style={{ stopColor: 'var(--mob-liquid-mid)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--mob-liquid-lo)' }} />
              </linearGradient>
              <radialGradient id={gid('mobDrop')} cx="35%" cy="30%" r="70%">
                <stop offset="0%" style={{ stopColor: 'var(--mob-hi)' }} />
                <stop offset="55%" style={{ stopColor: 'var(--mob-drop-mid)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--mob-drop-lo)' }} />
              </radialGradient>
              <linearGradient id={gid('mobRim')} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" style={{ stopColor: 'var(--mob-hi)' }} stopOpacity="0.95" />
                <stop offset="50%" style={{ stopColor: 'var(--mob-rim-mid)' }} stopOpacity="0.7" />
                <stop offset="100%" style={{ stopColor: 'var(--mob-rim-lo)' }} stopOpacity="0.85" />
              </linearGradient>
              <clipPath id={gid('mobClip')}>
                <path ref={clipPathRef} d="" />
              </clipPath>
            </defs>
            <g ref={blobWrapRef} opacity="0">
              <g clipPath={`url(#${gid('mobClip')})`}>
                <rect x={-2000} y={-2000} width={6000} height={6000} fill={`url(#${gid('mobLiq')})`} />
                <image ref={snapImgRef} x="0" y="0" width="0" height="0" preserveAspectRatio="none" opacity="0.85" style={{ display: 'none' }} />
                <rect ref={sheenRef} x={-2000} y={-2000} width={6000} height={6000} fill={`url(#${gid('mobLiq')})`} opacity="0.5" />
              </g>
              <path ref={rimGlowRef} d="" fill="none" style={{ stroke: 'var(--mob-hi)' }} strokeOpacity="0.28" strokeWidth="10" strokeLinejoin="round" />
              <path ref={rimPathRef} d="" fill="none" stroke={`url(#${gid('mobRim')})`} strokeWidth="3.2" strokeLinejoin="round" />
              {Array.from({ length: 6 }, (_, i) => (
                <circle key={i} ref={(el) => { circleRefs.current[i] = el }} r="20" cx="-100" cy="-100" fill={`url(#${gid('mobDrop')})`} opacity="0" />
              ))}
            </g>
          </svg>
          <div ref={waveBoxRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} data-wave-box="true" />
        </div>
      </div>
    </div>
  )
})
