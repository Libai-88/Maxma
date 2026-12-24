import * as React from "react"
import { ExternalLink } from "lucide-react"

import { cn } from "@/lib/utils"
import { formatDuration } from "@/lib/datetime"
import { CodeBlock } from "@/components/ui/code-block"
import { DiffStats, DiffView, patchStats } from "@/components/ui/diff-view"
import {
  TraceCollapsible,
  TraceLine,
  useTraceOpen,
  type TraceStatus,
} from "@/components/ui/trace"
import { HistoryImage } from "@/components/chat/HistoryImage"
import type { ChatImageRef } from "@/types"
import type { ToolReceipt } from "@/types/objectReferences"

/**
 * One call an agent made, said as what it did — "Read search.py", "Searched for …" —
 * rather than as a tool's name and its arguments.
 */
export type Step = {
  id: string
  /** What the call did, in one line. */
  label: string
  status: "running" | "done" | "error"
  /** 工具耗时（秒），由后端 tool_end / tool_error 上报。 */
  elapsed?: number | null
  /** 工具名，用于识别具备结构化结果的工具。 */
  toolName?: string
  /** 后端 tool_end 附带的真实结构化数据。 */
  toolData?: Record<string, unknown>
  receipt?: ToolReceipt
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

type SubagentTaskView = {
  id?: string
  label: string
  ok: boolean
  output: string
  error?: string
  durationMs: number
  blockedBy?: string
  patch?: string
  patchTruncated?: boolean
  isolatedWorktree?: boolean
}

type WebSource = {
  title: string
  url: string
  snippet?: string
}

function parseSubagentTasks(data: Record<string, unknown> | undefined): SubagentTaskView[] {
  if (!data || !Array.isArray(data.tasks)) return []
  const tasks: SubagentTaskView[] = []
  for (const raw of data.tasks) {
    if (!raw || typeof raw !== "object") continue
    const item = raw as Record<string, unknown>
    if (typeof item.label !== "string") continue
    tasks.push({
      id: typeof item.id === "string" ? item.id : undefined,
      label: item.label,
      ok: item.ok === true,
      output: typeof item.output === "string" ? item.output : "",
      error: typeof item.error === "string" ? item.error : undefined,
      durationMs: typeof item.durationMs === "number" ? item.durationMs : 0,
      blockedBy: typeof item.blockedBy === "string" ? item.blockedBy : undefined,
      patch: typeof item.patch === "string" ? item.patch : undefined,
      patchTruncated: item.patchTruncated === true,
      isolatedWorktree: item.isolatedWorktree === true,
    })
  }
  return tasks
}

function parseWebSources(data: Record<string, unknown> | undefined): WebSource[] {
  if (!data || !Array.isArray(data.results)) return []
  const results: WebSource[] = []
  for (const raw of data.results) {
    if (!raw || typeof raw !== "object") continue
    const item = raw as Record<string, unknown>
    if (typeof item.url !== "string" || !item.url) continue
    results.push({
      title: typeof item.title === "string" && item.title.trim() ? item.title : item.url,
      url: item.url,
      snippet: typeof item.snippet === "string" ? item.snippet : undefined,
    })
  }
  return results
}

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
    <div data-slot="output-block" className={cn("min-w-0", className)}>
      <CodeBlock
        code={text}
        language="text"
        title={label}
        size="sm"
        wrap
        maxHeightClass="max-h-64"
        tone={tone === "error" ? "destructive" : "default"}
        className="rounded-lg"
      />
    </div>
  )
}

function SubagentTaskRow({ task }: { task: SubagentTaskView }) {
  const hasContent = Boolean(task.output || task.error || task.patch)
  const status: TraceStatus = task.ok ? "done" : task.blockedBy ? "skipped" : "error"
  const { open, setOpen } = useTraceOpen(!task.ok && hasContent)
  const duration = task.durationMs > 0 ? formatDuration(task.durationMs) : undefined
  const line = (
    <TraceLine
      status={status}
      title={task.label}
      description={duration}
      wrapTitle
      className="items-start"
    />
  )
  if (!hasContent) return <div data-slot="subagent-task">{line}</div>
  return (
    <div data-slot="subagent-task" data-status={status}>
      <TraceCollapsible open={open} onOpenChange={setOpen} trigger={line} contentClassName="pb-0.5">
        {task.error && (
          <p className="pb-1.5 text-ui leading-relaxed whitespace-pre-wrap text-destructive">
            {task.error}
            {task.blockedBy ? `（被 ${task.blockedBy} 阻塞）` : ""}
          </p>
        )}
        {task.output && (
          <pre className="scrollbar-thin max-h-64 overflow-auto rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-3 py-2 font-sans text-ui leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
            {task.output}
          </pre>
        )}
        {task.patch && (
          <div className="mt-2 flex flex-col gap-1.5">
            <p className="text-caption text-muted-foreground">
              隔离 worktree 补丁{task.patchTruncated ? "（已截断）" : ""}
            </p>
            <DiffView patch={task.patch} />
          </div>
        )}
      </TraceCollapsible>
    </div>
  )
}

