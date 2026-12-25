import { useEffect, useRef } from 'react'
import { ChevronDown, Hand, Square } from 'lucide-react'

import type { VoiceLane } from '../../lib/voice-intent-class'

export type VoiceStagePhase = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'paused'

/** 思考档位的用户话术：不出现 fast/medium 这类内部词，只讲「这句会多想还是直接做」。 */
const LANE_LABEL: Record<VoiceLane, string> = { fast: '快车道', balanced: '标准', plan: '规划' }
const LANE_TITLE: Record<VoiceLane, string> = {
  fast: '快车道：动作明确的短指令，跳过深度思考，延迟最低',
  balanced: '标准：留一点推理余量，兼顾速度与准确',
  plan: '规划：复合或少见指令，多花一点思考时间换一次做对',
}

const PHASE_LABEL: Record<string, string> = {
  listening: '在听你说',
  transcribing: '正在识别',
  thinking: '在思考',
  speaking: '在回答',
  paused: '已暂停',
  idle: '已停止',
}

/**
 * 全屏语音声场（DEC-13）。
 * 设计取向：不做频谱柱（那是"音响设备"的语汇，廉价且与助手无关），
 * 只做一条会随声音起伏的细线 + 两道外扩细环；
 * 说话时线的振幅来自真实麦克风电平，回答时振幅来自人声包络的近似曲线。
 * 交互必须留后路：右上收起、底部停止、Esc 打断，任何时刻都能一键退出沉浸。
 */
export function VoiceStage({
  phase,
  inputLevel,
  lastUserText,
  currentReplyText,
  errorMessage,
  lane,
  onCollapse,
  onStop,
  onInterrupt,
}: {
  phase: VoiceStagePhase
  inputLevel: number
  lastUserText?: string
  currentReplyText?: string
  errorMessage?: string
  /** 本句走的车道；只在有判定结果时展示，避免开麦前出现空标签。 */
  lane?: VoiceLane | null
  onCollapse: () => void
  onStop: () => void
  onInterrupt: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const phaseRef = useRef(phase)
  const levelRef = useRef(inputLevel)
  phaseRef.current = phase
  levelRef.current = inputLevel

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    let raf = 0
    let alive = true
    let smooth = 0
    const resize = () => {
      const r = canvas.getBoundingClientRect()
      canvas.width = Math.max(1, Math.round(r.width * dpr))
      canvas.height = Math.max(1, Math.round(r.height * dpr))
    }
    resize()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
    ro?.observe(canvas)

    const draw = () => {
      if (!alive) return
      const w = canvas.width
      const h = canvas.height
      ctx.clearRect(0, 0, w, h)
      const ph = phaseRef.current
      const now = performance.now() / 1000
      // 目标电平：听的时候用真实麦克风电平；说的时候用一条人声包络近似（有起伏但不刺）
      const target = ph === 'listening'
        ? Math.min(1, levelRef.current * 1.6)
        : ph === 'speaking'
          ? 0.34 + 0.26 * Math.abs(Math.sin(now * 2.1) * Math.sin(now * 0.7 + 1.3))
          : ph === 'thinking' || ph === 'transcribing' ? 0.14 + 0.05 * Math.sin(now * 1.4) : 0
      // 弹回平滑：往上跟得快、往下落得慢，像真实空气压力，不是数值抖动
      smooth += (target - smooth) * (target > smooth ? 0.34 : 0.09)

      const cy = h * 0.52
      const accent = ph === 'speaking' ? '91, 201, 190' : '58, 169, 159'
      // 主声带：三组不同频率的正弦叠在一起，避免"一条规则曲线"的机械感
      for (let layer = 0; layer < 3; layer++) {
        const amp = (h * 0.06 + h * 0.16 * smooth) * (1 - layer * 0.26)
        const speed = 1.1 + layer * 0.45
        const widthScale = 0.36 + layer * 0.14
        ctx.beginPath()
        for (let x = 0; x <= w; x += 3) {
          const t = x / w
          const env = Math.sin(Math.PI * t) ** 1.4
          const wave = Math.sin(t * Math.PI * 6 * (1 + layer * 0.4) + now * speed) * Math.sin(t * Math.PI * 2.3 - now * speed * 0.6)
          const y = cy + wave * amp * env * widthScale * 2.4
          if (x === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.strokeStyle = `rgba(${accent}, ${0.5 - layer * 0.13})`
        ctx.lineWidth = (2.2 - layer * 0.6) * dpr
        ctx.lineCap = 'round'
        ctx.stroke()
      }
      // 外扩细环：只在有电平时出现，半径跟着电平走，像声音推开的空气
      if (smooth > 0.02) {
        for (let i = 0; i < 2; i++) {
          const p = (now * 0.34 + i * 0.5) % 1
          const r = (h * 0.12 + p * h * 0.3) * (0.8 + smooth * 0.7)
          ctx.beginPath()
          ctx.arc(w / 2, cy, r, 0, Math.PI * 2)
          ctx.strokeStyle = `rgba(${accent}, ${(1 - p) * 0.16 * smooth})`
          ctx.lineWidth = 1 * dpr
          ctx.stroke()
        }
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      ro?.disconnect()
    }
  }, [])

  const busy = phase === 'speaking' || phase === 'thinking'

  return (
    <div className="voice-stage" data-voice-stage={phase} role="dialog" aria-label="实时语音声场">
      <div className="voice-stage-top">
        <span className="voice-stage-dot" data-phase={phase} aria-hidden="true" />
        <span className="voice-stage-label">{PHASE_LABEL[phase] || phase}</span>
        {lane && (
          <span className="voice-stage-lane" data-lane={lane} title={LANE_TITLE[lane]}>
            {LANE_LABEL[lane]}
          </span>
        )}
        <button type="button" className="voice-stage-icon" onClick={onCollapse} title="收起声场（语音继续）" aria-label="收起声场">
          <ChevronDown className="size-4" />
        </button>
      </div>

      <canvas ref={canvasRef} className="voice-stage-canvas" aria-hidden="true" />

      <div className="voice-stage-captions">
        {lastUserText && <p className="voice-stage-user">你：{lastUserText}</p>}
        {currentReplyText ? (
          <p className="voice-stage-reply">{currentReplyText}</p>
        ) : (
          <p className="voice-stage-hint">
            {phase === 'listening' ? '直接说，停一下我会接上；说「停止」可以打断' : phase === 'thinking' ? '正在组织回答，可以随时插话' : phase === 'speaking' ? '开口说话即可打断' : ''}
          </p>
        )}
        {errorMessage && <p className="voice-stage-error">{errorMessage}</p>}
      </div>

      <div className="voice-stage-actions">
        {busy && (
          <button type="button" className="voice-stage-button" onClick={onInterrupt}>
            <Hand className="size-3.5" />打断
          </button>
        )}
        <button type="button" className="voice-stage-button voice-stage-stop" onClick={onStop}>
          <Square className="size-3.5" />结束语音
        </button>
      </div>
    </div>
  )
}
