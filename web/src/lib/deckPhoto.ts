// Adapted from Zuvo Studio visual-composer.js (ee75c182), MIT.
// See deckPhoto.LICENSE for the upstream license.
import type { DeckElement, DeckPhotoPosition, DeckTheme } from '@/types/deck'
import { bulletsText, newId, shapeElement, textElement } from './deckLayoutPrimitives'
import { fallbackTextWidth } from './deckTextMetrics'

const zones = { '左上': [.25, .25], '右上': [.75, .25], '左下': [.25, .75], '右下': [.75, .75], '中间': [.5, .5] } as const
type Zone = keyof typeof zones
export interface PhotoAsset {
  id: string
  width: number
  height: number
  unavailable?: boolean
  flat?: boolean
  coverage?: number
  detail?: number
  darkField?: boolean
  zones?: Array<{ zone: Zone; ink: '白字' | '深字'; clear: number }>
}
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

export function normalizePhotoPosition(value: unknown): DeckPhotoPosition | undefined {
  const point = value as Partial<DeckPhotoPosition> | undefined
  if (typeof point?.x !== 'number' || typeof point.y !== 'number' || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return
  return { x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1) }
}

export function pickDeckPhoto(assets: PhotoAsset[], recent: Array<{ id: string; heading: DeckPhotoPosition }>,
  focus?: DeckPhotoPosition, bright = false, frameRatio = 16 / 9) {
  const previous = recent.at(-1)?.heading
  const choices = assets.flatMap((asset) => {
    if (asset.unavailable || asset.flat || asset.width < 960 || asset.height < 540 || (asset.coverage ?? 100) < 85) return []
    const used = recent.some(({ id }) => id === asset.id)
    const crop = Math.min(asset.width / asset.height / frameRatio, frameRatio * asset.height / asset.width)
    return (asset.zones?.length ? asset.zones : [{ zone: '左下', ink: '白字', clear: 0 }] as const).map((zone) => {
      let [x, y]: [number, number] = [...zones[zone.zone]]
      if (focus && Math.abs(focus.x - x) < .31 && Math.abs(focus.y - y) < .38) {
        if (Math.abs(focus.x - .5) < 132 / 1280) y = focus.y < .5 ? .75 : .25
        x = focus.x < .5 ? .75 : .25
      }
      const repeated = previous && Math.abs(previous.x - x) < .22 && Math.abs(previous.y - y) < .3
      const daylight = bright ? (zone.ink === '深字' ? 18 : 0) - (asset.darkField ? 52 : 0) : 0
      const score = daylight + (used ? -110 : 0) + crop * 23 + Math.min(asset.detail ?? 0, 22) * .45 + zone.clear * .55 - (repeated ? 26 : 0)
      return { asset, heading: { x, y }, score }
    })
  })
  return choices.sort((a, b) => b.score - a.score)[0]
}

export function photoCrop(imageWidth: number, imageHeight: number, frameWidth: number, frameHeight: number, position: DeckPhotoPosition) {
  const density = Math.min(imageWidth / frameWidth, imageHeight / frameHeight)
  const width = frameWidth * density
  const height = frameHeight * density
  return { x: (imageWidth - width) * position.x, y: (imageHeight - height) * position.y, width, height }
}

export function photoPosition(asset: PhotoAsset, frame: { width: number; height: number },
  focus: DeckPhotoPosition, target: DeckPhotoPosition): DeckPhotoPosition {
  const crop = photoCrop(asset.width, asset.height, frame.width, frame.height, { x: 0, y: 0 })
  const axis = (size: number, span: number, point: number, anchor: number) => {
    const travel = size - span
    return travel < 1e-6 ? .5 : clamp((size * point - anchor * span) / travel, 0, 1)
  }
  return { x: axis(asset.width, crop.width, focus.x, target.x), y: axis(asset.height, crop.height, focus.y, target.y) }
}

