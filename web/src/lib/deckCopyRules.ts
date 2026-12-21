/**
 * 演示文案规矩：字数预算、套话与破折号排比检测。
 *
 * 版面再整齐，满页「赋能 / 闭环 / 抓手」和破折号排比仍然一眼是 AI 写的。
 * 这里给出可度量的预算（按视觉字数计：一个汉字 1，5 个拉丁字符约 1）
 * 与套话、排比、标题标点的检查；生成时作为工具返回里的提醒，导出前作为
 * 预检提醒，不阻断用户自己的文字。
 */
import type { DeckDoc } from '@/types/deck'

export const DECK_COPY_BUDGET = {
  /** 标题视觉字数上限。 */
  titleUnits: 14,
  /** 副标题视觉字数上限。 */
  subtitleUnits: 28,
  /** 每页建议要点条数。 */
  bulletsPerSlide: 3,
  /** 单条要点视觉字数上限。 */
  bulletUnits: 22,
} as const

export type DeckCopyField = 'title' | 'subtitle' | 'bullets' | 'quote'

export interface DeckCopyIssue {
  code: 'TITLE_TOO_LONG' | 'TITLE_TRAILING_PUNCT' | 'TOO_MANY_BULLETS' | 'BULLET_TOO_LONG' | 'CLICHE' | 'DASH_RHETORIC'
  field: DeckCopyField
  index?: number
  message: string
  excerpt: string
}

function isWideCode(code: number): boolean {
  return (
    code >= 0x1100 && (
      (code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
    )
  )
}

/** 视觉字数：全角 1，拉丁/数字每 5 个约合 1 字，空白不计。 */
export function copyUnits(text: string): number {
  let wide = 0
  let narrow = 0
  for (const ch of String(text ?? '')) {
    const code = ch.codePointAt(0) ?? 0
    if (/\s/.test(ch)) continue
    if (isWideCode(code)) wide += 1
    else narrow += 1
  }
  return wide + Math.ceil(narrow / 5)
}

/** 常见空洞套话：命中即提醒换成具体事实、数字或来源。 */
const CLICHE_PATTERN = /赋能|闭环|抓手|全面提升|深度融合|智能化转型|全方位|多维度|生态化|矩阵式|打通|壁垒|提质增效|降本增效|颠覆式|革新|重塑|新范式|一站式|无缝衔接/g

/** 破折号排比：「——」堆出来的解释腔。 */
const DASH_PATTERN = /——|—{2,}/g

/** 标题结尾标点。 */
const TITLE_TRAILING_PUNCT = /[\u3002\uff01\uff1f\uff1b\uff0c\u3001.!?;,]\s*$/

function excerptOf(text: string, max = 24): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

function clicheHits(text: string): string[] {
  const hits = new Set<string>()
  CLICHE_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CLICHE_PATTERN.exec(text)) !== null) {
    hits.add(match[0])
  }
  return [...hits]
}

function lintText(text: string, field: DeckCopyField, issues: DeckCopyIssue[], index?: number): void {
  if (!text.trim()) return
  const hits = clicheHits(text)
  if (hits.length > 0) {
    issues.push({
      code: 'CLICHE',
      field,
      ...(index !== undefined ? { index } : {}),
      message: `出现套话「${hits.join('、')}」，换成具体事实、数字或来源`,
      excerpt: excerptOf(text),
    })
  }
  const dash = text.match(DASH_PATTERN)
  if (dash && dash.length > 0) {
    issues.push({
      code: 'DASH_RHETORIC',
      field,
      ...(index !== undefined ? { index } : {}),
      message: '破折号排比读起来像模板句，改成一句直白的陈述',
      excerpt: excerptOf(text),
    })
  }
}

export interface DeckCopyInput {
  title?: string
  subtitle?: string
  bullets?: string[]
  quote?: string
}

