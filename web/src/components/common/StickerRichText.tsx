import { useEffect, useMemo, useRef, useState } from 'react'
import { Markdown } from '@/components/common/Markdown'
import { Sticker } from '@/components/common/Sticker'
import type { StickerMeme } from '@/types/sticker'
import { cn } from '@/lib/utils'
import { stickerMarkers } from '../../../../bun-shared/conversation-intent'
import {
  STICKER_INDEX_EVENT,
  loadStickerIndex,
  resolveStickerMarkerAsync,
  resolveStickerMeme,
  stickerFileUrl,
  stickerImageSrc,
} from '@/utils/stickerUtils'


interface TextPart {
  key: string
  token: null
  text: string
}
interface TokenPart {
  key: string
  token: string
  text: ''
}
type RenderPart = TextPart | TokenPart

const KNOWN_FALLBACK_PACKS = new Set(['maxma_builtin', 'maxma_online_cache', 'dsh-meme-user', 'maxma_legacy_custom'])

/**
 * 混合渲染正文与表情：显式 `[表情: 描述]` 解析成精确贴纸，
 * 旧的 `<sticker:...>` 继续渲染；未命中的 token 原样保留，避免正文丢失。
 */
export function StickerRichText({
  content,
  markdown = true,
  className,
  streaming = false,
  blockMarkdown = false,
}: {
  content: string
  markdown?: boolean
  className?: string
  /** 流式接收中：正文走内联渲染，不用 iframe 沙箱（避免逐 token 重载）。 */
  streaming?: boolean
  blockMarkdown?: boolean
}) {
  const [memes, setMemes] = useState<StickerMeme[]>([])
  const [remoteMarks, setRemoteMarks] = useState<Record<string, StickerMeme | 'none'>>({})
  const localChoiceRef = useRef(new Map<string, StickerMeme>())
  const inflightRef = useRef(new Set<string>())
  const markers = useMemo(() => stickerMarkers(content), [content])
  const hasToken = markers.length > 0

  useEffect(() => {
    if (!hasToken || streaming) return
    let cancelled = false
    const refresh = () => {
      void loadStickerIndex().then((next) => {
        if (!cancelled) setMemes((prev) => (prev === next ? prev : next))
      })
    }
    refresh()
    window.addEventListener(STICKER_INDEX_EVENT, refresh)
    return () => {
      cancelled = true
      window.removeEventListener(STICKER_INDEX_EVENT, refresh)
    }
  }, [hasToken, streaming])

  const byPackPath = useMemo(() => {
    const map = new Map<string, StickerMeme>()
    for (const m of memes) map.set(`${m.packId}/${m.path}`, m)
    return map
  }, [memes])

  const knownPackIds = useMemo(() => new Set(memes.map((m) => m.packId)), [memes])

  const parts = useMemo<RenderPart[]>(() => {
    const out: RenderPart[] = []
    let last = 0
    let index = 0
    for (const match of markers) {
      const at = match.index ?? 0
      if (at > last) out.push({ key: `t${index++}`, token: null, text: content.slice(last, at) })
      out.push({ key: `s${at}:${match[0]}`, token: match[0], text: '' })
      last = at + match[0].length
    }
    if (last < content.length) out.push({ key: `t${index++}`, token: null, text: content.slice(last) })
    return out
  }, [content, markers])

  /** 为每个 token 位置固定一次选择结果（组件实例内不随重渲染/流式追加换图）。 */
  const tokenView = useMemo(() => {
    const unresolved: Array<{ key: string; inner: string }> = []
    const resolved = new Map<string, StickerMeme>()
    for (const part of parts) {
      if (!part.token) continue
      const key = part.key
      if (part.token.startsWith('<sticker:')) {
        const hit = resolveStickerToken(part.token, memes)
        if (hit) resolved.set(key, hit)
        else {
          // 索引尚未拉到或图库刚导入：`<sticker:packId/rel>` 直接按白名单 packId 拼本地 URL
          const innerPath = part.token.slice(9, -1)
          const slash = innerPath.indexOf('/')
          if (slash > 0) {
            const pid = innerPath.slice(0, slash)
            const rel = innerPath.slice(slash + 1)
            if ((knownPackIds.has(pid) || KNOWN_FALLBACK_PACKS.has(pid)) && !rel.includes('..')) {
              resolved.set(key, {
                packId: pid, packName: pid, path: rel, url: stickerFileUrl(pid, rel),
                tag: '', caption: rel.split('/').pop() || '贴纸', keywords: '', file_name: rel.split('/').pop() || '',
              })
            }
          }
        }
        continue
      }
      const cachedLocal = localChoiceRef.current.get(key)
      if (cachedLocal) {
        resolved.set(key, cachedLocal)
        continue
      }
      const remote = remoteMarks[key]
      if (remote && remote !== 'none') {
        resolved.set(key, remote)
        continue
      }
      const local = resolveStickerToken(part.token, memes)
      if (local) {
        localChoiceRef.current.set(key, local)
        resolved.set(key, local)
      }
      if (!resolved.has(key)) {
        const inner = innerOf(part.token)
        unresolved.push({ key, inner })
      }
    }
    return { resolved, unresolved }
  }, [parts, memes, remoteMarks, knownPackIds])

  const unresolvedSig = tokenView.unresolved.map((u) => `${u.key}=${u.inner}`).join('\u0001')
  useEffect(() => {
    if (streaming || tokenView.unresolved.length === 0) return
    let cancelled = false
    for (const item of tokenView.unresolved) {
      if (remoteMarks[item.key] !== undefined || inflightRef.current.has(item.key)) continue
      inflightRef.current.add(item.key)
      void resolveStickerMarkerAsync(item.inner, memes)
        .then((marker) => {
          inflightRef.current.delete(item.key)
          if (cancelled) return
          let next: StickerMeme | 'none' = 'none'
          if (marker && marker.startsWith('<sticker:')) {
            const innerPath = marker.slice(9, -1)
            const slash = innerPath.indexOf('/')
            if (slash > 0) {
              const pid = innerPath.slice(0, slash)
              const rel = innerPath.slice(slash + 1)
              next = byPackPath.get(`${pid}/${rel}`) || {
                packId: pid, packName: pid, path: rel, url: stickerFileUrl(pid, rel),
                tag: '', caption: item.inner, keywords: '', file_name: rel.split('/').pop() || '',
              }
            }
          }
          setRemoteMarks((prev) => (prev[item.key] === next ? prev : { ...prev, [item.key]: next }))
        })
        .catch(() => {
          inflightRef.current.delete(item.key)
          if (!cancelled) setRemoteMarks((prev) => ({ ...prev, [item.key]: 'none' }))
        })
    }
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unresolvedSig, streaming])

  return (
    <div className={cn('sticker-rich', className)}>
      {parts.map((part, i) => {
        if (!part.token) {
          return markdown
            ? <Markdown key={i} content={part.text} className={blockMarkdown && !hasToken ? undefined : 'md-inline'} streaming={streaming} />
            : <span key={i}>{part.text}</span>
        }
        if (streaming) return null
        const sticker = tokenView.resolved.get(part.key) || null
        if (!sticker) return <span key={i}>{part.token}</span>
        // 所在行除空白外只有这一张表情 → 独占行大贴纸；夹在句子中间 → 行内大表情（不打散中文词组）。
        const prevText = parts[i - 1]?.token ? '' : (parts[i - 1]?.text ?? '')
        const nextText = parts[i + 1]?.token ? '' : (parts[i + 1]?.text ?? '')
        const prevTail = prevText.slice(prevText.lastIndexOf('\n') + 1)
        const nextHeadIdx = nextText.indexOf('\n')
        const nextHead = nextHeadIdx >= 0 ? nextText.slice(0, nextHeadIdx) : nextText
        const standalone = prevTail.trim().length === 0 && nextHead.trim().length === 0
        if (standalone) {
          return (
            <span key={i} className="block w-fit py-1">
              <Sticker src={stickerImageSrc(sticker)} alt={sticker.caption || '贴纸'} size="large" />
            </span>
          )
        }
        return (
          <Sticker
            key={i}
            src={stickerImageSrc(sticker)}
            alt={sticker.caption || '贴纸'}
            size="inline"
          />
        )
      })}
    </div>
  )
}

function innerOf(token: string): string {
  return token.replace(/^\[表情(?:包)?[:：]\s*/, '').replace(/\]$/, '')
}

/** 导出供回归测试盯住前缀长度（`<sticker:` 是 9 个字符，差一位就全部失效）。 */
export function resolveStickerToken(token: string, memes: StickerMeme[]): StickerMeme | null {
  if (token.startsWith('<sticker:')) {
    const path = token.slice(9, -1)
    const hit = memes.find((m) => `${m.packId}/${m.path}` === path)
    if (hit) return hit
    // 旧格式 category/file：用旧路径匹配 pack 内的 path。
    return memes.find((m) => m.path === path) ?? null
  }
  const caption = innerOf(token)
  return resolveStickerMeme(caption, memes)
}
