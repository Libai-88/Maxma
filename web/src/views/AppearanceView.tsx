import { useEffect, useState } from 'react'
import { Check, Moon, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  applyTheme,
  getThemeFamily,
  readStoredTheme,
  setTheme,
  themeId,
  THEME_FAMILIES,
  type ThemeId,
  type ThemeMode,
} from '@/lib/theme'
import { readDensity, setDensity, type DensityId } from '@/lib/density'

interface DensityMeta {
  id: DensityId
  name: string
  desc: string
}

const DENSITIES: DensityMeta[] = [
  { id: 'comfortable', name: '舒适', desc: '导航行高与页面留白更松，适合长时间盯着看。' },
  { id: 'compact', name: '紧凑', desc: '同样的内容占用更少高度，适合小屏与并排窗口。' },
]

const MODES: ThemeMode[] = ['light', 'dark']
const CANON = 'flexoki'

function modeOf(theme: ThemeId): ThemeMode {
  return theme.endsWith('-light') ? 'light' : 'dark'
}

function modeLabel(mode: ThemeMode) {
  return mode === 'light' ? '浅色' : '深色'
}

/** One miniature workbench rendered with the real `data-theme` tokens, so the
 *  sample book never keeps a second copy of the palette in TSX. */
function CanonPreview({ mode }: { mode: ThemeMode }) {
  return (
    <div className={cn('nd-preview border border-[var(--nd-rule)]', mode === 'dark' && 'dark')} data-theme={themeId(CANON, mode)}>
      <div className="grid grid-cols-1 sm:grid-cols-[104px_minmax(0,1fr)]">
        <aside className="hidden flex-col gap-1 border-r border-[var(--nd-rule)] bg-[var(--background)] p-3 sm:flex" aria-hidden="true">
          <div className="flex items-center gap-1.5 pb-2">
            <span className="block size-2 border border-[var(--primary)]" />
            <span className="font-heading text-meta font-semibold text-[var(--foreground)]">Maxma</span>
          </div>
          <span className="border-l-2 border-[var(--primary)] py-1.5 pl-2 font-mono text-micro text-[var(--foreground)]">对话</span>
          <span className="border-l-2 border-transparent py-1.5 pl-2 font-mono text-micro text-[var(--muted-foreground)]">任务</span>
          <span className="border-l-2 border-transparent py-1.5 pl-2 font-mono text-micro text-[var(--muted-foreground)]">项目</span>
        </aside>

        <div className="bg-[var(--background)] p-4">
          <div className="flex items-baseline justify-between gap-3 border-b border-[var(--nd-rule-strong)] pb-2">
            <span className="font-mono text-micro text-[var(--muted-foreground)]">case / 014</span>
            <span className="font-mono text-micro text-[var(--muted-foreground)]">2026-11-23</span>
          </div>
          <h3 className="mt-3 font-heading text-section leading-tight tracking-[-0.02em] text-[var(--foreground)]">
            五份 PDF 热导率摘要
          </h3>
          <p className="mt-2 max-w-[52ch] text-meta leading-relaxed text-[var(--muted-foreground)]">
            逐份阅读并标记页码，摘要里每一次引用都要写出文件名与页号。
          </p>
          <div className="mt-3 flex items-center gap-3">
            <span className="inline-flex h-7 items-center border border-[var(--primary)] bg-[var(--primary)] px-2.5 text-micro font-medium text-[var(--primary-foreground)]">
              开始执行
            </span>
            <span className="font-mono text-micro text-[var(--muted-foreground)]">仅本地 · 0 云端请求</span>
          </div>
          <div className="mt-4 border border-[var(--nd-rule)] bg-[var(--card)] p-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-mono text-micro text-[var(--muted-foreground)]">01 执行记录</span>
              <span className="font-mono text-micro text-[var(--muted-foreground)]">2 / 5</span>
            </div>
            <div className="mt-2 flex items-center gap-2 border-t border-[var(--nd-rule)] pt-2">
              <span className="size-1.5 rounded-full bg-[var(--brand)]" />
              <span className="text-meta text-[var(--foreground)]">读取 paper-1.pdf</span>
              <span className="ml-auto font-mono text-micro text-[var(--muted-foreground)]">done</span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <span className="size-1.5 rounded-full bg-[var(--muted-foreground)]" />
              <span className="text-meta text-[var(--muted-foreground)]">读取 paper-2.pdf</span>
              <span className="ml-auto font-mono text-micro text-[var(--muted-foreground)]">run</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function AppearanceView() {
  const [theme, setThemeState] = useState<ThemeId>(readStoredTheme)
  const [density, setDensityState] = useState<DensityId>(readDensity)
  const currentMode = modeOf(theme)
  const currentFamily = getThemeFamily(theme)
  const canonMode: ThemeMode = currentFamily === CANON ? currentMode : 'dark'
  const skins = THEME_FAMILIES.filter((family) => family.id !== CANON)

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  function selectTheme(next: ThemeId) {
    setTheme(next)
    setThemeState(next)
  }

  function selectDensity(next: DensityId) {
    setDensity(next)
    setDensityState(next)
  }

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 p-6">
        <div>
          <div className="flex items-center gap-2 border-b border-[var(--nd-rule-strong)] pb-2">
            <span className="nd-eyebrow">settings / appearance</span>
            <span className="h-px flex-1 bg-[var(--nd-rule)]" aria-hidden />
          </div>
          <h2 className="nd-title mt-4 text-foreground">外观</h2>
          <p className="mt-2 max-w-[62ch] text-meta leading-relaxed text-muted-foreground">
            墨做骨架，纸做内容，玻璃只留给浮层。暖纸是品牌正典；其余四套作为阅读皮肤折叠保留。
            改动立即生效并保存在本机。
          </p>
        </div>

        <section className="border-t border-[var(--nd-rule-strong)] pt-3">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="nd-section-title text-foreground">正典 · Night Desk</h3>
            <span className="nd-meta">Flexoki</span>
          </div>
          <p className="mt-1.5 mb-4 max-w-[62ch] text-caption leading-relaxed text-muted-foreground">
            同一套骨架换纸色。下面是真实 token 渲染的工作台缩影，不是另一套配色。
          </p>

          <CanonPreview mode={canonMode} />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4">
              {MODES.map((mode) => {
                const id = themeId(CANON, mode)
                const selected = theme === id
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => selectTheme(id)}
                    aria-pressed={selected}
                    className={cn(
                      'inline-flex items-center gap-1.5 border-b pb-1 font-mono text-micro transition-colors duration-fast ease-standard',
                      selected
                        ? 'border-brand text-foreground'
                        : 'border-transparent text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {mode === 'light' ? <Sun className="size-3" /> : <Moon className="size-3" />}
                    {modeLabel(mode)}
                  </button>
                )
              })}
            </div>
            {currentFamily === CANON ? (
              <span className="inline-flex items-center gap-1 font-mono text-micro text-foreground">
                <Check className="size-3" />
                当前使用
              </span>
            ) : (
              <span className="font-mono text-micro text-muted-foreground">当前是阅读皮肤</span>
            )}
          </div>
        </section>

        <section className="border-t border-[var(--nd-rule-strong)] pt-3">
          <h3 className="nd-section-title text-foreground">密度</h3>
          <p className="mt-1.5 max-w-[62ch] text-caption leading-relaxed text-muted-foreground">
            只调整纵向节奏（导航行高、页面留白、列表间距），字号与控件尺寸不随之变化。
          </p>
          <div className="mt-4 inline-flex rounded-[6px] border border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-2 py-1.5">
            {DENSITIES.map((d) => {
              const active = density === d.id
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => selectDensity(d.id)}
                  aria-pressed={active}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-[4px] px-3 text-meta transition-colors duration-fast ease-standard',
                    active
                      ? 'bg-[var(--nd-paper-raised)] font-medium text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {active ? <Check className="size-3 text-foreground" /> : <span className="size-3" aria-hidden />}
                  {d.name}
                </button>
              )
            })}
          </div>
          <p className="mt-2 max-w-[62ch] text-caption leading-relaxed text-muted-foreground">
            {DENSITIES.find((d) => d.id === density)?.desc}
          </p>
        </section>

        <section className="border-t border-[var(--nd-rule-strong)] pt-3">
          <details className="group">
            <summary className="flex cursor-pointer list-none items-baseline justify-between gap-3 py-1 [&::-webkit-details-marker]:hidden">
              <span className="nd-section-title text-foreground">阅读皮肤</span>
              <span className="font-mono text-micro text-muted-foreground">
                {skins.length} 套 · <span className="group-open:hidden">展开</span>
                <span className="hidden group-open:inline">收起</span>
              </span>
            </summary>
            <div className="mt-3 border-t border-[var(--nd-rule)]">
              {skins.map((family) => {
                const activeFamily = currentFamily === family.id
                return (
                  <div key={family.id} className="flex flex-wrap items-center gap-4 border-b border-[var(--nd-rule)] py-3">
                    <div className="flex h-4 w-7 shrink-0 overflow-hidden" aria-hidden="true">
                      {MODES.map((mode) => (
                        <div
                          key={mode}
                          data-theme={themeId(family.id, mode)}
                          className={cn('relative flex-1 bg-[var(--background)]', mode === 'dark' && 'dark')}
                        >
                          <span className="absolute bottom-1 left-1 size-1 bg-[var(--primary)]" />
                        </div>
                      ))}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="text-ui font-medium text-foreground">{family.name}</span>
                        <span className="font-mono text-micro text-muted-foreground">{family.en}</span>
                        {activeFamily && <span className="font-mono text-micro text-foreground">使用中</span>}
                      </div>
                      <p className="mt-0.5 max-w-[56ch] text-caption leading-relaxed text-muted-foreground">{family.desc}</p>
                    </div>
                    <div className="flex items-center gap-3">
                      {MODES.map((mode) => {
                        const id = themeId(family.id, mode)
                        const selected = theme === id
                        return (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => selectTheme(id)}
                            aria-pressed={selected}
                            className={cn(
                              'inline-flex items-center gap-1 border-b pb-0.5 font-mono text-micro transition-colors duration-fast ease-standard',
                              selected
                                ? 'border-brand text-foreground'
                                : 'border-transparent text-muted-foreground hover:text-foreground',
                            )}
                          >
                            {mode === 'light' ? <Sun className="size-3" /> : <Moon className="size-3" />}
                            {modeLabel(mode)}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </details>
        </section>
      </div>
    </div>
  )
}