// Read only the header. Candidate images already belong to the current session.
export function photoSize(source: string): { width: number; height: number } | undefined {
  const match = /^data:image\/(jpeg|png|webp);base64,/.exec(source)
  if (!match) return
  try {
    const bytes = Uint8Array.from(atob(source.slice(match[0].length, match[0].length + 262144)), (char) => char.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    if (match[1] === 'png' && view.getUint32(0) === 0x89504e47 && view.getUint32(12) === 0x49484452) {
      return { width: view.getUint32(16), height: view.getUint32(20) }
    }
    if (match[1] === 'webp' && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
      const kind = view.getUint32(12)
      const u24 = (offset: number) => bytes[offset]! + bytes[offset + 1]! * 256 + bytes[offset + 2]! * 65536
      if (kind === 0x56503858) return { width: 1 + u24(24), height: 1 + u24(27) }
      if (kind === 0x5650384c && bytes[20] === 0x2f) {
        const packed = view.getUint32(21, true)
        return { width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff) }
      }
      if (kind === 0x56503820 && u24(23) === 0x2a019d) {
        return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
      }
    }
    if (view.getUint16(0) !== 0xffd8) return
    for (let index = 2; index + 8 < bytes.length;) {
      if (bytes[index++] !== 0xff) return
      while (bytes[index] === 0xff) index++
      const marker = bytes[index++]!
      if (marker === 0xda || marker === 0xd9) return
      const length = view.getUint16(index)
      if (length < 2) return
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: view.getUint16(index + 5), height: view.getUint16(index + 3) }
      }
      index += length
    }
  } catch { return }
}

export function deckPhotoElements({ title, subtitle, bullets, caption, pick, focus, cover, theme, coverCredit }: {
  title: string; subtitle: string; bullets: string[]; caption: string; pick: NonNullable<ReturnType<typeof pickDeckPhoto>>
  focus?: DeckPhotoPosition; cover: boolean; theme: DeckTheme; coverCredit?: string
}): DeckElement[] {
  const right = pick.heading.x > .6
  const center = cover && pick.heading.x === .5
  const upper = pick.heading.y < .4
  const x = right ? cover ? 600 : 670 : 70
  const width = center ? 1140 : cover ? 610 : 540
  const align = center ? 'center' : right && cover ? 'right' : 'left'
  const frame = cover
    ? { x: 0, y: 0, width: 1280, height: 720 }
    : { x: right ? 70 : 660, y: 74, width: 550, height: 526 }
  const position = photoPosition(pick.asset, frame, focus ?? { x: .5, y: .5 },
    { x: cover ? right ? .27 : center ? .5 : .73 : .5, y: cover ? upper ? .67 : .34 : .5 })
  const elements: DeckElement[] = [{
    id: newId('image'), name: '主图', role: 'image', type: 'image', ...frame, rotation: 0, opacity: 1,
    src: 'material://' + pick.asset.id, materialId: pick.asset.id, alt: caption, fit: 'cover', position,
  }]
  const top = cover ? upper ? 88 : center ? 215 : 352 : 142
  if (cover) {
    const scrim = center ? { x: 0, y: 140, width: 1280, height: 440 }
      : { x: right ? 546 : 0, y: 0, width: 734, height: 720 }
    elements.push(shapeElement('scrim', 'rect', scrim, '#111922', .84))
  }
  const ink = cover ? '#FFFDF6' : theme.text
  const accent = cover ? '#D6E5F1' : theme.accent
  elements.push(shapeElement('accent-bar', 'rect',
    { x: align === 'right' ? x + width - 62 : align === 'center' ? 609 : x, y: top - 17, width: 62, height: 4 }, accent))
  const editorialTitleWidth = cover ? 0 : fallbackTextWidth(title,
    { fontSize: 56, fontFamily: 'sans', fontWeight: 700, letterSpacing: 0, lineHeight: 1.13 })
  const titleSize = cover ? 79 : Math.max(40, Math.min(56, Math.floor(56 * width * .96 / Math.max(1, editorialTitleWidth))))
  const singleLine = !title.includes('\n') && editorialTitleWidth * titleSize / 56 <= width * .96
  const headingHeight = cover ? 144 : singleLine ? Math.ceil(titleSize * 1.35) : 134
  elements.push(textElement('title', title, { x, y: top, width, height: headingHeight },
    { fontSize: titleSize, minFontSize: cover ? 46 : 34, color: ink, fontWeight: 700, lineHeight: 1.13, align }))
  const copy = cover ? subtitle : bulletsText(bullets)
  if (copy) elements.push(textElement(cover ? 'subtitle' : 'body', copy,
    { x, y: top + headingHeight + 15, width, height: cover ? 74 : 290 },
    { fontSize: cover ? 27 : 26, minFontSize: 19, color: ink, lineHeight: 1.4, align }))
  if (!cover) elements.push(textElement('caption', caption,
    { x: frame.x, y: frame.y + frame.height + 12, width: frame.width, height: 42 },
    { fontSize: 15, minFontSize: 12, color: theme.muted, lineHeight: 1.2 }))
  if (cover && coverCredit) elements.push(textElement('photo-credit', coverCredit,
    { x, y: center ? 526 : 644, width, height: 44 }, { fontSize: 15, minFontSize: 13, color: '#D6E5F1', lineHeight: 1.2, align }))
  return elements
}
