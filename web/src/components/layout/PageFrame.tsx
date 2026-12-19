import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { CollapsePanel } from '@/components/ui/disclosure'
import { cn } from '@/lib/utils'

/**
 * PageFrame — the shared reading frame for settings and data surfaces.
 *
 * The old views each picked their own `max-w-*` and vertical padding. At 1440px
 * that left content columns between 600 and 900px, and made every page feel like
 * a different product. This frame keeps one gutter, one reading measure, and one
 * header rhythm; pages can still opt into a narrower measure when the content is
 * mostly prose.
 */
export function PageFrame({
  children,
  className,
  width = 'wide',
}: {
  children: ReactNode
  className?: string
  width?: 'wide' | 'reading'
}) {
  return (
    <div className={cn('page-frame', width === 'reading' && 'page-frame--reading', className)}>{children}</div>
  )
}

/** Header: eyebrow, display title, one-sentence lede, optional actions. */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
}: {
  eyebrow?: string
  title: string
  description?: string
  actions?: ReactNode
  className?: string
}) {
  return (
    <header className={cn('page-header', className)}>
      <div className="page-header-copy">
        {eyebrow ? <span className="nd-eyebrow page-eyebrow">{eyebrow}</span> : null}
        <h1 className="page-title">{title}</h1>
        {description ? <p className="page-lede">{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  )
}

/** A major chapter on a page. The heading is structural, not decorative. */
export function PageSection({
  id,
  title,
  description,
  actions,
  children,
  className,
}: {
  id?: string
  title: string
  description?: string
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section id={id} className={cn('page-section', className)}>
      <header className="page-section-head">
        <div>
          <h2 className="page-section-title">{title}</h2>
          {description ? <p className="page-section-lede">{description}</p> : null}
        </div>
        {actions ? <div className="page-section-actions">{actions}</div> : null}
      </header>
      {children}
    </section>
  )
}

/**
 * Disclosure — the one interaction primitive for “filters and details on demand”.
 * Native buttons keep the keyboard contract; the body unmounts on close so long
 * logs and advanced forms stop competing with the summary above them.
 */
export function Disclosure({
  id,
  title,
  summary,
  children,
  defaultOpen = false,
  className,
  bodyClassName,
}: {
  id?: string
  title: ReactNode
  summary?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  className?: string
  bodyClassName?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div id={id} className={cn('page-disclosure', open && 'is-open', className)}>
      <button type="button" className="page-disclosure-trigger" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="min-w-0">
          <span className="page-disclosure-title">{title}</span>
          {summary ? <span className="page-disclosure-summary">{summary}</span> : null}
        </span>
        <span className="page-disclosure-action">
          {open ? '收起' : '展开'}
          <ChevronDown className={cn('size-3.5 transition-transform duration-fast ease-out-quint', open && 'rotate-180')} aria-hidden />
        </span>
      </button>
      <CollapsePanel open={open} innerClassName={cn('page-disclosure-body', bodyClassName)}>
        {children}
      </CollapsePanel>
    </div>
  )
}
