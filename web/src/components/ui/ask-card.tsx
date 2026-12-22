import { useState } from "react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

/**
 * A decision the agent has put to the user: the question, and its choices as
 * buttons when it gave any. Once the conversation has moved on, leave
 * `onAnswer` out: the choices are then no longer offered, and the card stays
 * as a record of what was asked.
 */
function AskCard({
  question,
  options = [],
  onAnswer,
  eyebrow = "需要你决定",
  className,
}: {
  question: string
  options?: string[]
  onAnswer?: (option: string) => void
  eyebrow?: string
  className?: string
}) {
  const [draft, setDraft] = useState("")
  return (
    <div data-slot="ask-card" className={cn("glass-panel rounded-lg px-3.5 py-3", className)}>
      <p className="text-meta text-status-interrupted">{eyebrow}</p>
      <p className="mt-1 text-body leading-relaxed whitespace-pre-wrap">{question}</p>
      {options.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              disabled={!onAnswer}
              onClick={() => onAnswer?.(option)}
              className="glass-chosen h-7 rounded-sm px-2.5 text-ui text-foreground/90 transition-colors duration-fast ease-standard outline-none hover:bg-foreground/[0.12] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50"
            >
              {option}
            </button>
          ))}
        </div>
      )}
      {options.length === 0 && onAnswer && (
        <form
          className="mt-2.5 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const answer = draft.trim()
            if (answer) onAnswer(answer)
          }}
        >
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="输入你的回答"
            aria-label="回答"
          />
          <Button type="submit" size="sm" disabled={!draft.trim()}>提交</Button>
        </form>
      )}
    </div>
  )
}

export { AskCard }
