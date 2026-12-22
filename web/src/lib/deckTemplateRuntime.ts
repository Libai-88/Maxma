/**
 * 模板运行时：把内置模板的结构页转换成可编辑的 DeckSlide。
 *
 * 模板元素只有结构（几何 + 语义色 + 占位文本），转换时按当前主题解析颜色、
 * 生成稳定 ID，并允许调用方覆盖标题/正文等文本。转换结果是普通 DeckElement，
 * 之后与用户手绘的元素完全同权：可拖拽、可改色、可导出。
 */
import type { DeckAspect, DeckElement, DeckSlide, DeckTextElement, DeckTheme, DeckThemeId } from '@/types/deck'
import type {
  DeckTemplateElement,
  DeckTemplatePack,
  DeckTemplatePage,
  DeckTemplateSummary,
} from '@/types/deckTemplate'
import { deckTheme } from './deckThemes'
import { resolveDeckToken } from './deckTokens'
import { fitTextElement } from './deckLayoutEngine'
import { fitTextToBox } from './deckTextMetrics'
import { textFitsBox, textStyleOf, trimTextToSlot } from './deckSlotLimits'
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
 * 模板的文本槽有容量：给了 title/subtitle 就换掉对应槽位；bullets 按每个
 * body 槽的实测容量依次填（放不下就换下一个槽），仍放不下才把剩余要点移到
 * 演讲者备注并记录版式提醒。填入的文字先按实测缩字号，缩到下限还放不下就
 * 按槽位可容纳行数截断，超出部分同样进备注——网格保持原样，信息不丢。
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
  const warnings: string[] = []
  const escaped: string[] = []
  const touched = new Set<number>()

  // 正文字段槽：按容量顺序装填，装不下的要点先尝试下一个槽，全满才进备注。
  const bodySlots: Array<{ element: DeckTextElement; index: number }> = []
  elements.forEach((element, index) => {
    if (element.type === 'text' && element.role === 'body') bodySlots.push({ element, index })
  })
  if (bullets.length > 0 && bodySlots.length > 0) {
    const slotBullets: string[][] = bodySlots.map(() => [])
    const overflow: string[] = []
    // 多栏/多卡模板按槽位轮流装填：先保证每个槽位都有内容，装不下的再回到前面的槽位补；
    // 只有一个正文槽时与逐条填充完全一致。
    let cursor = 0
    for (const bullet of bullets) {
      let placed = false
      for (let attempt = 0; attempt < bodySlots.length; attempt += 1) {
        const slotIndex = (cursor + attempt) % bodySlots.length
        const slot = bodySlots[slotIndex]!.element
        const assigned = slotBullets[slotIndex]!
        const minFont = Math.max(10, Math.round(slot.fontSize * 0.55))
        const candidate = [...assigned, bullet].map((line) => `• ${line}`).join('\n')
        if (assigned.length === 0 || textFitsBox(slot, candidate, minFont)) {
          assigned.push(bullet)
          cursor = (slotIndex + 1) % bodySlots.length
          placed = true
          break
        }
      }
      if (!placed) overflow.push(bullet)
    }
    bodySlots.forEach((entry, slotIndex) => {
      const assigned = slotBullets[slotIndex]!
      if (assigned.length === 0) {
        // 已明确提供要点时，未被用到的模板占位文案不应留在成品页上。
        entry.element.text = ''
        touched.delete(entry.index)
        return
      }
      entry.element.text = assigned.map((line) => `• ${line}`).join('\n')
      touched.add(entry.index)
    })
    if (overflow.length > 0) {
      escaped.push(`未排入版式的要点：${overflow.join('；')}`)
      warnings.push(`要点超出版式槽位容量，${overflow.length} 条已移到备注`)
    }
  }

  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index]!
    if (element.type !== 'text' || !element.role || !OVERRIDABLE_ROLES.has(element.role)) continue
    if (element.role === 'title' && options.title) {
      element.text = options.title
      touched.add(index)
    } else if (element.role === 'subtitle' && options.subtitle) {
      element.text = options.subtitle
      touched.add(index)
    }
  }

  // 槽内先缩字号；到下限仍溢出则按槽位容量截断，超出部分移到备注。
  for (const index of touched) {
    const element = elements[index]
    if (!element || element.type !== 'text') continue
    const minFont = Math.max(10, Math.round(element.fontSize * 0.55))
    const fitted = fitTextElement(element, { minFontSize: minFont })
    const style = textStyleOf(fitted)
    const box = { width: fitted.width, height: fitted.height, padding: fitted.padding ?? 0 }
    const check = fitTextToBox(fitted.text, style, box, {
      maxFontSize: fitted.fontSize,
      minFontSize: fitted.fontSize,
    })
    if (check.fits) {
      elements[index] = fitted
      continue
    }
    const trimmed = trimTextToSlot(fitted.text, style, box, fitted.fontSize)
    elements[index] = { ...fitted, text: trimmed.text }
    if (trimmed.dropped) {
      const label = fitted.name || fitted.role || '文本框'
      escaped.push(`${label}：${trimmed.dropped}`)
      warnings.push(`「${label}」超出槽位容量，超出部分已移到备注`)
    }
  }

  const baseNotes = options.notes ?? ''
  const notes = escaped.length > 0
    ? [
      baseNotes,
      `【排版降级】以下内容放不进槽位，已移到备注：\n${escaped.join('\n')}`,
    ].filter(Boolean).join('\n').slice(0, 5000)
    : baseNotes

  return {
    id: newId('slide'),
    layout: page.layout,
    background: resolveDeckToken(page.background, theme),
    elements,
    notes,
    ...(warnings.length > 0 ? { layoutWarnings: warnings } : {}),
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
