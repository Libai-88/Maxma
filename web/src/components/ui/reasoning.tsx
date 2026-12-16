import * as React from "react"

import { cn } from "@/lib/utils"
import { TraceCollapsible, TraceLine, useTraceOpen } from "@/components/ui/trace"

/**
 * The model's thinking: opens while it streams, closes when it finishes, and
 * keeps the reader's manual open/close choice for the rest of its lifetime.
 */
function Reasoning({
  children,
  thinking = false,
  label = "思考",
  thinkingLabel = "思考中…",
  description,
  defaultOpen = false,
  className,
}: {
  children: string
  thinking?: boolean
  label?: string
  thinkingLabel?: string
  description?: string
  defaultOpen?: boolean
  className?: string
}) {
  const sawRunningRef = React.useRef(thinking)
  if (thinking) sawRunningRef.current = true
  const autoOpen = thinking || (!sawRunningRef.current && defaultOpen)
  const { open, setOpen } = useTraceOpen(autoOpen)
  const title = thinking ? thinkingLabel : label
  const content = children.trim()

  const line = (
    <TraceLine
      status={thinking ? "running" : "done"}
      title={title}
      description={thinking ? undefined : description}
    />
  )

  if (!content) {
    return <div data-slot="reasoning" className={cn("flex flex-col", className)}>{line}</div>
  }

  return (
    <div data-slot="reasoning" className={cn("flex flex-col", className)}>
      <TraceCollapsible
        open={open}
        onOpenChange={setOpen}
        trigger={line}
        contentClassName="pb-0.5"
      >
        <p className="text-ui leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {children}
        </p>
      </TraceCollapsible>
    </div>
  )
}

export { Reasoning }
