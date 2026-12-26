import { useCallback, useEffect, useRef, useState } from 'react'
import { Pencil, X } from 'lucide-react'
import type { NextPromptsState } from '@/stores/chat'

/**
 * 下一轮提示 chips（NEXT-PROMPT-001）。
 *
 * 位置：输入框正上方的一行。它**不覆盖消息区**——这是它与被替换掉的验收
 * 悬浮窗最大的差别（那个窗口 360×183 常驻右下，压掉 13% 的正文视野）。
 *
 * 行为：
 * - 点一条 = 把这句话追加进草稿，**不自动发送**。用户还要自己改、自己按 Enter，
 *   所以这里不抢焦点、不清空已有草稿。
 * - 行末一支笔 = 原来的"按反馈修订"（对上一轮不满意，让 Agent 重做）。
 *   验收窗口退场后，这是它唯一的入口，所以必须留着。
 * - 请求还没回来时先给三条骨架，避免输入框上方"空一下再冒出来"。
 */
export function NextPromptChips({
  state,
  onPick,
  onRevise,
}: {
  state: NextPromptsState | null
  onPick: (text: string) => void
  /** 返回 false = 没发出去（断线/无内容），此时不清输入。 */
  onRevise: (feedback: string) => boolean
}) {
  const [revising, setRevising] = useState(false)
  const [feedback, setFeedback] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // 新一轮的建议到齐时收起修订框：上一条反馈已经不属于眼下这一轮。
  useEffect(() => {
    setRevising(false)
    setFeedback('')
  }, [state?.turnId])

  useEffect(() => {
    if (revising) inputRef.current?.focus()
  }, [revising])

  const submitRevision = useCallback(() => {
    const text = feedback.trim()
    if (!text) return
    if (onRevise(text)) {
      setFeedback('')
      setRevising(false)
    }
  }, [feedback, onRevise])

  if (!state) return null

  if (state.loading && state.items.length === 0) {
    return (
      <div className="mx-4 mb-1.5 flex items-center gap-2" data-slot="next-prompts" aria-hidden>
        {[88, 104, 76].map((width) => (
          <span
            key={width}
            className="h-6 shrink-0 rounded-md bg-[var(--nd-rule)]"
            style={{ width }}
          />
        ))}
      </div>
    )
  }

  return (
    <div className="mx-auto mb-1.5 w-[calc(100%-2rem)] max-w-[min(960px,100%)] shrink-0" data-slot="next-prompts">
      {revising ? (
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submitRevision()
              }
              if (e.key === 'Escape') setRevising(false)
            }}
            rows={1}
            maxLength={4000}
            placeholder="哪里不对？写下差异，Agent 会按它重做上一轮"
            aria-label="修订反馈"
            className="min-h-8 w-full resize-none rounded-md border border-border bg-background/60 px-2.5 py-1.5 text-caption leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:border-ring"
          />
          <button
            type="button"
            onClick={submitRevision}
            disabled={!feedback.trim()}
            className="h-8 shrink-0 rounded-md border border-border px-3 text-caption text-foreground transition-colors duration-fast hover:bg-[var(--nd-paper-raised)] disabled:opacity-40"
          >
            重做这一轮
          </button>
          <button
            type="button"
            onClick={() => setRevising(false)}
            aria-label="收起修订"
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors duration-fast hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {state.items.map((item) => (
            <button
              key={item}
              type="button"
              // 别让按钮夺走输入框的焦点：用户刚发完消息，光标本来在 textarea 里，
              // 点一下 chips 就掉到 body 上，chips 一卸载更是找不回来。
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onPick(item)}
              title={item}
              className="shrink-0 rounded-md border border-border bg-card px-3 py-1.5 text-caption text-muted-foreground transition-colors duration-fast ease-standard hover:border-[var(--nd-rule-strong)] hover:text-foreground"
            >
              {item}
            </button>
          ))}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setRevising(true)}
            aria-label="按反馈重做这一轮"
            title="按反馈重做这一轮"
            className="ml-auto flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md text-meta text-muted-foreground transition-colors duration-fast hover:text-foreground"
          >
            <Pencil className="size-3.5" />
            {state.items.length === 0 && '按反馈重做'}
          </button>
        </div>
      )}
    </div>
  )
}
