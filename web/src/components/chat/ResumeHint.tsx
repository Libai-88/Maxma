import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { BrandMark } from '@/components/common/BrandMark'
import { playInterfaceCue } from '@/lib/interfaceSounds'

export function ResumeHint({ kind, className, onExpire }: {
  kind: 'draft' | 'reading'
  className?: string
  onExpire?: () => void
}) {
  const [visible, setVisible] = useState(true)

  useEffect(() => { void playInterfaceCue('resume') }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setVisible(false)
      onExpire?.()
    }, 6500)
    return () => window.clearTimeout(timer)
  }, [onExpire])

  if (!visible) return null
  return (
    <div
      role="status"
      data-resume-hint={kind}
      className={cn(
        'pointer-events-none flex w-fit max-w-full items-center gap-1.5 rounded-full border border-[var(--nd-rule)] bg-[var(--nd-paper)] px-2.5 py-1 text-caption text-muted-foreground',
        className,
      )}
    >
      <BrandMark />
      <span>{kind === 'draft' ? '草稿已恢复，接着写吧。' : '上次读到这儿，接着看吧。'}</span>
    </div>
  )
}
