import { describe, expect, test } from 'bun:test'

import { buildDeckMaterialDraft } from '@/components/workbench/deck/deckMaterial'
import type { DeckDoc, DeckSlide } from '@/types/deck'
import type { DeckSnapshot } from '@/lib/deckSnapshot'

const mockRender = async (_deck: DeckDoc, slide: DeckSlide, index: number): Promise<DeckSnapshot> => ({
  index,
  slideId: slide.id,
  title: '',
  dataUrl: 'data:image/png;base64,AA==',
  width: 1920,
  height: 1080,
})

const slide: DeckSlide = {
  id: 'slide-2',
  layout: 'title-bullets',
  background: '#fff',
  notes: '',
  elements: [
    {
      id: 'heading', type: 'text', role: 'title', text: 'Quarterly results', name: 'Heading',
      x: 50, y: 40, width: 500, height: 80, rotation: 0, opacity: 1,
      fontSize: 32, fontWeight: 600, fontFamily: 'sans', color: '#111', align: 'left', valign: 'top',
      lineHeight: 1.2, letterSpacing: 0,
    },
  ],
}

const deck: DeckDoc = {
  version: 1,
  id: 'deck-1',
  title: 'Quarterly review',
  aspect: '16:9',
  themeId: 'paper',
  slides: [{ ...slide, id: 'slide-1', elements: [] }, slide],
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
}

describe('deck material draft', () => {
  test('text selection preserves text and page-title provenance without rendering', async () => {
    const draft = await buildDeckMaterialDraft(deck, slide, slide.elements[0]!)
    expect(draft.kind).toBe('text')
    expect(draft.content).toBe('Quarterly results')
    expect(draft.title).toContain('第2页 · Quarterly results')
    expect(draft.source).toContain('第2页 · Quarterly results · Heading')
  })

  test('image selection preserves the source as an image draft without rendering', async () => {
    const image = {
      id: 'image-1', type: 'image' as const, name: 'Chart image', src: 'data:image/png;base64,abc', alt: '', fit: 'contain' as const,
      x: 20, y: 30, width: 200, height: 100, rotation: 0, opacity: 1,
    }
    const draft = await buildDeckMaterialDraft(deck, slide, image)
    expect(draft.kind).toBe('image')
    expect(draft.content).toBe(image.src)
    expect(draft.source).toContain('Chart image')
  })

  test('shape renders only the selected object with transparent rotated bounds', async () => {
    const shape = {
      id: 'shape-1', type: 'shape' as const, name: 'Badge', shape: 'rect' as const,
      x: 120, y: 80, width: 100, height: 40, rotation: 90, opacity: 1,
      fill: '#fff', stroke: '#111', strokeWidth: 4,
    }
    const draft = await buildDeckMaterialDraft(deck, { ...slide, elements: [...slide.elements, shape] }, shape,
      async (document, page, index, scale, options) => {
        expect(page.elements).toEqual([shape])
        expect(scale).toBe(1.5)
        expect(options?.transparent).toBe(true)
        expect(options?.bounds?.x).toBeCloseTo(148)
        expect(options?.bounds?.y).toBeCloseTo(48)
        expect(options?.bounds?.width).toBeCloseTo(44)
        expect(options?.bounds?.height).toBeCloseTo(104)
        return mockRender(document, page, index)
      })
    expect(draft.kind).toBe('image')
    expect(draft.source).toContain('Badge')
  })

  test('no selection identifies the current slide as an image draft', async () => {
    const draft = await buildDeckMaterialDraft(deck, slide, null, mockRender)
    expect(draft.kind).toBe('image')
    expect(draft.title).toBe('Quarterly review · 第2页 · Quarterly results')
    expect(draft.source).toBe('演示 · Quarterly review · 第2页 · Quarterly results')
  })
})
