/**
 * 演示设计体检：给 Agent 一份可读的视觉自检报告，用于生成后的自我修正。
 *
 * 评估维度借鉴 PPTEval（PPTAgent, EMNLP 2025）的三维框架：
 *   - Content：文案质量（结论标题、字数预算、套话与 AI 腔）
 *   - Design：单页视觉（溢出、对比度、留白、视觉锚点、字号层级）
 *   - Coherence：整份结构（开场/章节/收尾的叙事弧、标题重复、版式节奏）
 * 复用导出预检，再补上编辑设计层的判断；结果只读，不修改文档。
 */
import type { DeckDoc, DeckElement, DeckSlide } from '@/types/deck'
import { deckStageSize, slideTitle } from './deckLayouts'
import { preflightDeck } from './deckPreflight'
import { extractSlideBulletLines } from './deckCopyRules'
import { evaluateDeckRubric } from './deckRubric'

export type DeckAuditSeverity = 'high' | 'medium' | 'tip'
export type DeckAuditDimension = 'content' | 'design' | 'coherence'

export interface DeckAuditIssue {
  code: string
  dimension: DeckAuditDimension
  severity: DeckAuditSeverity
  slideIndex?: number
  slideId?: string
  message: string
  fix: string
}

export interface DeckAuditReport {
  score: number
  verdict: 'good' | 'polish' | 'needs-work'
  /** 三维分项得分，便于 Agent 定位短板。 */
  dimensions: Record<DeckAuditDimension, number>
  summary: string
  issueCount: number
  truncated: boolean
  issues: DeckAuditIssue[]
  /** 来源可追溯性：事实页数、其中有出处的页数、研究条目数。 */
  coverage?: {
    factualPages: number
    sourcedPages: number
    researchCount: number
    unsourcedNumbers: string[]
  }
}

const MAX_ISSUES = 12
const SPARSE_LAYOUTS = new Set(['cover', 'section', 'closing', 'quote', 'blank', 'image-cover', 'agenda'])
const CONTENT_TEXT_ROLE = /^(?:title|subtitle|quote|stat-value|stat-label|body(?:-(?:left|right|\d+))?)$/

const FIX_BY_CODE: Record<string, string> = {
  TEXT_OVERFLOW: '缩短文字、减少要点或调大文本框；放不下就拆到下一页',
  OUT_OF_SLIDE: '把元素移回页面安全区（离边缘至少 64px）',
  OFF_SLIDE: '把元素移回页面内或删除',
  OVERLAP: '移开重叠的文字块，一页只保留一个阅读动线',
  LOW_CONTRAST: '换更亮的前景或更深的底色，对比度至少 4.5:1',
  SMALL_TEXT: '正文至少 16px，优先删字而不是把字号缩小',
  TEXT_TIGHT: '给文字框留出余量，或把标题/要点压短；导出字体替换会略微加宽',
  CHART_LABEL_TRUNCATED: '图表分类/图例压到 8 字以内，完整名称放正文或备注',
  COPY_CLICHE: '删掉套话，换成具体数字、事实或来源',
  COPY_AI_TONE: '去掉模板腔句式，用一句直白的话说结论',
  COPY_TOPIC_TITLE: '标题改成结论：写「谁 + 发生了什么 + 多少」，不要写「…分析/…情况」',
  COPY_DASH_RHETORIC: '少用破折号排比，改写成一句陈述',
  COPY_TOO_MANY_BULLETS: '一页最多 3 条要点，其余拆页或放进备注',
  COPY_BULLET_TOO_LONG: '每条要点压到 22 字以内',
  COPY_TITLE_TOO_LONG: '标题压到 14 字以内，直接写结论',
  COPY_TITLE_TRAILING_PUNCT: '标题结尾去标点',
  LAYOUT: '按版式提醒处理缺图或超槽内容',
  NO_COVER: '第一页用 cover 或 image-cover，先把主题和范围说清楚',
  NO_CLOSING: '最后补一页 closing：结论、下一步或致谢，别让演示戛然而止',
  NO_SECTION_BREAK: '内容超过 6 页时用 section 分章节，让观众知道讲到哪了',
  TITLE_REPEAT: '两页标题几乎一样；合并内容或把其中一页改成递进的下一个论点',
  NUMBER_NEEDS_SOURCE: '把该数字的出处补进 add_research（结论里要有同一个数字），或删掉它',
  RESEARCH_LINK: '先取证再写：用 web_search / web_fetch 拿到可引用的结论，再用 add_research 记下出处',
  RESEARCH_THIN: '再补一两条不同角度的证据，别让整份演示只有一个来源撑着',
}

