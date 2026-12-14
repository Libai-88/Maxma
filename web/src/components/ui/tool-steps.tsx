import * as React from "react"
import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"
import { Disclosure } from "@/components/ui/disclosure"
import { DiffStats, DiffView, patchStats } from "@/components/ui/diff-view"
import { HistoryImage } from "@/components/chat/HistoryImage"
import type { ChatImageRef } from "@/types"

/**
 * One call an agent made, said as what it did — "Read search.py", "Searched for …" —
 * rather than as a tool's name and its arguments.
 */
export type Step = {
  id: string
  /** What the call did, in one line. */
  label: string
  status: "running" | "done" | "error"
  /** What it was asked to do in full: a command, a query, a path. */
  detail?: string
  /** 完整的一行动作（未被截断的命令/查询），挂成按钮 title，悬停可读全。 */
  hint?: string
  /** What `detail` is called when the row is opened. */
  detailLabel?: string
  output?: string
  error?: string
  /** A unified patch: the row then reads as a diff. */
  patch?: string
  /**
   * NEST-001：子调用（工具经 `ctx.executeTool()` 发起，如 codemode 里的脚本调工具）。
   * 渲染时缩进一级，表示"这一步是上面那个工具内部做的"。
   */
  nested?: boolean
  /** 工具结果附带的图片（base64），缩略图直接显示，不额外请求。 */
  images?: Array<{ data: string; mimeType: string }>
  /** HISTORY-IMAGE-001：大图只带引用，展开工具卡时按需取原图。 */
  imageRefs?: ChatImageRef[]
}

const lineClass =
  "flex min-h-6 w-fit max-w-full items-center gap-2 text-ui text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground disabled:hover:text-muted-foreground"

/** A command or its output, kept in its own scroll box so a long one fits. */
function OutputBlock({
  label,
  text,
  tone,
  className,
}: {
  label: string
  text: string
  tone?: "error"
  className?: string
}) {
  return (
    <div data-slot="output-block" className={cn("overflow-hidden border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)]", className)}>
      <div className="border-b border-[var(--nd-rule)] px-3 py-2 text-caption text-muted-foreground">{label}</div>
      <pre
        className={cn(
          // 输出里可能有一长串没有空格的字符（base64、minified JS、绝对路径），
          // pre-wrap 不会断开它，只能横向溢出；anywhere 让它在必要时从任意位置折。
          "scrollbar-thin max-h-64 overflow-auto px-3 py-2 font-mono text-meta leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere]",
          tone === "error" && "text-destructive"
        )}
      >
        {text}
      </pre>
    </div>
  )
}

/** One call on one line; opened, the call itself — or its diff, when it changed a file. */
function StepRow({ step, labels }: { step: Step; labels?: Partial<StepLabels> }) {
  const [open, setOpen] = React.useState(false)
  const words = { ...defaultLabels, ...labels }
  const canOpen = Boolean(
    step.patch || step.detail || step.output || step.error || step.images?.length || step.imageRefs?.length,
  )

  return (
    <div
      data-slot="step-row"
      /* 嵌套步骤已经在 step-list 的 2px 竖线里面了，自己再画一条会并排出现
         两条颜色不同的线（缩进 12px 处），读起来像两个层级。缩进本身就够。 */
      className={cn("flex flex-col", step.nested && "pl-3")}
    >
      <button
        type="button"
        aria-expanded={canOpen ? open : undefined}
        disabled={!canOpen}
        onClick={() => setOpen((value) => !value)}
        // 标签被截断时（长命令/长查询），悬停给出完整那一条。
        title={step.hint}
        className={cn(lineClass, step.status === "running" && "animate-pulse")}
      >
        <span className="truncate text-ui">{step.label}</span>
        {step.patch && <DiffStats {...patchStats(step.patch)} />}
        {canOpen && <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-base ease-out-quint", open && "rotate-90")} />}
      </button>

      <Disclosure open={open}>
        {step.patch ? (
          <DiffView patch={step.patch} />
        ) : (
          <div className="flex flex-col gap-2">
            {step.detail && <OutputBlock label={step.detailLabel ?? words.detail} text={step.detail} />}
            {step.error ? (
              <OutputBlock label={words.error} text={step.error} tone="error" />
            ) : (
              step.output && <OutputBlock label={words.output} text={step.output} />
            )}
            {step.images && step.images.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {step.images.map((img, index) => (
                  <img
                    key={index}
                    src={`data:${img.mimeType};base64,${img.data}`}
                    alt={`工具结果图片 ${index + 1}`}
                    loading="lazy"
                    className="max-h-40 max-w-60 border border-[var(--nd-rule)] object-contain"
                  />
                ))}
              </div>
            )}
            {step.imageRefs && step.imageRefs.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {step.imageRefs.map((ref, index) => (
                  <HistoryImage key={`${ref.message}-${ref.block}-${index}`} imageRef={ref} alt={`工具结果图片 ${index + 1}`} />
                ))}
              </div>
            )}
          </div>
        )}
      </Disclosure>
    </div>
  )
}

