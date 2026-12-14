import * as React from "react"
import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"
import { Disclosure } from "@/components/ui/disclosure"

/**
 * The model's thinking, folded away by default: it explains an answer but is
 * not the answer. While the turn is still thinking with no answer yet, the
 * header says so, so the wait does not look like nothing is happening.
 *
 * 2026-12：原生 `<details>` 换成受控按钮 + Disclosure——原来展开是"啪"一下，
 * 只有箭头在转，动作和内容对不上。
 */
function Reasoning({
  children,
  thinking = false,
  label = "Thought process",
  thinkingLabel = "Thinking…",
  defaultOpen = false,
  className,
}: {
  children: string
  thinking?: boolean
  label?: string
  thinkingLabel?: string
  defaultOpen?: boolean
  className?: string
}) {
  const [open, setOpen] = React.useState(defaultOpen)
  return (
    <div data-slot="reasoning" className={cn("group/reasoning", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-6 w-fit cursor-pointer list-none items-center gap-2 text-ui text-muted-foreground transition-colors duration-fast ease-standard outline-none select-none hover:text-foreground focus-visible:text-foreground"
      >
        <span className={cn(thinking && "status-shimmer")}>{thinking ? thinkingLabel : label}</span>
        <ChevronRight className={cn("size-3.5 transition-transform duration-base ease-out-quint", open && "rotate-90")} />
      </button>
      <Disclosure open={open}>
        <p className="border-l-2 border-border pl-3 text-ui leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {children}
        </p>
      </Disclosure>
    </div>
  )
}

export { Reasoning }