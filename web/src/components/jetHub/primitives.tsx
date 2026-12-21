/**
 * components/jetHub/primitives.tsx — Jet Hub 的展示原子。
 *
 * 从 `views/JetHubView.tsx` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 五个组件都是纯展示：无状态、无副作用、无 store 依赖，只吃 props。
 * 放在 `components/jetHub/` 而不是视图内部，是因为三个面板
 * （Usage / Backup / Provider）都要用它们。
 */

import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function ActButton({
  children,
  onClick,
  disabled,
  title,
  ariaLabel,
  variant = 'outline',
  active,
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  title?: string
  ariaLabel?: string
  variant?: 'outline' | 'default' | 'destructive' | 'secondary' | 'ghost'
  active?: boolean
}) {
  return (
    <Button size="xs" variant={active ? 'default' : variant} title={title} aria-label={ariaLabel} disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  )
}

export function RailRow({ name, meta, active, closed, onClick }: { name: string; meta: string; active?: boolean; closed?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={cn(
        'flex w-full flex-col items-start border-l-2 border-transparent py-2 pl-2.5 text-left text-ui transition-colors duration-fast ease-standard focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/55',
        active ? 'border-l-primary bg-[var(--nd-brand-wash)] text-foreground' : 'text-foreground/85 hover:bg-[var(--nd-brand-wash)]',
        closed && 'opacity-60',
      )}
      onClick={onClick}
    >
      <span className="truncate">{name}</span>
      <span className="font-mono text-micro text-muted-foreground">{meta}</span>
    </button>
  )
}

export function KVList({ items }: { items: Array<[string, string]> }) {
  return (
    <ul className="mb-2 flex flex-col gap-1">
      {items.map(([k, v], idx) => (
        <li key={idx} className="flex items-center justify-between gap-3 border-b border-[var(--nd-rule)] py-2.5 text-ui">
          <span className="shrink-0 text-muted-foreground">{k}</span>
          <span className="text-right text-foreground">{v}</span>
        </li>
      ))}
    </ul>
  )
}

export function WarnBanner({ children }: { children: ReactNode }) {
  return (
    <p className="my-2 border-l-2 border-destructive py-2 pl-3 text-meta leading-relaxed text-muted-foreground">
      {children}
    </p>
  )
}

export function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="border-t border-[var(--nd-rule)] pt-4">
      <div className="font-mono text-section tabular-nums text-foreground">{value}</div>
      <div className="font-mono text-micro text-muted-foreground">{label}</div>
    </div>
  )
}
