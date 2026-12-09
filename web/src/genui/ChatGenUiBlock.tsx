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
import { showError } from '@/lib/toast'
import { confirmAction } from '@/components/common/ConfirmDialog'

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
  /**
   * 把界面里的动作（`SendToChat` / `@ToAssistant`）作为用户消息发回会话。
   * 返回值即会话的接受结果：`false` 表示连接未就绪或正在生成，调用方据此提示。
   */
  onSendToChat?: (message: string) => boolean
}

/**
 * 聊天正文渲染：文本段走 Markdown（含贴纸），openui 围栏段走 Renderer。
 *
 * 没有围栏时只有一段文本，渲染结果与直接使用 `StickerRichText` 完全一致。
 */
export function ChatGenUiBlock({ content, streaming = false, className, onSendToChat }: ChatGenUiBlockProps) {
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
                  // 聊天流里「发回会话」是唯一的真实出口：按钮点下去就是一条
                  // 用户消息，会真实消耗模型与工具权限。所以失败必须让用户看见，
                  // 不能静默吞掉（用户会以为点中了）。
                  sendToChat: (message) => {
                    if (onSendToChat) {
                      if (!onSendToChat(message)) {
                        showError('消息没有发出：连接未就绪或正在生成中')
                      }
                      return
                    }
                    // 没有宿主句柄（理论上不该发生）时退化为复制，不静默丢弃。
                    void navigator.clipboard?.writeText?.(message).catch(() => {})
                  },
                  // 写入的本地确认门。**这一层不可关闭**：界面上那句 summary 是
                  // 模型写的，模型生成的内容不该自己生效。确认之后才作为用户消息
                  // 发出，真正的写入仍由 agent 的审批门 / PathPolicy / 审计执行。
                  confirmWrite: (options) =>
                    confirmAction({
                      title: '确认执行写入',
                      message: options.summary,
                      confirmText: options.danger ? '仍要执行' : '执行',
                      cancelText: '取消',
                      danger: options.danger,
                    }),
                })
              }}
            />
          </div>
        )
      })}
    </div>
  )
}
