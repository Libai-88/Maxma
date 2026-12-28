/**
 * 幻灯片静态渲染：舞台、缩略图与演示模式共用同一份元素绘制。
 * 使用 CSS 绝对定位而不是 canvas，保证文字可选中、可缩放、导出时与屏幕一致。
 */
import { useEffect, useState, type CSSProperties } from 'react'

import { api } from '@/api'
import type { DeckAspect, DeckElement, DeckImageElement, DeckSlide, DeckTheme } from '@/types/deck'
import { useSessionStore } from '@/stores/session'
import { DECK_FONT_STACK } from '@/lib/deckThemes'
import { deckStageSize } from '@/lib/deckLayouts'
import { isMaterialDeckImageRef } from '@/lib/deckLayoutEngine'
import {
  computeAxisTicks,
  computeBarRects,
  computeLinePaths,
  computePieSlices,
  formatAxisValue,
} from './deckCharts'

export interface DeckSlideViewProps {
  slide: DeckSlide
  aspect: DeckAspect
  theme: DeckTheme
  /** 舞台实际宽度（px）；高度按比例推导。 */
  width: number
  selectedElementId?: string | null
  onSelectElement?: (elementId: string | null) => void
  /** 演示/缩略图模式不显示选中框与拖拽光标。 */
  interactive?: boolean
  className?: string
}

const FILL: CSSProperties = { width: '100%', height: '100%', boxSizing: 'border-box' }