type StepLabels = { detail: string; output: string; error: string }
const defaultLabels: StepLabels = { detail: "Input", output: "Output", error: "Error" }

/** Calls as a list of what each one did; a row opens to the call itself. */
function StepList({ steps, labels, className }: { steps: Step[]; labels?: Partial<StepLabels>; className?: string }) {
  return (
    <div data-slot="step-list" className={cn("flex flex-col border-l-2 border-[var(--nd-rule-strong)] pl-3", className)}>
      {steps.map((step) => (
        <div key={step.id} className="border-b border-[var(--nd-rule)] py-2 last:border-b-0">
          <StepRow step={step} labels={labels} />
        </div>
      ))}
    </div>
  )
}

/** Everything a run of calls changed in files, so a folded group still shows it. */
function totalStats(steps: Step[]) {
  const patches = steps.flatMap((step) => (step.patch ? [patchStats(step.patch)] : []))
  if (patches.length === 0) return null
  return patches.reduce((sum, stats) => ({ added: sum.added + stats.added, removed: sum.removed + stats.removed }))
}

/**
 * A run of tool calls with nothing said between them. Several in a row say
 * little more than one does, so they fold into one line that can be opened:
 * a long run of calls does not keep pushing the bottom of the page down.
 * What the agent is doing this moment belongs on the turn's status line,
 * not here.
 */
const StepGroup = React.memo(function StepGroup({
  steps,
  summary,
  labels,
  defaultOpen = false,
}: {
  steps: Step[]
  /** The folded line. Defaults to a count of the calls. */
  summary?: string
  labels?: Partial<StepLabels>
  defaultOpen?: boolean
}) {
  const running = steps.some((step) => step.status === "running")
  const [open, setOpen] = React.useState(defaultOpen)
  const stats = totalStats(steps)

  // 单步不需要一个组标题：`正在执行 1 步` 说的就是这一行自己在跑。原先
  // 只在 done 之后才省掉标题，于是完成那一帧标题凭空消失、整块矮 48px
  // （50ms 采样实测 turnH 177→129）。运行中也直接给单行。
  if (steps.length === 1) return <StepRow step={steps[0]} labels={labels} />

  return (
    <div data-slot="step-group" className="flex flex-col">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className={lineClass}>
        <span className="truncate text-ui">
          {summary ?? (running ? `Running ${steps.length} steps` : `Ran ${steps.length} steps`)}
        </span>
        {stats && <DiffStats {...stats} />}
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-base ease-out-quint", open && "rotate-90")} />
      </button>
      <Disclosure open={open}><StepList steps={steps} labels={labels} /></Disclosure>
    </div>
  )
})

export { StepGroup, StepList, StepRow, OutputBlock }
