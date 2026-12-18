import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUp, Check, Moon, Sun } from 'lucide-react'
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
import {
  readCodeScale,
  readUiScale,
  setCodeScale,
  setUiScale,
  TYPOGRAPHY_SCALES,
  type TypographyScale,
} from '@/lib/typography'
import { Button } from '@/components/ui/button'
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

const SCALE_LABELS: Record<TypographyScale, string> = {
  compact: '小',
  standard: '标准',
  large: '大',
  xlarge: '特大',
}

const MODES: ThemeMode[] = ['light', 'dark']

function modeOf(theme: ThemeId): ThemeMode {
  return theme.endsWith('-light') ? 'light' : 'dark'
}

function modeLabel(mode: ThemeMode) {
  return mode === 'light' ? '浅色' : '深色'
}

function ScalePicker({
  label,
  value,
  onChange,
}: {
  label: string
  value: TypographyScale
  onChange: (value: TypographyScale) => void
}) {
  return (
    <div className="typography-scale-row">
      <span className="typography-scale-label">{label}</span>
      <div className="typography-scale-options" role="group" aria-label={`${label}字号`}>
        {TYPOGRAPHY_SCALES.map((scale) => {
          const active = value === scale
          return (
            <button
              key={scale}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(scale)}
              className={cn('typography-scale-option', active && 'is-active')}
            >
              {active ? <Check className="size-3" aria-hidden /> : null}
              {SCALE_LABELS[scale]}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Miniature conversation rendered with the real `data-theme` tokens. */
function ThemePreview({ theme }: { theme: ThemeId }) {
  return (
    <div
      className={cn('nd-preview appearance-preview-card', modeOf(theme) === 'dark' && 'dark')}
      data-theme={theme}
    >
      <div className="appearance-preview-shell" aria-hidden="true">
        <aside className="appearance-preview-sidebar">
          <div className="appearance-preview-brand">
            <span className="appearance-preview-mark">M</span>
            <span>Maxma</span>
          </div>
          <span className="appearance-preview-nav is-active">对话</span>
          <span className="appearance-preview-nav">任务</span>
          <span className="appearance-preview-nav">模型</span>
        </aside>
        <div className="appearance-preview-chat">
          <div className="appearance-preview-top">
            <span>新对话</span>
            <span className="appearance-preview-status">已连接</span>
          </div>
          <div className="appearance-preview-messages">
            <div className="appearance-preview-user">整理这份项目需求，并给出执行计划。</div>
            <div className="appearance-preview-assistant">
              <span className="appearance-preview-activity">
                <span className="appearance-preview-dot" />
                思考 · 读取 · 编辑
              </span>
              <p>已整理为需求确认、资料读取和结果汇总。</p>
            </div>
          </div>
          <div className="appearance-preview-composer">
            <span>输入消息…</span>
            <span className="appearance-preview-send"><ArrowUp className="size-3" /></span>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function AppearanceView() {
  const [theme, setThemeState] = useState<ThemeId>(readStoredTheme)
  const [uiScale, setUiScaleState] = useState<TypographyScale>(readUiScale)
  const [codeScale, setCodeScaleState] = useState<TypographyScale>(readCodeScale)
  const [density, setDensityState] = useState<DensityId>(readDensity)
  const [material, setMaterialState] = useState<MaterialId>(readMaterial)
  const currentMode = modeOf(theme)
  const currentFamily = getThemeFamily(theme)
  const currentFamilyMeta = THEME_FAMILIES.find((family) => family.id === currentFamily)

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  function selectTheme(next: ThemeId) {
    setTheme(next)
    setThemeState(next)
  }

  function selectMode(next: ThemeMode) {
    selectTheme(themeId(currentFamily, next))
  }

  function selectUiScale(next: TypographyScale) {
    setUiScale(next)
    setUiScaleState(next)
  }

  function selectCodeScale(next: TypographyScale) {
    setCodeScale(next)
    setCodeScaleState(next)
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
        description="选择界面风格、明暗、字号与配色。更改即时生效，偏好保存在本机。"
        actions={
          <>
            <Button nativeButton={false} variant="ghost" size="sm" render={<Link to="/settings" />}>设置</Button>
            <Button nativeButton={false} variant="ghost" size="sm" render={<Link to="/" />}>返回对话</Button>
            <span className="nd-meta">{currentFamilyMeta?.name ?? 'Flexoki'} · {modeLabel(currentMode)}</span>
          </>
        }
      />

      <div className="appearance-grid">
        <div className="appearance-controls">
          <FrontendPicker />

          <section className={`${surfaceCard} p-5`}>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-heading text-section font-medium text-foreground">明暗模式</h2>
              <span className="nd-meta">{modeLabel(currentMode)}</span>
            </div>
            <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              在当前主题家族内切换浅色与深色，页面、浮层和输入区同步更新。
            </p>
            <div className="mt-4 inline-flex rounded-xl bg-[var(--nd-paper-sunken)] p-1">
              {MODES.map((mode) => {
                const active = currentMode === mode
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => selectMode(mode)}
                    aria-pressed={active}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-ui transition-colors duration-fast ease-standard',
                      active ? 'bg-[var(--nd-paper-raised)] font-medium text-foreground shadow-[var(--nd-shadow-soft)]' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {mode === 'light' ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
                    {modeLabel(mode)}
                    {active ? <Check className="size-3" /> : null}
                  </button>
                )
              })}
            </div>
          </section>

          <section className={`${surfaceCard} p-5`}>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-heading text-section font-medium text-foreground">字号</h2>
              <span className="nd-meta">界面 {SCALE_LABELS[uiScale]} · 代码 {SCALE_LABELS[codeScale]}</span>
            </div>
            <p className="mt-1.5 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              界面文字与代码、工具输出分别缩放，改动会应用到整个应用。
            </p>
            <div className="mt-4 flex flex-col gap-3">
              <ScalePicker label="界面" value={uiScale} onChange={selectUiScale} />
              <ScalePicker label="代码" value={codeScale} onChange={selectCodeScale} />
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
            <div className="mt-4 inline-flex rounded-xl bg-[var(--nd-paper-sunken)] p-1">
              {DENSITIES.map((item) => {
                const active = density === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectDensity(item.id)}
                    aria-pressed={active}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-ui transition-colors duration-fast ease-standard',
                      active ? 'bg-[var(--nd-paper-raised)] font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {active ? <Check className="size-3" /> : <span className="size-3" aria-hidden />}
                    {item.name}
                  </button>
                )
              })}
            </div>
            <p className="mt-2 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              {DENSITIES.find((item) => item.id === density)?.desc}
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
            <div className="mt-4 inline-flex rounded-xl bg-[var(--nd-paper-sunken)] p-1">
              {MATERIALS.map((item) => {
                const active = material === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectMaterial(item.id)}
                    aria-pressed={active}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-ui transition-colors duration-fast ease-standard',
                      active ? 'bg-[var(--nd-paper-raised)] font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {active ? <Check className="size-3" /> : <span className="size-3" aria-hidden />}
                    {item.name}
                  </button>
                )
              })}
            </div>
            <p className="mt-2 max-w-[58ch] text-caption leading-relaxed text-muted-foreground">
              {MATERIALS.find((item) => item.id === material)?.desc}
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
        title="主题配色"
        description={`${THEME_FAMILIES.length} 套家族共用同一套表面、字体与层级规则，每套包含浅色与深色。`}
      >
        <div className="theme-palette-grid">
          {THEME_FAMILIES.map((family) => {
            const activeFamily = currentFamily === family.id
            const sampleTheme = themeId(family.id, currentMode)
            return (
              <button
                key={family.id}
                type="button"
                aria-pressed={activeFamily}
                onClick={() => selectTheme(sampleTheme)}
                className={cn('theme-palette-choice', activeFamily && 'is-active')}
              >
                <span className="theme-palette-swatches" data-theme={sampleTheme} aria-hidden="true">
                  <span className="theme-palette-canvas" />
                  <span className="theme-palette-surface" />
                  <span className="theme-palette-ink" />
                  <span className="theme-palette-accent" />
                </span>
                <span className="theme-palette-copy">
                  <span className="theme-palette-name">
                    {family.name}
                    <span>{family.en}</span>
                  </span>
                  <span className="theme-palette-desc">{family.desc}</span>
                </span>
                {activeFamily ? <Check className="theme-palette-check size-3.5" aria-hidden /> : null}
              </button>
            )
          })}
        </div>
      </PageSection>
    </PageFrame>
  )
}
