import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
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

type SpecimenScenario = 'prose' | 'code' | 'trace' | 'table' | 'edge'

const SPECIMEN_SCENARIOS: Array<{ id: SpecimenScenario; label: string }> = [
  { id: 'prose', label: '正文' },
  { id: 'code', label: '代码' },
  { id: 'trace', label: '执行' },
  { id: 'table', label: '数据' },
  { id: 'edge', label: '异常' },
]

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

function themeDisplayName(theme: ThemeId): string {
  const family = THEME_FAMILIES.find((item) => item.id === getThemeFamily(theme))
  return `${family?.name ?? '主题'} · ${getThemeFamily(theme)} · ${modeOf(theme) === 'dark' ? '深色' : '浅色'}`
}

function SpecimenContent({ scenario }: { scenario: SpecimenScenario }) {
  if (scenario === 'prose') {
    return (
      <div className="specimen-prose">
        <span className="specimen-kicker">项目记录 · 04</span>
        <h3>把复杂任务拆成可以核对的小步</h3>
        <p>
          好的界面先在阅读时建立秩序。标题说明当前章节，正文承接判断，辅助信息只负责补足来源与时间。
          中文段落保持稳定行高，粗体用于强调结论，<strong>而不是给每一句都加重量</strong>。
        </p>
        <blockquote>当信息层级清楚时，颜色只需要提示重点。留白让视线停顿，也让下一步更容易被发现。</blockquote>
        <p>
          行内变量写作 <code>contextWindow</code>，状态写作“已观察”。同一段文字里同时出现中英文、数字与标点时，
          字距、行高和标点节奏仍然需要保持稳定。
        </p>
      </div>
    )
  }

  if (scenario === 'code') {
    return (
      <div className="specimen-code" aria-hidden>
        <div className="specimen-code__bar">
          <span>route.ts</span>
          <span>3 处差异</span>
        </div>
        <pre>
          <span className="specimen-code__line"><span className="specimen-line-no">18</span><span><b>const</b> route = candidates</span></span>
          <span className="specimen-code__line"><span className="specimen-line-no">19</span><span>  .filter((item) =&gt; item.enabled)</span></span>
          <span className="specimen-code__line is-remove"><span className="specimen-line-no">20</span><span>- .sort((a, b) =&gt; a.order - b.order)</span></span>
          <span className="specimen-code__line is-add"><span className="specimen-line-no">20</span><span>+ .sort((a, b) =&gt; a.priority - b.priority)</span></span>
          <span className="specimen-code__line"><span className="specimen-line-no">21</span><span>  .map(resolveRoute)</span></span>
        </pre>
        <p>长标识符保持折行空间：<code>fallbackReasonCodeForUnavailableProvider</code></p>
      </div>
    )
  }

  if (scenario === 'trace') {
    return (
      <div className="specimen-trace">
        <div className="specimen-trace__head">
          <span>执行轨迹</span>
          <span>3 个节点 · 已完成</span>
        </div>
        <div className="specimen-trace__row">
          <span className="specimen-trace__marker is-done" />
          <div><strong>读取工作区</strong><span>list_files · 128ms</span></div>
          <em>完成</em>
        </div>
        <div className="specimen-trace__row">
          <span className="specimen-trace__marker is-active" />
          <div><strong>生成修改方案</strong><span>plan_tasks · 正在确认范围</span></div>
          <em>进行中</em>
        </div>
        <div className="specimen-trace__row">
          <span className="specimen-trace__marker" />
          <div><strong>写入结果</strong><span>暂未开始</span></div>
          <em>等待</em>
        </div>
      </div>
    )
  }

  if (scenario === 'table') {
    return (
      <div className="specimen-table-wrap">
        <div className="specimen-table__caption">
          <strong>模型请求</strong>
          <span>最近 24 小时</span>
        </div>
        <table className="specimen-table">
          <thead>
            <tr><th>模型</th><th>请求</th><th>输出</th><th>耗时</th><th>状态</th></tr>
          </thead>
          <tbody>
            <tr><td>spark-x2.6</td><td>18</td><td>12.4K</td><td>842ms</td><td><span className="specimen-pill is-ok">正常</span></td></tr>
            <tr><td>deepseek-chat</td><td>7</td><td>3.1K</td><td>1.8s</td><td><span className="specimen-pill">较慢</span></td></tr>
            <tr><td>qwen3-coder</td><td>4</td><td>9.6K</td><td>—</td><td><span className="specimen-pill is-muted">未观察</span></td></tr>
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <div className="specimen-edge">
      <div className="specimen-alert">
        <strong>渠道响应超时</strong>
        <p>上次检测等待 6.6 秒后失败。可以重新测试，或查看后备渠道。</p>
        <div><span>重试</span><span>查看渠道</span></div>
      </div>
      <div className="specimen-empty">
        <span className="specimen-empty__mark">○</span>
        <div>
          <strong>还没有执行记录</strong>
          <p>发起一次任务后，工具调用和审批会按因果顺序出现在这里。</p>
        </div>
      </div>
    </div>
  )
}

/** 使用真实主题变量的排版样张，用于检查主题在真实内容里的阅读表现。 */
function ThemeSpecimen({ theme, scenario }: { theme: ThemeId; scenario: SpecimenScenario }) {
  const scenarioLabel = SPECIMEN_SCENARIOS.find((item) => item.id === scenario)?.label ?? '正文'
  return (
    <div
      className={cn('nd-preview appearance-specimen', modeOf(theme) === 'dark' && 'dark')}
      data-theme={theme}
      role="img"
      aria-label={`${themeDisplayName(theme)}的${scenarioLabel}样张`}
    >
      <div className="appearance-specimen__chrome" aria-hidden="true">
        <span className="appearance-specimen__mark">M</span>
        <span className="appearance-specimen__product">Maxma</span>
        <span className="appearance-specimen__scenario">{scenarioLabel}样张</span>
      </div>
      <div className="appearance-specimen__body" aria-hidden="true">
        <SpecimenContent scenario={scenario} />
      </div>
    </div>
  )
}

function nextThemeCandidate(theme: ThemeId): ThemeId {
  const currentFamily = getThemeFamily(theme)
  const currentIndex = THEME_FAMILIES.findIndex((item) => item.id === currentFamily)
  const nextFamily = THEME_FAMILIES[(currentIndex + 1) % THEME_FAMILIES.length]?.id ?? THEME_FAMILIES[0].id
  return themeId(nextFamily, modeOf(theme))
}

export default function AppearanceView() {
  const [theme, setThemeState] = useState<ThemeId>(readStoredTheme)
  const [uiScale, setUiScaleState] = useState<TypographyScale>(readUiScale)
  const [codeScale, setCodeScaleState] = useState<TypographyScale>(readCodeScale)
  const [density, setDensityState] = useState<DensityId>(readDensity)
  const [material, setMaterialState] = useState<MaterialId>(readMaterial)
  const [scenario, setScenario] = useState<SpecimenScenario>('prose')
  const [compare, setCompare] = useState(false)
  const [compareTheme, setCompareTheme] = useState<ThemeId>(() => nextThemeCandidate(readStoredTheme()))
  const currentMode = modeOf(theme)
  const currentFamily = getThemeFamily(theme)
  const currentFamilyMeta = THEME_FAMILIES.find((family) => family.id === currentFamily)
  const candidateTheme = getThemeFamily(compareTheme) === currentFamily
    ? nextThemeCandidate(theme)
    : themeId(getThemeFamily(compareTheme), currentMode)
  const candidateFamilyMeta = THEME_FAMILIES.find((family) => family.id === getThemeFamily(candidateTheme))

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
          <div className="appearance-preview__bar">
            <div>
              <span className="nd-eyebrow">主题样张</span>
              <span className="nd-meta">{currentFamilyMeta?.name ?? 'Flexoki'} · {modeLabel(currentMode)}</span>
            </div>
            <div className="appearance-preview__compare">
              {compare && (
                <select
                  value={getThemeFamily(candidateTheme)}
                  aria-label="选择对比主题"
                  onChange={(event) => setCompareTheme(themeId(event.target.value as typeof currentFamily, currentMode))}
                >
                  {THEME_FAMILIES.map((family) => (
                    <option key={family.id} value={family.id}>{family.name}</option>
                  ))}
                </select>
              )}
              <Button
                variant={compare ? 'secondary' : 'outline'}
                size="sm"
                aria-pressed={compare}
                onClick={() => setCompare((value) => !value)}
              >
                {compare ? '退出对比' : 'A/B 对比'}
              </Button>
            </div>
          </div>

          <div className="appearance-scenarios" role="tablist" aria-label="样张场景">
            {SPECIMEN_SCENARIOS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={scenario === item.id}
                className={cn('appearance-scenario', scenario === item.id && 'is-active')}
                onClick={() => setScenario(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className={cn('appearance-specimens', compare && 'is-compare')}>
            <div className="appearance-specimen-card">
              {compare && (
                <span className="appearance-specimen-label">
                  A · {currentFamilyMeta?.name ?? '当前主题'}
                </span>
              )}
              <ThemeSpecimen theme={theme} scenario={scenario} />
            </div>
            {compare && (
              <div className="appearance-specimen-card">
                <span className="appearance-specimen-label">
                  B · {candidateFamilyMeta?.name ?? '候选主题'}
                </span>
                <ThemeSpecimen theme={candidateTheme} scenario={scenario} />
              </div>
            )}
          </div>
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
