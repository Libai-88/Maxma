import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { MessageSquare, Wrench, Layers, Brain, UserRound, Lock, Info, type LucideIcon } from 'lucide-react'
import { useOnboardingStore } from '@/stores/onboarding'
import { useHealthStore } from '@/stores/health'
import { cn } from '@/lib/utils'
import { useDialogFocus } from '@/hooks/useDialogFocus'
import { getThemeMode, readStoredTheme, setTheme, themeId, type ThemeId } from '@/lib/theme'

const titles = ['欢迎使用', '连接模型', '设定工作区', '快速了解']

// 引导页的主题开关与外观页共用同一份实现（同一个键、同一个应用函数）。
// 此前它往 `maxma-theme` 写，外观页读 `maxma.theme`，两边互不相识。
function readTheme(): ThemeId {
  return readStoredTheme()
}

/** 引导页只给两个起点，五套主题的完整选择留给外观页。 */
const ONBOARDING_THEMES: { id: ThemeId; name: string }[] = [
  { id: themeId('flexoki', 'light'), name: '暖纸 · 浅色' },
  { id: themeId('kanagawa', 'dark'), name: '墨浪 · 深色' },
]

const INTRO_CHIPS: { label: string; Icon: LucideIcon }[] = [
  { label: '多模型对话', Icon: MessageSquare },
  { label: 'MCP 工具', Icon: Wrench },
  { label: 'Skills 技能', Icon: Layers },
  { label: '长期记忆', Icon: Brain },
  { label: '人设系统', Icon: UserRound },
  { label: '本地优先', Icon: Lock },
]

const NEXT_STEPS: { no: number; title: string; desc: ReactNode }[] = [
  {
    no: 1,
    title: '回到对话页开始聊天',
    desc: <>点击左侧「对话」入口，输入任何问题或试试内置示例。</>,
  },
  {
    no: 2,
    title: '按需扩展能力',
    desc: <>想读写文件？配置 <strong className="text-foreground font-semibold">MCP</strong>。想固定流程？创建 <strong className="text-foreground font-semibold">Skill</strong>。想记住偏好？启用 <strong className="text-foreground font-semibold">长期记忆</strong>。</>,
  },
  {
    no: 3,
    title: '查看帮助与对比',
    desc: <>不确定 Maxma 是否适合你？前往「设置 → 帮助」查看与 Claude Desktop / ChatGPT Desktop 的对比。</>,
  },
]

