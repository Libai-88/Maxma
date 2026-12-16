import { useEffect, useState } from 'react'
import { ArrowUp, Check, Mic, Moon, Paperclip, Sun } from 'lucide-react'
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
import { readMaterial, setMaterial, type MaterialId } from '@/lib/material'
import { PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'
import { FrontendPicker } from '@/components/layout/FrontendPicker'
import { surfaceCard } from '@/components/ui/surface'

interface DensityMeta {
  id: DensityId
  name: string
  desc: string
}

const DENSITIES: DensityMeta[] = [
  { id: 'comfortable', name: '舒适', desc: '导航行高与页面留白更宽，适合长时间阅读。' },
  { id: 'compact', name: '紧凑', desc: '减少纵向留白，在同样高度内显示更多内容。' },
]

interface MaterialMeta {
  id: MaterialId
  name: string
  desc: string
}

const MATERIALS: MaterialMeta[] = [
  { id: 'paper', name: '纸面', desc: '实色表面，仅在菜单与弹窗上使用玻璃效果。' },
  { id: 'liquid', name: '液态玻璃', desc: '更厚的半透明浮层与静态柔光背景，强调前后层次。' },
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
function ThemePreview({ theme }: { theme: ThemeId }) {
  return (
    <div
      className={cn(
        'nd-preview overflow-hidden rounded-xl border border-[var(--nd-rule-strong)] bg-[var(--background)]',
        modeOf(theme) === 'dark' && 'dark',
      )}
      data-theme={theme}
    >
      <div className="grid grid-cols-1 sm:grid-cols-[104px_minmax(0,1fr)]">
        <aside className="hidden flex-col gap-1.5 border-r border-[var(--nd-rule)] bg-[var(--nd-paper)] p-3.5 sm:flex" aria-hidden="true">
          <div className="flex items-center gap-2 pb-3">
            <span className="nd-mark flex size-6 items-center justify-center font-heading text-caption font-semibold text-[var(--brand)]">M</span>
            <span className="font-heading text-meta font-semibold text-[var(--foreground)]">Maxma</span>
          </div>
          <span className="rounded-md border-l-2 border-[var(--clash)] bg-[var(--nd-brand-wash)] py-2 pr-2 pl-2.5 font-mono text-micro text-[var(--foreground)]">对话</span>
          <span className="border-l-2 border-transparent py-2 pl-2.5 font-mono text-micro text-[var(--muted-foreground)]">任务</span>
          <span className="border-l-2 border-transparent py-2 pl-2.5 font-mono text-micro text-[var(--muted-foreground)]">项目</span>
        </aside>

        <div className="bg-[var(--background)] p-4">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--nd-rule-strong)] pb-3">
            <span className="text-ui font-medium text-[var(--foreground)]">对话</span>
            <span className="rounded-full bg-[var(--nd-clash-wash)] px-2 py-0.5 font-mono text-micro text-[var(--clash)]">Maxma</span>
          </div>
          <div className="mt-3.5 flex justify-end">
            <div className="max-w-[88%] rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper-raised)] px-3 py-2.5">
              <span className="font-mono text-caption text-[var(--muted-foreground)]">你</span>
              <p className="mt-1 text-meta leading-relaxed text-[var(--foreground)]">整理这份项目需求，并给出执行计划。</p>
            </div>
          </div>
          <div className="mt-3 border-l-2 border-[var(--primary)] pl-3">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-caption text-[var(--muted-foreground)]">Maxma</span>
              <span className="font-mono text-caption text-[var(--muted-foreground)]">3 步</span>
            </div>
            <p className="mt-1 text-meta leading-relaxed text-[var(--foreground)]">已整理为需求确认、资料读取和结果汇总。</p>
            <div className="mt-2.5 flex gap-2">
              <span className="inline-flex h-6 items-center border border-[var(--primary)] bg-[var(--primary)] px-2 text-caption font-medium text-[var(--primary-foreground)]">
                确认执行
              </span>
              <span className="inline-flex h-6 items-center border border-[var(--nd-rule-strong)] bg-[var(--nd-paper-sunken)] px-2 text-caption text-[var(--foreground)]">
                调整
              </span>
            </div>
            <div className="mt-3 border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-2.5">
              <div className="flex items-baseline justify-between gap-2 font-mono text-caption text-[var(--muted-foreground)]">
                <span>执行进度</span>
                <span>1 / 3</span>
              </div>
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--nd-rule)]" aria-hidden="true">
                <div className="h-full w-1/3 rounded-full bg-[var(--primary)]" />
              </div>
              <div className="mt-2 flex items-center gap-2 text-caption">
                <span className="size-1.5 rounded-full bg-[var(--clash)]" />
                <span className="min-w-0 flex-1 truncate text-[var(--foreground)]">整理当前对话</span>
                <span className="font-mono text-[var(--muted-foreground)]">完成</span>
              </div>
            </div>
          </div>
          <div className="mt-3.5 rounded-lg border border-[var(--nd-rule-strong)] bg-[var(--nd-paper)] p-2.5">
            <span className="block px-1 text-caption text-[var(--muted-foreground)]">输入消息…</span>
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--nd-rule)] pt-2">
              <div className="flex items-center gap-1.5 text-[var(--muted-foreground)]" aria-hidden="true">
                <Paperclip className="size-3" />
                <Mic className="size-3" />
              </div>
              <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--primary)] text-[var(--primary-foreground)]">
                <ArrowUp className="size-3.5" />
              </span>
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
  const [material, setMaterialState] = useState<MaterialId>(readMaterial)
  const currentMode = modeOf(theme)
  const currentFamily = getThemeFamily(theme)
  const currentFamilyMeta = THEME_FAMILIES.find((family) => family.id === currentFamily)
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

  function selectMaterial(next: MaterialId) {
    setMaterial(next)
    setMaterialState(next)
  }

  return (
    <PageFrame>
      <PageHeader
        title="外观"
        description="选择界面风格、配色和明暗模式。更改即时生效，偏好保存在本机。"
        actions={<span className="nd-meta">{currentFamilyMeta?.name ?? 'Flexoki'} · {modeLabel(currentMode)} · 本机保存</span>}
      />

      <div className="appearance-grid">
        <div className="appearance-controls">
          <FrontendPicker />

          <section className={`${surfaceCard} p-5`}>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-heading text-section font-medium text-foreground">默认外观</h2>
              <span className="nd-meta">Flexoki</span>
            </div>
            <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              默认浅色与深色配色，右侧预览会随当前主题同步更新。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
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
                      'inline-flex h-8 items-center gap-1.5 rounded-md border px-3 font-mono text-micro transition-colors duration-fast ease-standard',
                      selected
                        ? 'border-brand bg-[var(--nd-brand-wash)] text-foreground'
                        : 'border-[var(--nd-rule)] text-muted-foreground hover:border-[var(--nd-rule-strong)] hover:text-foreground',
                    )}
                  >
                    {mode === 'light' ? <Sun className="size-3" /> : <Moon className="size-3" />}
                    {modeLabel(mode)}
                    {selected ? <Check className="size-3" /> : null}
                  </button>
                )
              })}
            </div>
          </section>

          <section className={`${surfaceCard} p-5`}>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-heading text-section font-medium text-foreground">密度</h2>
              <span className="nd-meta">{density === 'comfortable' ? '舒适' : '紧凑'}</span>
            </div>
            <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              调整导航行高、页面留白与列表间距。
            </p>
            <div className="mt-4 inline-flex rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-2 py-1.5">
              {DENSITIES.map((d) => {
                const active = density === d.id
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => selectDensity(d.id)}
                    aria-pressed={active}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-meta transition-colors duration-fast ease-standard',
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
            <p className="mt-2 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              {DENSITIES.find((d) => d.id === density)?.desc}
            </p>
          </section>

          <section className={`${surfaceCard} p-5`}>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-heading text-section font-medium text-foreground">材质</h2>
              <span className="nd-meta">{material === 'liquid' ? '液态玻璃' : '纸面'}</span>
            </div>
            <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              调整菜单、弹窗等浮层的表面效果，可与任意配色组合。
            </p>
            <div className="mt-4 inline-flex rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-2 py-1.5">
              {MATERIALS.map((m) => {
                const active = material === m.id
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => selectMaterial(m.id)}
                    aria-pressed={active}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-meta transition-colors duration-fast ease-standard',
                      active
                        ? 'bg-[var(--nd-paper-raised)] font-medium text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {active ? <Check className="size-3 text-foreground" /> : <span className="size-3" aria-hidden />}
                    {m.name}
                  </button>
                )
              })}
            </div>
            <p className="mt-2 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              {MATERIALS.find((m) => m.id === material)?.desc}
            </p>
          </section>
        </div>

        <aside className="appearance-preview">
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="nd-eyebrow">实时预览</span>
            <span className="nd-meta">{currentFamilyMeta?.name ?? 'Flexoki'} · {modeLabel(currentMode)}</span>
          </div>
          <ThemePreview theme={theme} />
        </aside>
      </div>

      <PageSection
        title="更多配色"
        description={`${skins.length} 套扩展配色，每套包含浅色与深色。`}
        actions={<span className="nd-meta">{skins.length} 套 · {skins.length * MODES.length} 个组合</span>}
      >
        <div className="theme-choice-grid">
          {skins.map((family) => {
            const activeFamily = currentFamily === family.id
            return (
              <section key={family.id} className={activeFamily ? 'theme-choice is-active' : 'theme-choice'}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="theme-choice-label">{family.name}</span>
                  <span className="theme-choice-meta">{family.en}</span>
                </div>
                <p className="theme-choice-desc">{family.desc}</p>
                <div className="theme-swatches" aria-hidden="true">
                  {MODES.map((mode) => (
                    <div key={mode} data-theme={themeId(family.id, mode)} className={cn('theme-swatch', mode === 'dark' && 'dark')}>
                      <div className="theme-swatch-stage">
                        <div className="theme-swatch-panel">
                          <span className="theme-swatch-line" />
                          <span className="theme-swatch-line theme-swatch-line--short" />
                        </div>
                        <span className="theme-swatch-accent" />
                        <span className="theme-swatch-clash" />
                      </div>
                      <span className="theme-swatch-label">{modeLabel(mode)}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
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
                          'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 font-mono text-micro transition-colors duration-fast ease-standard',
                          selected
                            ? 'border-brand bg-[var(--nd-brand-wash)] text-foreground'
                            : 'border-[var(--nd-rule)] text-muted-foreground hover:border-[var(--nd-rule-strong)] hover:text-foreground',
                        )}
                      >
                        {mode === 'light' ? <Sun className="size-3" /> : <Moon className="size-3" />}
                        {modeLabel(mode)}
                        {selected ? <Check className="size-3" /> : null}
                      </button>
                    )
                  })}
                  {activeFamily ? <span className="ml-auto font-mono text-micro text-foreground">使用中</span> : null}
                </div>
              </section>
            )
          })}
        </div>
      </PageSection>
    </PageFrame>
  )
}
