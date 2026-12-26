/**
 * SegmentedControl — 带共享布局滑动胶囊的分段选择器（借鉴 Motion Tabs / SmoothUI 胶囊模式）。
 * 按钮类名与 aria-pressed 契约保持不变，只把激活底纹从「各自瞬切」改成一颗跟随滑动的物理弹簧胶囊。
 */
import type { ReactNode } from 'react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { cn } from '@/lib/utils'
import { SPRING_LAYOUT } from '@/lib/motion-springs'

export interface SegmentOption<T extends string> {
  value: T
  label: ReactNode
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className,
  buttonClassName,
  pillClassName,
  layoutId,
  ariaLabel,
}: {
  options: readonly SegmentOption<T>[]
  value: T
  onChange: (next: T) => void
  className?: string
  buttonClassName: string
  pillClassName: string
  layoutId: string
  ariaLabel: string
}) {
  const reduceMotion = useReducedMotion()
  return (
    <LayoutGroup id={layoutId}>
      <div className={className} role="group" aria-label={ariaLabel}>
        {options.map((option) => {
          const active = option.value === value
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className={cn(buttonClassName, active && 'is-active')}
            >
              {active && (
                <motion.span
                  aria-hidden="true"
                  className={pillClassName}
                  layoutId={layoutId}
                  transition={reduceMotion ? { duration: 0 } : SPRING_LAYOUT}
                />
              )}
              {option.label}
            </button>
          )
        })}
      </div>
    </LayoutGroup>
  )
}
