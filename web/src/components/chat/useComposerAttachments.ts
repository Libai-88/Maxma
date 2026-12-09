/**
 * useComposerAttachments — 输入框的引用与附件状态机。
 *
 * 从 ChatInput 抽出两组东西：
 *  1. 文件/文件夹/链接/图片四条「加引用」路径；
 *  2. 三个全局事件桥（`maxma:add-file-ref` / `maxma:add-image-ref` /
 *     `maxma:append-composer`）。它们都是进程级 `window` 监听，散在两个文件里
 *     会变成两处订阅点，谁先 fire 说不清——所以必须收在同一处。
 *
 * 不接管「工作台上下文（ContextItem）」那套：它与 refs 在 allRefs 里合并去重，
 * 拆开还得把两个状态再缝一次，属于为拆而拆。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import type { ParsedRef } from '@/utils/references'

export interface ComposerAttachments {
  refs: ParsedRef[]
  /** 手动加入的引用（不含工作台上下文）。 */
  setRefs: React.Dispatch<React.SetStateAction<ParsedRef[]>>
  uploading: boolean
  /** 加文件/文件夹引用；返回需要提示给用户的话，空串表示无需提示。 */
  addPathRefs: (kind: 'file' | 'folder') => Promise<string>
  /** 加链接引用。 */
  addLinkRef: (raw: string) => string
  /** 上传图片文件（input / 拖放 / 粘贴共用）。 */
  pickImages: (files: FileList | null) => Promise<string>
  /** 把一段文本接到输入框末尾（元素选择器等外部桥用）。 */
  setNotice: (message: string) => void
}

export interface UseComposerAttachmentsOptions {
  sessionId: string | undefined
  setText: React.Dispatch<React.SetStateAction<string>>
  onNotice: (message: string) => void
}

export function useComposerAttachments({ sessionId, setText, onNotice }: UseComposerAttachmentsOptions) {
  const [refs, setRefs] = useState<ParsedRef[]>([])
  const [uploading, setUploading] = useState(false)
  // 回调进事件监听时用 ref 取最新值，避免每来一条事件都重新订阅。
  const notifyRef = useRef(onNotice)
  notifyRef.current = onNotice

  /** 截图标注：data URL → 上传 → 图片引用，与普通粘贴图片同一条链路。 */
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ dataUrl?: unknown; label?: unknown; sessionId?: unknown }>).detail
      if (!detail || typeof detail.dataUrl !== 'string' || typeof detail.label !== 'string') return
      if ((detail.sessionId ?? null) !== (sessionId ?? null)) return
      const dataUrl = detail.dataUrl
      const label = detail.label
      void (async () => {
        setUploading(true)
        try {
          const comma = dataUrl.indexOf(',')
          const binary = atob(dataUrl.slice(comma + 1))
          const bytes = new Uint8Array(binary.length)
          for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
          const file = new File([bytes], label, { type: 'image/png' })
          const response = await api.uploadImage(file)
          setRefs((prev) => [...prev, {
            type: 'image',
            label: response.filename,
            path: response.path,
            preview: URL.createObjectURL(file),
          } as ParsedRef])
          notifyRef.current('截图已加入对话')
        } catch (error) {
          notifyRef.current('截图上传失败：' + (error instanceof Error ? error.message : String(error)))
        } finally {
          setUploading(false)
        }
      })()
    }
    window.addEventListener('maxma:add-image-ref', handler)
    return () => window.removeEventListener('maxma:add-image-ref', handler)
  }, [sessionId])

  /** 文件面板的「加入对话」：只认当前会话的引用。 */
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: unknown; label?: unknown; sessionId?: unknown }>).detail
      if (!detail || typeof detail.path !== 'string' || typeof detail.label !== 'string') return
      if ((detail.sessionId ?? null) !== (sessionId ?? null)) return
      setRefs((prev) => {
        if (prev.some((ref) => ref.type === 'file' && ref.path === detail.path)) return prev
        return [...prev, { type: 'file', label: detail.label, path: detail.path } as ParsedRef]
      })
      notifyRef.current('已加入对话引用')
    }
    window.addEventListener('maxma:add-file-ref', handler)
    return () => window.removeEventListener('maxma:add-file-ref', handler)
  }, [sessionId])

  /** 画布元素选择器：把一段文本接到输入框末尾。 */
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: unknown; sessionId?: unknown }>).detail
      if (!detail || typeof detail.text !== 'string') return
      if ((detail.sessionId ?? null) !== (sessionId ?? null)) return
      setText((prev) => (prev ? `${prev}\n${detail.text}` : detail.text as string))
      notifyRef.current('已插入元素选择器')
    }
    window.addEventListener('maxma:append-composer', handler)
    return () => window.removeEventListener('maxma:append-composer', handler)
  }, [sessionId, setText])

  const addPathRefs = useCallback(async (kind: 'file' | 'folder'): Promise<string> => {
    try {
      const bridge = window.maxmaDesktop
      if (!bridge?.pickPath) {
        return '文件/文件夹选择只在 Maxma 桌面端可用；Web 端请使用上传入口。'
      }
      const picked = await bridge.pickPath(kind)
      if (picked.canceled || !picked.path) return ''
      const path = picked.path
      setRefs((prev) => [...prev, {
        type: kind === 'file' ? 'file' : 'folder',
        label: path.split(/[\\/]/).pop() || path,
        path,
      } as ParsedRef])
      return ''
    } catch (error) {
      return `${kind === 'file' ? '文件' : '文件夹'}选择失败：${error instanceof Error ? error.message : String(error)}`
    }
  }, [])

  const addLinkRef = useCallback((raw: string): string => {
    const url = raw.trim()
    if (!url) return ''
    try {
      const parsed = new URL(url)
      setRefs((prev) => [...prev, {
        type: 'web_link',
        label: parsed.hostname,
        url: parsed.toString(),
        domain: parsed.hostname,
      } as ParsedRef])
      return ''
    } catch {
      return '链接格式无效，请填写完整的 http(s) 地址'
    }
  }, [])

  const pickImages = useCallback(async (files: FileList | null): Promise<string> => {
    if (!files?.length) return ''
    setUploading(true)
    try {
      for (const file of Array.from(files)) {
        const response = await api.uploadImage(file)
        setRefs((prev) => [...prev, {
          type: 'image',
          label: response.filename,
          path: response.path,
          preview: URL.createObjectURL(file),
        } as ParsedRef])
      }
      return ''
    } catch (error) {
      return '附件上传失败：' + (error instanceof Error ? error.message : String(error))
    } finally {
      setUploading(false)
    }
  }, [])

  return { refs, setRefs, uploading, addPathRefs, addLinkRef, pickImages, setNotice: onNotice }
}
