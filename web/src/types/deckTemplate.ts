/**
 * 内置演示模板的类型。
 *
 * 模板是「结构 + 语义色」的页面蓝图：元素颜色写成 @token，套用时按当前主题解析成
 * 真实色值，所以同一套模板在任意主题下都成立。生成物见 lib/deckTemplates/*.json，
 * 由 scripts/gen-deck-templates.mjs 从 dev_docs/deck-template-source 编译而来。
 */

/** 语义色 token：解析时需要当前主题。 */
export type DeckColorToken =
  | '@background'
  | '@surface'
  | '@surfaceAlt'
  | '@inverse'
  | '@inverseSoft'
  | '@inverseText'
  | '@inverseSoftText'
  | '@text'
  | '@textSoft'
  | '@muted'
  | '@accent'
  | '@border'
  | '@borderStrong'
  | '@imageSlot'

/** 模板里的元素：结构固定，颜色可以是 token 或直接色值。 */
export interface DeckTemplateShape {
  type: 'shape'
  role: 'decoration'
  shape: 'rect' | 'roundRect' | 'ellipse' | 'line'
  x: number
  y: number
  width: number
  height: number
  radius?: number
  fill: string
  stroke: string
  strokeWidth: number
}

export interface DeckTemplateText {
  type: 'text'
  role: string
  name: string
  x: number
  y: number
  width: number
  height: number
  text: string
  fontSize: number
  fontWeight: 400 | 500 | 600 | 700
  fontFamily: 'sans' | 'serif' | 'mono'
  color: string
  align: 'left' | 'center' | 'right'
  valign: 'top' | 'middle' | 'bottom'
  lineHeight: number
  letterSpacing: number
}

export interface DeckTemplateImage {
  type: 'image'
  role: 'picture'
  name: string
  x: number
  y: number
  width: number
  height: number
  src: string
  alt: string
  fit: 'cover' | 'contain'
}

export type DeckTemplateElement = DeckTemplateShape | DeckTemplateText | DeckTemplateImage

export type DeckTemplatePageRole = 'cover' | 'section' | 'content' | 'data' | 'image' | 'closing' | 'blank'

export interface DeckTemplatePage {
  /** 原版式 ID，如 title_slide / kpi_row。 */
  layout: string
  /** 中文版式名。 */
  name: string
  role: DeckTemplatePageRole
  background: string
  elements: DeckTemplateElement[]
  /** 源文件名，便于回溯。 */
  source: string
}

export interface DeckTemplateSource {
  repo: string
  license: string
  path: string
}

export interface DeckTemplatePack {
  id: string
  name: string
  summary: string
  aspect: '16:9' | '4:3'
  /** 默认主题；套用后用户仍可换主题。 */
  themeId: 'midnight' | 'paper' | 'forest' | 'clay' | 'ink'
  source: DeckTemplateSource
  pages: DeckTemplatePage[]
}

/** 画廊里用的精简描述。 */
export interface DeckTemplateSummary {
  id: string
  name: string
  summary: string
  aspect: '16:9' | '4:3'
  themeId: DeckTemplatePack['themeId']
  pageCount: number
  source: DeckTemplateSource
  /** 封面页预览（已按默认主题解析）。 */
  preview: DeckTemplatePage
}
