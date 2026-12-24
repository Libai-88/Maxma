/**
 * 新建演示文稿的规则：按入参（标题/比例/主题/模板/种子页）造出一份 DeckDoc。
 *
 * 从 useDeck 抽出：面板在用，后端 headless 执行也在用——同一份规则不抄第二遍，
 * 否则「面板里建出来的」与「后端建出来的」迟早是两份东西。
 */
import type { DeckAspect, DeckDoc, DeckSlide, DeckThemeId } from '@/types/deck'
import { DECK_MAX_SLIDES } from '@/types/deck'
import { createRunbookState } from './runbook'
import { createSlideFromSeed, normalizeDeckDoc } from './deckLayouts'
import { deckTheme, isDeckThemeId } from './deckThemes'
import { deckTemplatePack, slideFromTemplate } from './deckTemplateRuntime'

function clip(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

export function buildDeckFromCreate(params: Record<string, unknown>): DeckDoc {
  const template = deckTemplatePack(params.templateId)
  const title = clip(params.title, 160) || (template ? template.name : '未命名演示')
  const subtitle = clip(params.subtitle, 400)
  const aspect: DeckAspect = params.aspect === '4:3'
    ? '4:3'
    : params.aspect === '16:9' ? '16:9' : template?.aspect ?? '16:9'
  const themeId: DeckThemeId = isDeckThemeId(params.themeId)
    ? params.themeId
    : template?.themeId ?? 'midnight'
  const theme = deckTheme(themeId)
  const now = Date.now()
  const seeds = Array.isArray(params.slides) ? params.slides.slice(0, 40) : []
  let slides: DeckSlide[]
  if (seeds.length > 0) {
    slides = seeds.flatMap((seed) => {
      if (!seed || typeof seed !== 'object' || Array.isArray(seed)) return []
      return [createSlideFromSeed(seed as Record<string, unknown>, theme, aspect)]
    })
  } else if (template) {
    // 按模板建文档：整份模板铺开，第一页用用户给的标题。
    slides = template.pages.map((page, index) => slideFromTemplate(page, {
      aspect,
      themeId,
      sourceAspect: template.aspect,
      ...(index === 0 ? { title, ...(subtitle ? { subtitle } : {}) } : {}),
    }))
  } else {
    slides = []
  }
  if (slides.length === 0) {
    slides = [createSlideFromSeed({
      layout: 'cover',
      title,
      ...(subtitle ? { subtitle } : {}),
      notes: '双击文字直接编辑；让 Maxma 继续生成或选中元素后修改。',
    }, theme, aspect)]
  }
  return normalizeDeckDoc({
    version: 1,
    id: `deck_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`,
    title,
    aspect,
    themeId,
    slides: slides.slice(0, DECK_MAX_SLIDES),
    revision: 0,
    createdAt: now,
    updatedAt: now,
    runbook: createRunbookState('guided'),
  })
}