const DIMENSION_BY_CODE: Record<string, DeckAuditDimension> = {
  TEXT_OVERFLOW: 'design',
  OUT_OF_SLIDE: 'design',
  OFF_SLIDE: 'design',
  OVERLAP: 'design',
  LOW_CONTRAST: 'design',
  SMALL_TEXT: 'design',
  TEXT_TIGHT: 'design',
  CHART_LABEL_TRUNCATED: 'design',
  COPY_CLICHE: 'content',
  COPY_AI_TONE: 'content',
  COPY_TOPIC_TITLE: 'content',
  COPY_DASH_RHETORIC: 'content',
  COPY_TOO_MANY_BULLETS: 'content',
  COPY_BULLET_TOO_LONG: 'content',
  COPY_TITLE_TOO_LONG: 'content',
  COPY_TITLE_TRAILING_PUNCT: 'content',
  LAYOUT: 'design',
  TEXT_HEAVY: 'content',
  TEXT_ONLY: 'design',
  SMALL_BODY: 'design',
  TOP_HEAVY: 'design',
  NO_VISUAL_MEDIA: 'design',
  LAYOUT_MONOTONY: 'coherence',
  NO_COVER: 'coherence',
  NO_CLOSING: 'coherence',
  NO_SECTION_BREAK: 'coherence',
  TITLE_REPEAT: 'coherence',
  NUMBER_NEEDS_SOURCE: 'content',
  RESEARCH_LINK: 'content',
  RESEARCH_THIN: 'content',
}

function dimensionOf(code: string): DeckAuditDimension {
  return DIMENSION_BY_CODE[code] ?? 'design'
}

const TIP_CODES = new Set(['CHART_LABEL_TRUNCATED', 'COPY_TITLE_TRAILING_PUNCT', 'TEXT_TIGHT', 'TOP_HEAVY'])

function visibleElements(slide: DeckSlide): DeckElement[] {
  return slide.elements.filter((element) => element.hidden !== true)
}

function isContentSlide(slide: DeckSlide): boolean {
  return !SPARSE_LAYOUTS.has(slide.layout)
}

function hasVisualAnchor(slide: DeckSlide): boolean {
  if (slide.layout === 'stats' || slide.layout.startsWith('image-')) return true
  return slide.elements.some((element) => (
    element.hidden !== true && (element.type === 'image' || element.type === 'chart' || element.type === 'table')
  ))
}

function slideBodyChars(slide: DeckSlide): number {
  return visibleElements(slide)
    .filter((element): element is Extract<DeckElement, { type: 'text' }> => (
      element.type === 'text'
      && CONTENT_TEXT_ROLE.test(element.role ?? element.name ?? '')
      && element.text.trim().length > 0
    ))
    .reduce((sum, element) => sum + element.text.replace(/\s+/g, '').length, 0)
}

function minContentFontSize(slide: DeckSlide): number | null {
  let min: number | null = null
  for (const element of visibleElements(slide)) {
    if (element.type !== 'text' || !element.text.trim()) continue
    const role = element.role ?? ''
    if (!CONTENT_TEXT_ROLE.test(role)) continue
    if (role === 'stat-value' || role === 'title') continue
    min = min === null ? element.fontSize : Math.min(min, element.fontSize)
  }
  return min
}

function contentBottom(slide: DeckSlide): number | null {
  let bottom: number | null = null
  for (const element of visibleElements(slide)) {
    const isContent = (element.type === 'text' && element.text.trim().length > 0)
      || element.type === 'image'
      || element.type === 'table'
      || element.type === 'chart'
      || (element.type === 'shape' && element.role === 'card')
    if (!isContent) continue
    const edge = element.y + element.height
    bottom = bottom === null ? edge : Math.max(bottom, edge)
  }
  return bottom
}

