/**
 * genui/ChatGenUiBlock.tsx — 在聊天流里渲染生成式 UI。
 *
 * ## 为什么用围栏块，而不是新增 WS 事件
 *
 * 聊天流已经把助手回复当纯文本传（`turn.finalAnswer`）。要接生成式 UI，
 * 有两条路：
 *
 *   1. 后端新增 `ui_render` 事件 + 前端新事件分支（改协议、改类型、改
 *      持久化、改重放）；
 *   2. 约定模型把 OpenUI Lang 写在 ` ```openui ` 围栏里，前端按围栏切分。
 *
 * 选 2。它零协议改动、零后端改动，且**没有围栏时行为与现在完全一致**
 * （整段走原来的 Markdown 渲染），回归面为零。OpenUI 自己的 `inlineMode`
 * 也是这个思路（代码用围栏包，围栏外是聊天文字）。
 *
 * ## 流式处理
 *
 * 流式期间围栏可能还没闭合。这里把「未闭合的 openui 围栏」也当作 UI 段，
 * 交给 `Renderer` 的 `isStreaming` 增量解析——这是 OpenUI 设计好的路径，
 * UI 骨架会先出现，数据随后填进去。闭合前如果解析失败，Renderer 只是
 * 不渲染内容，不会抛错到聊天流。
 */
import { useMemo } from 'react'

import { Renderer } from '@openuidev/react-lang'

import { StickerRichText } from '@/components/common/StickerRichText'
import { genUiLibrary } from '@/genui/library'
import { genUiToolProvider } from '@/genui/dataSources'
import { handleGenUiAction, type GenUiActionEvent } from '@/genui/actionHandler'

/** 识别 ` ```openui ` / ` ```oui ` 围栏；`openui` 是主名，`oui` 是简写容错。 */
const FENCE_RE = /```(?:openui|oui)[ \t]*\r?\n([\s\S]*?)(?:```|$)/g

interface Segment {
  kind: 'text' | 'ui'
  content: string
}

/**
 * 把正文切成文本段与 UI 段。
 *
 * 未闭合围栏（流式末尾）也会被识别为 UI 段，`open: true` 让调用方决定
 * 是否按流式渲染。
 */
export function splitGenUiSegments(content: string): Array<Segment & { open?: boolean }> {
  const segments: Array<Segment & { open?: boolean }> = []
  let last = 0
  FENCE_RE.lastIndex = 0
  for (const match of content.matchAll(FENCE_RE)) {
    const index = match.index ?? 0
    if (index > last) segments.push({ kind: 'text', content: content.slice(last, index) })
    const body = match[1] ?? ''
    // match[0] 以 ``` 结尾说明围栏已闭合；否则是流式截断。
    const closed = match[0].trimEnd().endsWith('```') && match[0].length > body.length
    segments.push({ kind: 'ui', content: body.trim(), open: !closed })
    last = index + match[0].length
  }
  if (last < content.length) segments.push({ kind: 'text', content: content.slice(last) })
  return segments
}

export interface ChatGenUiBlockProps {
  content: string
  streaming?: boolean
  className?: string
}

/**
 * 聊天正文渲染：文本段走 Markdown（含贴纸），openui 围栏段走 Renderer。
 *
 * 没有围栏时只有一段文本，渲染结果与直接使用 `StickerRichText` 完全一致。
 */
export function ChatGenUiBlock({ content, streaming = false, className }: ChatGenUiBlockProps) {
  const segments = useMemo(() => splitGenUiSegments(content), [content])

  // 没有任何 UI 段 → 走原路径，避免多包一层 DOM 改变排版。
  if (segments.length === 1 && segments[0]?.kind === 'text') {
    return <StickerRichText content={content} className={className} streaming={streaming} />
  }

  return (
    <div className={className}>
      {segments.map((seg, i) => {
        if (seg.kind === 'text') {
          const text = seg.content
          if (!text.trim()) return null
          return <StickerRichText key={i} content={text} streaming={streaming} />
        }
        return (
          <div key={i} className="my-2">
            <Renderer
              response={seg.content}
              library={genUiLibrary}
              isStreaming={streaming && seg.open === true}
              toolProvider={genUiToolProvider}
              onAction={(event) => {
                void handleGenUiAction(event as unknown as GenUiActionEvent, {
                  // 聊天流里没有「回填输入框」的语义，把选择作为提示展示，
                  // 由用户决定是否继续追问。真正接会话发送需要 chat store 的
                  // send 句柄，那是下一步。
                  sendToChat: (message) => {
                    void navigator.clipboard?.writeText?.(message).catch(() => {})
                  },
                })
              }}
            />
          </div>
        )
      })}
    </div>
  )
}
