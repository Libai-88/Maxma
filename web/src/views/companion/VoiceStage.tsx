import { useEffect, useRef, useState } from 'react'
import { ArrowDownRight, Check, ChevronDown, Hand, Mic, MicOff, Play, Square } from 'lucide-react'
import { AssistantPortrait, type PortraitExpression } from '@/components/common/AssistantPortrait'
import type { LiveAction, LivePhase } from '../../hooks/useLiveVoice'

const PHASE_LABEL: Record<LivePhase, string> = {
  idle: '已关闭',
  warming: '准备麦克风',
  listening: '正在聆听',
  transcribing: '确认听写',
  executing: '执行桌面操作',
  thinking: '处理请求',
  speaking: '正在播报',
  paused: '聆听已暂停',
}

function InputTrack({ level, enabled }: { level: number; enabled: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const signalRef = useRef({ enabled: false, level: 0, at: 0 })
  const wakeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const captureChanged = signalRef.current.enabled !== enabled
    signalRef.current = { enabled, level: enabled ? level : 0, at: performance.now() }
    if (level > 0 || captureChanged) wakeRef.current?.()
  }, [enabled, level])

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sampleMs = 32
    const history = new Float32Array(144)
    let cursor = 0
    let frame = 0
    let width = 0
    let height = 0
    let lastSampleAt = 0
    let lastSignalAt = 0
    let lastFrameAt = 0
    let travel = 0
    let smooth = 0
    let wasEnabled = false

    const draw = (now: number) => {
      frame = 0
      const input = signalRef.current
      const target = input.enabled && now - input.at < 120 ? input.level : 0
      const reduced = media.matches
      if (input.enabled && !wasEnabled) {
        history.fill(0)
        smooth = 0
        lastSampleAt = now
        travel = 0
      }
      wasEnabled = input.enabled
      const step = Math.min(64, now - lastFrameAt)
      lastFrameAt = now
      smooth += (target - smooth) * (1 - Math.exp(-step / (target > smooth ? 28 : 70)))
      if (target > 0.015) lastSignalAt = now
      if (input.enabled) {
        const elapsed = now - lastSampleAt
        if (elapsed >= sampleMs) {
          // If painting slept during silence, zero-fill the gap rather than stretching the last sound.
          const advances = Math.min(history.length, Math.floor(elapsed / sampleMs))
          for (let i = 1; i < advances; i++) {
            history[cursor] = 0
            cursor = (cursor + 1) % history.length
          }
          history[cursor] = smooth
          cursor = (cursor + 1) % history.length
          lastSampleAt = now - elapsed % sampleMs
        }
        travel = (now - lastSampleAt) / sampleMs
      }

      context.clearRect(0, 0, width, height)
      const slots = Math.max(2, Math.min(history.length, Math.floor(width / 4)))
      const pitch = width / slots
      const axis = height / 2
      const amplitudeAt = (slot: number) => {
        if (reduced) return slot >= Math.floor(slots * (1 - target)) ? target : 0
        if (slot === slots - 1 && input.enabled) return smooth
        const index = (cursor - slots + slot + history.length) % history.length
        const previous = history[(index - 1 + history.length) % history.length]
        return history[index] + (previous - history[index]) * travel
      }

      context.fillStyle = input.enabled ? '#287463' : '#79847b'
      for (let slot = 0; slot < slots; slot++) {
        const amplitude = Math.min(1, Math.max(0, amplitudeAt(slot)))
        const peak = Math.max(1.2, amplitude ** .72 * height * .84)
        const barWidth = Math.min(3, pitch * .58)
        context.globalAlpha = .36 + .64 * (slot + 1) / slots
        context.beginPath()
        context.roundRect((slot + .5) * pitch - barWidth / 2, axis - peak / 2, barWidth, peak, Math.min(barWidth / 2, peak / 2))
        context.fill()
      }
      context.globalAlpha = 1
      if (input.enabled && ((reduced && target > 0) || (!reduced && now - lastSignalAt < slots * 36 + 300))) wake()
    }

    const wake = () => {
      if (!frame) frame = requestAnimationFrame(draw)
    }
    wakeRef.current = wake
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      width = rect.width
      height = rect.height
      canvas.width = Math.max(1, Math.round(width * ratio))
      canvas.height = Math.max(1, Math.round(height * ratio))
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      wake()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    media.addEventListener('change', wake)
    resize()
    return () => {
      observer.disconnect()
      media.removeEventListener('change', wake)
      cancelAnimationFrame(frame)
      wakeRef.current = null
    }
  }, [])

  return <canvas ref={canvasRef} className="voice-stage-canvas" aria-hidden="true" />
}

