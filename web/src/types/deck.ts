/**
 * 工作台演示文稿（Deck）文档模型。
 *
 * DeckDoc 是编辑态的唯一事实源：幻灯片与元素都有稳定 ID，用户直接编辑、
 * Agent 增量操作、撤销重做与导出 PPTX 都围绕同一份结构工作。
 */
import type { RunbookState } from '@/lib/runbook'

export const DECK_STAGE_WIDTH = 1280
export const DECK_MAX_SLIDES = 80
export const DECK_MAX_ELEMENTS_PER_SLIDE = 80

export type DeckAspect = '16:9' | '4:3'
export type DeckThemeId = 'midnight' | 'paper' | 'forest' | 'clay' | 'ink'
export type DeckFontFamily = 'sans' | 'serif' | 'mono'
export type DeckFontWeight = 400 | 500 | 600 | 700
export type DeckTextAlign = 'left' | 'center' | 'right'
export type DeckVerticalAlign = 'top' | 'middle' | 'bottom'
export type DeckShapeKind = 'rect' | 'roundRect' | 'ellipse' | 'line'
export type DeckChartType = 'bar' | 'line' | 'pie'

export interface DeckEvidencePointer {
  claimId: string
  referenceId: string
}

export interface DeckEvidenceBinding extends DeckEvidencePointer {
  signature: string
  excerpt: string
  point?: string
}

export interface DeckGap {
  actualLabel: string
  target: number
  metric: string
  unit: string
}

interface DeckElementBase {
  id: string
  type: string
  name?: string
  role?: string
  x: number
  y: number
  width: number
  height: number
  rotation: number
  opacity: number
  locked?: boolean
  hidden?: boolean
  evidence?: DeckEvidenceBinding[]
}

export interface DeckTextElement extends DeckElementBase {
  type: 'text'
  text: string
  fontSize: number
  fontWeight: DeckFontWeight
  fontFamily: DeckFontFamily
  color: string
  align: DeckTextAlign
  valign: DeckVerticalAlign
  lineHeight: number
  letterSpacing: number
  fill?: string
  borderColor?: string
  borderWidth?: number
  padding?: number
}

export interface DeckShapeElement extends DeckElementBase {
  type: 'shape'
  shape: DeckShapeKind
  fill: string
  stroke: string
  strokeWidth: number
  radius?: number
}

export interface DeckPhotoPosition { x: number; y: number }

export interface DeckImageElement extends DeckElementBase {
  type: 'image'
  src: string
  alt: string
  fit: 'cover' | 'contain'
  position?: DeckPhotoPosition
  radius?: number
  materialId?: string
}

export interface DeckTableElement extends DeckElementBase {
  type: 'table'
  rows: string[][]
  fontSize: number
  color: string
  headerFill: string
  headerColor: string
  borderColor: string
  headerRow: boolean
}

export interface DeckChartSeries {
  name: string
  values: number[]
}

export interface DeckChartElement extends DeckElementBase {
  type: 'chart'
  chartType: DeckChartType
  labels: string[]
  series: DeckChartSeries[]
  colors: string[]
  showLegend: boolean
}

export type DeckElement =
  | DeckTextElement
  | DeckShapeElement
  | DeckImageElement
  | DeckTableElement
  | DeckChartElement

export interface DeckSlide {
  id: string
  layout: string
  background: string
  elements: DeckElement[]
  notes: string
  hidden?: boolean
  /** 排版时的降级提醒（缺图回退、槽位内容超限已移到备注等）。 */
  layoutWarnings?: string[]
  chartEvidence?: string
  gap?: DeckGap
  promotionDesign?: { layout: 'poster' | 'editorial' | 'milestones' | 'statement'; subject?: string; materialId?: string; topic?: string; verifiedFact?: string }
}

export interface DeckDoc {
  version: 1
  schemaVersion?: number
  id: string
  title: string
  aspect: DeckAspect
  themeId: DeckThemeId
  slides: DeckSlide[]
  revision: number
  createdAt: number
  updatedAt: number
  sourcePath?: string
  importWarnings?: string[]
  runbook?: RunbookState
  composed?: true
  promotion?: true
  universityPromotion?: true
  promotionCoverage?: string[]
}

/** 图文版式的图片种子：只给语义，槽位由布局引擎算。 */
export interface DeckSlideImageSeed {
  /** 支持 data:image/ 图片数据或 material://mat_... 材料引用。 */
  src: string
  alt?: string
  /** 图片下方图注（image-cover 不使用）。 */
  caption?: string
  fit?: 'cover' | 'contain'
  materialId?: string
}

export interface DeckSlideSeed {
  layout?: string
  title?: string
  subtitle?: string
  bullets?: string[]
  notes?: string
  background?: string
  quote?: string
  attribution?: string
  /** 关键数字卡片：value 是强调数字，label 是它代表的指标。 */
  stats?: Array<{ value?: string; label?: string }>
  image?: DeckSlideImageSeed
  table?: {
    rows: string[][]
    headerRow?: boolean
  }
  chart?: {
    chartType?: DeckChartType
    labels: string[]
    series: DeckChartSeries[]
  }
  gap?: DeckGap
}

export interface DeckSummary {
  deckId: string
  schemaVersion?: number
  title: string
  aspect: DeckAspect
  themeId: DeckThemeId
  revision: number
  updatedAt: number
  slideCount: number
  slides: Array<{
    slideId: string
    index: number
    layout: string
    title: string
    notes: string
    elements: Array<{
      id: string
      type: DeckElement['type']
      role?: string
      name?: string
      x: number
      y: number
      width: number
      height: number
      text?: string
      materialId?: string
    }>
  }>
  selectedSlideId?: string
}

export interface DeckTheme {
  id: DeckThemeId
  label: string
  background: string
  surface: string
  text: string
  muted: string
  accent: string
  accentSoft: string
  accentText: string
  border: string
  chart: string[]
}
