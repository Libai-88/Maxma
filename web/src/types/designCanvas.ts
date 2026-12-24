
import type { RunbookState } from '@/lib/runbook'

export type CanvasTool = 'select' | 'pan' | 'text' | 'image' | 'rect' | 'ellipse' | 'line'
export type CanvasFontFamily = 'sans' | 'serif' | 'mono'
export type CanvasFontWeight = 400 | 500 | 600 | 700
export type CanvasTextAlign = 'left' | 'center' | 'right'
export type CanvasImageFit = 'cover' | 'contain'

/**
 * 渐变填充。
 *
 * 为什么是 `linear` + 两个色标而不是任意 CSS 字符串：模型要能可靠地写出来，
 * 而 `linear-gradient(135deg, #fff 0%, #000 100%)` 这种字符串一旦写错就整块
 * 渲染失败，且没法在检查器里做结构化编辑。两个色标覆盖绝大多数设计稿需求
 * （背景、按钮、卡片顶光）；要三段以上是另一层能力，不在本次范围。
 *
 * - `angle` 以「从上到下 = 180°」为准（与 CSS `deg` 一致，0° 是从下往上）。
 * - 缺省时元素仍按 `fill` 的纯色渲染，行为与旧数据完全一致。
 */
export interface CanvasGradient {
  type: 'linear'
  angle: number
  from: string
  to: string
}

/**
 * 投影。
 *
 * 只做一层：设计稿里「卡片浮起来」靠的就是这一层，多层堆叠在 Konva 与 SVG
 * 两侧都要手写，收益远小于复杂度。
 */
export interface CanvasShadow {
  color: string
  blur: number
  offsetX: number
  offsetY: number
  opacity: number
}

export interface DesignArtboard {
  width: number
  height: number
  background: string
  /** 画板背景渐变；存在时覆盖 `background`。 */
  gradient?: CanvasGradient
}

interface DesignElementBase {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
  rotation: number
  opacity: number
  locked: boolean
  hidden: boolean
  /**
   * 分组标签：同值即同组。缺省 = 独立元素。
   *
   * 分组做成扁平标签而不是真正的 `group` 元素类型，是因为它本质是「批量操作的
   * 作用范围」，不是渲染结构。做成元素类型要连带重写变换继承、命中测试、
   * SVG 导出与嵌套归一化；标签则让导出、撤销、Agent 三条链路零改动。
   * 代价：不支持嵌套组，组级旋转与非等比缩放退化为逐元素叠加。
   */
  groupId?: string
}

export interface DesignTextElement extends DesignElementBase {
  type: 'text'
  text: string
  fontSize: number
  fontWeight: CanvasFontWeight
  fontFamily: CanvasFontFamily
  color: string
  align: CanvasTextAlign
  lineHeight: number
  letterSpacing: number
}

export interface DesignImageElement extends DesignElementBase {
  type: 'image'
  assetId: string
  materialId?: string
  alt: string
  fit: CanvasImageFit
  radius: number
  /** 图片上的投影（做「浮起的卡片截图」时用）。 */
  shadow?: CanvasShadow
}

export interface DesignShapeElement extends DesignElementBase {
  type: 'rect' | 'ellipse' | 'line'
  fill: string
  stroke: string
  strokeWidth: number
  radius: number
  /** 渐变填充；存在时覆盖 `fill`。 */
  gradient?: CanvasGradient
  /** 投影；存在时叠加在填充之上。 */
  shadow?: CanvasShadow
}

export type DesignElement = DesignTextElement | DesignImageElement | DesignShapeElement

/** 图片单独存在 IndexedDB，项目里只引用 assetId，避免撤销快照复制整张图。 */
export interface DesignAsset {
  id: string
  name: string
  mime: string
  width: number
  height: number
  dataUrl: string
  createdAt: number
}

export interface DesignProject {
  version: 1
  name: string
  artboard: DesignArtboard
  /** 数组顺序就是图层顺序：0 在最底层，末尾在最上层。 */
  elements: DesignElement[]
  updatedAt: number
  runbook?: RunbookState
}

export interface ArtboardPreset {
  id: string
  label: string
  width: number
  height: number
  hint: string
}

export interface CanvasView {
  x: number
  y: number
  scale: number
}
