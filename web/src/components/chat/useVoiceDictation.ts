/**
 * useVoiceDictation — 输入栏语音听写（桌面端本地离线 Whisper；纯 Web 回退修复后的 Web Speech）。
 *
 * 修复旧实现三处根因：Chromium Web Speech 在 Electron 无在线服务却静默失败、错误不提示、
 * interim 结果每次 append 造成重复堆字。现在桌面端一律走本地 whisper-server，
 * 草稿统一经 reduceDictationDraft 合成（只填草稿不自动发送，DEC-04）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { composeDictationText, initialDictationDraft, reduceDictationDraft, type DictationDraftState } from '../../lib/dictation-draft'
import type { MaxmaDesktopVoiceBridge, VoiceTranscribeEvent } from '../../types/desktop'

type RecognitionLike = {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((ev: { resultIndex?: number; results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null
  onend: (() => void) | null
  onerror: ((ev: { error?: string }) => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

declare global {
  interface Window {
    __MAXMA_VOICE_TEST_INJECT__?: boolean
  }
}

type VoiceBridge = MaxmaDesktopVoiceBridge

function voiceBridge(): VoiceBridge | null {
  return typeof window !== 'undefined' && window.maxmaDesktop?.voice ? window.maxmaDesktop.voice : null
}

function micErrorText(err: unknown): string {
  const name = (err as { name?: string })?.name || ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return '麦克风权限被拒绝：请在系统设置中允许 MaxmaHere 使用麦克风'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '未检测到麦克风设备，请连接麦克风后重试'
  if (name === 'NotReadableError' || name === 'TrackStartError') return '麦克风正被其他程序占用或无法读取，请重试'
  return `无法开启麦克风：${(err as Error)?.message || '未知原因'}`
}

function webSpeechCtor(): (new () => RecognitionLike) | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: new () => RecognitionLike; webkitSpeechRecognition?: new () => RecognitionLike }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export function useVoiceDictation(opts: { text: string; onTextChange: (next: string) => void; onNotice?: (msg: string) => void; sessionId?: string | null }) {
  const [listening, setListening] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const bridge = voiceBridge()
  const supported = Boolean(bridge) || Boolean(webSpeechCtor())

  const latest = useRef(opts)
  latest.current = opts
  const listeningRef = useRef(false)
  const sessionKeyRef = useRef('')
  const draftRef = useRef<DictationDraftState>(initialDictationDraft(''))
  const streamRef = useRef<MediaStream | null>(null)
  const ctxRef = useRef<AudioContext | null>(null)
  const nodeRef = useRef<AudioWorkletNode | null>(null)
  const recognitionRef = useRef<RecognitionLike | null>(null)
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)

  const applyDraft = useCallback((action: Parameters<typeof reduceDictationDraft>[1]) => {
    draftRef.current = reduceDictationDraft(draftRef.current, action, sessionKeyRef.current)
    latest.current.onTextChange(composeDictationText(draftRef.current))
  }, [])

  const releaseAudio = useCallback(() => {
    nodeRef.current?.disconnect()
    nodeRef.current = null
    streamRef.current?.getTracks().forEach((t) => { try { t.stop() } catch { /* 已停止 */ } })
    streamRef.current = null
    const ctx = ctxRef.current
    ctxRef.current = null
    if (ctx) void ctx.close().catch(() => {})
  }, [])

  const finishLocal = useCallback(() => {
    listeningRef.current = false
    if (stopTimerRef.current) { clearTimeout(stopTimerRef.current); stopTimerRef.current = null }
    releaseAudio()
    if (mountedRef.current) {
      setListening(false)
      setTranscribing(false)
    }
  }, [releaseAudio])

  const cancel = useCallback(() => {
    const key = sessionKeyRef.current
    sessionKeyRef.current = ''
    if (key && bridge) void bridge.cancelDictation(key)
    recognitionRef.current?.abort()
    recognitionRef.current = null
    const base = draftRef.current.baseText
    draftRef.current = initialDictationDraft(base)
    latest.current.onTextChange(base)
    finishLocal()
  }, [bridge, finishLocal])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancel()
    }
  }, [cancel])

  const externalStopRef = useRef<() => void>(() => {})
  useEffect(() => {
    const onExternalStop = () => externalStopRef.current()
    window.addEventListener('maxma:voice-stop-dictation', onExternalStop)
    return () => window.removeEventListener('maxma:voice-stop-dictation', onExternalStop)
  }, [])
  const prevSession = useRef(opts.sessionId)
  useEffect(() => {
    if (prevSession.current !== opts.sessionId) {
      prevSession.current = opts.sessionId
      if (listeningRef.current) cancel()
    }
  }, [opts.sessionId, cancel])

  useEffect(() => {
    if (!bridge) return
    const handler = (ev: VoiceTranscribeEvent) => {
      if (!ev.sessionKey || ev.sessionKey !== sessionKeyRef.current || !mountedRef.current) return
      if (ev.kind === 'partial' && ev.text !== undefined) applyDraft({ type: 'partial', text: ev.text, sessionKey: ev.sessionKey })
      else if (ev.kind === 'final' && ev.text !== undefined) applyDraft({ type: 'final', text: ev.text, sessionKey: ev.sessionKey })
      else if (ev.kind === 'state' && ev.state === 'transcribing') setTranscribing(true)
      else if (ev.kind === 'state' && ev.state === 'idle') finishLocal()
      else if (ev.kind === 'error') {
        const message = ev.message || '语音识别失败，请重试'
        setErrorMessage(message)
        latest.current.onNotice?.(message)
        void bridge.stopDictation(ev.sessionKey).catch(() => {})
        finishLocal()
      }
    }
    bridge.onEvent(handler)
    return () => bridge.offEvent(handler)
  }, [bridge, applyDraft, finishLocal])

  const startLocal = useCallback(async (injectTestWav: boolean) => {
    if (!bridge) return
    let stream: MediaStream | null = null
    if (!injectTestWav) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        })
      } catch (err) {
        const msg = micErrorText(err)
        if (mountedRef.current) { setErrorMessage(msg); latest.current.onNotice?.(msg) }
        return
      }
    }
    const ctx = new AudioContext()
    try {
      await ctx.audioWorklet.addModule('/pcm-worklet.js')
      const key = (typeof crypto.randomUUID === 'function' && crypto.randomUUID()) || `vk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const res = await bridge.startDictation({ sessionKey: key, lang: 'zh', sampleRate: ctx.sampleRate, ...(injectTestWav ? { injectTestWav: true } : {}) })
      if (!res.ok) {
        stream?.getTracks().forEach((t) => t.stop())
        void ctx.close()
        const msg = res.message || '本地语音识别启动失败'
        if (mountedRef.current) { setErrorMessage(msg); latest.current.onNotice?.(msg) }
        return
      }
      if (!mountedRef.current || sessionKeyRef.current) {
        stream?.getTracks().forEach((t) => t.stop())
        void ctx.close()
        void bridge.cancelDictation(key)
        return
      }
      sessionKeyRef.current = key
      draftRef.current = initialDictationDraft(latest.current.text)
      streamRef.current = stream
      ctxRef.current = ctx
      if (stream) {
        const source = ctx.createMediaStreamSource(stream)
        const node = new AudioWorkletNode(ctx, 'maxma-pcm')
        const mute = ctx.createGain()
        mute.gain.value = 0
        node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
          if (sessionKeyRef.current === key && listeningRef.current) bridge.pushAudio(key, e.data)
        }
        source.connect(node)
        node.connect(mute)
        mute.connect(ctx.destination)
        nodeRef.current = node
      }
      listeningRef.current = true
      setListening(true)
      setTranscribing(false)
      setErrorMessage('')
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop())
      void ctx.close().catch(() => {})
      const msg = micErrorText(err)
      if (mountedRef.current) { setErrorMessage(msg); latest.current.onNotice?.(msg) }
    }
  }, [bridge])

  const stop = useCallback(() => {
    const key = sessionKeyRef.current
    recognitionRef.current?.stop()
    if (!key || !bridge) { finishLocal(); return }
    setTranscribing(true)
    // 兜底：stopDictation 超时未完成时也强制释放麦克风并回 idle，绝不让按钮卡死。
    stopTimerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        if (key) sessionKeyRef.current = ''
        finishLocal()
      }
    }, 10_000)
    void bridge.stopDictation(key).finally(() => {
      if (stopTimerRef.current) { clearTimeout(stopTimerRef.current); stopTimerRef.current = null }
      if (sessionKeyRef.current === key) sessionKeyRef.current = ''
      finishLocal()
    })
  }, [bridge, finishLocal])

  externalStopRef.current = () => { if (listeningRef.current) stop() }

  const toggle = useCallback(() => {
    if (listeningRef.current) { stop(); return }
    const inject = typeof window !== 'undefined' && window.__MAXMA_VOICE_TEST_INJECT__ === true
    if (bridge) { void startLocal(inject); return }
    const Ctor = webSpeechCtor()
    if (!Ctor) { latest.current.onNotice?.('当前浏览器不支持语音输入，请使用 Maxma 桌面端离线语音识别'); return }
    const recognition = new Ctor()
    recognition.lang = 'zh-CN'
    recognition.interimResults = true
    recognition.continuous = true
    sessionKeyRef.current = 'web-speech'
    draftRef.current = initialDictationDraft(latest.current.text)
    recognition.onresult = (ev) => {
      let interim = ''
      for (let i = ev.resultIndex ?? 0; i < ev.results.length; i++) {
        const r = ev.results[i]
        if (!r) continue
        if (r.isFinal) applyDraft({ type: 'final', text: r[0].transcript, sessionKey: 'web-speech' })
        else interim += r[0].transcript
      }
      if (interim) applyDraft({ type: 'partial', text: interim, sessionKey: 'web-speech' })
    }
    recognition.onerror = (e) => {
      const map: Record<string, string> = { network: '浏览器在线语音识别服务不可用（桌面端已默认使用本地离线识别）', 'not-allowed': '麦克风权限被拒绝', 'no-speech': '没有听到清晰语音，请靠近麦克风再试' }
      const msg = map[e.error || ''] || `浏览器语音识别失败（${e.error || '未知'}）`
      if (mountedRef.current) { setErrorMessage(msg); latest.current.onNotice?.(msg) }
      recognitionRef.current = null
      finishLocal()
    }
    recognition.onend = () => { recognitionRef.current = null; finishLocal() }
    recognitionRef.current = recognition
    try {
      recognition.start()
      listeningRef.current = true
      setListening(true)
      setErrorMessage('')
    } catch {
      recognitionRef.current = null
      latest.current.onNotice?.('无法启动浏览器语音识别')
    }
  }, [bridge, startLocal, stop, applyDraft, finishLocal])

  const syncManualText = useCallback((next: string) => {
    if (!listeningRef.current) { latest.current.onTextChange(next); return }
    // 手动输入时若新文本已包含本次合成前缀，则以去掉合成尾部后的用户文本为准；简单稳妥：以用户文本为 base 重开。
    draftRef.current = initialDictationDraft(next)
    latest.current.onTextChange(next)
  }, [])

  return { listening, transcribing, supported, errorMessage, toggle, cancel, syncManualText }
}
