/**
 * CanvasElementNode — 单个画布元素的 Konva 节点。
 *
 * 从 CanvasStage 拆出来：那段文件要腾出体量给多选与框选，而这一段的输入
 * 只有元素本身与几个回调，天然可以独立。几何写回仍由 CanvasStage 负责。
 */
import { Ellipse, Group, Image as KonvaImage, Line, Rect, Text } from 'react-konva'
import type Konva from 'konva'
import type { KonvaEventObject } from 'konva/lib/Node'

import type { DesignElement, DesignTextElement } from '@/types/designCanvas'
import {
  CANVAS_FONT_STACKS,
  DESIGN_IMAGE_PLACEHOLDER,
  DESIGN_IMAGE_PLACEHOLDER_STROKE,
  konvaGradientFor,
} from './canvasModel'

export interface CanvasElementNodeProps {
  element: DesignElement
  images: Record<string, HTMLImageElement>
  editingId: string | null
  selectable: boolean
  registerNode: (id: string, node: Konva.Node | null) => void
  onPointerDown: (event: KonvaEventObject<MouseEvent>, id: string) => void
  onDragStart: (id: string) => void
  onDragMove: (event: KonvaEventObject<DragEvent>, element: DesignElement) => void
  onDragEnd: (event: KonvaEventObject<DragEvent>, element: DesignElement) => void
  onDoubleClick: (event: KonvaEventObject<MouseEvent>, element: DesignTextElement) => void
}

/** cover 裁切窗口：图片按帧比例居中裁出可用区域。 */
function coverCrop(image: HTMLImageElement, frameWidth: number, frameHeight: number): { x: number; y: number; width: number; height: number } {
  const imageWidth = image.naturalWidth || image.width
  const imageHeight = image.naturalHeight || image.height
  const scale = Math.max(frameWidth / imageWidth, frameHeight / imageHeight)
  const width = frameWidth / scale
  const height = frameHeight / scale
  return {
    x: (imageWidth - width) / 2,
    y: (imageHeight - height) / 2,
    width,
    height,
  }
}

/**
 * 把渐变与投影翻译成 Konva 的 props。
 *
 * 抽成一处而不是散在每个分支里：三种形状（rect / ellipse / line）与图片都用
 * 同一套。`undefined` 一律不传，保持旧元素渲染完全不变。
 */
function paintProps(element: DesignElement): Record<string, unknown> {
  // 渐变只在形状（rect/ellipse/line）上有；图片与文字走纯色/原图。
  const gradient = element.type === 'rect' || element.type === 'ellipse' ? element.gradient : undefined
  const g = konvaGradientFor(gradient, element.width, element.height)
  const s = element.type === 'text' ? undefined : element.shadow
  const props: Record<string, unknown> = {}
  if (g) {
    props.fillPriority = 'linear-gradient'
    props.fillLinearGradientStartPoint = g.start
    props.fillLinearGradientEndPoint = g.end
    props.fillLinearGradientColorStops = g.colorStops
  }
  if (s) {
    props.shadowColor = s.color
    props.shadowBlur = s.blur
    props.shadowOffsetX = s.offsetX
    props.shadowOffsetY = s.offsetY
    props.shadowOpacity = s.opacity
  }
  return props
}

export function CanvasElementNode({
  element,
  images,
  editingId,
  selectable,
  registerNode,
  onPointerDown,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDoubleClick,
}: CanvasElementNodeProps) {
  const base = {
    ref: (node: Konva.Node | null) => registerNode(element.id, node),
    x: element.x,
    y: element.y,
    rotation: element.rotation,
    opacity: element.opacity,
    visible: !element.hidden,
    draggable: selectable && !element.locked,
    listening: selectable && !element.hidden,
    onMouseDown: (event: KonvaEventObject<MouseEvent>) => onPointerDown(event, element.id),
    onDragStart: () => onDragStart(element.id),
    onDragMove: (event: KonvaEventObject<DragEvent>) => onDragMove(event, element),
    onDragEnd: (event: KonvaEventObject<DragEvent>) => onDragEnd(event, element),
  }

  if (element.type === 'text') {
    return (
      <Text
        {...base}
        width={element.width}
        height={element.height}
        text={element.text}
        fontSize={element.fontSize}
        fontFamily={CANVAS_FONT_STACKS[element.fontFamily]}
        fontStyle={element.fontWeight >= 600 ? 'bold' : 'normal'}
        fill={element.color}
        align={element.align}
        lineHeight={element.lineHeight}
        letterSpacing={element.letterSpacing}
        wrap="word"
        visible={!element.hidden && editingId !== element.id}
        onDblClick={(event) => onDoubleClick(event, element)}
      />
    )
  }

  if (element.type === 'image') {
    const image = images[element.assetId]
    if (!image) {
      return (
        <Group {...base}>
          <Rect
            width={element.width}
            height={element.height}
            fill={DESIGN_IMAGE_PLACEHOLDER}
            stroke={DESIGN_IMAGE_PLACEHOLDER_STROKE}
            strokeWidth={1}
            cornerRadius={element.radius}
            dash={[6, 4]}
          />
          <Text
            width={element.width}
            height={element.height}
            text="图片未加载"
            align="center"
            verticalAlign="middle"
            fontSize={Math.max(10, Math.min(18, element.width / 12))}
            fill={DESIGN_IMAGE_PLACEHOLDER_STROKE}
            listening={false}
          />
        </Group>
      )
    }
    return (
      <KonvaImage
        {...base}
        width={element.width}
        height={element.height}
        image={image}
        crop={coverCrop(image, element.width, element.height)}
        cornerRadius={element.radius}
        {...paintProps(element)}
      />
    )
  }

  if (element.type === 'ellipse') {
    return (
      <Ellipse
        {...base}
        x={element.x + element.width / 2}
        y={element.y + element.height / 2}
        radiusX={element.width / 2}
        radiusY={element.height / 2}
        {...(element.gradient ? {} : { fill: element.fill === 'transparent' ? undefined : element.fill })}
        stroke={element.stroke === 'transparent' ? undefined : element.stroke}
        strokeWidth={element.strokeWidth}
        {...paintProps(element)}
      />
    )
  }

  if (element.type === 'line') {
    return (
      <Line
        {...base}
        points={[0, 0, element.width, 0]}
        stroke={element.stroke}
        strokeWidth={Math.max(1, element.strokeWidth)}
        hitStrokeWidth={12}
        {...paintProps(element)}
      />
    )
  }

  return (
    <Rect
      {...base}
      width={element.width}
      height={element.height}
      {...(element.gradient ? {} : { fill: element.fill === 'transparent' ? undefined : element.fill })}
      stroke={element.stroke === 'transparent' ? undefined : element.stroke}
      strokeWidth={element.strokeWidth}
      cornerRadius={element.radius}
      {...paintProps(element)}
    />
  )
}
