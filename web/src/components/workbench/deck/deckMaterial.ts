import { api } from '@/api'
import type { MaterialDraft } from '@/api/materials'
import { useSessionStore } from '@/stores/session'
import { slideTitle } from '@/lib/deckLayouts'
import { renderDeckSlide } from '@/lib/deckSnapshot'
import type { DeckDoc, DeckElement, DeckSlide } from '@/types/deck'

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

function elementVisualBounds(element: DeckElement): Bounds {
  const padding = element.type === 'shape' ? Math.max(0, element.strokeWidth / 2) : 0
  const halfWidth = element.width / 2 + padding
  const halfHeight = element.height / 2 + padding
  const angle = (element.rotation * Math.PI) / 180
  const rotatedWidth = Math.abs(halfWidth * Math.cos(angle)) + Math.abs(halfHeight * Math.sin(angle))
  const rotatedHeight = Math.abs(halfWidth * Math.sin(angle)) + Math.abs(halfHeight * Math.cos(angle))
  const centerX = element.x + element.width / 2
  const centerY = element.y + element.height / 2
  return {
    x: centerX - rotatedWidth,
    y: centerY - rotatedHeight,
    width: rotatedWidth * 2,
    height: rotatedHeight * 2,
  }
}

export async function buildDeckMaterialDraft(
  deck: DeckDoc,
  slide: DeckSlide,
  element: DeckElement | null,
  renderSlide: typeof renderDeckSlide = renderDeckSlide,
): Promise<MaterialDraft> {
  const index = Math.max(0, deck.slides.findIndex((item) => item.id === slide.id))
  const pageLabel = `第${index + 1}页`
  const pageTitle = slideTitle(slide) || '无标题页'
  const elementLabel = element ? ` · ${element.name || element.type}` : ''
  const source = `演示 · ${deck.title} · ${pageLabel} · ${pageTitle}${elementLabel}`
  const title = `${deck.title} · ${pageLabel} · ${pageTitle}${elementLabel}`

  if (element?.hidden) throw new Error('选中内容已隐藏，无法保存')
  if (element?.type === 'text') {
    if (!element.text.trim()) throw new Error('选中内容没有可保存的文字')
    return { kind: 'text', title, source, content: element.text }
  }
  if (element?.type === 'image') {
    if (!element.src.startsWith('material://')) {
      return { kind: 'image', title, source, content: element.src }
    }
    const materialId = element.materialId || element.src.slice('material://'.length)
    const sessionId = useSessionStore.getState().sessionId
    if (!sessionId) throw new Error('当前会话不可用，无法读取图片材料')
    const { material } = await api.getMaterial(sessionId, materialId)
    if (material.kind !== 'image' || !material.content.startsWith('data:image/')) {
      throw new Error('图片材料内容无效，无法保存')
    }
    return { kind: 'image', title, source, content: material.content }
  }

  const snapshot = element
    ? await renderSlide(deck, { ...slide, elements: [element] }, index, 1.5, {
      transparent: true,
      bounds: elementVisualBounds(element),
    })
    : await renderSlide(deck, slide, index)
  return { kind: 'image', title, source, content: snapshot.dataUrl }
}
