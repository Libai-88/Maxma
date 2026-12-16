import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useChatStore } from '@/stores/chat'
import { useOnboardingStore } from '@/stores/onboarding'
import { cn } from '@/lib/utils'
import { useDialogFocus } from '@/hooks/useDialogFocus'
import { getThemeMode, readStoredTheme, setTheme, themeId, type ThemeId } from '@/lib/theme'

const ONBOARDING_THEMES: { id: ThemeId; name: string }[] = [
  { id: themeId('flexoki', 'light'), name: '暖纸 · 浅色' },
  { id: themeId('kanagawa', 'dark'), name: '墨浪 · 深色' },
]

function OnboardingInner({ paused }: { paused: boolean }) {
  const updatePreferences = useOnboardingStore(s => s.updatePreferences)
  const complete = useOnboardingStore(s => s.complete)
  const providerReady = useChatStore(s => s.availableModels.length > 0)
  const navigate = useNavigate()

  const [displayName, setDisplayName] = useState(() => useOnboardingStore.getState().snapshot.preferences.displayName)
  const [language, setLanguage] = useState<'zh-CN' | 'en'>(() => useOnboardingStore.getState().snapshot.preferences.language)
  const [workspace, setWorkspace] = useState<'personal' | 'project'>(() => useOnboardingStore.getState().snapshot.preferences.workspace)
  const [themeMode, setThemeMode] = useState<ThemeId>(readStoredTheme)
  const sectionRef = useRef<HTMLElement>(null)
  // 引导页是全屏模态：焦点移入、Tab 循环、关闭归还；切到别的页隐藏时停用。
  useDialogFocus(sectionRef, !paused)

  useEffect(() => {
    updatePreferences({ displayName, language, workspace })
  }, [displayName, language, workspace, updatePreferences])

  function start() {
    complete()
    void navigate('/')
  }
  function chooseTheme(mode: ThemeId) {
    setThemeMode(mode)
    setTheme(mode)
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
        onKeyDown={e => { if (e.key === 'Escape') complete() }}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-[500px] overflow-y-auto rounded-xl border border-[var(--nd-rule-strong)] bg-popover p-6 elev-3 sm:p-8"
      >
        <h2 id="onboarding-title" className="font-heading text-title font-semibold tracking-[-0.01em]">欢迎使用 Maxma</h2>
        <p className="mt-3 text-body text-muted-foreground" role="status">
          {providerReady ? '模型已就绪，随时可以开始对话。' : '选择内置模型，或连接自己的云端或本地模型。'}
        </p>
        <details className="my-5 border-y border-[var(--nd-rule)] py-3">
          <summary className="cursor-pointer text-ui">个人偏好与外观</summary>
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
              <label className="grid gap-1.5 text-caption text-muted-foreground">
                语言
                <select
                  value={language}
                  onChange={e => setLanguage(e.target.value as 'zh-CN' | 'en')}
                  className="w-full border-0 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper-sunken)] px-0 py-2 text-body text-foreground outline-none focus:border-brand"
                >
                  <option value="zh-CN">简体中文</option>
                  <option value="en">English</option>
                </select>
              </label>
              <div className="border-t border-[var(--nd-rule)]">
                {ONBOARDING_THEMES.map(t => (
                  <button
                    key={t.id}
                    aria-pressed={themeMode === t.id}
                    onClick={() => chooseTheme(t.id)}
                    className={cn('flex w-full items-center gap-3 border-b border-[var(--nd-rule)] py-3 text-left text-ui transition-colors duration-fast ease-standard', themeMode === t.id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}
                  >
                    <span className={cn('h-6 w-1 border-l-2', themeMode === t.id ? 'border-brand' : 'border-transparent')} />
                    <span className={cn('size-4 border border-[var(--nd-rule-strong)]', getThemeMode(t.id) === 'light' ? 'bg-[var(--background)]' : 'bg-foreground')} />
                    {t.name}
                  </button>
                ))}
              </div>
              <label className="grid gap-1.5 text-caption text-muted-foreground">
                工作区
                <select
                  value={workspace}
                  onChange={e => setWorkspace(e.target.value as 'personal' | 'project')}
                  className="w-full border-0 border-y border-[var(--nd-rule-strong)] bg-[var(--nd-paper-sunken)] px-0 py-2 text-body text-foreground outline-none focus:border-brand"
                >
                  <option value="personal">个人对话</option>
                  <option value="project">项目工作</option>
                </select>
              </label>
          </div>
        </details>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant={providerReady ? 'ghost' : 'default'} onClick={() => void navigate('/providers')}>
            {providerReady ? '自定义模型' : '设置模型'}
          </Button>
          <Button variant={providerReady ? 'default' : 'ghost'} onClick={start}>
            {providerReady ? '开始对话' : '稍后设置'}
          </Button>
        </div>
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
