import * as React from "react"
import { cn } from "cn"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-[6px] border-x-0 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] px-2 py-2 text-ui transition-colors duration-fast ease-standard outline-none placeholder:text-muted-foreground focus-visible:border-brand disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:text-ui",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
