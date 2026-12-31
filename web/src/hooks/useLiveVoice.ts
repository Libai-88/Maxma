import { useCallback, useEffect, useRef, useState } from 'react'
import { SpeechSentenceBuffer } from '../lib/speech-tts'
import { currentLiveSendArgs, isLiveDedicatedEnabled } from '../lib/liveFastModel'
import { VoiceAgentClient } from '../lib/voiceAgentClient'
import { classifyVoiceTurn, type VoiceLane } from '../lib/voice-intent-class'
import type { ParsedRef } from '../utils/references'
import type { VoiceTranscribeEvent } from '../types/desktop'

export type LivePhase = 'idle' | 'warming' | 'listening' | 'transcribing' | 'executing' | 'thinking' | 'speaking' | 'paused'
export type LiveAction = { label: string; status: 'running' | 'done' | 'failed' }

declare global {
  interface Window { __MAXMA_VOICE_EXTERNAL_PCM__?: boolean }
}

interface TurnLike {
  id: string
  finalAnswer?: string | null
  events?: Array<{ kind: string; becameAnswer?: boolean; tokens?: string }>
}

export interface LiveChatPort {
  send: (text: string, refs?: ParsedRef[], providerId?: string, modelName?: string) => unknown
  cancel: () => unknown
  isStreaming: boolean
  currentTurn?: TurnLike | null
  turns?: TurnLike[]
  error?: string | null
}

function extractAnswerText(turn?: TurnLike | null): string {
  if (!turn) return ''
  if (turn.finalAnswer) return turn.finalAnswer
  return (turn.events || []).filter((e) => e.kind === 'thinking' && e.becameAnswer).map((e) => e.tokens || '').join('')
}

function micErrorText(err: unknown): string {
  const name = (err as { name?: string })?.name || ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return '麦克风权限被拒绝：请在系统设置中允许 MaxmaHere 使用麦克风'
  if (name === 'NotFoundError') return '未检测到麦克风设备'
  return `无法开启麦克风：${(err as Error)?.message || '未知原因'}`
}

