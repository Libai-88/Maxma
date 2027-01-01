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
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { matchesComposerSession } from '@/lib/composerSession'
import type { ParsedRef } from '@/utils/references'

export interface PendingAttachment {
  id: string
  label: string
  kind: 'image' | 'file'
  mime?: string
  size?: number
  status: 'uploading' | 'error'
  error?: string
  preview?: string
}

export interface RefMeta {
  attachmentId?: string
  preview?: string
  kind: 'image' | 'file' | 'folder' | 'link' | 'quote' | 'context' | 'tool'
  mime?: string
  size?: number
}

export interface UseComposerAttachmentsOptions {
  sessionId: string | undefined
  setText: React.Dispatch<React.SetStateAction<string>>
  onNotice: (message: string) => void
  onStarter: (text: string) => void
}

export function useComposerAttachments({ sessionId, setText, onNotice, onStarter }: UseComposerAttachmentsOptions) {
  const [refs, setRefs] = useState<ParsedRef[]>([])
  const [pending, setPending] = useState<PendingAttachment[]>([])
  const [refMeta] = useState(() => new WeakMap<ParsedRef, RefMeta>())
  const pendingSeq = useRef(0)
  // 回调进事件监听时用 ref 取最新值，避免每来一条事件都重新订阅。
  const notifyRef = useRef(onNotice)
  notifyRef.current = onNotice

  const uploadScope = useRef<object | null>(null)
  const previewUrls = useRef(new Set<string>())
  const previousPreviews = useRef(new Set<string>())
  useLayoutEffect(() => {
    uploadScope.current = {}
    setRefs([])
    setPending([])
    return () => { uploadScope.current = null }
  }, [sessionId])

  useEffect(() => {
    const visible = new Set<string>()
    for (const item of pending) {
      if (item.preview) visible.add(item.preview)
    }
    for (const ref of refs) {
      const preview = refMeta.get(ref)?.preview
      if (preview) visible.add(preview)
    }
    for (const url of previousPreviews.current) {
      if (!visible.has(url)) {
        URL.revokeObjectURL(url)
        previewUrls.current.delete(url)
      }
    }
    previousPreviews.current = visible
  }, [pending, refMeta, refs])

  useEffect(() => {
    const urls = previewUrls.current
    return () => {
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
    }
  }, [])

  const removePending = useCallback((id: string) => {
    setPending((prev) => prev.filter((item) => item.id !== id))
  }, [])

  // 缩略图留在输入框，发送给模型的引用只带上传后的文件信息。
  const pickFiles = useCallback(async (input: FileList | File[] | null): Promise<string> => {
    const scope = uploadScope.current
    const files = Array.from(input ?? [])
    if (!scope || files.length === 0) return ''
    const prepared = files.map((file) => {
      const isImage = file.type.startsWith('image/')
      const preview = isImage ? URL.createObjectURL(file) : undefined
      if (preview) previewUrls.current.add(preview)
      const entry: PendingAttachment = {
        id: `attachment-${++pendingSeq.current}`,
        label: file.name,
        kind: isImage ? 'image' : 'file',
        mime: file.type || undefined,
        size: file.size,
        status: 'uploading',
        preview,
      }
      return { file, entry }
    })
    setPending((prev) => [...prev, ...prepared.map(({ entry }) => entry)])
    const failures: string[] = []
    // 同批并传至多三份，按选择顺序提交结果。
    const parallelUploads = 3
    for (let first = 0; first < prepared.length; first += parallelUploads) {
      const batch = prepared.slice(first, first + parallelUploads)
      const results = await Promise.allSettled(batch.map(({ file }) => api.uploadImage(file)))
      if (uploadScope.current !== scope) return ''
      const ready: ParsedRef[] = []
      const settled = new Map<string, PendingAttachment | null>()
      batch.forEach(({ entry }, index) => {
        const result = results[index]
        if (result.status === 'rejected') {
          const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
          failures.push(`${entry.label}：${reason}`)
          settled.set(entry.id, { ...entry, status: 'error', error: reason })
          return
        }
        const ref: ParsedRef = { type: entry.kind, label: result.value.filename, path: result.value.path }
        refMeta.set(ref, { kind: entry.kind, mime: entry.mime, size: entry.size, attachmentId: entry.id, preview: entry.preview })
        ready.push(ref)
        settled.set(entry.id, null)
      })
      if (ready.length) setRefs((prev) => [...prev, ...ready])
      setPending((prev) => prev.flatMap((entry) => {
        const update = settled.get(entry.id)
        return update === null ? [] : [update ?? entry]
      }))
    }
    return failures.length === 0 ? '' : '部分文件没能添加——' + failures.join('；')
  }, [refMeta])

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ dataUrl?: unknown; label?: unknown; sessionId?: unknown }>).detail
      if (!detail || typeof detail.dataUrl !== 'string' || typeof detail.label !== 'string') return
      if (!matchesComposerSession(detail.sessionId, sessionId)) return
      const scope = uploadScope.current
      const { dataUrl, label } = detail
      void (async () => {
        try {
          const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1))
          const bytes = new Uint8Array(binary.length)
          for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
          const message = await pickFiles([new File([bytes], label, { type: 'image/png' })])
          if (uploadScope.current === scope) notifyRef.current(message || '截图已加入对话')
        } catch (error) {
          if (uploadScope.current === scope) {
            notifyRef.current('截图上传失败：' + (error instanceof Error ? error.message : String(error)))
          }
        }
      })()
    }
    window.addEventListener('maxma:add-image-ref', handler)
    return () => window.removeEventListener('maxma:add-image-ref', handler)
  }, [sessionId, pickFiles])

  /** 文件面板的「加入对话」：只认当前会话的引用。 */
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: unknown; label?: unknown; sessionId?: unknown }>).detail
      if (!detail || typeof detail.path !== 'string' || typeof detail.label !== 'string') return
      if (!matchesComposerSession(detail.sessionId, sessionId)) return
      setRefs((prev) => {
        if (prev.some((ref) => ref.type === 'file' && ref.path === detail.path)) return prev
        const ref = { type: 'file', label: detail.label, path: detail.path } as ParsedRef
        refMeta.set(ref, { kind: 'file' })
        return [...prev, ref]
      })
      notifyRef.current('已加入对话引用')
    }
    window.addEventListener('maxma:add-file-ref', handler)
    return () => window.removeEventListener('maxma:add-file-ref', handler)
  }, [sessionId, refMeta])

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: unknown; sessionId?: unknown; source?: unknown }>).detail
      if (!detail || typeof detail.text !== 'string') return
      if (!matchesComposerSession(detail.sessionId, sessionId)) return
      if (detail.source === 'starter') {
        onStarter(detail.text)
        return
      }
      setText((prev) => (prev ? `${prev}\n${detail.text}` : detail.text as string))
      if (detail.source === 'queue') notifyRef.current('排队内容已放回输入框')
      else if (detail.source === 'next-prompt') notifyRef.current('已填到输入框，可改完再发')
      else notifyRef.current('已插入元素选择器')
    }
    window.addEventListener('maxma:append-composer', handler)
    return () => window.removeEventListener('maxma:append-composer', handler)
  }, [onStarter, sessionId, setText])

  const addPathRefs = useCallback(async (kind: 'file' | 'folder'): Promise<string> => {
    const scope = uploadScope.current
    try {
      const bridge = window.maxmaDesktop
      if (!bridge?.pickPath) {
        return '文件/文件夹选择只在 Maxma 桌面端可用；Web 端请使用上传入口。'
      }
      const picked = await bridge.pickPath(kind)
      if (!scope || uploadScope.current !== scope || picked.canceled || !picked.path) return ''
      const path = picked.path
      const ref = {
        type: kind === 'file' ? 'file' : 'folder',
        label: path.split(/[\\/]/).pop() || path,
        path,
      } as ParsedRef
      refMeta.set(ref, { kind: kind === 'file' ? 'file' : 'folder' })
      setRefs((prev) => [...prev, ref])
      return ''
    } catch (error) {
      if (uploadScope.current !== scope) return ''
      return `${kind === 'file' ? '文件' : '文件夹'}选择失败：${error instanceof Error ? error.message : String(error)}`
    }
  }, [refMeta])

  const addLinkRef = useCallback((raw: string): string => {
    const url = raw.trim()
    if (!url) return ''
    try {
      const parsed = new URL(url)
      const ref = {
        type: 'web_link',
        label: parsed.hostname,
        url: parsed.toString(),
        domain: parsed.hostname,
      } as ParsedRef
      refMeta.set(ref, { kind: 'link' })
      setRefs((prev) => [...prev, ref])
      return ''
    } catch {
      return '链接格式无效，请填写完整的 http(s) 地址'
    }
  }, [refMeta])

  return {
    refs,
    setRefs,
    uploading: pending.some((entry) => entry.status === 'uploading'),
    pending,
    removePending,
    refMeta,
    addPathRefs,
    addLinkRef,
    pickFiles,
  }
}
