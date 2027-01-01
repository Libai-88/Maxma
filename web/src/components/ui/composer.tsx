import * as React from "react"
import { ArrowUp, ChevronDown, Square } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/**
 * Message composer: attachments and context sit above a full-width text area,
 * while secondary tools live on a bottom bar with the send/stop action.
 *
 * Enter sends and Shift+Enter breaks the line. Menus can claim keys first
 * through `onKeyDownBeforeSend`, so Enter picks a candidate instead of sending.
 */
function Composer({
  value,
  onValueChange,
  onSubmit,
  onStop,
  running = false,
  placeholder,
  textareaProps,
  leading,
  tags,
  above,
  canSubmit,
  onBackspaceAtStart,
  onKeyDownBeforeSend,
  sendLabel = "发送",
  stopLabel = "停止",
  onPasteFiles,
  onDropFiles,
  className,
  onMouseDown,
  ...props
}: Omit<React.ComponentProps<"div">, "onSubmit"> & {
  value: string
  onValueChange: (value: string) => void
  onSubmit?: (value: string) => void
  onStop?: () => void
  running?: boolean
  placeholder?: string
  /** Names and describes the input; other HTML attributes belong to the wrapper. */
  textareaProps?: Pick<
    React.ComponentProps<"textarea">,
    "id" | "role" | "aria-label" | "aria-labelledby" | "aria-describedby" | "aria-expanded" | "aria-controls" | "aria-activedescendant"
  >
  leading?: React.ReactNode
  tags?: React.ReactNode
  /** Stands above the line of text: pictures going with the message. */
  above?: React.ReactNode
  /** Whether there is something to send. Defaults to there being text. */
  canSubmit?: boolean
  /** Return true when the key was used, so it does not also reach the text. */
  onBackspaceAtStart?: () => boolean
  /** Claims a key before sending: ↑↓ in a menu, Enter to pick a candidate. */
  onKeyDownBeforeSend?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean
  sendLabel?: string
  stopLabel?: string
  /** 粘贴进来的文件（截图、复制的图片、从资源管理器复制的文件）。 */
  onPasteFiles?: (files: File[]) => void
  /** 拖进输入框的文件。 */
  onDropFiles?: (files: File[]) => void
}) {
  const textarea = React.useRef<HTMLTextAreaElement>(null)
  const ready = canSubmit ?? value.trim().length > 0
  const stops = running
  const nativeSizing = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content")

  const resize = React.useCallback(() => {
    const el = textarea.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight}px`
  }, [])
  React.useLayoutEffect(() => {
    if (!nativeSizing) resize()
  }, [nativeSizing, value, resize])
  React.useLayoutEffect(() => {
    const el = textarea.current
    if (nativeSizing || !el || typeof ResizeObserver === "undefined") return
    // Side panels and attachments change wrapping without changing the text.
    // Observe width alone so writing the new height cannot feed back into it.
    let width = -1
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return
      width = entry.contentRect.width
      resize()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [nativeSizing, resize])

  const submit = () => {
    if (!ready) return
    onSubmit?.(value)
  }

  return (
    <div
      data-slot="composer"
      className={cn(
        "group/composer relative rounded-xl border border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] p-3 transition-[border-color,box-shadow,background-color] duration-fast ease-standard focus-within:border-brand/75 focus-within:shadow-[0_0_0_3px_var(--nd-brand-wash)]",
        className
      )}
      onMouseDown={(event) => {
        onMouseDown?.(event)
        if (event.defaultPrevented) return
        const target = event.target as HTMLElement
        if (target.closest('button, input, textarea, select, a, [role="button"]')) return
        textarea.current?.focus()
      }}
      {...props}
    >
      {(above || tags) && (
        <div className="mb-2 flex flex-wrap items-center gap-2 px-0.5">
          {above}
          {tags}
        </div>
      )}
      <textarea
        {...textareaProps}
        ref={textarea}
        rows={1}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
              // Enter that picks a candidate in an input method belongs to the
              // input method, not to sending. Safari reports that key after
              // composition has ended, with keyCode 229 as the only sign.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (onKeyDownBeforeSend?.(event)) {
                event.preventDefault()
                return
              }
              if (
                event.key === "Backspace" &&
                event.currentTarget.selectionStart === 0 &&
                event.currentTarget.selectionEnd === 0 &&
                onBackspaceAtStart?.()
              ) {
                event.preventDefault()
                return
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
        }}
        onPaste={(event) => {
          if (!onPasteFiles) return
          const clipboard = event.clipboardData
          const files = Array.from(clipboard.files)
          if (files.length === 0) {
            for (const item of clipboard.items) {
              if (item.kind !== "file") continue
              const file = item.getAsFile()
              if (file) files.push(file)
            }
          }
          if (files.length === 0) return
          event.preventDefault()
          onPasteFiles(files)
        }}
        onDragOver={(event) => {
              if (!onDropFiles) return
              // 必须 preventDefault 才允许放下；否则浏览器会直接导航到该文件。
              if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
        }}
        onDrop={(event) => {
              if (!onDropFiles) return
              const files = Array.from(event.dataTransfer?.files ?? [])
              if (files.length === 0) return
              event.preventDefault()
              onDropFiles(files)
        }}
        className={cn(
          // The placeholder keeps to one line: wrapped, it makes an empty box two lines tall.
          "scrollbar-thin block field-sizing-content min-h-7 max-h-50 min-w-0 w-full resize-none bg-transparent px-0.5 py-0.5 text-sm leading-6 text-foreground outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap placeholder:text-muted-foreground"
        )}
      />
      <div data-slot="composer-bar" className="mt-2.5 flex min-h-8 items-center justify-between gap-3 border-t border-[var(--nd-rule)] pt-2.5">
        {leading ? <div className="flex min-w-0 flex-wrap items-center gap-1.5">{leading}</div> : <span aria-hidden />}
        <Button
          data-slot="composer-send"
          data-running={stops ? "true" : undefined}
          size="icon"
          aria-label={stops ? stopLabel : sendLabel}
          disabled={!stops && !ready}
          onClick={stops ? onStop : submit}
          className={cn(
            "composer-action relative isolate size-8 shrink-0 rounded-md bg-transparent hover:bg-accent",
            stops
              ? "bg-[var(--nd-brand-wash)] text-brand hover:bg-accent hover:text-foreground"
              : ready
                ? "bg-primary text-primary-foreground hover:bg-primary/90"
                : "text-muted-foreground/50 hover:bg-transparent disabled:opacity-100"
          )}
        >
          <span className="composer-action-meter" aria-hidden />
          <ArrowUp className="composer-action-send size-4" aria-hidden />
          <Square className="composer-action-stop size-2.5 fill-current" aria-hidden />
        </Button>
      </div>
    </div>
  )
}

/**
 * The line under the composer rather than in it: settings for the message,
 * not part of what is being written. What decides how the assistant works on
 * the left, what the next message is sent with on the right.
 */
function ComposerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-footer"
      // 实测：这一排是 nowrap，窄到 320px 以下时整排溢出父容器，而先被牺牲的是
      // 最右边的「输入 / 唤起命令」——被压成 12px 宽的一条缝。改成允许换行，
      // 并让右侧提示整块保宽（shrink-0），放不下就换到下一行，而不是压扁。
      className={cn("mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1.5 px-1 [&>[data-slot=composer-footer-end]]:ml-auto", className)}
      {...props}
    />
  )
}

function ComposerFooterEnd({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="composer-footer-end" className={cn("flex shrink-0 items-center gap-0.5", className)} {...props} />
}

/**
 * A choice among a few, shown as its current value: the mode, the model, how
 * hard it thinks. Held lit while its menu is open, like every other control
 * that has one. With a `hint`, an option says under its name what choosing it
 * means.
 *
 * Options may carry a `group`: consecutive options sharing the same group are
 * drawn under one heading. The model list uses this so the provider name is
 * said once per channel instead of repeated under every model (with two
 * channels the list read like a wall of "Maxma 免费模型 / tao" rows).
 */
function ComposerPick<T extends string>({
  label,
  value,
  options,
  onValueChange,
  shown,
  title,
  quiet = false,
  showLabel = false,
  align = "end",
}: {
  label: string
  value: T
  options: { value: T; label: string; hint?: string; group?: string }[]
  onValueChange: (value: T) => void
  /** What the trigger says. Defaults to the chosen option's label. */
  shown?: string
  /** Hover text for the trigger: the full value, when `shown` is a shortened form. */
  title?: string
  /** 这一档等于"没开"。三枚 pill 同色时，"关闭/逐次确认"读起来件件同等重要。 */
  quiet?: boolean
  /** 在下拉触发器里同时显示字段名与当前值。 */
  showLabel?: boolean
  align?: "start" | "end"
}) {
  const explained = options.some((option) => option.hint)
  const grouped = options.some((option) => option.group)
  // 相邻且同组才并到一块：调用方只要按组排好，这里不重排、不猜测。
  const sections: { group?: string; options: typeof options }[] = []
  for (const option of options) {
    const last = sections[sections.length - 1]
    if (!last || !grouped || last.group !== option.group) {
      sections.push({ group: option.group, options: [option] })
    } else {
      last.options.push(option)
    }
  }
  const current = options.find((option) => option.value === value)
  const currentLabel = shown ?? current?.label ?? value
  const renderItem = (option: (typeof options)[number]) => (
    <DropdownMenuRadioItem
      key={option.value}
      value={option.value}
      closeOnClick
      className={cn("text-ui", option.hint && "items-start py-1.5")}
    >
      {option.hint ? (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span>{option.label}</span>
          <span className="text-meta leading-snug whitespace-normal text-muted-foreground">{option.hint}</span>
        </span>
      ) : (
        option.label
      )}
    </DropdownMenuRadioItem>
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${label}：${currentLabel}`}
        title={title}
        className={cn(
          "glass-held flex h-7 items-center gap-1 rounded-lg px-2 text-caption transition-colors duration-fast ease-standard outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/55 aria-expanded:text-foreground",
          quiet ? "text-muted-foreground/60" : "text-muted-foreground",
        )}
      >
        <span className="max-w-44 truncate">{showLabel ? `${label} ${currentLabel}` : currentLabel}</span>
        <ChevronDown className="size-3 opacity-60" />
      </DropdownMenuTrigger>
      {/* 模型名普遍比选项长（nvidia/nemotron-3.5-super-vl-free 这类），给分组留宽一点，
          少让名字折成两行；只有「思考 / 权限」这类短选项仍用最小宽度。
          分组后条目可能二三十个，限高让菜单别吞掉整屏，滚轮与方向键照常。 */}
      <DropdownMenuContent
        side="top"
        align={align}
        className={cn(grouped ? "w-72 max-h-[min(60vh,22rem)] overflow-y-auto scrollbar-thin" : explained ? "w-72" : "min-w-36")}
      >
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onValueChange(next as T)}>
          {/* Inside the group: a label outside one has nothing to name. */}
          <DropdownMenuLabel className="text-caption">{label}</DropdownMenuLabel>
          {sections.map((section) => (
            <DropdownMenuGroup key={section.group ?? "__all"} className={cn(section.group && "pt-1")}>
              {section.group && (
                <DropdownMenuLabel className="text-caption text-muted-foreground/80">{section.group}</DropdownMenuLabel>
              )}
              {section.options.map(renderItem)}
            </DropdownMenuGroup>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export { Composer, ComposerFooter, ComposerFooterEnd, ComposerPick }