/** 做一次设计体检；报告是只读的，可直接放进 deck_read / deck_export 结果。 */
export function auditDeck(deck: DeckDoc): DeckAuditReport {
  const allIssues: DeckAuditIssue[] = []
  const seen = new Set<string>()
  const push = (issue: Omit<DeckAuditIssue, 'dimension'>): void => {
    const key = `${issue.code}|${issue.slideIndex ?? 'deck'}|${issue.slideId ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    allIssues.push({ ...issue, dimension: dimensionOf(issue.code) })
  }

  const preflight = preflightDeck(deck)
  for (const item of preflight.issues) {
    const severity: DeckAuditSeverity = item.severity === 'block'
      ? 'high'
      : TIP_CODES.has(item.code) ? 'tip' : 'medium'
    push({
      code: item.code,
      severity,
      slideIndex: item.slideIndex,
      slideId: item.slideId,
      message: `第 ${item.slideIndex + 1} 页：${item.message}`,
      fix: FIX_BY_CODE[item.code] ?? '按提示修正后重新用 deck_read 复查',
    })
  }

  const { height: H } = deckStageSize(deck.aspect)
  const contentSlides = deck.slides.filter(isContentSlide)
  const deckHasVisual = deck.slides.some(hasVisualAnchor)

  deck.slides.forEach((slide, slideIndex) => {
    const label = slideTitle(slide) || `第 ${slideIndex + 1} 页`
    const chars = slideBodyChars(slide)
    const bullets = extractSlideBulletLines(slide)
    const visual = hasVisualAnchor(slide)
    if (isContentSlide(slide)) {
      if (bullets.length > 3 || chars > 180) {
        push({
          code: 'TEXT_HEAVY',
          severity: 'medium',
          slideIndex,
          slideId: slide.id,
          message: `第 ${slideIndex + 1} 页「${label}」文字偏多（${bullets.length} 条要点 / ${chars} 字），像讲稿而不是幻灯片`,
          fix: '压成最多 3 条、每条不超过 22 字；其余拆页或放进备注',
        })
      }
      if (deckHasVisual && !visual && chars > 40) {
        push({
          code: 'TEXT_ONLY',
          severity: 'tip',
          slideIndex,
          slideId: slide.id,
          message: `第 ${slideIndex + 1} 页「${label}」只有文字卡片，缺少视觉锚点`,
          fix: '能换图表或关键数字就用 chart/stats；有图用 image-right/left/cover，一页给一个视觉焦点',
        })
      }
    }
    const minFont = minContentFontSize(slide)
    if (minFont !== null && minFont < 16) {
      push({
        code: 'SMALL_BODY',
        severity: 'medium',
        slideIndex,
        slideId: slide.id,
        message: `第 ${slideIndex + 1} 页「${label}」正文最小字号 ${Math.round(minFont)}px，投影会看不清`,
        fix: '正文至少 16px，优先删字而不是把字号缩小',
      })
    }
    if (isContentSlide(slide)) {
      const bottom = contentBottom(slide)
      if (bottom !== null && bottom < H * 0.58) {
        push({
          code: 'TOP_HEAVY',
          severity: 'tip',
          slideIndex,
          slideId: slide.id,
          message: `第 ${slideIndex + 1} 页「${label}」内容集中在顶部，下方大片留白`,
          fix: '把内容垂直居中、放大字号层级，或补一个图表/图片/关键数字',
        })
      }
    }
  })

  // 连续 3 页以上同一版式：节奏单调，观众容易疲劳。
  for (let start = 0; start < deck.slides.length; ) {
    const layout = deck.slides[start]!.layout
    let end = start + 1
    while (end < deck.slides.length && deck.slides[end]!.layout === layout) end += 1
    if (end - start >= 3 && layout !== 'blank') {
      const first = deck.slides[start]!
      push({
        code: 'LAYOUT_MONOTONY',
        severity: 'medium',
        slideIndex: start,
        slideId: first.id,
        message: `第 ${start + 1}-${end} 页连续 ${end - start} 页使用「${layout}」版式，节奏单调`,
        fix: '穿插章节页、图文页、图表页或关键数字页，每 2-3 页换一种版式',
      })
    }
    start = end
  }

  // 叙事结构（Coherence）：开场、章节、收尾与标题重复，借鉴 PPTAgent 的整份连贯评估。
  const total = deck.slides.length
  const layoutOf = (index: number): string => deck.slides[index]!.layout
  if (total >= 2 && layoutOf(0) !== 'cover' && layoutOf(0) !== 'image-cover') {
    push({
      code: 'NO_COVER',
      severity: 'tip',
      slideIndex: 0,
      slideId: deck.slides[0]!.id,
      message: '第 1 页不是封面，开场缺少主题与范围',
      fix: FIX_BY_CODE.NO_COVER!,
    })
  }
  if (total >= 4 && !deck.slides.some((slide) => slide.layout === 'closing')) {
    push({
      code: 'NO_CLOSING',
      severity: 'medium',
      message: `全篇 ${total} 页没有结尾页，演示会在内容页突然结束`,
      fix: FIX_BY_CODE.NO_CLOSING!,
    })
  }
  if (total >= 8 && !deck.slides.some((slide) => slide.layout === 'section')) {
    push({
      code: 'NO_SECTION_BREAK',
      severity: 'medium',
      message: `全篇 ${total} 页没有章节过渡页，长演示缺少导航`,
      fix: FIX_BY_CODE.NO_SECTION_BREAK!,
    })
  }
  const normalizedTitles = new Map<string, number>()
  deck.slides.forEach((slide, slideIndex) => {
    if (!isContentSlide(slide)) return
    const title = slideTitle(slide).replace(/\s+/g, '')
    if (title.length < 2) return
    const previous = normalizedTitles.get(title)
    if (previous !== undefined) {
      push({
        code: 'TITLE_REPEAT',
        severity: 'medium',
        slideIndex,
        slideId: slide.id,
        message: `第 ${previous + 1} 页与第 ${slideIndex + 1} 页标题重复「${title}」`,
        fix: FIX_BY_CODE.TITLE_REPEAT!,
      })
    } else {
      normalizedTitles.set(title, slideIndex)
    }
  })

  if (contentSlides.length > 0 && !deckHasVisual) {
    push({
      code: 'NO_VISUAL_MEDIA',
      severity: contentSlides.length > 1 ? 'medium' : 'tip',
      message: '全篇没有图片、图表或关键数字，图文并茂感不足',
      fix: '核心结论页用 chart/table 或 stats 关键数字，有图片时用 image-right/left/cover',
    })
  }

  // 验收判据：页面上的数据能不能对到研究记录里（有没有出处）。
  const rubric = evaluateDeckRubric(deck, deck.runbook)
  for (const finding of rubric.findings) {
    push({
      code: finding.code,
      severity: finding.level === 'blocker' ? 'high' : 'medium',
      ...(finding.slideIndex !== undefined ? { slideIndex: finding.slideIndex } : {}),
      ...(finding.slideId ? { slideId: finding.slideId } : {}),
      message: finding.message,
      fix: finding.fix,
    })
  }

  const rank: Record<DeckAuditSeverity, number> = { high: 0, medium: 1, tip: 2 }
  allIssues.sort((a, b) => (
    rank[a.severity] - rank[b.severity]
    || (a.slideIndex ?? -1) - (b.slideIndex ?? -1)
  ))
  const penalty = (issue: DeckAuditIssue): number => (
    issue.severity === 'high' ? 15 : issue.severity === 'medium' ? 7 : 2
  )
  const dimensionScore = (dimension: DeckAuditDimension): number => Math.max(
    0,
    100 - allIssues.filter((issue) => issue.dimension === dimension).reduce((sum, issue) => sum + penalty(issue), 0),
  )
  const dimensions: Record<DeckAuditDimension, number> = {
    content: dimensionScore('content'),
    design: dimensionScore('design'),
    coherence: dimensionScore('coherence'),
  }
  // PPTEval 三维等权：内容决定可信度，设计决定可读性，连贯决定叙事是否成立。
  const score = Math.round((dimensions.content + dimensions.design + dimensions.coherence) / 3)
  const high = allIssues.filter((issue) => issue.severity === 'high').length
  const medium = allIssues.filter((issue) => issue.severity === 'medium').length
  const tips = allIssues.filter((issue) => issue.severity === 'tip').length
  const coverageNote = rubric.coverage.factualPages > 0
    ? `；事实页来源覆盖 ${rubric.coverage.sourcedPages}/${rubric.coverage.factualPages}`
    : ''
  const summary = (allIssues.length === 0
    ? `设计体检 ${score} 分（内容 ${dimensions.content} / 设计 ${dimensions.design} / 连贯 ${dimensions.coherence}）：${deck.slides.length} 页没有明显问题`
    : `设计体检 ${score} 分（内容 ${dimensions.content} / 设计 ${dimensions.design} / 连贯 ${dimensions.coherence}）：${high} 项必改、${medium} 项建议优化、${tips} 条提示`)
    + coverageNote
  return {
    score,
    verdict: high > 0 ? 'needs-work' : score >= 85 ? 'good' : score >= 65 ? 'polish' : 'needs-work',
    dimensions,
    summary,
    issueCount: allIssues.length,
    truncated: allIssues.length > MAX_ISSUES,
    issues: allIssues.slice(0, MAX_ISSUES),
    coverage: rubric.coverage,
  }
}
