import '@/appearance-studio.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { Check, Eye, Moon, Palette, Shuffle, Sparkles, Sun, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  applyThemeTransition,
  getThemeFamily,
  isThemeId,
  readStoredTheme,
  setTheme,
  themeId,
  THEME_CHANGED_EVENT,
  THEME_FAMILIES,
  type ThemeCategory,
  type ThemeFamilyId,
  type ThemeId,
  type ThemeMode,
} from '@/lib/theme'
import {
  filterThemeFamilies,
  nextFamilyTheme,
  pickRandomTheme,
  THEME_FILTERS,
  type ThemeFilterId,
} from '@/lib/themeGallery'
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
import { SegmentedControl } from '@/components/ui/segmented-control'
import { PageFrame, PageHeader } from '@/components/layout/PageFrame'
import { BrandMark } from '@/components/common/BrandMark'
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

type SpecimenScenario = 'campus' | 'prose' | 'code' | 'trace' | 'table' | 'edge'

const SPECIMEN_SCENARIOS: Array<{ id: SpecimenScenario; label: string }> = [
  { id: 'campus', label: '学习' },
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
  return `${family?.name ?? '主题'} · ${modeLabel(modeOf(theme))}`
}

function ThemeMiniPreview({ theme }: { theme: ThemeId }) {
  return (
    <div
      className={cn('skin-mini', modeOf(theme) === 'dark' && 'dark')}
      data-theme={theme}
      aria-hidden="true"
    >
      <div className="skin-mini__bar">
        <span className="skin-mini__dot is-brand" />
        <span className="skin-mini__dot is-clash" />
        <span className="skin-mini__bar-title">Maxma · 今日学习</span>
      </div>
      <div className="skin-mini__body">
        <div className="skin-mini__side">
          <span className="skin-mini__nav is-active" />
          <span className="skin-mini__nav" />
          <span className="skin-mini__nav" />
          <span className="skin-mini__nav is-short" />
        </div>
        <div className="skin-mini__main">
          <div className="skin-mini__bubble"><i /><i className="is-short" /></div>
          <div className="skin-mini__reply">
            <div className="skin-mini__line is-strong" />
            <div className="skin-mini__line" />
            <div className="skin-mini__foot">
              <span className="skin-mini__chip" />
              <span className="skin-mini__cta" />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function SpecimenContent({ scenario }: { scenario: SpecimenScenario }) {
  if (scenario === 'campus') {
    return (
      <div className="specimen-campus">
        <div className="campus-card">
          <div className="campus-card__copy">
            <span className="specimen-kicker">大三 · 期末周计划</span>
            <h3>今晚搞定信号与系统第 5 章</h3>
            <p>把傅里叶变换、拉普拉斯变换拆成两轮：先串知识框架，再用真题检验。其余时间交给错题复盘。</p>
          </div>
          <div className="campus-stat">
            <strong>4.5h</strong>
            <span>今日专注</span>
          </div>
        </div>
        <div className="campus-list">
          <div className="campus-row">
            <span className="campus-row__index is-one">01</span>
            <div className="campus-row__body">
              <div className="campus-row__head"><strong>信号与系统</strong><span>76%</span></div>
              <div className="campus-progress"><i style={{ width: '76%' }} /></div>
            </div>
            <em className="campus-tag is-accent">进行中</em>
          </div>
          <div className="campus-row">
            <span className="campus-row__index">02</span>
            <div className="campus-row__body">
              <div className="campus-row__head"><strong>数据结构</strong><span>92%</span></div>
              <div className="campus-progress"><i className="is-alt" style={{ width: '92%' }} /></div>
            </div>
            <em className="campus-tag">已过半</em>
          </div>
          <div className="campus-row">
            <span className="campus-row__index">03</span>
            <div className="campus-row__body">
              <div className="campus-row__head"><strong>机器学习导论</strong><span>45%</span></div>
              <div className="campus-progress"><i style={{ width: '45%' }} /></div>
            </div>
            <em className="campus-tag is-muted">待冲刺</em>
          </div>
        </div>
        <div className="campus-tip">
          <Sparkles className="size-3.5 shrink-0" aria-hidden />
          <span>建议先用 25 分钟过一遍特征值与卷积例题，再让 Maxma 出 3 道变式题检验。</span>
        </div>
      </div>
    )
  }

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
          <strong>这儿还没留下操作记录</strong>
          <p>发起一次任务后，工具调用和审批会按因果顺序出现在这里。</p>
        </div>
      </div>
    </div>
  )
}

/** 使用真实主题变量的排版样张，用于检查主题在真实内容里的阅读表现。 */
function ThemeSpecimen({ theme, scenario }: { theme: ThemeId; scenario: SpecimenScenario }) {
  const scenarioLabel = SPECIMEN_SCENARIOS.find((item) => item.id === scenario)?.label ?? '学习'
  return (
    <div
      className={cn('nd-preview appearance-specimen', modeOf(theme) === 'dark' && 'dark')}
      data-theme={theme}
      role="img"
      aria-label={`${themeDisplayName(theme)}的${scenarioLabel}样张`}
    >
      <div className="appearance-specimen__chrome" aria-hidden="true">
        <BrandMark size={20} />
        <span className="appearance-specimen__scenario">{scenarioLabel}样张</span>
      </div>
      <div className="appearance-specimen__body" aria-hidden="true">
        <SpecimenContent scenario={scenario} />
      </div>
    </div>
  )
}

export default function AppearanceView() {
  const [committed, setCommitted] = useState<ThemeId>(readStoredTheme)
  const [preview, setPreview] = useState<ThemeId | null>(null)
  const [galleryMode, setGalleryMode] = useState<ThemeMode>(() => modeOf(committed))
  const [filter, setFilter] = useState<ThemeFilterId>('all')
  const [uiScale, setUiScaleState] = useState<TypographyScale>(readUiScale)
  const [codeScale, setCodeScaleState] = useState<TypographyScale>(readCodeScale)
  const [density, setDensityState] = useState<DensityId>(readDensity)
  const [material, setMaterialState] = useState<MaterialId>(readMaterial)
  const [scenario, setScenario] = useState<SpecimenScenario>('campus')
  const [compare, setCompare] = useState(false)
  const [compareTheme, setCompareTheme] = useState<ThemeId>(() => nextFamilyTheme(readStoredTheme()))
  // 离开外观页时若还挂着未保存的试穿，必须还原成本机已保存的主题，不能把临时皮肤带走。
  const previewActiveRef = useRef(false)
  previewActiveRef.current = preview !== null
  const trybarRef = useRef<HTMLDivElement>(null)
  const previewCardRef = useRef<HTMLButtonElement | null>(null)
  const galleryTitleRef = useRef<HTMLHeadingElement>(null)

  const restorePreviewFocus = useCallback(() => {
    if (!trybarRef.current?.contains(document.activeElement)) return
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return
      const card = previewCardRef.current
      const next = card?.isConnected ? card : galleryTitleRef.current
      next?.focus()
    })
  }, [])

  useEffect(() => {
    return () => {
      if (previewActiveRef.current) applyThemeTransition(readStoredTheme())
    }
  }, [])

  useEffect(() => {
    const onExternalTheme = (event: Event) => {
      const next = (event as CustomEvent<unknown>).detail
      if (isThemeId(next)) {
        setCommitted(next)
        setPreview(null)
        setGalleryMode(modeOf(next))
      }
    }
    window.addEventListener(THEME_CHANGED_EVENT, onExternalTheme)
    return () => window.removeEventListener(THEME_CHANGED_EVENT, onExternalTheme)
  }, [])

  useEffect(() => {
    if (!preview) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]')) return
      restorePreviewFocus()
      setPreview(null)
      applyThemeTransition(committed)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview, committed, restorePreviewFocus])

  const activeTheme = preview ?? committed
  const currentMode = modeOf(activeTheme)
  const currentFamily = getThemeFamily(activeTheme)
  const currentFamilyMeta = THEME_FAMILIES.find((family) => family.id === currentFamily)
  const committedFamily = getThemeFamily(committed)
  const candidateTheme = getThemeFamily(compareTheme) === currentFamily
    ? nextFamilyTheme(themeId(currentFamily, currentMode))
    : themeId(getThemeFamily(compareTheme), currentMode)
  const candidateFamilyMeta = THEME_FAMILIES.find((family) => family.id === getThemeFamily(candidateTheme))
  const visibleFamilies = filterThemeFamilies(filter)

  function selectTheme(next: ThemeId) {
    setTheme(next)
    setCommitted(next)
    setPreview(null)
  }

  function startPreview(next: ThemeId) {
    if (next === committed && !preview) return
    applyThemeTransition(next)
    setPreview(next)
  }

  function commitPreview() {
    if (!preview) return
    restorePreviewFocus()
    selectTheme(preview)
  }

  function cancelPreview() {
    restorePreviewFocus()
    setPreview(null)
    applyThemeTransition(committed)
  }

  function selectMode(next: ThemeMode) {
    setGalleryMode(next)
    if (preview) startPreview(themeId(getThemeFamily(preview), next))
    else selectTheme(themeId(getThemeFamily(committed), next))
  }

  function selectGalleryMode(next: ThemeMode) {
    setGalleryMode(next)
    // 只换画廊预览明暗，不改动当前已应用主题；试穿中则同步切换试穿明暗（依然不落盘）。
    if (preview) startPreview(themeId(getThemeFamily(preview), next))
  }

  function randomCommit() {
    selectTheme(pickRandomTheme(committed))
  }

  function randomPreview() {
    startPreview(pickRandomTheme(activeTheme))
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
        description="先挑一套顺眼的，再把字调到舒服的大小。这些改动只存在你这台机器上。"
        actions={
          <>
            <Button nativeButton={false} variant="ghost" size="sm" render={<Link to="/settings" />}>设置</Button>
            <Button nativeButton={false} variant="ghost" size="sm" render={<Link to="/" />}>返回对话</Button>
            <span className="nd-meta">{themeDisplayName(committed)}</span>
          </>
        }
      />

      <section className="theme-studio" aria-labelledby="theme-gallery-title">
        <div className="theme-studio__toolbar">
          <div className="theme-studio__heading">
            <span className="theme-studio__icon" aria-hidden><Palette className="size-4" /></span>
            <div>
              <h2 id="theme-gallery-title" ref={galleryTitleRef} tabIndex={-1} className="font-heading text-section font-semibold text-foreground">主题画廊</h2>
              <p className="mt-0.5 text-caption text-muted-foreground">
                点卡片就能换一套。想先看看整页效果，也可以试穿，再决定留不留。
              </p>
            </div>
          </div>
          <div className="theme-studio__tools">
            <SegmentedControl
              className="theme-mode-segment"
              buttonClassName="theme-mode-btn"
              pillClassName="theme-mode-active-pill"
              layoutId="theme-mode-gallery-pill"
              ariaLabel="画廊预览明暗"
              value={(preview ? currentMode : galleryMode) as 'light' | 'dark'}
              onChange={selectGalleryMode}
              options={MODES.map((m) => ({
                value: m as 'light' | 'dark',
                label: <>{m === 'light' ? <Sun className="size-3.5" aria-hidden /> : <Moon className="size-3.5" aria-hidden />}{modeLabel(m)}</>,
              }))}
            />
            <Button variant="outline" size="sm" onClick={randomCommit} title="随机应用一套新主题（快捷键 Alt+T 顺序切换下一套）">
              <Shuffle className="size-3.5" aria-hidden />随机灵感
            </Button>
            <span className="theme-shortcut-hint" title="全局快捷键：按住 Alt 再按 T，保持明暗切换下一套主题">
              <kbd>Alt</kbd> + <kbd>T</kbd> 换肤
            </span>
          </div>
        </div>

        <div className="theme-filter-row" role="group" aria-label="按风格筛选主题">
          {THEME_FILTERS.map((item) => {
            const active = filter === item.id
            const count = item.id === 'all' ? THEME_FAMILIES.length : THEME_FAMILIES.filter((f) => f.category === (item.id as ThemeCategory)).length
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item.id)}
                className={cn('theme-filter-btn', active && 'is-active')}
              >
                {item.label}<span>{count}</span>
              </button>
            )
          })}
        </div>

        <div className="theme-studio-grid">
          {visibleFamilies.map((family) => {
            const sampleMode = preview ? currentMode : galleryMode
            const sampleTheme = themeId(family.id, sampleMode)
            const activeFamily = committedFamily === family.id
            const applied = sampleTheme === committed
            const previewingThis = sampleTheme === preview
            return (
              <article
                key={family.id}
                className={cn('theme-skin-card', applied && 'is-active', previewingThis && 'is-previewing')}
                data-testid={`theme-card-${family.id}`}
              >
                <button
                  type="button"
                  className="theme-skin-preview"
                  aria-label={`应用主题：${family.name} · ${modeLabel(sampleMode)}`}
                  aria-pressed={applied}
                  onClick={() => selectTheme(sampleTheme)}
                >
                  <ThemeMiniPreview theme={sampleTheme} />
                  <span className="theme-skin-preview__hint" aria-hidden>点击应用这套</span>
                </button>
                <div className="theme-skin-body">
                  <div className="theme-skin-title">
                    <div className="theme-skin-name">
                      <strong>{family.name}</strong>
                      <span>{family.en}</span>
                    </div>
                    {applied && !previewingThis ? (
                      <span className="theme-skin-badge is-current"><Check className="size-3" aria-hidden />当前</span>
                    ) : previewingThis ? (
                      <span className="theme-skin-badge is-preview">试穿中</span>
                    ) : (
                      <span className="theme-skin-vibe">{activeFamily ? `已用${modeLabel(modeOf(committed))}` : family.vibe}</span>
                    )}
                  </div>
                  <p className="theme-skin-desc">{family.desc}</p>
                  <div className="theme-skin-actions">
                    <Button
                      size="sm"
                      variant={applied ? 'secondary' : 'default'}
                      className="flex-1"
                      onClick={() => selectTheme(sampleTheme)}
                    >
                      {applied ? <Check className="size-3.5" aria-hidden /> : null}
                      {applied ? '正在使用' : `应用${modeLabel(sampleMode)}`}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={(event) => {
                        if (previewingThis) cancelPreview()
                        else {
                          previewCardRef.current = event.currentTarget.closest('article')?.querySelector<HTMLButtonElement>('.theme-skin-preview') ?? null
                          startPreview(sampleTheme)
                        }
                      }}
                      aria-pressed={previewingThis}
                      disabled={!preview && sampleTheme === committed}
                      title={!preview && sampleTheme === committed ? '这已经是当前正在使用的主题' : '只在界面上试穿，不写存储；随时一键应用或取消'}
                    >
                      {previewingThis ? <X className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
                      {previewingThis ? '取消' : '试穿'}
                    </Button>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      </section>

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
              <span className="nd-meta">{currentFamilyMeta?.name ?? '石墨'} · {modeLabel(currentMode)}</span>
            </div>
            <div className="appearance-preview__compare">
              {compare && (
                <select
                  value={getThemeFamily(candidateTheme)}
                  aria-label="选择对比主题"
                  onChange={(event) => setCompareTheme(themeId(event.target.value as ThemeFamilyId, currentMode))}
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
              <ThemeSpecimen theme={activeTheme} scenario={scenario} />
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

      {preview && typeof document !== 'undefined' ? createPortal(
        <div ref={trybarRef} className="theme-trybar" role="region" aria-label="主题试穿操作栏" aria-live="polite">
          <span className="theme-trybar__dots" data-theme={preview} aria-hidden="true"><i /><i /><i /></span>
          <div className="theme-trybar__text">
            <strong>正在试穿：{themeDisplayName(preview)}</strong>
            <span>还没有保存，可以放心看看整页效果</span>
          </div>
          <div className="theme-trybar__actions">
            <Button size="sm" variant="ghost" onClick={randomPreview} title="继续随机试穿另一套（不保存）">
              <Shuffle className="size-3.5" aria-hidden />换一套
            </Button>
            <Button size="sm" variant="outline" onClick={cancelPreview}>取消</Button>
            <Button size="sm" onClick={commitPreview} data-testid="theme-trybar-apply">
              <Check className="size-3.5" aria-hidden />应用这套
            </Button>
          </div>
        </div>,
        document.body,
      ) : null}
    </PageFrame>
  )
}
