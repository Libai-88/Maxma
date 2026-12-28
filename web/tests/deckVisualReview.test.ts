import { expect, test } from 'bun:test'
import { deckRenderIsBlank, hasDeckPreviewMark, profileDeckPhoto } from '../src/lib/deckVisualReview'
import { promotionSubjectMatches } from '../src/lib/deckPromotion'

// Adapted from PPT Master test_visual_review.py and Zuvo's visual-materials checks.
function pixels(width = 200, height = 100, rgb = [240, 240, 240, 255]) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let k = 0; k < data.length; k += 4) data.set(rgb, k)
  return { width, height, data }
}

test('pixels detect blank renders, retaining sparse legible dark lettering', () => {
  const image = pixels()
  expect(deckRenderIsBlank(image)).toBe(true)
  for (const x of [10, 14, 30, 48, 52]) {
    for (let y = 20; y < 28; y++) image.data.set([15, 15, 15, 255], (y * image.width + x) * 4)
  }
  expect(deckRenderIsBlank(image)).toBe(false)
})

test('a transparent or flat thumbnail is distinguished from a textured photo', () => {
  expect(profileDeckPhoto(pixels(200, 100, [0, 0, 0, 0]))).toMatchObject({ flat: true, coverage: 0 })
  expect(profileDeckPhoto(pixels())).toMatchObject({ flat: true, coverage: 100 })
  const image = pixels()
  for (let k = 0; k < image.data.length; k += 4) {
    const value = k / 4 % 160 + 60
    image.data.set([value, 245 - value / 2, value / 2, 255], k)
  }
  expect(profileDeckPhoto(image)).toMatchObject({ flat: false, coverage: 100 })
})

test('the photo subject must appear in page copy and independent material metadata', () => {
  const asset = { title: '校园教学楼', summary: '武汉理工大学余家头校区校门', source: 'https://commons.wikimedia.org/wiki/File:campus.jpg' }
  expect(promotionSubjectMatches('余家头校区', '走进余家头校区', asset)).toBe(true)
  expect(promotionSubjectMatches('材料科研', '材料科研扎根产业', asset)).toBe(false)
  expect(promotionSubjectMatches('余家头校区', '材料科研扎根产业', asset)).toBe(false)
  expect(hasDeckPreviewMark('素材图片，仅供预览')).toBe(true)
  expect(hasDeckPreviewMark('无水印，作者署名')).toBe(false)
})
