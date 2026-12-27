/**
 * 验收判据：把「这份演示能不能交付」写成能算的几条。
 *
 * 体检（deckAudit）判断的是几何与文案体面——有没有溢出、有没有套话；
 * 它回答不了「这个数字是哪来的」。模型没有验收判据时只能两选一：不停问人，
 * 或者自己宣布完成。这里的四条让「够不够好」变成可判定的事实：
 *
 *   - NUMBER_NEEDS_SOURCE：页面上的数据必须能在研究记录里找到出处
 *   - RESEARCH_LINK：事实页的来源覆盖率（研究条目数与覆盖比例）
 *   - 版式节奏与视觉锚点：沿用体检已有的 LAYOUT_MONOTONY / NO_VISUAL_MEDIA
 *   - 文案预算：沿用体检已有的 TEXT_HEAVY / COPY_*
 *
 * 判据是**有条件的**：没有研究记录（快速模式，或用户确认跳过研究）时，
 * 来源类判据只作提示，不拦导出——否则「用户同意不查资料的内部快稿」会被判死。
 */
import type { DeckDoc, DeckElement, DeckSlide } from '@/types/deck'
import type { RunbookState } from './runbook'
import { slideTitle } from './deckLayouts'

export type RubricLevel = 'blocker' | 'warning'

export interface RubricFinding {
  code: 'NUMBER_NEEDS_SOURCE' | 'RESEARCH_LINK' | 'RESEARCH_THIN'
  level: RubricLevel
  slideIndex?: number
  slideId?: string
  message: string
  fix: string
}

export interface RubricCoverage {
  /** 含数据的事实页数 / 其中全部数字都有出处的页数。 */
  factualPages: number
  sourcedPages: number
  researchCount: number
  /** 页面出现但研究记录里找不到的数字（去重）。 */
  unsourcedNumbers: string[]
}

export interface RubricReport {
  findings: RubricFinding[]
  blockers: RubricFinding[]
  coverage: RubricCoverage
}

/** 这几条判据的 blocker 会挡住导出：它们决定内容能不能交付，不只是好不好看。 */
export const EXPORT_RUBRIC_CODES = new Set<RubricFinding['code']>(['NUMBER_NEEDS_SOURCE', 'RESEARCH_LINK'])

export interface RubricExportBlocker {
  code: string
  stage: 'review'
  message: string
}

/**
 * 从体检报告里挑出挡住导出的判据问题。
 * 面板导出前与后端无面板执行共用同一份筛选，两边不会各筛各的。
 */
export function exportRubricBlockers(
  issues: ReadonlyArray<{ severity: string; code: string; message: string; fix: string }>,
): RubricExportBlocker[] {
  return issues
    .filter((issue) => issue.severity === 'high' && EXPORT_RUBRIC_CODES.has(issue.code as RubricFinding['code']))
    .slice(0, 4)
    .map((issue) => ({ code: issue.code, stage: 'review' as const, message: `${issue.message}——${issue.fix}` }))
}

/** 只有可交付（引导模式且有研究记录）时才把来源类判据当阻断。 */
const SPARSE_LAYOUTS = new Set(['cover', 'section', 'closing', 'quote', 'blank', 'image-cover', 'agenda'])

/** 数字后面紧跟的单位：带这些单位的数字一律算「数据」，必须能对上出处。 */
const CLAIM_UNIT_AFTER = /^\s*(?:%|％|倍|个百分点|pct|亿|万|千万|百万|千|百|元|美元|块|人|家|小时|分钟|GB|MB|KB|TB)/i