/** 检查一页的文案；返回空数组表示符合预算。 */
export function lintSlideCopy(input: DeckCopyInput): DeckCopyIssue[] {
  const issues: DeckCopyIssue[] = []
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const subtitle = typeof input.subtitle === 'string' ? input.subtitle.trim() : ''
  const quote = typeof input.quote === 'string' ? input.quote.trim() : ''
  const bullets = (Array.isArray(input.bullets) ? input.bullets : [])
    .map((line) => (typeof line === 'string' ? line.trim() : ''))
    .filter(Boolean)

  if (title) {
    if (copyUnits(title) > DECK_COPY_BUDGET.titleUnits) {
      issues.push({
        code: 'TITLE_TOO_LONG',
        field: 'title',
        message: `标题 ${copyUnits(title)} 字，超过 ${DECK_COPY_BUDGET.titleUnits} 字预算（一页只讲一件事）`,
        excerpt: excerptOf(title),
      })
    }
    if (TITLE_TRAILING_PUNCT.test(title)) {
      issues.push({
        code: 'TITLE_TRAILING_PUNCT',
        field: 'title',
        message: '标题结尾不带标点',
        excerpt: excerptOf(title),
      })
    }
    lintText(title, 'title', issues)
  }
  if (subtitle) {
    if (copyUnits(subtitle) > DECK_COPY_BUDGET.subtitleUnits) {
      issues.push({
        code: 'TITLE_TOO_LONG',
        field: 'subtitle',
        message: `副标题 ${copyUnits(subtitle)} 字，超过 ${DECK_COPY_BUDGET.subtitleUnits} 字预算`,
        excerpt: excerptOf(subtitle),
      })
    }
    lintText(subtitle, 'subtitle', issues)
  }
  if (bullets.length > DECK_COPY_BUDGET.bulletsPerSlide) {
    issues.push({
      code: 'TOO_MANY_BULLETS',
      field: 'bullets',
      message: `本页 ${bullets.length} 条要点，建议不超过 ${DECK_COPY_BUDGET.bulletsPerSlide} 条（多出的拆到下一页）`,
      excerpt: excerptOf(bullets.slice(DECK_COPY_BUDGET.bulletsPerSlide).join(' / ')),
    })
  }
  bullets.forEach((bullet, index) => {
    if (copyUnits(bullet) > DECK_COPY_BUDGET.bulletUnits) {
      issues.push({
        code: 'BULLET_TOO_LONG',
        field: 'bullets',
        index,
        message: `第 ${index + 1} 条要点 ${copyUnits(bullet)} 字，超过 ${DECK_COPY_BUDGET.bulletUnits} 字预算`,
        excerpt: excerptOf(bullet),
      })
    }
    lintText(bullet, 'bullets', issues, index)
  })
  if (quote) lintText(quote, 'quote', issues)
  return issues
}

/** 把检查结果压成一行，附在工具返回的 messages 里给模型看。 */
export function formatCopyIssues(issues: DeckCopyIssue[]): string[] {
  return issues.map((issue) => `文案提醒：${issue.message}（${issue.excerpt}）`)
}

/** 扫描整份演示文稿的文字，供预检展示。 */
export function lintDeckCopy(deck: DeckDoc): Array<DeckCopyIssue & { slideIndex: number; slideId: string }> {
  const out: Array<DeckCopyIssue & { slideIndex: number; slideId: string }> = []
  deck.slides.forEach((slide, slideIndex) => {
    const textOf = (role: string): string => {
      const found = slide.elements.find((element) => element.type === 'text' && element.role === role)
      return found && found.type === 'text' ? found.text : ''
    }
    const bulletLines = ['body', 'body-left', 'body-right'].flatMap((role) => (
      textOf(role).split('\n')
        .map((line) => line.replace(/^•\s*/, '').trim())
        .filter(Boolean)
    ))
    const issues = lintSlideCopy({
      title: textOf('title'),
      subtitle: textOf('subtitle'),
      bullets: bulletLines,
      quote: textOf('quote'),
    })
    for (const issue of issues) out.push({ ...issue, slideIndex, slideId: slide.id })
  })
  return out
}