export function VoiceStage({
  phase,
  playing,
  inputLevel,
  lastUserText,
  partialText,
  transcriptId,
  currentReplyText,
  action,
  interruptCount,
  errorMessage,
  onCollapse,
  onStop,
  onInterrupt,
  onResume,
}: {
  phase: LivePhase
  playing: boolean
  inputLevel: number
  lastUserText: string
  partialText: string
  transcriptId: number
  currentReplyText: string
  action: LiveAction | null
  interruptCount: number
  errorMessage: string
  onCollapse: () => void
  onStop: () => void
  onInterrupt: () => void
  onResume: () => void
}) {
  const busy = phase === 'speaking' || phase === 'thinking' || phase === 'executing'
  const micOn = phase !== 'warming' && phase !== 'paused' && phase !== 'idle'
  const expression: PortraitExpression = playing ? 'speaking'
    : phase === 'listening' ? 'listening'
    : phase === 'thinking' || phase === 'transcribing' || phase === 'executing' ? 'thinking'
    : 'still'
  const interruptFlash = useInterruptFeedback(interruptCount) && !playing
  const collapseRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const previousFocus = document.activeElement
    collapseRef.current?.focus({ preventScroll: true })
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  return (
    <section
      className="voice-stage"
      data-voice-stage={phase}
      data-voice-playing={playing}
      aria-label="语音控制台"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        if (event.repeat) return
        if (busy) onInterrupt()
        else onCollapse()
      }}
    >
      <div className="voice-stage-content">
        <header className="voice-stage-top">
          <div>
            <p className="voice-stage-source"><span aria-hidden="true" />本地识别 · Paraformer</p>
            <h2>语音控制台</h2>
          </div>
          <button ref={collapseRef} type="button" className="voice-stage-icon" onClick={onCollapse} title="收起声场（语音继续）" aria-label="收起声场">
            <ChevronDown size={18} />
          </button>
        </header>

        <div className="voice-stage-desk">
          <figure className="voice-stage-monitor" aria-hidden="true">
            <div className="voice-stage-portrait">
              <AssistantPortrait surface="voice" expression={expression} />
            </div>
            <figcaption>Maxma</figcaption>
          </figure>

          <div className="voice-stage-readout">
            <div className="voice-stage-readout-top">
              <div className="voice-stage-status" role="status">
                <i aria-hidden="true" />
                <span>{PHASE_LABEL[phase]}</span>
              </div>
              {interruptFlash && (
                <span key={interruptCount} className="voice-stage-interrupted" role="status">
                  {phase === 'paused' ? '收到停止指令' : '已打断当前回复'}
                </span>
              )}
            </div>
            <div className="voice-stage-transcript">
              {partialText ? (
                <p className="voice-stage-draft" data-voice-partial>{partialText}</p>
              ) : lastUserText ? (
                <p key={transcriptId} className="voice-stage-final" data-voice-final>{lastUserText}</p>
              ) : (
                <p className="voice-stage-hint">{phase === 'warming' ? '正在预热本地识别模型…' : phase === 'paused' ? '继续聆听后，可以接着说。' : '直接开口，停顿后发送。'}</p>
              )}
            </div>

            <div className="voice-stage-output">
              {action && !partialText && (
                <div key={`${transcriptId}-${action.status}`} data-voice-action={action.status} className="voice-stage-action">
                  {action.status === 'done' ? <Check size={15} /> : action.status === 'failed' ? <Square size={13} /> : <ArrowDownRight size={15} />}
                  <span>{action.label}</span>
                  <small>{action.status === 'done' ? '已执行' : action.status === 'failed' ? '执行失败' : '执行中'}</small>
                </div>
              )}
              {currentReplyText && !partialText && (
                <div className="voice-stage-reply">
                  <span>Maxma</span>
                  <p>{currentReplyText}</p>
                </div>
              )}
              {errorMessage && <p className="voice-stage-error" role="status">{errorMessage}</p>}
            </div>
          </div>
        </div>

        <div className="voice-stage-tape">
          <div className="voice-stage-tape-header">
            <span className="voice-stage-input" data-open={micOn}>
              {micOn ? <Mic size={13} aria-hidden="true" /> : <MicOff size={13} aria-hidden="true" />}
              {micOn ? '麦克风已开启' : '麦克风已关闭'}
            </span>
            <span className="voice-stage-scale" aria-hidden="true">数秒前 <i /> 现在</span>
          </div>
          <div className="voice-stage-track">
            <div className="voice-stage-score">
              <InputTrack level={inputLevel} enabled={micOn} />
              <i className="voice-stage-playhead" aria-hidden="true" />
              {transcriptId > 0 && !partialText && <i key={transcriptId} className="voice-stage-registration" aria-hidden="true" />}
            </div>
            {interruptCount > 0 && <i key={interruptCount} className="voice-stage-cut" aria-hidden="true" />}
          </div>
        </div>
      </div>

      <footer className="voice-stage-actions">
        {busy && <button type="button" className="voice-stage-button voice-stage-context-action" onClick={onInterrupt}><Hand size={15} />打断 <kbd>Esc</kbd></button>}
        {phase === 'paused' && <button type="button" className="voice-stage-button voice-stage-context-action" onClick={onResume}><Play size={15} />继续聆听</button>}
        <button type="button" className="voice-stage-button voice-stage-stop" onClick={onStop}>
          <Square size={13} />{phase === 'warming' ? '取消启动' : '结束语音'}
        </button>
      </footer>
    </section>
  )
}

function useInterruptFeedback(count: number) {
  const [visibleCount, setVisibleCount] = useState(0)
  useEffect(() => {
    if (!count) return
    setVisibleCount(count)
    const timeout = window.setTimeout(() => setVisibleCount(0), 1800)
    return () => window.clearTimeout(timeout)
  }, [count])
  return count > 0 && visibleCount === count
}