function ChartContent({ element, theme }: { element: Extract<DeckElement, { type: 'chart' }>; theme: DeckTheme }) {
  const box = { width: element.width, height: element.height }
  const colorAt = (index: number) => element.colors[index % Math.max(1, element.colors.length)] ?? theme.accent
  const ticks = computeAxisTicks(element.series, 4)
  const maxTick = ticks[ticks.length - 1] ?? 1
  const legend = element.showLegend && element.series.length > 1
  const plotHeight = element.height - 52

  if (element.chartType === 'pie') {
    const slices = computePieSlices(element.series[0] ?? { name: '', values: [] }, box)
    return (
      <svg width="100%" height="100%" viewBox={`0 0 ${element.width} ${element.height}`} role="img" aria-label="饼图" preserveAspectRatio="xMidYMid meet">
        {slices.map((slice) => (
          <path key={slice.pointIndex} d={slice.path} fill={colorAt(slice.pointIndex)} stroke={theme.surface} strokeWidth={1.5} />
        ))}
      </svg>
    )
  }
  if (element.chartType === 'line') {
    const paths = computeLinePaths(element.series, box)
    return (
      <svg width="100%" height="100%" viewBox={`0 0 ${element.width} ${element.height}`} role="img" aria-label="折线图" preserveAspectRatio="none">
        {ticks.map((tick, index) => {
          const y = 18 + plotHeight * (1 - tick / (maxTick || 1))
          return (
            <g key={index}>
              <line x1={46} y1={y} x2={element.width - 16} y2={y} stroke={theme.border} strokeWidth={1} strokeDasharray={index === 0 ? undefined : '3 4'} />
              <text x={38} y={y + 4} textAnchor="end" fontSize={10} fill={theme.muted}>{formatAxisValue(tick)}</text>
            </g>
          )
        })}
        {paths.map((line) => (
          <g key={line.seriesIndex}>
            <path d={line.path} fill="none" stroke={colorAt(line.seriesIndex)} strokeWidth={2.5} strokeLinecap="round" />
            {line.points.map((point, index) => (
              <circle key={index} cx={point.x} cy={point.y} r={3} fill={colorAt(line.seriesIndex)} />
            ))}
          </g>
        ))}
        {legend && element.series.map((item, index) => (
          <g key={item.name}>
            <rect x={46 + index * 96} y={element.height - 12} width={8} height={8} fill={colorAt(index)} />
            <text x={58 + index * 96} y={element.height - 5} fontSize={9} fill={theme.muted}>{item.name.slice(0, 8)}</text>
          </g>
        ))}
      </svg>
    )
  }
  const rects = computeBarRects(element.series, box)
  const gapChart = element.role === 'gap-chart' && element.series.length === 1
  const groupCount = element.series[0]?.values.length ?? 1
  const groupWidth = (element.width - 62) / Math.max(1, groupCount)
  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${element.width} ${element.height}`} role="img" aria-label="柱状图" preserveAspectRatio="none">
      {ticks.map((tick, index) => {
        const y = 18 + plotHeight * (1 - tick / (maxTick || 1))
        return (
          <g key={index}>
            <line x1={46} y1={y} x2={element.width - 16} y2={y} stroke={theme.border} strokeWidth={1} strokeDasharray={index === 0 ? undefined : '3 4'} />
            <text x={38} y={y + 4} textAnchor="end" fontSize={gapChart ? 15 : 10} fill={theme.muted}>{formatAxisValue(tick)}</text>
          </g>
        )
      })}
      {rects.map((rect) => (
        <rect
          key={`${rect.seriesIndex}-${rect.pointIndex}`}
          x={rect.x}
          y={rect.y}
          width={rect.width}
          height={rect.height}
          fill={colorAt(rect.seriesIndex)}
          rx={2}
        />
      ))}
      {gapChart && rects.map((rect) => {
        const value = element.series[0]?.values[rect.pointIndex]
        if (value === undefined) return null
        return <text key={rect.pointIndex} x={rect.x + rect.width / 2} y={Math.max(18, rect.y - 9)}
          textAnchor="middle" fontSize={22} fontWeight={600} fill={theme.text}>{value}</text>
      })}
      {element.labels.map((label, index) => (
        <text
          key={index}
          x={46 + groupWidth * index + groupWidth / 2}
          y={element.height - 14}
          textAnchor="middle"
          fontSize={gapChart ? 20 : 10}
          fill={theme.muted}
        >
          {label.length > 8 ? `${label.slice(0, 8)}…` : label}
        </text>
      ))}
    </svg>
  )
}

function materialIdOf(element: DeckImageElement): string {
  if (element.materialId) return element.materialId
  return isMaterialDeckImageRef(element.src) ? element.src.slice('material://'.length) : ''
}

function DeckImageContent({ element }: { element: DeckImageElement }) {
  const sessionId = useSessionStore((state) => state.sessionId)
  const materialId = materialIdOf(element)
  const [resolvedSrc, setResolvedSrc] = useState(() => isMaterialDeckImageRef(element.src) ? '' : element.src)

  useEffect(() => {
    if (!materialId || !sessionId || !isMaterialDeckImageRef(element.src)) {
      setResolvedSrc(element.src)
      return
    }
    let active = true
    setResolvedSrc('')
    void api.getMaterial(sessionId, materialId).then(({ material }) => {
      if (active && material.kind === 'image' && material.content.startsWith('data:image/')) {
        setResolvedSrc(material.content)
      }
    }).catch(() => {
      if (active) setResolvedSrc('')
    })
    return () => { active = false }
  }, [element.src, materialId, sessionId])

  return (
    <div style={{ ...FILL, borderRadius: element.radius ?? 0, overflow: 'hidden' }}>
      {resolvedSrc ? (
        <img
          src={resolvedSrc}
          alt={element.alt}
          draggable={false}
          style={{ width: '100%', height: '100%', objectFit: element.fit, display: 'block',
            objectPosition: element.fit === 'cover' && element.position ? `${element.position.x * 100}% ${element.position.y * 100}%` : undefined }}
        />
      ) : (
        <div aria-label="图片材料加载中" style={{ ...FILL, background: 'var(--nd-paper-sunken)' }} />
      )}
    </div>
  )
}

function ElementContent({ element, theme }: { element: DeckElement; theme: DeckTheme }) {
  if (element.type === 'text') {
    const style: CSSProperties = {
      ...FILL,
      display: 'flex',
      alignItems: element.valign === 'middle' ? 'center' : element.valign === 'bottom' ? 'flex-end' : 'flex-start',
      justifyContent: element.align === 'center' ? 'center' : element.align === 'right' ? 'flex-end' : 'flex-start',
      textAlign: element.align,
      fontFamily: DECK_FONT_STACK[element.fontFamily],
      fontSize: element.fontSize,
      fontWeight: element.fontWeight,
      color: element.color,
      lineHeight: element.lineHeight,
      letterSpacing: element.letterSpacing,
      padding: element.padding ?? 0,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      background: element.fill,
      border: element.borderColor && element.borderWidth ? `${element.borderWidth}px solid ${element.borderColor}` : undefined,
      overflow: 'hidden',
    }
    return <div style={style}>{element.text}</div>
  }
  if (element.type === 'shape') {
    if (element.shape === 'line') {
      return (
        <div style={{ ...FILL, position: 'relative' }}>
          <div
            style={{
              position: 'absolute',
              top: '50%',
              left: 0,
              width: '100%',
              borderTop: `${Math.max(1, element.strokeWidth || 2)}px solid ${element.stroke === 'transparent' ? theme.accent : element.stroke}`,
            }}
          />
        </div>
      )
    }
    return (
      <div
        style={{
          ...FILL,
          background: element.fill === 'transparent' ? 'transparent' : element.fill,
          border: element.stroke !== 'transparent' && element.strokeWidth > 0
            ? `${element.strokeWidth}px solid ${element.stroke}`
            : undefined,
          borderRadius: element.shape === 'ellipse'
            ? '50%'
            : element.shape === 'roundRect'
              ? Math.max(4, element.radius ?? 16)
              : undefined,
        }}
      />
    )
  }
  if (element.type === 'image') return <DeckImageContent element={element} />
  if (element.type === 'table') {
    return (
      <div style={{ ...FILL, overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: element.fontSize, color: element.color }}>
          <tbody>
            {element.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => {
                  const header = element.headerRow && rowIndex === 0
                  return (
                    <td
                      key={cellIndex}
                      style={{
                        border: `1px solid ${element.borderColor}`,
                        padding: '6px 10px',
                        background: header ? element.headerFill : undefined,
                        color: header ? element.headerColor : element.color,
                        fontWeight: header ? 600 : 400,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        verticalAlign: 'middle',
                      }}
                    >
                      {cell}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  return <ChartContent element={element} theme={theme} />
}

export function DeckSlideView({
  slide,
  aspect,
  theme,
  width,
  selectedElementId,
  onSelectElement,
  interactive = false,
  className,
}: DeckSlideViewProps) {
  const stage = deckStageSize(aspect)
  const scale = width / stage.width
  const height = stage.height * scale
  return (
    <div
      className={className}
      style={{ position: 'relative', width, height, background: slide.background, overflow: 'hidden', flexShrink: 0 }}
      data-deck-slide={slide.id}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          width: stage.width,
          height: stage.height,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
        }}
      >
        {slide.elements.map((element) => {
          if (element.hidden) return null
          const selected = selectedElementId === element.id
          return (
            <div
              key={element.id}
              data-deck-element={element.id}
              onPointerDown={interactive && onSelectElement && !element.locked
                ? (event) => {
                  event.stopPropagation()
                  onSelectElement(element.id)
                }
                : undefined}
              style={{
                position: 'absolute',
                left: element.x,
                top: element.y,
                width: element.width,
                height: element.height,
                opacity: element.opacity,
                transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
                cursor: interactive ? (element.locked ? 'default' : 'move') : undefined,
                outline: interactive && selected ? `2px solid ${theme.accent}` : undefined,
                outlineOffset: 2,
                boxSizing: 'border-box',
              }}
            >
              <ElementContent element={element} theme={theme} />
            </div>
          )
        })}
      </div>
    </div>
  )
}