export function useLiveVoice({ chat }: { sessionId?: string; chat: LiveChatPort }) {
  const bridge = typeof window !== 'undefined' ? window.maxmaDesktop?.voice : undefined
  const [phase, setPhase] = useState<LivePhase>('idle')
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const [lastUserText, setLastUserText] = useState('')
  const [partialText, setPartialText] = useState('')
  const [transcriptId, setTranscriptId] = useState(0)
  const [interruptCount, setInterruptCount] = useState(0)
  const [action, setAction] = useState<LiveAction | null>(null)
  const [localReplyText, setLocalReplyText] = useState('')
  const [playbackTag, setPlaybackTag] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState('')
  /** 本句走的车道（fast/balanced/plan）：声场与小窗把它露出来，用户能看懂"为什么这句快/慢"。 */
  const [lane, setLane] = useState<VoiceLane | null>(null)
  /** 麦克风输入电平（0..1，已按人声典型 RMS 归一化），只用于画输入条，不参与判定。 */
  const [inputLevel, setInputLevel] = useState(0)
  const [privacyAck, setPrivacyAck] = useState(() => {
    try { return localStorage.getItem('maxma_live_privacy_ack') === '1' } catch { return false }
  })

  const activeRef = useRef(false)
  // 隐私确认的同步副本：快捷键/长按是「外部触发」，回调里读不到最新 state，
  // 用它挡在开麦之前，避免首次使用在没有任何说明的情况下直接启动麦克风。
  const privacyAckRef = useRef(privacyAck)
  const sessionKeyRef = useRef('')
  const ctxRef = useRef<AudioContext | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const nodeRef = useRef<AudioWorkletNode | null>(null)
  const micOpenRef = useRef(false)
  const captureWatchdogRef = useRef<number | null>(null)
  const bufRef = useRef(new SpeechSentenceBuffer())
  const turnIdRef = useRef('')
  const spokenLenRef = useRef(0)
  const expectingTurnRef = useRef(false)
  const flushedTurnRef = useRef(false)
  const chatRef = useRef(chat)
  chatRef.current = chat
  const agentRef = useRef<VoiceAgentClient | null>(null)
  const dedicatedActiveRef = useRef(false)
  /** plan 车道「口语先行」定时器：thinking 超过 ~450ms 还没有第一个 token 才补一句垫话，见下方 send 分支。 */
  const laneTimerRef = useRef<number | null>(null)
  /** 本轮是否已开始吐出回复（任一通道）；已开始就绝不补垫话，避免和真实回答撞车。 */
  const replyStartedRef = useRef(false)

  const clearLaneFiller = useCallback(() => {
    if (laneTimerRef.current !== null) {
      window.clearTimeout(laneTimerRef.current)
      laneTimerRef.current = null
    }
  }, [])

  const getOrCreateAgent = useCallback(() => {
    if (!agentRef.current) {
      agentRef.current = new VoiceAgentClient({
        onToolProgress: (running, name) => {
          if (!activeRef.current || !dedicatedActiveRef.current || phaseRef.current === 'paused') return
          if (phaseRef.current === 'speaking') return
          const label = name === 'desktop_act' ? '操作桌面' : name === 'desktop_observe' ? '读取窗口控件' : '执行工具'
          setAction(running ? { label, status: 'running' } : null)
          setPhase(running ? 'executing' : 'thinking')
          if (running) clearLaneFiller()
        },
        onDelta: (full, delta) => {
          const key = sessionKeyRef.current
          if (!activeRef.current || !key || phaseRef.current === 'paused') return
          replyStartedRef.current = true
          clearLaneFiller()
          setLocalReplyText(full)
          const sents = bufRef.current.pushDelta(delta)
          for (const s of sents) void bridge?.speak(s, { live: true, sessionKey: key })
          if (sents.length > 0) bridge?.setLiveBusy?.(key, 'speaking')
        },
        onDone: (full) => {
          dedicatedActiveRef.current = false
          setAction(null)
          clearLaneFiller()
          const key = sessionKeyRef.current
          if (!activeRef.current || !key || phaseRef.current === 'paused') return
          if (full) setLocalReplyText(full)
          const rest = bufRef.current.flush()
          for (const s of rest) void bridge?.speak(s, { live: true, sessionKey: key })
          bridge?.setLiveBusy?.(key, 'idle')
        },
        onError: () => {
          // sendTurn catch 中负责回退/恢复 listening，此处仅清理专用标志
          dedicatedActiveRef.current = false
          clearLaneFiller()
        },
      })
    }
    return agentRef.current
  }, [bridge, clearLaneFiller])
  const mountedRef = useRef(true)
  const useNativeMic = Boolean(bridge?.openNativeCapture &&
    !window.__MAXMA_VOICE_TEST_INJECT__ && !window.__MAXMA_VOICE_EXTERNAL_PCM__)

  const releaseMic = useCallback(() => {
    micOpenRef.current = false
    if (captureWatchdogRef.current !== null) {
      window.clearTimeout(captureWatchdogRef.current)
      captureWatchdogRef.current = null
    }
    nodeRef.current?.disconnect()
    nodeRef.current = null
    streamRef.current?.getTracks().forEach((t) => { try { t.stop() } catch { /* 已停 */ } })
    streamRef.current = null
    const ctx = ctxRef.current
    ctxRef.current = null
    if (ctx) void ctx.close().catch(() => {})
  }, [])

  const openMicOnCtx = useCallback(async (ctx: AudioContext, key: string): Promise<boolean> => {
    if (window.__MAXMA_VOICE_TEST_INJECT__ || window.__MAXMA_VOICE_EXTERNAL_PCM__) { micOpenRef.current = true; return true }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      })
    } catch (err) {
      if (mountedRef.current && sessionKeyRef.current === key) setErrorMessage(micErrorText(err))
      void ctx.close().catch(() => {})
      return false
    }
    try {
      await ctx.audioWorklet.addModule('/pcm-worklet.js')
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop())
      void ctx.close().catch(() => {})
      if (mountedRef.current && sessionKeyRef.current === key) setErrorMessage('音频处理模块加载失败：' + ((err as Error)?.message || ''))
      return false
    }
    if (!activeRef.current || sessionKeyRef.current !== key || !mountedRef.current) {
      stream.getTracks().forEach((t) => t.stop())
      void ctx.close().catch(() => {})
      return false
    }
    const source = ctx.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(ctx, 'maxma-pcm')
    const mute = ctx.createGain()
    mute.gain.value = 0
    let heardChunks = 0
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      heardChunks++
      if (micOpenRef.current && sessionKeyRef.current === key) bridge?.pushAudio(key, e.data)
    }
    source.connect(node)
    node.connect(mute)
    mute.connect(ctx.destination)
    ctxRef.current = ctx
    streamRef.current = stream
    nodeRef.current = node
    micOpenRef.current = true
    void ctx.resume().catch(() => {})
    // 采集自检：麦克风即使没人说话也会持续产帧，1.8 秒零帧只可能是采集链路失效。
    // 宁可明确报错，也不要留一个「话筒亮着、说话没反应」的静默空转状态。
    captureWatchdogRef.current = window.setTimeout(() => {
      captureWatchdogRef.current = null
      if (heardChunks > 0 || !mountedRef.current) return
      if (!micOpenRef.current || sessionKeyRef.current !== key) return
      activeRef.current = false
      sessionKeyRef.current = ''
      releaseMic()
      void bridge?.stopLiveVoice?.(key)
      if (mountedRef.current) {
        setPhase('idle')
        setErrorMessage('麦克风已打开，但 1.8 秒内没有采集到任何音频。请确认系统默认输入设备是你要用的麦克风、没有被其他程序独占，然后重新开启实时语音。')
      }
    }, 1800)
    return true
  }, [bridge, releaseMic])

  const stop = useCallback(() => {
    const key = sessionKeyRef.current
    clearLaneFiller()
    replyStartedRef.current = false
    setLane(null)
    setInputLevel(0)
    setPartialText('')
    setLastUserText('')
    setLocalReplyText('')
    setPlaybackTag(null)
    setAction(null)
    setInterruptCount(0)
    activeRef.current = false
    sessionKeyRef.current = ''
    releaseMic()
    bufRef.current.clear()
    bufRef.current = new SpeechSentenceBuffer()
    turnIdRef.current = ''
    expectingTurnRef.current = false
    dedicatedActiveRef.current = false
    // 关闭并释放专用会话后端资源；下次开启全新会话，避免跨多次语音对话无限累积上下文与 token 开销。
    agentRef.current?.close()
    agentRef.current = null
    if (key) {
      void bridge?.stopLiveVoice?.(key)
      void bridge?.stopSpeaking()
    }
    setPhase('idle')
  }, [bridge, releaseMic, clearLaneFiller])

  const startFresh = useCallback(async () => {
    if (!bridge?.startLiveVoice) { setErrorMessage('当前环境不支持实时语音'); return }
    setErrorMessage('')
    stop()
    const key = `live-${crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`
    sessionKeyRef.current = key
    try { localStorage.setItem('maxma_live_privacy_ack', '1') } catch { /* 隐私模式忽略 */ }
    setPrivacyAck(true)
    privacyAckRef.current = true
    setPhase('warming')
    try {
      if (isLiveDedicatedEnabled()) getOrCreateAgent().warmup()
      const ctx = useNativeMic ? null : new AudioContext()
      ctxRef.current = ctx
      const res = await bridge.startLiveVoice({ sessionKey: key, lang: 'zh', sampleRate: ctx?.sampleRate ?? 16000 })
      if (!mountedRef.current || sessionKeyRef.current !== key) return
      if (!res.ok) {
        stop()
        setErrorMessage(res.message || '实时语音启动失败')
        return
      }
      activeRef.current = true
      const native = ctx ? null : await bridge.openNativeCapture!(key)
      const ok = ctx ? await openMicOnCtx(ctx, key) : native?.ok
      if (!mountedRef.current || sessionKeyRef.current !== key) return
      if (!ok) {
        stop()
        if (native?.message) setErrorMessage(native.message)
        return
      }
      micOpenRef.current = true
      setPhase('listening')
    } catch (err) {
      if (!mountedRef.current || sessionKeyRef.current !== key) return
      stop()
      setErrorMessage(err instanceof Error ? err.message : '实时语音启动失败')
    }
  }, [bridge, openMicOnCtx, stop, getOrCreateAgent, useNativeMic])

  const resume = useCallback(async () => {
    const key = sessionKeyRef.current
    if (!key || !bridge?.resumeLiveVoice) { void startFresh(); return }
    if (ctxRef.current || micOpenRef.current) return
    try {
      const ctx = useNativeMic ? null : new AudioContext()
      ctxRef.current = ctx
      if (!ctx) micOpenRef.current = true
      const r = await bridge.resumeLiveVoice(key)
      if (!mountedRef.current || sessionKeyRef.current !== key) return
      if (!r.ok) { void startFresh(); return }
      const native = ctx ? null : await bridge.openNativeCapture!(key)
      const ok = ctx ? await openMicOnCtx(ctx, key) : native?.ok
      if (!mountedRef.current || sessionKeyRef.current !== key) return
      if (ok) setPhase('listening')
      else {
        stop()
        if (native?.message) setErrorMessage(native.message)
      }
    } catch (err) {
      if (!mountedRef.current || sessionKeyRef.current !== key) return
      stop()
      setErrorMessage(micErrorText(err))
    }
  }, [bridge, openMicOnCtx, startFresh, stop, useNativeMic])

  const toggle = useCallback(() => {
    if (phaseRef.current === 'paused') { void resume(); return }
    if (sessionKeyRef.current) stop()
    else void startFresh()
  }, [resume, startFresh, stop])

  const cancelTurnStreams = useCallback(() => {
    dedicatedActiveRef.current = false
    agentRef.current?.cancel()
    chatRef.current.cancel()
  }, [])

  const interrupt = useCallback(() => {
    const key = sessionKeyRef.current
    clearLaneFiller()
    replyStartedRef.current = false
    bufRef.current.clear()
    bufRef.current = new SpeechSentenceBuffer()
    turnIdRef.current = ''
    spokenLenRef.current = 0
    expectingTurnRef.current = false
    cancelTurnStreams()
    setPartialText('')
    setLocalReplyText('')
    setPlaybackTag(null)
    setInterruptCount((count) => count + 1)
    void bridge?.stopSpeaking()
    if (key) bridge?.setLiveBusy?.(key, 'idle')
    if (activeRef.current) setPhase('listening')
  }, [bridge, cancelTurnStreams, clearLaneFiller])

  useEffect(() => {
    if (!bridge) return
    const handler = (ev: VoiceTranscribeEvent) => {
      if (ev.kind === 'tts') {
        if (ev.state === 'stopped') setPlaybackTag(null)
        if (!ev.sessionKey || ev.sessionKey !== sessionKeyRef.current) return
        if (ev.state === 'playing' && ev.tag) setPlaybackTag(ev.tag)
        if (ev.state === 'idle') setPlaybackTag((tag) => tag === ev.tag ? null : tag)
        return
      }
      if (!ev.sessionKey || ev.sessionKey !== sessionKeyRef.current) return
      if (ev.kind === 'level') {
        const rms = typeof ev.rms === 'number' && Number.isFinite(ev.rms) ? ev.rms : 0
        // 让轻声可见，同时给自动增益后的重音留出量程。
        const signal = Math.max(0, rms - 0.003)
        setInputLevel(Math.min(1, Math.log1p(signal / 0.018) / Math.log1p(0.38 / 0.018)))
        return
      }
      if (ev.kind === 'partial' && ev.live) {
        setErrorMessage('')
        setPartialText(ev.text || '')
        return
      }
      if (ev.kind === 'final' && ev.live) {
        setPartialText('')
        if (ev.liveAction === 'local-start' || ev.liveAction === 'send' || ev.liveAction === 'stop') {
          setLastUserText(ev.text || '')
          setLocalReplyText('')
          setErrorMessage('')
          setTranscriptId((id) => id + 1)
        }
        if (ev.liveAction === 'local-start') {
          setLane('fast')
          setAction({ label: ev.actionLabel || '桌面操作', status: 'running' })
          setPhase('executing')
          return
        }
        if (ev.liveAction === 'local-handled') {
          clearLaneFiller()
          replyStartedRef.current = true
          setLane('fast')
          setAction({ label: ev.actionLabel || '桌面操作', status: ev.actionOk === false ? 'failed' : 'done' })
          setLocalReplyText(ev.confirmText || '');
          setPhase('speaking');
          return;
        }
        if (ev.liveAction === 'send' && ev.text) {
          clearLaneFiller()
          replyStartedRef.current = false
          // 与 voiceAgentClient.sendOnce 用同一个纯函数判定，保证"展示的车道"就是"实际发的思考档位"。
          const profile = classifyVoiceTurn(ev.text)
          setLane(profile.lane)
          setAction(null)
          bufRef.current.clear()
          bufRef.current = new SpeechSentenceBuffer()
          turnIdRef.current = ''
          spokenLenRef.current = 0
          flushedTurnRef.current = false
          expectingTurnRef.current = true
          const sendArgs = currentLiveSendArgs(ev.text)
          if (isLiveDedicatedEnabled()) {
            dedicatedActiveRef.current = true
            const client = getOrCreateAgent()
            void client.sendTurn(sendArgs[0], sendArgs[2], sendArgs[3]).catch((err) => {
              // 用户主动打断/停止触发的取消绝不重发，也不改当前相位
              if ((err as { code?: string })?.code === 'cancelled') return
              dedicatedActiveRef.current = false
              if (!activeRef.current || phaseRef.current === 'paused') return
              // 连续 BUSY（上一轮尚未收尾）只回到聆听态，绝不回退主聊天造成上下文污染或重复发送
              if ((err as { code?: string })?.code === 'BUSY') {
                setAction(null)
                setErrorMessage('上一条语音指令还在结束，请稍后再说一次')
                bridge?.setLiveBusy?.(sessionKeyRef.current, 'idle')
                setPhase('listening')
                return
              }
              // 专用会话尚未吐出任何内容即失败（如无渠道/WS不可用）时无缝回退原 chat.send
              const outcome = err as { message?: string; streamedAny?: boolean; submitted?: boolean }
              if (!outcome.streamedAny && !outcome.submitted) {
                chatRef.current.send(...sendArgs)
              } else {
                if (outcome.submitted) setErrorMessage(outcome.message || '语音连接断开，指令执行结果未知')
                setAction(null)
                bridge?.setLiveBusy?.(sessionKeyRef.current, 'idle')
                setPhase('listening')
              }
            })
          } else {
            chatRef.current.send(...sendArgs)
          }
          // plan 车道「口语先行」：medium 档首字可能 1~2s 才到；到 450ms 仍无任何 token 才补一句短垫话遮住空白。
          // 快模型 450ms 内出字时定时器会被首字取消，不给快模型额外加任何延迟。
          if (profile.lane === 'plan') {
            laneTimerRef.current = window.setTimeout(() => {
              laneTimerRef.current = null
              const k = sessionKeyRef.current
              if (!k || !activeRef.current || replyStartedRef.current) return
              if (phaseRef.current !== 'thinking') return
              void bridge?.speak('我看一下', { live: true, sessionKey: k })
            }, 450)
          }
          setPhase('thinking')
        } else if (ev.liveAction === 'stop') {
          clearLaneFiller()
          replyStartedRef.current = false
          bufRef.current.clear()
          turnIdRef.current = ''
          expectingTurnRef.current = false
          cancelTurnStreams()
          releaseMic()
          setAction(null)
          setInputLevel(0)
          setInterruptCount((count) => count + 1)
          setPhase('paused')
        }
        return
      }
      if (ev.kind === 'state' && ev.live) {
        if (ev.liveInterrupt) {
          clearLaneFiller()
          replyStartedRef.current = false
          bufRef.current.clear()
          bufRef.current = new SpeechSentenceBuffer()
          turnIdRef.current = ''
          spokenLenRef.current = 0
          expectingTurnRef.current = false
          cancelTurnStreams()
          setPartialText('')
          setLocalReplyText('')
          setPlaybackTag(null)
          setInterruptCount((count) => count + 1)
          setPhase('listening')
          return
        }
        if (ev.state === 'paused') {
          releaseMic()
          setInputLevel(0)
          setPhase('paused')
        } else if (ev.state === 'idle') {
          stop()
        } else if (ev.state === 'listening') {
          if (micOpenRef.current) setPhase('listening')
          if (ev.reason === 'empty-transcript' || ev.reason === 'echo') setPartialText('')
        } else if (ev.state === 'speaking') setPhase('speaking')
        else if (ev.state === 'thinking') setPhase('thinking')
        else if (ev.state === 'transcribing') setPhase('transcribing')
        return
      }
      if (ev.kind === 'error' && ev.live) {
        if (ev.code === 'mic_disconnected') {
          stop()
          setErrorMessage(ev.message || '麦克风采集已中断')
          return
        }
        setErrorMessage(ev.message || '语音识别失败')
        setPartialText('')
        if (activeRef.current) setPhase('listening')
      }
    }
    bridge.onEvent(handler)
    return () => bridge.offEvent(handler)
  }, [bridge, releaseMic, getOrCreateAgent, cancelTurnStreams, clearLaneFiller, stop])

  const curTurn = chat.currentTurn
  const userTurns = chat.turns || []
  const activeTurn = curTurn || userTurns[userTurns.length - 1] || null
  const activeAnswer = extractAnswerText(activeTurn)
  useEffect(() => {
    if (!activeRef.current || phaseRef.current === 'paused' || phaseRef.current === 'idle' || dedicatedActiveRef.current) return
    const key = sessionKeyRef.current
    if (!key || !activeTurn || !bridge) return
    if (expectingTurnRef.current && turnIdRef.current !== activeTurn.id) {
      turnIdRef.current = activeTurn.id
      spokenLenRef.current = 0
      flushedTurnRef.current = false
      bufRef.current = new SpeechSentenceBuffer()
      expectingTurnRef.current = false
    }
    if (turnIdRef.current !== activeTurn.id) return
    const full = activeAnswer || ''
    if (full.length > spokenLenRef.current) {
      replyStartedRef.current = true
      clearLaneFiller()
      const delta = full.slice(spokenLenRef.current)
      spokenLenRef.current = full.length
      const sents = bufRef.current.pushDelta(delta)
      for (const s of sents) void bridge.speak(s, { live: true, sessionKey: key })
      if (sents.length > 0) bridge.setLiveBusy?.(key, 'speaking')
    }
    if (!chat.isStreaming && !flushedTurnRef.current) {
      flushedTurnRef.current = true
      const rest = bufRef.current.flush()
      for (const s of rest) void bridge.speak(s, { live: true, sessionKey: key })
      bridge.setLiveBusy?.(key, 'idle')
    }
  }, [activeAnswer, chat.isStreaming, activeTurn, bridge, clearLaneFiller])

  useEffect(() => {
    const onExternalStop = () => stop()
    const onToggleLive = () => {
      if (sessionKeyRef.current) stop()
      else onExternalStart()
    }
    // 长按悬浮球直达：只负责「开」，已经开着就什么都不做，避免误按把正在进行的对话关掉。
    const onExternalStart = () => {
      if (activeRef.current || phaseRef.current !== 'idle') return
      if (!privacyAckRef.current) {
        setErrorMessage('第一次用快捷键/长按开麦前，请先在小窗点一次「开启实时语音」，确认麦克风会做什么')
        return
      }
      void startFresh()
    }
    // 按住说话（PTT）松手：立刻收尾这一句送去识别，不等 760ms 自然判停窗。
    const onExternalRelease = () => {
      if (!activeRef.current) return
      const key = sessionKeyRef.current
      if (!key) return
      void Promise.resolve(bridge?.flushLiveVoice?.(key)).catch(() => {})
    }
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (activeRef.current && ['speaking', 'thinking', 'executing'].includes(phaseRef.current)) {
        e.preventDefault()
        e.stopPropagation()
        interrupt()
      }
    }
    window.addEventListener('maxma:voice-stop-dictation', onExternalStop)
    window.addEventListener('maxma:companion-toggle-live', onToggleLive)
    window.addEventListener('maxma:companion-start-live', onExternalStart)
    window.addEventListener('maxma:companion-voice-release', onExternalRelease)
    window.addEventListener('keydown', onKeyCapture, true)
    return () => {
      window.removeEventListener('maxma:voice-stop-dictation', onExternalStop)
      window.removeEventListener('maxma:companion-toggle-live', onToggleLive)
      window.removeEventListener('maxma:companion-start-live', onExternalStart)
      window.removeEventListener('maxma:companion-voice-release', onExternalRelease)
      window.removeEventListener('keydown', onKeyCapture, true)
    }
  }, [bridge, interrupt, startFresh, stop])

  useEffect(() => {
    mountedRef.current = true
    ;(window as unknown as Record<string, unknown>).__maxmaLiveDebug = {
      getPhase: () => phaseRef.current,
      getSessionKey: () => sessionKeyRef.current,
      isMicOpen: () => micOpenRef.current,
    }
    return () => {
      mountedRef.current = false
      stop()
      agentRef.current?.close()
      agentRef.current = null
    }
  }, [stop])

  const currentReplyText = localReplyText || (activeTurn?.id === turnIdRef.current ? activeAnswer : '')
  return { phase, playing: phase === 'speaking' && playbackTag !== null, lastUserText, partialText, transcriptId, currentReplyText, errorMessage, privacyAck, inputLevel, lane, action, interruptCount, toggle, startFresh, stop, interrupt, resume }
}
