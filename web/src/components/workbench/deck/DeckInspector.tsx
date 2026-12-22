/**
 * 演示文稿属性检查器：选中页面的内容与选中元素的几何/样式。
 * 所有改动走 onUpdateSlide / onUpdateElement，保持撤销栈与自动保存一致。
 */
import { AlignCenter, AlignLeft, AlignRight, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'

import type { DeckDoc, DeckElement, DeckSlide, DeckTextAlign, DeckVerticalAlign } from '@/types/deck'
import { DECK_THEMES, deckTheme } from '@/lib/deckThemes'
import { deckStageSize, slideTitle } from '@/lib/deckLayouts'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface DeckInspectorProps {
  deck: DeckDoc
  slide: DeckSlide | null
  element: DeckElement | null
  onUpdateSlide: (patch: Record<string, unknown>) => void
  onUpdateElement: (patch: Record<string, unknown>) => void
  onRemoveElement: () => void
  onSelectElement: (elementId: string | null) => void
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-border/60 px-3 py-2.5">
      <h3 className="mb-2 font-mono text-micro text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-micro text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

function NumberInput({
  label,
  value,
  onChange,
  min = -4000,
  max = 6000,
  step = 1,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
}) {
  return (
    <input
      type="number"
      aria-label={label}
      value={Number.isFinite(value) ? Math.round(value * 100) / 100 : 0}
      min={min}
      max={max}
      step={step}
      onChange={(event) => {
        const next = Number(event.target.value)
        if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next)))
      }}
      className="h-7 w-full rounded-md border border-border/60 bg-background/70 px-2 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
    />
  )
}

const ALIGN_OPTIONS: Array<{ id: DeckTextAlign; icon: typeof AlignLeft; label: string }> = [
  { id: 'left', icon: AlignLeft, label: '左对齐' },
  { id: 'center', icon: AlignCenter, label: '居中' },
  { id: 'right', icon: AlignRight, label: '右对齐' },
]

const VALIGN_OPTIONS: Array<{ id: DeckVerticalAlign; label: string }> = [
  { id: 'top', label: '顶部' },
  { id: 'middle', label: '居中' },
  { id: 'bottom', label: '底部' },
]

const LAYOUT_OPTIONS = [
  { id: 'cover', label: '封面' },
  { id: 'section', label: '章节' },
  { id: 'agenda', label: '目录' },
  { id: 'title-bullets', label: '要点' },
  { id: 'two-column', label: '两栏' },
  { id: 'steps', label: '流程' },
  { id: 'stats', label: '数字' },
  { id: 'quote', label: '引用' },
  { id: 'table', label: '表格' },
  { id: 'chart', label: '图表' },
  { id: 'closing', label: '结尾' },
  { id: 'blank', label: '空白' },
]

