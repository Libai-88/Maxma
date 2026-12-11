import { cn } from '@/lib/utils'

/**
 * 空态。之前每个视图各写一行灰字（有的居中、有的左对齐、有的带图标），
 * 一屏空白里只有一句话，看起来像页面坏了。这里把「空」写成一件有形状的事：
 * 一个安静的图标位、一句它是什么、一句你能做什么。
 *
 * 这不是装饰：空态最容易让人以为程序出错，所以它必须回答"下一步在哪"。
 */
export function EmptyState({ icon, eyebrow = 'empty', title, hint, action, variant = 'inline', className, children }: {
  icon?: React.ReactNode
  /** 眉标沿用所在页面的口径（如 `tools / 00`）；不给就是 `empty`。 */
  eyebrow?: string
  title: string
  hint?: string
  action?: React.ReactNode
  /** inline：一行说明；guided：带下一步引导（卡片/按钮组）的整块空态。 */
  variant?: 'inline' | 'guided'
  className?: string
  children?: React.ReactNode
}) {
  return (
    <div className={cn('flex flex-col items-start gap-1.5 border-y border-[var(--nd-rule)] px-1 text-left', variant === 'guided' ? 'py-10' : 'py-8', className)}>
      <span className="nd-eyebrow">{eyebrow}</span>
      {icon && (
        <div className="mt-1 text-muted-foreground" aria-hidden="true">
          {icon}
        </div>
      )}
      <p className="text-body font-medium text-foreground">{title}</p>
      {hint && <p className="max-w-[60ch] text-meta text-muted-foreground">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
      {children}
    </div>
  )
}
