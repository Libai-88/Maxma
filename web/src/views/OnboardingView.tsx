import { useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useChatStore } from '@/stores/chat'
import { useOnboardingStore } from '@/stores/onboarding'
import { cn } from '@/lib/utils'
import { useDialogFocus } from '@/hooks/useDialogFocus'
import { BrandMark } from '@/components/common/BrandMark'

function OnboardingInner({ paused }: { paused: boolean }) {
  const complete = useOnboardingStore(s => s.complete)
  const providerReady = useChatStore(s => s.availableModels.length > 0)
  const navigate = useNavigate()

  const [displayName, setDisplayName] = useState(() => useOnboardingStore.getState().snapshot.preferences.displayName)
  const sectionRef = useRef<HTMLElement>(null)
  // 引导页是全屏模态：焦点移入、Tab 循环、关闭归还；切到别的页隐藏时停用。
  useDialogFocus(sectionRef, !paused)

  function start() {
    complete({ displayName: displayName.trim() })
    void navigate('/')
  }

  return (
    <div
      className={cn('fixed inset-0 z-[1000] place-items-center bg-background/80 backdrop-blur-sm p-3', paused ? 'hidden' : 'grid')}
      role="presentation"
    >
      <section
        ref={sectionRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        tabIndex={-1}
        onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) start() }}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-[500px] overflow-y-auto rounded-xl border border-[var(--nd-rule-strong)] bg-popover p-6 elev-3 sm:p-8"
      >
        <div className="flex items-center gap-2"><BrandMark size={28} /><h2 id="onboarding-title" className="font-editorial text-title font-semibold">来聊两句吧</h2></div>
        <p className="mt-3 text-body text-muted-foreground" role="status">
          {providerReady ? '已经可以开聊了。先问个问题，或者拖一份资料进来。' : '先到对话页看看。需要选模型时，那里会告诉你怎么做。'}
        </p>
        <Button className="mt-5 w-full" onClick={start}>进入对话</Button>
        <details className="mt-4 border-t border-[var(--nd-rule)] pt-3">
          <summary tabIndex={0} className="cursor-pointer text-caption text-muted-foreground">想让我怎么称呼你？（选填）</summary>
          <div className="mt-4 grid gap-4">
              <label className="grid gap-1.5 text-caption text-muted-foreground">
                称呼
                <input
                  value={displayName}
                  onChange={e => setDisplayName(e.target.value)}
                  maxLength={80}
                  autoComplete="name"
                  placeholder="选填"
                  className="w-full border-0 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper-sunken)] px-0 py-2 text-body text-foreground outline-none focus:border-brand"
                />
              </label>
          </div>
        </details>
      </section>
    </div>
  )
}

export default function OnboardingView() {
  const initialized = useOnboardingStore(s => s.initialized)
  const completed = useOnboardingStore(s => s.snapshot.completed)
  const { pathname } = useLocation()
  if (!initialized || completed) return null
  return <OnboardingInner paused={pathname === '/providers'} />
}
