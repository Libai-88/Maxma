/**
 * useDictation — 语音输入（Web Speech API 听写，零付费 API）。
 *
 * 从 ChatInput 抽出来，顺手修一个真 bug：原实现没有卸载清理，组件卸载后
 * 识别器仍在跑，`onend` / `onerror` 回来时对已卸载的组件调 `setListening`。
 *
 * 只做「听写 → 文本」，把结果交给调用方决定怎么拼进输入框。
 */
import { useEffect, useRef, useState } from 'react'

type RecognitionConstructor = new () => {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: (event: {
    resultIndex: number
    results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>
  }) => void
  onend: () => void
  onerror: () => void
  start: () => void
  stop: () => void
}

interface SpeechWindow {
  SpeechRecognition?: RecognitionConstructor
  webkitSpeechRecognition?: RecognitionConstructor
}

export interface DictationController {
  /** 正在听。 */
  listening: boolean
  /** 浏览器不支持时返回 false，并把原因交给调用方提示。 */
  supported: boolean
  /** 开始/停止切换；返回一句需要提示给用户的话（没有就返回空串）。 */
  toggle: (onTranscript: (text: string) => void) => string
}

export function useDictation(): DictationController {
  const [listening, setListening] = useState(false)
  const recognitionRef = useRef<{ stop: () => void } | null>(null)
  const mountedRef = useRef(true)
  const transcriptSink = useRef<((text: string) => void) | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // 卸载时必须停：否则识别器继续跑，回调回来会对已卸载组件 setState。
      try {
        recognitionRef.current?.stop()
      } catch {
        /* 已经在停的过程中 */
      }
      recognitionRef.current = null
    }
  }, [])

  const speechWindow = (typeof window === 'undefined' ? {} : window) as unknown as SpeechWindow
  const Constructor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition

  const toggle = (onTranscript: (text: string) => void): string => {
    if (!Constructor) return '当前环境不支持语音输入'
    if (listening) {
      recognitionRef.current?.stop()
      setListening(false)
      return ''
    }
    const recognition = new Constructor()
    recognition.lang = 'zh-CN'
    recognition.interimResults = true
    recognition.continuous = false
    transcriptSink.current = onTranscript
    recognition.onresult = (event) => {
      if (!mountedRef.current) return
      let chunk = ''
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        chunk += event.results[index]![0]!.transcript
      }
      if (chunk) transcriptSink.current?.(chunk)
    }
    recognition.onend = () => {
      if (mountedRef.current) setListening(false)
    }
    recognition.onerror = () => {
      if (mountedRef.current) setListening(false)
    }
    recognitionRef.current = recognition
    try {
      recognition.start()
      setListening(true)
      return ''
    } catch {
      return '无法启动语音输入'
    }
  }

  return { listening, supported: Boolean(Constructor), toggle }
}