function SourceList({ results }: { results: WebSource[] }) {
  return (
    <div data-slot="tool-sources" className="flex flex-col gap-1.5">
      {results.map((result, index) => (
        <a
          key={`${result.url}-${index}`}
          href={result.url}
          target="_blank"
          rel="noreferrer noopener"
          className="group/source flex min-w-0 flex-col gap-0.5 rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-3 py-2 no-underline transition-colors duration-fast ease-standard hover:border-[var(--nd-rule-strong)] hover:bg-accent/50"
        >
          <span className="flex items-start gap-2 text-ui text-foreground transition-colors duration-fast ease-standard group-hover/source:text-link">
            <span className="mt-0.5 shrink-0 font-mono text-micro tabular-nums text-muted-foreground">{index + 1}</span>
            <span className="min-w-0 flex-1 break-words">{result.title}</span>
            <ExternalLink className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden />
          </span>
          {result.snippet && (
            <span className="line-clamp-2 pl-5 text-meta leading-relaxed text-muted-foreground">{result.snippet}</span>
          )}
          <span className="truncate pl-5 font-mono text-micro text-muted-foreground/75">{result.url}</span>
        </a>
      ))}
    </div>
  )
}

/** One call on one line; opened, the call itself — or its diff, when it changed a file. */
function StepRow({ step, labels }: { step: Step; labels?: Partial<StepLabels> }) {
  const words = { ...defaultLabels, ...labels }
  const subagentTasks = step.toolName === "subagent" ? parseSubagentTasks(step.toolData) : []
  const webSources = step.toolName === "web_search" || step.toolName === "tavily_search"
    ? parseWebSources(step.toolData)
    : []
  const hasStructured = subagentTasks.length > 0 || webSources.length > 0
  const canOpen = Boolean(
    hasStructured || step.patch || step.detail || step.output || step.error || step.images?.length || step.imageRefs?.length,
  )
  const status: TraceStatus = step.status === "running" ? "running" : step.status === "error" ? "error" : "done"
  const { open, setOpen } = useTraceOpen(step.status === "error")
  const duration = step.elapsed != null && step.elapsed > 0 ? formatDuration(step.elapsed * 1000) : undefined
  const line = (
    <TraceLine
      status={status}
      title={step.label}
      description={duration}
      trailing={step.patch ? <DiffStats {...patchStats(step.patch)} /> : undefined}
    />
  )

  return (
    <div
      data-slot="step-row"
      /* 嵌套步骤已经在 step-list 的 2px 竖线里面了，自己再画一条会并排出现
         两条颜色不同的线（缩进 12px 处），读起来像两个层级。缩进本身就够。 */
      className={cn("flex flex-col", step.nested && "pl-3")}
    >
      <TraceCollapsible
        open={open}
        onOpenChange={setOpen}
        trigger={line}
        triggerTitle={step.hint}
        disabled={!canOpen}
        contentClassName="flex flex-col gap-2 pb-1"
      >
        {step.patch && !hasStructured ? (
          <DiffView patch={step.patch} />
        ) : (
          <>
            {subagentTasks.length > 0 && (
              <div data-slot="subagent-tasks" className="flex flex-col gap-1">
                {subagentTasks.map((task, index) => (
                  <SubagentTaskRow key={task.id ?? `${task.label}-${index}`} task={task} />
                ))}
              </div>
            )}
            {webSources.length > 0 && <SourceList results={webSources} />}
            {step.patch && <DiffView patch={step.patch} />}
            {step.detail && <OutputBlock label={step.detailLabel ?? words.detail} text={step.detail} />}
            {step.error ? (
              <OutputBlock label={words.error} text={step.error} tone="error" />
            ) : (
              !hasStructured && step.output && <OutputBlock label={words.output} text={step.output} />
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
          </>
        )}
      </TraceCollapsible>
    </div>
  )
}

type StepLabels = { detail: string; output: string; error: string }
const defaultLabels: StepLabels = { detail: "调用参数", output: "输出", error: "错误" }

/** Calls as a list of what each one did; a row opens to the call itself. */
function StepList({ steps, labels, className }: { steps: Step[]; labels?: Partial<StepLabels>; className?: string }) {
  return (
    <div data-slot="step-list" className={cn("flex flex-col border-l border-[var(--nd-rule)] pl-3", className)}>
      {steps.map((step) => (
        <div key={step.id} className="border-b border-[var(--nd-rule)] px-2 py-2 last:border-b-0">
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
  const hasError = steps.some((step) => step.status === "error")
  const { open, setOpen } = useTraceOpen(defaultOpen || running || hasError)
  const stats = totalStats(steps)
  const elapsedSeconds = steps.reduce((sum, step) => sum + (typeof step.elapsed === "number" && step.elapsed > 0 ? step.elapsed : 0), 0)
  const duration = !running && elapsedSeconds > 0 ? formatDuration(elapsedSeconds * 1000) : undefined

  // 单步不需要一个组标题：`正在执行 1 步` 说的就是这一行自己在跑。原先
  // 只在 done 之后才省掉标题，于是完成那一帧标题凭空消失、整块矮 48px
  // （50ms 采样实测 turnH 177→129）。运行中也直接给单行。
  if (steps.length === 1) return <StepRow step={steps[0]} labels={labels} />

  return (
    <div data-slot="step-group" className="flex flex-col">
      <TraceCollapsible
        open={open}
        onOpenChange={setOpen}
        trigger={(
          <TraceLine
            status={running ? "running" : hasError ? "error" : "done"}
            title={summary ?? (running ? `正在执行 ${steps.length} 步` : `执行了 ${steps.length} 步`)}
            description={duration}
            trailing={stats ? <DiffStats {...stats} /> : undefined}
          />
        )}
        contentClassName="pb-1"
      >
        <StepList steps={steps} labels={labels} />
      </TraceCollapsible>
    </div>
  )
})

export { StepGroup, StepList, StepRow, OutputBlock }