function OnboardingInner({ paused }: { paused: boolean }) {
  const updatePreferences = useOnboardingStore(s => s.updatePreferences)
  const complete = useOnboardingStore(s => s.complete)
  const health = useHealthStore(s => s.health)
  const navigate = useNavigate()

  const [step, setStep] = useState(0)
  const [displayName, setDisplayName] = useState(() => useOnboardingStore.getState().snapshot.preferences.displayName)
  const [language, setLanguage] = useState<'zh-CN' | 'en'>(() => useOnboardingStore.getState().snapshot.preferences.language)
  const [workspace, setWorkspace] = useState<'personal' | 'project'>(() => useOnboardingStore.getState().snapshot.preferences.workspace)
  const [themeMode, setThemeMode] = useState<ThemeId>(readTheme)
  const sectionRef = useRef<HTMLElement>(null)
  // 引导页是全屏模态：焦点移入、Tab 循环、关闭归还；切到别的页隐藏时停用。
  useDialogFocus(sectionRef, !paused)

  useEffect(() => {
    updatePreferences({ displayName, language, workspace })
  }, [displayName, language, workspace, updatePreferences])

  const providerReady = health?.llm?.status === 'ok'

  function next() {
    if (step === titles.length - 1) complete()
    else setStep(s => s + 1)
  }
  function chooseTheme(mode: ThemeId) {
    setThemeMode(mode)
    setTheme(mode)
  }

  return (
    <div
      className={cn('fixed inset-0 z-[1000] grid place-items-center bg-background/80 backdrop-blur-sm p-3', paused && 'hidden')}
      role="presentation"
    >
      <section
        ref={sectionRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        tabIndex={-1}
        onKeyDown={e => { if (e.key === 'Escape') complete() }}
        className="w-full max-w-[560px] rounded-[12px] border border-[var(--nd-rule-strong)] bg-popover/95 elev-3 backdrop-blur-xl"
      >
        <div className="flex items-center justify-between gap-4 border-b border-[var(--nd-rule)] px-6 py-5">
          <div>
            <p className="nd-eyebrow">onboarding / 0{step + 1}</p>
            <h2 id="onboarding-title" className="nd-title-sm mt-1 text-foreground">{titles[step]}</h2>
          </div>
          <button onClick={() => complete()} className="px-2 py-1 text-caption text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">跳过</button>
        </div>

        <div className="flex gap-1.5 px-6 pt-4" aria-label="引导进度">
          {titles.map((_, index) => (
            <span key={index} className={cn('block h-[2px] flex-1 bg-[var(--nd-rule)] transition-colors duration-fast ease-standard', (index === step || index < step) && 'bg-brand')} />
          ))}
        </div>

        <div key={step} className="grid gap-[18px] min-h-[260px] px-7 py-7 text-muted-foreground leading-[1.7]">
          {step === 0 && (
            <>
              <div className="border-b border-[var(--nd-rule)] pb-4">
                <p className="text-body leading-[1.7] text-muted-foreground">
                  <strong className="text-foreground font-semibold">Maxma</strong> 是一款本地优先的 AI 桌面工作站——把大模型对话、工具调用、长期记忆与人设系统整合在一个应用里，所有数据都保存在你的电脑上。
                </p>
                <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
                  {INTRO_CHIPS.map(({ label, Icon }) => (
                    <span key={label} className="inline-flex items-center gap-2 font-mono text-micro text-muted-foreground">
                      <Icon className="size-3.5 text-foreground/60" />{label}
                    </span>
                  ))}
                </div>
              </div>
              <p className="text-micro text-muted-foreground">这些偏好只保存在当前设备，之后可从设置中调整。</p>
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
            </>
          )}

          {step === 1 && (
            <>
              <p className="text-body leading-[1.7] text-muted-foreground">Maxma 已内置免费模型通道，选择 MiMo V2.6 或 Space Bunny 即可开始对话，无需登录、注册或填写 API Key。也可以连接你自己的云端或本地模型。</p>
              <p className={cn('border-l-2 pl-3 text-caption', providerReady ? 'border-success text-success' : 'border-status-interrupted text-status-interrupted')}>
                {providerReady ? '检测到可用的模型服务。' : '尚未检测到可用的模型服务——可点击下方按钮前往配置。'}
              </p>
              <div className="flex gap-2.5 border-t border-[var(--nd-rule)] pt-3 text-caption leading-relaxed text-muted-foreground">
                <Info className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <div>想立即开始就选内置免费模型；需要更高配额或完全离线时，再添加 <strong className="text-foreground font-semibold">DeepSeek</strong> 或 <strong className="text-foreground font-semibold">Ollama</strong>。</div>
              </div>
              <button onClick={() => navigate('/providers')} className="justify-self-start border-b border-[var(--nd-rule-strong)] pb-2 text-ui text-foreground transition-colors duration-fast ease-standard hover:border-brand hover:text-brand">前往模型设置 →</button>
            </>
          )}

          {step === 2 && (
            <>
              <p className="text-body text-muted-foreground">选择一个起点。五套主题都可以稍后在外观页切换，并各自支持浅色与深色。</p>
              <div className="border-t border-[var(--nd-rule)]">
                {ONBOARDING_THEMES.map(t => (
                  <button
                    key={t.id}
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
            </>
          )}

          {step === 3 && (
            <>
              <p className="nd-title-sm text-foreground">准备就绪，现在可以开始使用 Maxma 了。</p>
              <div className="border-t border-[var(--nd-rule)]">
                {NEXT_STEPS.map(s => (
                  <div key={s.no} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-3 border-b border-[var(--nd-rule)] py-3">
                    <span className="nd-index pt-1">0{s.no}</span>
                    <div className="min-w-0">
                      <div className="text-ui font-medium text-foreground">{s.title}</div>
                      <div className="mt-1 text-caption leading-relaxed text-muted-foreground">{s.desc}</div>
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-micro leading-relaxed text-muted-foreground">没有配置模型时，你仍可查看已有的会话与本地内容；之后随时可从「设置」重新打开此引导。</p>
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-[var(--nd-rule)] px-6 py-5">
          {step > 0 ? (
            <button onClick={() => setStep(s => s - 1)} className="border-b border-[var(--nd-rule)] pb-2 text-ui text-muted-foreground transition-colors duration-fast ease-standard hover:border-brand hover:text-foreground">上一步</button>
          ) : <span />}
          <button autoFocus onClick={next} className="rounded-[4px] bg-primary px-4 py-2 text-ui font-medium text-primary-foreground transition-colors duration-fast ease-standard hover:bg-primary/90">
            {step === titles.length - 1 ? '开始使用' : '继续'}
          </button>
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
