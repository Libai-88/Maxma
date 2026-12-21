/**
 * 模板运行时：把内置模板的结构页转换成可编辑的 DeckSlide。
 *
 * 模板元素只有结构（几何 + 语义色 + 占位文本），转换时按当前主题解析颜色、
 * 生成稳定 ID，并允许调用方覆盖标题/正文等文本。转换结果是普通 DeckElement，
 * 之后与用户手绘的元素完全同权：可拖拽、可改色、可导出。
 */
import type { DeckAspect, DeckElement, DeckSlide, DeckTheme, DeckThemeId } from '@/types/deck'
import type {
  DeckTemplateElement,
  DeckTemplatePack,
  DeckTemplatePage,
  DeckTemplateSummary,
} from '@/types/deckTemplate'
import { deckTheme } from './deckThemes'
import { resolveDeckToken } from './deckTokens'
import { deckStageSize } from './deckLayouts'

import presentationCore from './deckTemplates/presentation_core.json'
import presentationCore43 from './deckTemplates/presentation_core_43.json'
import reportCore from './deckTemplates/report_core.json'

/** 随包分发的模板包。生成物见 scripts/gen-deck-templates.mjs。 */
export const DECK_TEMPLATE_PACKS: readonly DeckTemplatePack[] = [
  reportCore,
  presentationCore,
  presentationCore43,
] as unknown as DeckTemplatePack[]

const PACK_BY_ID = new Map(DECK_TEMPLATE_PACKS.map((pack) => [pack.id, pack]))

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
}

export function deckTemplatePack(packId: unknown): DeckTemplatePack | null {
  return PACK_BY_ID.get(typeof packId === 'string' ? packId : '') ?? null
}

export function isDeckTemplatePackId(value: unknown): value is string {
  return typeof value === 'string' && PACK_BY_ID.has(value)
}

/** 模板页按原画布比例换算到目标比例；比例不同时按宽度铺满并纵向居中。 */
function fitScale(source: '16:9' | '4:3', target: DeckAspect): { scale: number; offsetY: number } {
  const stage = deckStageSize(target)
  const sourceWidth = 1280
  const sourceHeight = source === '4:3' ? 960 : 720
  const scale = stage.width / sourceWidth
  const scaledHeight = sourceHeight * scale
  return { scale, offsetY: Math.max(0, (stage.height - scaledHeight) / 2) }
}

function convertElement(
  element: DeckTemplateElement,
  theme: DeckTheme,
  scale: number,
  offsetY: number,
): DeckElement | null {
  const base = {
    id: newId('el'),
    x: Math.round(element.x * scale * 100) / 100,
    y: Math.round((element.y * scale + offsetY) * 100) / 100,
    width: Math.round(element.width * scale * 100) / 100,
    height: Math.round(element.height * scale * 100) / 100,
    rotation: 0,
    opacity: 1,
  }
  if (element.type === 'shape') {
    return {
      ...base,
      type: 'shape',
      name: '版式装饰',
      role: element.role,
      shape: element.shape,
      fill: resolveDeckToken(element.fill, theme),
      stroke: resolveDeckToken(element.stroke, theme),
      strokeWidth: element.strokeWidth,
      ...(element.radius ? { radius: Math.round(element.radius * scale * 100) / 100 } : {}),
    }
  }
  if (element.type === 'image') {
    return {
      ...base,
      type: 'image',
      name: element.name,
      role: element.role,
      src: element.src,
      alt: element.alt,
      fit: element.fit,
    }
  }
  return {
    ...base,
    type: 'text',
    name: element.name,
    role: element.role,
    text: element.text,
    fontSize: Math.max(8, Math.round(element.fontSize * scale * 10) / 10),
    fontWeight: element.fontWeight,
    fontFamily: element.fontFamily,
    color: resolveDeckToken(element.color, theme),
    align: element.align,
    valign: element.valign,
    lineHeight: element.lineHeight,
    letterSpacing: element.letterSpacing,
  }
}

/** 模板页里可被标题/正文覆盖的文本角色。 */
const OVERRIDABLE_ROLES = new Set(['title', 'subtitle', 'body'])

/**
 * 把模板页转换成幻灯片。
 *
 * `texts` 按顺序覆盖 title / subtitle / body 三类文本槽：给了 title 就换掉标题，
 * 给了 bullets 就按行填进 body 槽（多个 body 槽时均分）。没给的槽保留占位文案，
 * 用户点一下就能改。
 */
export function slideFromTemplate(
  page: DeckTemplatePage,
  options: {
    aspect: DeckAspect
    themeId: DeckThemeId
    sourceAspect?: '16:9' | '4:3'
    title?: string
    subtitle?: string
    bullets?: string[]
    notes?: string
  },
): DeckSlide {
  const theme = deckTheme(options.themeId)
  const { scale, offsetY } = fitScale(options.sourceAspect ?? '16:9', options.aspect)
  const elements = page.elements
    .map((element) => convertElement(element, theme, scale, offsetY))
    .filter((element): element is DeckElement => element !== null)

  const bullets = (options.bullets ?? []).map((line) => line.trim()).filter(Boolean)
  const bodySlots = elements.filter((element) => element.type === 'text' && element.role === 'body')
  const perSlot = bodySlots.length > 0 ? Math.ceil(bullets.length / bodySlots.length) : 0
  let bodyCursor = 0

  for (const element of elements) {
    if (element.type !== 'text' || !element.role || !OVERRIDABLE_ROLES.has(element.role)) continue
    if (element.role === 'title' && options.title) {
      element.text = options.title
      continue
    }
    if (element.role === 'subtitle' && options.subtitle) {
      element.text = options.subtitle
      continue
    }
    if (element.role === 'body' && bullets.length > 0 && bodyCursor < bullets.length) {
      const slice = bullets.slice(bodyCursor, bodyCursor + perSlot)
      bodyCursor += perSlot
      element.text = slice.map((line) => `• ${line}`).join('\n')
    }
  }

  return {
    id: newId('slide'),
    layout: page.layout,
    background: resolveDeckToken(page.background, theme),
    elements,
    notes: options.notes ?? '',
  }
}

/** 画廊用的模板摘要，预览页已按包默认主题解析。 */
export function deckTemplateSummaries(): DeckTemplateSummary[] {
  return DECK_TEMPLATE_PACKS.map((pack) => {
    const cover = pack.pages.find((page) => page.role === 'cover') ?? pack.pages[0]!
    const theme = deckTheme(pack.themeId)
    const { scale } = fitScale(pack.aspect, pack.aspect)
    const preview: DeckTemplatePage = {
      ...cover,
      background: resolveDeckToken(cover.background, theme),
      elements: cover.elements.map((element) => {
        if (element.type === 'text') return { ...element, color: resolveDeckToken(element.color, theme) }
        if (element.type === 'shape') {
          return {
            ...element,
            fill: resolveDeckToken(element.fill, theme),
            stroke: resolveDeckToken(element.stroke, theme),
            ...(element.radius ? { radius: element.radius * scale } : {}),
          }
        }
        return element
      }),
    }
    return {
      id: pack.id,
      name: pack.name,
      summary: pack.summary,
      aspect: pack.aspect,
      themeId: pack.themeId,
      pageCount: pack.pages.length,
      source: pack.source,
      preview,
    }
  })
}

/** 模板页列表（含角色），供画廊里按用途分组。 */
export function deckTemplatePages(packId: string): DeckTemplatePage[] {
  return deckTemplatePack(packId)?.pages ?? []
}