export function DeckInspector({
  deck,
  slide,
  element,
  onUpdateSlide,
  onUpdateElement,
  onRemoveElement,
  onSelectElement,
}: DeckInspectorProps) {
  const theme = deckTheme(deck.themeId)
  const stage = deckStageSize(deck.aspect)
  const themeOptions = DECK_THEMES

  return (
    <div className="flex min-h-0 flex-col overflow-y-auto scrollbar-thin">
      <Section title="演示">
        <div className="flex flex-col gap-2">
          <Field label="主题">
            <div className="flex flex-wrap gap-1">
              {themeOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => onUpdateSlide({ __setTheme: option.id })}
                  className={cn(
                    'flex items-center gap-1.5 rounded-md border px-2 py-1 text-micro transition-colors duration-fast',
                    option.id === deck.themeId
                      ? 'border-link/60 bg-primary/10 text-link'
                      : 'border-border/60 text-muted-foreground hover:border-border hover:text-foreground',
                  )}
                  aria-pressed={option.id === deck.themeId}
                >
                  <span className="size-3 rounded-sm border border-border/60" style={{ background: option.background }} aria-hidden />
                  <span className="size-2.5 rounded-sm" style={{ background: option.accent }} aria-hidden />
                  {option.label}
                </button>
              ))}
            </div>
          </Field>
          <Field label="画布比例">
            <div className="flex gap-1">
              {(['16:9', '4:3'] as const).map((aspect) => (
                <button
                  key={aspect}
                  type="button"
                  onClick={() => onUpdateSlide({ __setAspect: aspect })}
                  className={cn(
                    'rounded-md border px-2 py-1 text-micro transition-colors duration-fast',
                    aspect === deck.aspect
                      ? 'border-link/60 bg-primary/10 text-link'
                      : 'border-border/60 text-muted-foreground hover:border-border hover:text-foreground',
                  )}
                  aria-pressed={aspect === deck.aspect}
                >
                  {aspect}
                </button>
              ))}
            </div>
          </Field>
        </div>
      </Section>

      {slide && (
        <Section title={`第 ${deck.slides.findIndex((item) => item.id === slide.id) + 1} 页`}>
          <div className="flex flex-col gap-2">
            <Field label="版式">
              <select
                value={slide.layout}
                aria-label="幻灯片版式"
                onChange={(event) => onUpdateSlide({ layout: event.target.value })}
                className="h-7 w-full rounded-md border border-border/60 bg-background/70 px-2 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
              >
                {LAYOUT_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
                {!LAYOUT_OPTIONS.some((option) => option.id === slide.layout) && (
                  <option value={slide.layout}>{slide.layout}</option>
                )}
              </select>
            </Field>
            <Field label="背景">
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  aria-label="幻灯片背景色"
                  value={slide.background}
                  onChange={(event) => onUpdateSlide({ background: event.target.value })}
                  className="h-7 w-10 rounded-md border border-border/60 bg-background/70"
                />
                <span className="font-mono text-micro text-muted-foreground">{slide.background.toUpperCase()}</span>
              </div>
            </Field>
            <Field label="演讲者备注">
              <textarea
                value={slide.notes}
                aria-label="演讲者备注"
                maxLength={5000}
                rows={3}
                onChange={(event) => onUpdateSlide({ notes: event.target.value })}
                placeholder="这一页要讲的重点…"
                className="min-h-16 w-full resize-none rounded-md border border-border/60 bg-background/70 px-2 py-1.5 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
              />
            </Field>
            <p className="text-micro text-muted-foreground">共 {slide.elements.length} 个元素 · 标题：{slideTitle(slide)}</p>
          </div>
        </Section>
      )}

      {slide && !element && slide.elements.length > 0 && (
        <Section title="元素">
          <div className="flex flex-col gap-1">
            {slide.elements.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectElement(item.id)}
                className="flex items-center justify-between gap-2 rounded-md border border-transparent px-2.5 py-1.5 text-left text-ui text-muted-foreground transition-colors duration-fast hover:border-border/60 hover:bg-muted/40 hover:text-foreground"
              >
                <span className="truncate">{item.name || item.type}</span>
                <span className="shrink-0 text-micro">{item.type}</span>
              </button>
            ))}
          </div>
        </Section>
      )}

      {element && (
        <>
          <Section title={`元素 · ${element.type}`}>
            <div className="grid grid-cols-2 gap-1.5">
              <Field label="X"><NumberInput label="X" value={element.x} onChange={(x) => onUpdateElement({ x })} /></Field>
              <Field label="Y"><NumberInput label="Y" value={element.y} onChange={(y) => onUpdateElement({ y })} /></Field>
              <Field label="宽"><NumberInput label="宽" value={element.width} min={8} max={stage.width} onChange={(width) => onUpdateElement({ width })} /></Field>
              <Field label="高"><NumberInput label="高" value={element.height} min={8} max={stage.height} onChange={(height) => onUpdateElement({ height })} /></Field>
              <Field label="旋转"><NumberInput label="旋转" value={element.rotation} min={-360} max={360} onChange={(rotation) => onUpdateElement({ rotation })} /></Field>
              <Field label="不透明度"><NumberInput label="不透明度" value={element.opacity} min={0} max={1} step={0.05} onChange={(opacity) => onUpdateElement({ opacity })} /></Field>
            </div>
            <div className="mt-2 flex items-center justify-between">
              <Button variant="ghost" size="xs" onClick={() => onSelectElement(null)}>取消选中</Button>
              <Button variant="destructive" size="xs" onClick={onRemoveElement}>
                <Trash2 className="mr-1 size-3" />删除元素
              </Button>
            </div>
          </Section>

          {element.type === 'text' && (
            <Section title="文字">
              <div className="flex flex-col gap-2">
                <textarea
                  value={element.text}
                  aria-label="元素文字"
                  rows={4}
                  maxLength={8000}
                  onChange={(event) => onUpdateElement({ text: event.target.value })}
                  className="min-h-20 w-full resize-none rounded-md border border-border/60 bg-background/70 px-2 py-1.5 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <Field label="字号"><NumberInput label="字号" value={element.fontSize} min={8} max={200} onChange={(fontSize) => onUpdateElement({ fontSize })} /></Field>
                  <Field label="字重">
                    <select
                      value={element.fontWeight}
                      aria-label="字重"
                      onChange={(event) => onUpdateElement({ fontWeight: Number(event.target.value) })}
                      className="h-7 w-full rounded-md border border-border/60 bg-background/70 px-2 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
                    >
                      {[400, 500, 600, 700].map((weight) => (
                        <option key={weight} value={weight}>{weight}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="字体">
                    <select
                      value={element.fontFamily}
                      aria-label="字体"
                      onChange={(event) => onUpdateElement({ fontFamily: event.target.value })}
                      className="h-7 w-full rounded-md border border-border/60 bg-background/70 px-2 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
                    >
                      <option value="sans">无衬线</option>
                      <option value="serif">衬线</option>
                      <option value="mono">等宽</option>
                    </select>
                  </Field>
                  <Field label="行高"><NumberInput label="行高" value={element.lineHeight} min={0.9} max={2.6} step={0.05} onChange={(lineHeight) => onUpdateElement({ lineHeight })} /></Field>
                </div>
                <div className="flex items-center gap-1">
                  {ALIGN_OPTIONS.map((option) => {
                    const Icon = option.icon
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-label={option.label}
                        title={option.label}
                        aria-pressed={element.align === option.id}
                        onClick={() => onUpdateElement({ align: option.id })}
                        className={cn(
                          'rounded-md border p-1 transition-colors duration-fast',
                          element.align === option.id
                            ? 'border-link/60 bg-primary/10 text-link'
                            : 'border-border/60 text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <Icon className="size-3.5" />
                      </button>
                    )
                  })}
                  <span className="mx-1 h-4 w-px bg-border" aria-hidden />
                  {VALIGN_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={element.valign === option.id}
                      onClick={() => onUpdateElement({ valign: option.id })}
                      className={cn(
                        'rounded-md border px-1.5 py-1 text-micro transition-colors duration-fast',
                        element.valign === option.id
                          ? 'border-link/60 bg-primary/10 text-link'
                          : 'border-border/60 text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <Field label="文字颜色">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      aria-label="文字颜色"
                      value={element.color}
                      onChange={(event) => onUpdateElement({ color: event.target.value })}
                      className="h-7 w-10 rounded-md border border-border/60 bg-background/70"
                    />
                    <span className="font-mono text-micro text-muted-foreground">{element.color.toUpperCase()}</span>
                  </div>
                </Field>
              </div>
            </Section>
          )}

          {element.type === 'shape' && (
            <Section title="形状">
              <div className="flex flex-col gap-2">
                <Field label="形状">
                  <select
                    value={element.shape}
                    aria-label="形状类型"
                    onChange={(event) => onUpdateElement({ shape: event.target.value })}
                    className="h-7 w-full rounded-md border border-border/60 bg-background/70 px-2 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
                  >
                    <option value="rect">矩形</option>
                    <option value="roundRect">圆角矩形</option>
                    <option value="ellipse">椭圆</option>
                    <option value="line">线条</option>
                  </select>
                </Field>
                <Field label="填充">
                  <input
                    type="color"
                    aria-label="形状填充"
                    value={element.fill === 'transparent' ? theme.accent : element.fill}
                    onChange={(event) => onUpdateElement({ fill: event.target.value })}
                    className="h-7 w-10 rounded-md border border-border/60 bg-background/70"
                  />
                </Field>
                <Field label="描边">
                  <input
                    type="color"
                    aria-label="形状描边"
                    value={element.stroke === 'transparent' ? theme.border : element.stroke}
                    onChange={(event) => onUpdateElement({ stroke: event.target.value })}
                    className="h-7 w-10 rounded-md border border-border/60 bg-background/70"
                  />
                </Field>
                <Field label="描边宽度"><NumberInput label="描边宽度" value={element.strokeWidth} min={0} max={40} onChange={(strokeWidth) => onUpdateElement({ strokeWidth })} /></Field>
              </div>
            </Section>
          )}

          {element.type === 'table' && (
            <Section title="表格">
              <div className="flex flex-col gap-2">
                <Field label="字号"><NumberInput label="表格字号" value={element.fontSize} min={8} max={72} onChange={(fontSize) => onUpdateElement({ fontSize })} /></Field>
                <label className="flex items-center gap-1.5 text-ui text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={element.headerRow}
                    onChange={(event) => onUpdateElement({ headerRow: event.target.checked })}
                  />
                  首行为表头
                </label>
                <p className="text-micro text-muted-foreground">{element.rows.length} 行 × {element.rows[0]?.length ?? 0} 列</p>
              </div>
            </Section>
          )}

          {element.type === 'chart' && (
            <Section title="图表">
              <div className="flex flex-col gap-2">
                <Field label="图表类型">
                  <select
                    value={element.chartType}
                    aria-label="图表类型"
                    onChange={(event) => onUpdateElement({ chartType: event.target.value })}
                    className="h-7 w-full rounded-md border border-border/60 bg-background/70 px-2 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
                  >
                    <option value="bar">柱状图</option>
                    <option value="line">折线图</option>
                    <option value="pie">饼图</option>
                  </select>
                </Field>
                <label className="flex items-center gap-1.5 text-ui text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={element.showLegend}
                    onChange={(event) => onUpdateElement({ showLegend: event.target.checked })}
                  />
                  显示图例
                </label>
                <p className="text-micro text-muted-foreground">{element.labels.length} 个分类 · {element.series.length} 个系列</p>
              </div>
            </Section>
          )}

          {element.type === 'image' && (
            <Section title="图片">
              <Field label="替代文字">
                <input
                  value={element.alt}
                  aria-label="图片替代文字"
                  maxLength={200}
                  onChange={(event) => onUpdateElement({ alt: event.target.value })}
                  className="h-7 w-full rounded-md border border-border/60 bg-background/70 px-2 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
                />
              </Field>
              <Field label="填充方式">
                <select
                  value={element.fit}
                  aria-label="图片填充方式"
                  onChange={(event) => onUpdateElement({ fit: event.target.value })}
                  className="mt-1 h-7 w-full rounded-md border border-border/60 bg-background/70 px-2 text-ui text-foreground outline-none transition-colors duration-fast focus:border-link/60"
                >
                  <option value="cover">裁剪填满</option>
                  <option value="contain">完整显示</option>
                </select>
              </Field>
            </Section>
          )}
        </>
      )}
    </div>
  )
}