/** 数字前面是这些词时不算数据（序号、页码、章节号）。 */
const ORDINAL_BEFORE = /(?:第|No\.?|#|编号|页|条|项|节)\s*$/i

/**
 * 从一段文字里提取「当成数据来引用的数字」，归一化后返回。
 *
 * 判定规则：带百分号/量级单位的一律算；不带单位的只有 ≥100 才算（"二位数"多为序号或计数），
 * 并排除 1990–2100 的整数（那是年份，不是数据）。
 */
export function extractClaimNumbers(text: string): string[] {
  const out: string[] = []
  if (!text) return out
  const re = /\d[\d,]*(?:\.\d+)?/g
  let match: RegExpExecArray | null = re.exec(text)
  while (match) {
    const raw = match[0]
    const before = text.slice(Math.max(0, match.index - 6), match.index)
    const after = text.slice(match.index + raw.length)
    const value = Number(raw.replace(/,/g, ''))
    if (Number.isFinite(value) && !ORDINAL_BEFORE.test(before)) {
      const withUnit = CLAIM_UNIT_AFTER.test(after)
      const isYear = Number.isInteger(value) && value >= 1990 && value <= 2100
      if (withUnit || (value >= 100 && !isYear)) {
        const normalized = normalizeNumber(raw)
        if (normalized) out.push(normalized)
      }
    }
    match = re.exec(text)
  }
  return out
}

export function normalizeNumber(raw: string): string {
  const cleaned = raw.replace(/,/g, '').trim()
  if (!cleaned) return ''
  const [intPart = '', decimalPart] = cleaned.split('.')
  const trimmedInt = intPart.replace(/^0+(?=\d)/, '')
  const fraction = decimalPart?.replace(/0+$/, '') ?? ''
  return fraction ? `${trimmedInt}.${fraction}` : trimmedInt
}

function visible(slide: DeckSlide): DeckElement[] {
  return slide.elements.filter((element) => element.hidden !== true)
}

function isContentSlide(slide: DeckSlide): boolean {
  return !SPARSE_LAYOUTS.has(slide.layout)
}

/** 页面上以文本形态出现的内容：标题、要点、关键数字、表格单元。 */
function slideTexts(slide: DeckSlide): string[] {
  const texts: string[] = []
  for (const element of visible(slide)) {
    if (element.type === 'text' && element.text.trim()) texts.push(element.text)
    else if (element.type === 'table') {
      for (const row of element.rows) texts.push(row.join(' '))
    }
  }
  const title = slideTitle(slide)
  if (title) texts.push(title)
  return texts
}

function slideNumbers(slide: DeckSlide): string[] {
  const seen = new Set<string>()
  for (const text of slideTexts(slide)) {
    for (const number of extractClaimNumbers(text)) seen.add(number)
  }
  return [...seen]
}

export function evaluateDeckRubric(deck: DeckDoc, runbook?: RunbookState): RubricReport {
  const research = runbook?.research ?? []
  const provided = new Set<string>()
  for (const item of research) {
    for (const number of extractClaimNumbers(`${item.question} ${item.finding}`)) provided.add(number)
  }
  // 有研究记录才算「可交付」：否则来源类问题只提醒，不拦导出。
  const deliverable = research.length > 0 && runbook?.mode !== 'fast'
  const level = (isBlocker: boolean): RubricLevel => (isBlocker && deliverable ? 'blocker' : 'warning')

  const findings: RubricFinding[] = []
  const perSlideFindings: RubricFinding[] = []
  const unsourcedNumbers = new Set<string>()
  let factualPages = 0
  let sourcedPages = 0

  deck.slides.forEach((slide, slideIndex) => {
    if (!isContentSlide(slide)) return
    const numbers = slideNumbers(slide)
    if (numbers.length === 0) return
    factualPages += 1
    const local = new Set(visible(slide).flatMap(({ evidence }) => evidence?.flatMap(({ excerpt }) => extractClaimNumbers(excerpt)) ?? []))
    const missing = numbers.filter((number) => !provided.has(number) && !local.has(number))
    if (missing.length === 0) {
      sourcedPages += 1
      return
    }
    for (const number of missing) unsourcedNumbers.add(number)
    const label = slideTitle(slide) || `第 ${slideIndex + 1} 页`
    perSlideFindings.push({
      code: 'NUMBER_NEEDS_SOURCE',
      level: level(true),
      slideIndex,
      slideId: slide.id,
      message: `第 ${slideIndex + 1} 页「${label}」的数据在研究记录里找不到出处：${missing.slice(0, 4).join('、')}`,
      fix: research.length === 0
        ? '先检索取证并用 add_research 记下结论与来源（source 要能过来源核对）；或确认这些数字来自用户材料并写明“用户提供”'
        : '把对应数字的出处补进 add_research（结论里要有同一个数字），或删掉这个数字；不要为凑格式保留查不到出处的数据',
    })
  })

  // 逐页展开能指出是哪一页，但 10 页全缺出处时没必要写 10 条——前 3 页点名，其余合成一条。
  const MAX_PER_SLIDE_FINDINGS = 3
  findings.push(...perSlideFindings.slice(0, MAX_PER_SLIDE_FINDINGS))
  if (perSlideFindings.length > MAX_PER_SLIDE_FINDINGS) {
    const rest = perSlideFindings.slice(MAX_PER_SLIDE_FINDINGS)
    findings.push({
      code: 'NUMBER_NEEDS_SOURCE',
      level: level(true),
      message: `另有 ${rest.length} 页的数据同样找不到出处（第 ${rest.map((item) => (item.slideIndex ?? 0) + 1).join('、')} 页）`,
      fix: '逐页补出处或删掉数字；designReview.coverage.unsourcedNumbers 列出了全部对不上的数字',
    })
  }

  if (factualPages > sourcedPages && research.length === 0) {
    findings.push({
      code: 'RESEARCH_LINK',
      level: 'warning',
      message: `全篇 ${factualPages} 页含数据，但没有研究记录可供追溯`,
      fix: '用 web_search / web_fetch 取证并 add_research（带结论与来源），让页面上的数字有出处；用户确认不做研究的快稿可以忽略这条',
    })
  } else if (factualPages > 0 && sourcedPages / factualPages < 0.5) {
    findings.push({
      code: 'RESEARCH_LINK',
      level: level(true),
      message: `事实页来源覆盖率 ${Math.round((sourcedPages / factualPages) * 100)}%（${sourcedPages}/${factualPages} 页可追溯），低于一半`,
      fix: '先把关键数据补进研究记录并核对来源，再考虑删掉无出处的说法；数字对不上出处就是不可交付',
    })
  }
  if (deliverable && factualPages >= 2 && research.length < 2) {
    findings.push({
      code: 'RESEARCH_THIN',
      level: 'warning',
      message: `研究记录只有 ${research.length} 条，却要支撑 ${factualPages} 页数据`,
      fix: '再补一两条不同角度的证据（事实/案例/版式参考各一类），别让整份演示只有一个来源撑着',
    })
  }

  return {
    findings,
    blockers: findings.filter((item) => item.level === 'blocker'),
    coverage: {
      factualPages,
      sourcedPages,
      researchCount: research.length,
      unsourcedNumbers: [...unsourcedNumbers],
    },
  }
}
