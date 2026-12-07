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
import { readMaterial, setMaterial, type MaterialId } from '@/lib/material'
import { PageFrame, PageHeader, PageSection } from '@/components/layout/PageFrame'

interface DensityMeta {
  id: DensityId
  name: string
  desc: string
}

const DENSITIES: DensityMeta[] = [
  { id: 'comfortable', name: '舒适', desc: '导航行高与页面留白更松，适合长时间盯着看。' },
  { id: 'compact', name: '紧凑', desc: '同样的内容占用更少高度，适合小屏与并排窗口。' },
]

interface MaterialMeta {
  id: MaterialId
  name: string
  desc: string
}

const MATERIALS: MaterialMeta[] = [
  { id: 'paper', name: '纸面', desc: '静态表面是实色纸，玻璃只留给真正浮起来的菜单与弹窗。层级最清楚。' },
  { id: 'liquid', name: '液态玻璃', desc: '浮层更厚更透，页面背后有一层随配色流动的极光。只作用于浮层，不铺满整页。' },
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
    <div className={cn('nd-preview border border-[var(--nd-rule)]', modeOf(theme) === 'dark' && 'dark')} data-theme={theme}>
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
            <span className="inline-flex h-7 items-center border border-[var(--clash)] px-2.5 text-micro font-medium text-[var(--clash)]">
              归档
            </span>
            <span className="font-mono text-micro text-[var(--muted-foreground)]">仅本地 · 0 云端请求</span>
          </div>
          <div className="mt-4 border border-[var(--nd-rule)] bg-[var(--card)] p-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-mono text-micro text-[var(--muted-foreground)]">01 执行记录</span>
              <span className="font-mono text-micro text-[var(--muted-foreground)]">2 / 5</span>
            </div>
            <div className="mt-2 h-0.5 w-full bg-[var(--nd-rule)]" aria-hidden="true">
              <div className="h-full w-2/5 bg-[var(--clash)]" />
            </div>
            <div className="mt-2 flex items-center gap-2 border-t border-[var(--nd-rule)] pt-2">
              <span className="size-1.5 rounded-full bg-[var(--clash)]" />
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
        eyebrow="appearance"
        title="外观"
        description="先挑一套配色，再定深色还是浅色。改完当屏就能看到效果，选择会留在本机，下次打开还是它。"
        actions={<span className="nd-meta">{currentFamilyMeta?.name ?? 'Flexoki'} · {modeLabel(currentMode)} · 本机保存</span>}
      />

      <div className="appearance-grid">
        <div className="appearance-controls">
          <section className="rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-heading text-section font-medium text-foreground">正典 · Night Desk</h2>
              <span className="nd-meta">Flexoki</span>
            </div>
            <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              同一套骨架换纸色。右侧是真实 token 渲染的工作台缩影，不是另一套配色。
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
                      'inline-flex h-8 items-center gap-1.5 rounded-[5px] border px-3 font-mono text-micro transition-colors duration-fast ease-standard',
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

          <section className="rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-heading text-section font-medium text-foreground">密度</h2>
              <span className="nd-meta">{density === 'comfortable' ? '舒适' : '紧凑'}</span>
            </div>
            <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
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
            <p className="mt-2 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              {DENSITIES.find((d) => d.id === density)?.desc}
            </p>
          </section>

          <section className="rounded-lg border border-[var(--nd-rule)] bg-[var(--nd-paper)] p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-heading text-section font-medium text-foreground">材质</h2>
              <span className="nd-meta">{material === 'liquid' ? '液态玻璃' : '纸面'}</span>
            </div>
            <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              只改变浮层的表面（菜单、弹窗、拖拽窗），不动配色与排版。与上面的主题、密度自由组合。
            </p>
            <div className="mt-4 inline-flex rounded-[6px] border border-[var(--nd-rule)] bg-[var(--nd-paper-sunken)] px-2 py-1.5">
              {MATERIALS.map((m) => {
                const active = material === m.id
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => selectMaterial(m.id)}
                    aria-pressed={active}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-[4px] px-3 text-meta transition-colors duration-fast ease-standard',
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
            <span className="nd-eyebrow">live preview</span>
            <span className="nd-meta">{currentFamilyMeta?.name ?? 'Flexoki'} · {modeLabel(currentMode)}</span>
          </div>
          <ThemePreview theme={theme} />
        </aside>
      </div>

      <PageSection
        title="阅读皮肤"
        description="四套非正典配色，每套都能单独选浅色或深色。选中后，右侧预览与整站会立即切换。"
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
                    <div key={mode} data-theme={themeId(family.id, mode)} className={cn('theme-swatch flex items-end', mode === 'dark' && 'dark')}>
                      <span className="h-1 w-full" style={{ background: 'var(--primary)' }} />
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
                          'inline-flex h-7 items-center gap-1.5 rounded-[4px] border px-2.5 font-mono text-micro transition-colors duration-fast ease-standard',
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
