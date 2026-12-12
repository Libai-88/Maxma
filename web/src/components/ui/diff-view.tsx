import { useEffect, useMemo, useRef, useState } from 'react'

import { cn } from "@/lib/utils"
import { windowRange } from '@/components/workbench/fileTreeModel'

/** File headers and changed text can have the same prefix, even "+++ ". */
function patchLines(patch: string): string[] {
  const lines: string[] = []
  let inHunk = false
  let oldLines = 0
  let newLines = 0
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      oldLines = Number(hunk[1] ?? 1)
      newLines = Number(hunk[2] ?? 1)
      inHunk = oldLines > 0 || newLines > 0
    } else if (line.startsWith("@@")) {
      // Also accept abbreviated hunks, as used in compact tool output.
      inHunk = true
      oldLines = newLines = Infinity
    } else if (!inHunk && /^(---|\+\+\+) /.test(line)) {
      continue
    } else if (inHunk) {
      if (line.startsWith("-") || line.startsWith(" ")) oldLines--
      if (line.startsWith("+") || line.startsWith(" ")) newLines--
      if (oldLines <= 0 && newLines <= 0) inHunk = false
    }
    lines.push(line)
  }
  return lines
}

/** Lines added and removed by a unified patch, headers aside. */
const patchStatsCache = new Map<string, { added: number; removed: number }>()

function patchStats(patch: string): { added: number; removed: number } {
  const cached = patchStatsCache.get(patch)
  if (cached) return cached
  let added = 0
  let removed = 0
  for (const line of patchLines(patch)) {
    if (line.startsWith("+")) added++
    else if (line.startsWith("-")) removed++
  }
  const result = { added, removed }
  if (patchStatsCache.size >= 256) {
    const oldest = patchStatsCache.keys().next().value
    if (oldest !== undefined) patchStatsCache.delete(oldest)
  }
  patchStatsCache.set(patch, result)
  return result
}

function DiffStats({ added, removed, className }: { added: number; removed: number; className?: string }) {
  return (
    <span data-slot="diff-stats" className={cn("shrink-0 text-meta tabular-nums", className)}>
      <span className="text-emerald-600 dark:text-emerald-400">+{added}</span>{" "}
      <span className="text-rose-600 dark:text-rose-400">−{removed}</span>
    </span>
  )
}

// 实测 text-meta(13px) × leading-[1.6] = 20.8px；行高不再内联，交给 line-height。
const DIFF_LINE_H = 20.8

/** A patch as a diff: hunks with added and removed lines coloured, headers dropped. */
function DiffView({ patch, className }: { patch: string; className?: string }) {
  const lines = useMemo(() => patchLines(patch), [patch])
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(320)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef(0)
  const windowed = useMemo(
    () => windowRange(lines.length, scrollTop, viewportHeight, DIFF_LINE_H, 24, 200),
    [lines.length, scrollTop, viewportHeight],
  )
  const shown = windowed ? lines.slice(windowed.start, windowed.end) : lines

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight || 320)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={scrollerRef}
      data-slot="diff-view"
      className={cn("scrollbar-thin max-h-80 overflow-auto border-y border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] py-1 font-mono text-meta leading-[1.6]", className)}
      onScroll={(e) => {
        if (!windowed) return
        const top = e.currentTarget.scrollTop
        if (rafRef.current) cancelAnimationFrame(rafRef.current)
        rafRef.current = requestAnimationFrame(() => setScrollTop(top))
      }}
    >
      {windowed && windowed.start > 0 && <div aria-hidden style={{ height: windowed.start * DIFF_LINE_H, flexShrink: 0 }} />}
      {shown.map((line, rowIndex) => {
        const index = windowed ? windowed.start + rowIndex : rowIndex
        return (
        <div
          key={index}
          className={cn(
            "min-w-fit px-3 whitespace-pre",
            line.startsWith("+") && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
            line.startsWith("-") && "bg-rose-500/10 text-rose-700 dark:text-rose-300",
            line.startsWith("@@") && "mt-1 text-muted-foreground/70 first:mt-0",
            line.startsWith("...") && "text-muted-foreground/70 italic"
          )}
        >
          {line || " "}
        </div>
        )
      })}
      {windowed && windowed.end < lines.length && <div aria-hidden style={{ height: (lines.length - windowed.end) * DIFF_LINE_H, flexShrink: 0 }} />}
    </div>
  )
}

export { DiffView, DiffStats, patchStats }
