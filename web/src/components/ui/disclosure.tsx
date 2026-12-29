import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * 折叠内容的统一开合方式。
 *
 * 之前的做法是两个极端：原生 `<details>` 瞬开，`{open && …}` 干脆挂载/卸载。
 * 于是箭头在 200ms 里慢慢转完，内容早就"啪"地出现或消失了——动作和内容是脱节的。
 * 这里用 `grid-template-rows: 0fr → 1fr` 让高度自己走完，箭头和内容同步。
 *
 * 两条约束：
 *  - 展开过一次就留在 DOM 里（收起时 `inert`）。长 diff 反复开关不必重新挂载，
 *    Tab 也不会跳进看不见的内容里。收起态高度是 0，不会给父级撑出空隙。
 *  - 内容超过 `ANIMATE_LIMIT` 就不演。120ms 里每帧重排一个上千行的 diff，
 *    省下的那点"顺滑"全被掉帧吃掉了，直接出现反而更干净。阈值取 600px：
 *    寻常的思考块（十几行）该有过渡，长补丁不该。
 *
 * `prefers-reduced-motion` 由 index.css 的全局块兜底（transition 全部置空）。
 */
const ANIMATE_LIMIT = 600

export function CollapsePanel({
  open,
  children,
  className,
  innerClassName,
}: {
  open: boolean
  children: React.ReactNode
  className?: string
  innerClassName?: string
}) {
  /** 首帧不渲染；展开过一次之后留在树上。 */
  const [mounted, setMounted] = React.useState(open)
  /** 真正驱动 0fr/1fr 的状态：比 open 慢一帧，才有"从合到开"的过程。 */
  const [expanded, setExpanded] = React.useState(open)
  const [animated, setAnimated] = React.useState(true)
  const innerRef = React.useRef<HTMLDivElement>(null)

  React.useLayoutEffect(() => {
    if (!open) {
      setExpanded(false)
      return
    }
    setMounted(true)
    // 先渲染 0fr、下一帧再翻到 1fr，才有"从合到开"的过程。
    // rAF 在后台标签里会被节流甚至完全不跑；补一个定时器兜底，
    // 否则切走再回来会看到一个 aria-expanded=true 却仍然收着的内容。
    let flipped = false
    const flip = () => {
      if (flipped) return
      flipped = true
      setExpanded(true)
    }
    const id = requestAnimationFrame(flip)
    const timer = window.setTimeout(flip, 50)
    return () => {
      cancelAnimationFrame(id)
      window.clearTimeout(timer)
    }
  }, [open])

  React.useLayoutEffect(() => {
    if (!mounted) return
    const el = innerRef.current
    if (el) setAnimated(el.scrollHeight <= ANIMATE_LIMIT)
  }, [mounted])

  if (!mounted) return null

  return (
    <div
      data-slot="disclosure"
      data-expanded={expanded ? 'true' : 'false'}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-fast ease-out-quint",
        expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        !animated && "transition-none",
        className,
      )}
    >
      <div ref={innerRef} className="min-h-0 overflow-hidden" inert={!open}>
        <div className={innerClassName}>{children}</div>
      </div>
    </div>
  )
}

export function Disclosure({
  open,
  children,
  className,
}: {
  open: boolean
  children: React.ReactNode
  className?: string
}) {
  return (
    <CollapsePanel open={open} className={className} innerClassName="pt-2">
      {children}
    </CollapsePanel>
  )
}
