// Photo metrics adapted from Zuvo Studio studio/visual-review.js (ee75c182).
// Blank-render detection adapted from PPT Master scripts/visual_review.py (b2b44dfd).
// Both MIT licenses are preserved next to this file.
import type { PhotoAsset } from './deckPhoto'

interface DeckPixels {
  data: Uint8ClampedArray
  width: number
  height: number
}

const linear = Array.from({ length: 256 }, (_, value) => value <= 10 ? value / 3294.6 : ((value / 255 + .055) / 1.055) ** 2.4)
const luma = (data: Uint8ClampedArray, k: number) => linear[data[k]!]! * .2126 + linear[data[k + 1]!]! * .7152 + linear[data[k + 2]!]! * .0722
const contrast = (a: number, b: number) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05)

export function profileDeckPhoto({ data, width, height }: DeckPixels): Partial<PhotoAsset> {
  const areas = (['左上', '右上', '左下', '右下', '中间'] as const).map((zone, index) => {
    const x = Math.floor(width * [.04, .55, .04, .55, .295][index]!)
    const y = Math.floor(height * [.08, .08, .56, .56, .32][index]!)
    let ink = 0, white = 0, count = 0, edges = 0
    for (let row = y; row < y + Math.floor(height * .36); row++) {
      for (let col = x; col < x + Math.floor(width * .41); col++) {
        const k = (row * width + col) * 4
        if (data[k + 3]! < 150) continue
        const value = luma(data, k)
        ink += Number(contrast(.012, value) >= 4.5)
        white += Number(contrast(1, value) >= 4.5)
        count++
        if (col > 0) edges += Math.abs(value - luma(data, k - 4))
      }
    }
    const clear = count ? Math.max(ink, white) / count : 0
    return { zone, ink: ink >= white ? '深字' as const : '白字' as const, clear: Math.round(clear * 100),
      score: count ? clear - Math.min(.5, edges / count * 2) : -1 }
  }).sort((a, b) => b.score - a.score)
  const tones = new Set<number>()
  let occupied = 0, detail = 0, dark = 0
  for (let k = 0; k < data.length; k += 4) {
    if (data[k + 3]! < 80) continue
    occupied++
    const lum = luma(data, k)
    if (lum < .055) dark++
    tones.add((data[k]! >> 4) * 256 + (data[k + 1]! >> 4) * 16 + (data[k + 2]! >> 4))
    if ((k / 4) % width && data[k - 1]! >= 80 && Math.abs(lum - luma(data, k - 4)) > .025) detail++
  }
  return { flat: !occupied || (tones.size < 6 && detail < occupied * .008), darkField: dark > occupied * .67,
    coverage: Math.round(occupied / (width * height) * 100), detail: Math.round(detail / Math.max(1, occupied) * 100),
    zones: areas.filter(({ score }) => score >= .45).slice(0, 2).map(({ zone, ink, clear }) => ({ zone, ink, clear })) }
}

export function deckRenderIsBlank({ data, width, height }: DeckPixels): boolean {
  const total = width * height
  if (!total) return true
  const buckets = new Uint32Array(4096)
  let max = 0, dominant = 0
  for (let k = 0; k < data.length; k += 4) {
    const bucket = (data[k]! >> 4) * 256 + (data[k + 1]! >> 4) * 16 + (data[k + 2]! >> 4)
    const count = ++buckets[bucket]!
    if (count > max) { max = count; dominant = bucket }
  }
  if (max / total < .99) return false
  const red = ((dominant >> 8) & 15) * 16 + 8
  const green = ((dominant >> 4) & 15) * 16 + 8
  const blue = (dominant & 15) * 16 + 8
  let ink = 0, left = width, right = -1, top = height, bottom = -1
  for (let k = 0; k < data.length; k += 4) {
    if (Math.max(Math.abs(data[k]! - red), Math.abs(data[k + 1]! - green), Math.abs(data[k + 2]! - blue)) <= 32) continue
    const x = k / 4 % width
    const y = Math.floor(k / 4 / width)
    ink++
    left = Math.min(left, x); right = Math.max(right, x)
    top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  return ink / total < .0005 || (right - left + 1) * (bottom - top + 1) <= 2 * ink
}

// Source metadata screening adapted from Zuvo Studio src/assets/watermark.js.
export function hasDeckPreviewMark(input: string): boolean {
  const text = input.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
    .replace(/无水印|unwatermarked|no[-_]?watermark|watermark[-_]?free/g, '')
  return /shutterstock|istockphoto|gettyimages|dreamstime|depositphotos|alamy|123rf|视觉中国|图虫创意|千图网|摄图网|包图网|站酷海洛|vcg\.com|stock\.adobe\.com|watermark|带水印|样张预览|仅供预览|仅供试用|购买正版|试用样图|未授权预览|previewonly|抖音号|快手号|小红书号|bilibili|微信公众号|关注我|扫码下载/.test(text)
}
