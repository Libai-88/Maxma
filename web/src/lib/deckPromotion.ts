// Native adaptation of Zuvo Studio pitch-milestones (ee75c182, MIT).
// Page contracts and output verification follow PPT Master's per-page design flow.
import type { DeckElement, DeckSlide, DeckTheme } from '@/types/deck'
import { newId, shapeElement, textElement } from './deckLayoutPrimitives'
import { photoPosition, type PhotoAsset } from './deckPhoto'
import { hasDeckPreviewMark } from './deckVisualReview'

export const promotionLayouts = ['poster', 'editorial', 'milestones', 'statement'] as const
export type PromotionLayout = typeof promotionLayouts[number]
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export const isUniversityPromotion = (title: string) => /大学|学院|\buniversity\b|\bcollege\b/i.test(title)
const identityScene = /校门|牌坊|门楼|门牌|广场|主楼|行政楼|图书馆|地标|纪念碑|校区全景|校园全景|campus (?:gate|panorama|aerial)|main (?:gate|building)|\b(?:landmark|library|plaza)\b/i
const academicEntity = /学院|实验室|研究中心|学科|本科专业|博士点|学位点|工程师培养|培养项目|产业学院|research (?:cent(?:er|re)|laborator)|degree program/i

export function hasUniversityCoverIdentity(material: { title: string; summary?: string }) {
  return identityScene.test([material.title, material.summary].join(' '))
}

export function universityAcademicFact(copy: string[], evidence: string[]) {
  const sources = evidence.map(normalize)
  return copy.flatMap((line) => line.split(/[｜|，,。；;：:\n]/)).map((phrase) => phrase.trim()).find((phrase) => {
    const key = normalize(phrase)
    return key.length >= 7 && academicEntity.test(phrase) && sources.some((source) => source.includes(key))
  })
}

export function promotionSubjectMatches(subject: string, pageText: string, material: {
  title: string; summary?: string; source: string
}): boolean {
  const key = normalize(subject)
  return key.length >= 3 && /^https?:\/\//i.test(material.source) &&
    !hasDeckPreviewMark([material.title, material.summary, material.source].join(' ')) &&
    normalize(pageText).includes(key) && normalize(material.title + ' ' + (material.summary ?? '')).includes(key)
}

export function promotionMilestones(title: string, steps: string[], theme: DeckTheme,
  photo?: { asset: PhotoAsset; caption: string }): DeckElement[] {
  const elements: DeckElement[] = []
  const y = photo ? 408 : 248
  if (photo) {
    const frame = { x: 0, y: 0, width: 1280, height: 372 }
    elements.push({ id: newId('el'), type: 'image', name: '主图', role: 'image', ...frame, rotation: 0, opacity: 1,
      src: 'material://' + photo.asset.id, materialId: photo.asset.id, alt: photo.caption, fit: 'cover',
      position: photoPosition(photo.asset, frame, { x: .5, y: .45 }, { x: .5, y: .45 }) })
    elements.push(shapeElement('scrim', 'rect', { x: 0, y: 0, width: 1280, height: 178 }, '#111922', .84))
  }
  elements.push(textElement('title', title, { x: 76, y: 58, width: 1114, height: 108 },
    { fontSize: 57, minFontSize: 37, fontWeight: 700, color: photo ? '#FFFDF6' : theme.text }))
  if (photo) elements.push(textElement('caption', photo.caption, { x: 76, y: 378, width: 1120, height: 23 },
    { fontSize: 15, minFontSize: 12, color: theme.muted }))
  steps.forEach((copy, index) => {
    const separator = copy.indexOf('｜')
    const heading = separator < 0 ? copy : copy.slice(0, separator)
    const detail = separator < 0 ? '' : copy.slice(separator + 1)
    const x = 76 + index * 390
    elements.push(shapeElement('accent-bar', 'rect', { x, y: y + 42, width: 316, height: 2 }, theme.accent))
    elements.push(textElement('step-number', String(index + 1).padStart(2, '0'), { x, y, width: 100, height: 39 },
      { fontSize: 28, color: theme.accent, fontWeight: 700 }))
    elements.push(textElement('step-title', heading, { x, y: y + 55, width: 315, height: 68 },
      { fontSize: 31, minFontSize: 23, fontWeight: 700, color: theme.text }))
    if (detail) elements.push(textElement('step-detail', detail, { x, y: y + 130, width: 312, height: 110 },
      { fontSize: 23, minFontSize: 18, color: theme.text }))
  })
  return elements
}

export function promotionStatement(title: string, copy: string, theme: DeckTheme): DeckElement[] {
  return [
    shapeElement('accent-bar', 'rect', { x: 113, y: 195, width: 95, height: 5 }, theme.accent),
    textElement('title', title, { x: 113, y: 222, width: 1054, height: 178 },
      { fontSize: 79, minFontSize: 44, fontWeight: 700, color: theme.text }),
    ...(copy ? [textElement('subtitle', copy, { x: 113, y: 428, width: 1020, height: 108 },
      { fontSize: 30, minFontSize: 20, color: theme.muted })] : []),
  ]
}

export function promotionIssues(slides: DeckSlide[], planned: string[] = [], university = false) {
  const shown = slides.filter(({ hidden }) => !hidden)
  const issues: Array<{ slide: DeckSlide; message: string }> = []
  const coverage = [...new Set(planned.map(normalize).filter((topic) => topic.length >= 3))]
  const covered = new Set<string>()
  const photoSubjects: string[] = []
  const photoIds = new Set<string>()
  let academicFact = false
  for (const [index, slide] of shown.entries()) {
    const design = slide.promotionDesign
    const previous = shown[index - 1]?.promotionDesign?.layout
    const title = slide.elements.find((element) => element.type === 'text' && element.role === 'title' && !element.hidden)
    const image = slide.elements.find((element) => element.type === 'image' && element.role === 'image' && !element.hidden)
    const add = (message: string) => issues.push({ slide, message })
    if (!design || !title || title.type !== 'text' || !title.text.trim()) {
      add('缺少逐页设计或可见标题')
      continue
    }
    if (index === 0 && design.layout !== 'poster') add('首屏须使用带身份题图的封面')
    if (index === shown.length - 1 && design.layout !== 'statement') add('收尾须有明确的行动文案')
    const copy = normalize(slide.elements.flatMap((element) => element.type === 'text' && !element.hidden && element.role !== 'caption' ? [element.text] : []).join(' '))
    if (index > 0 && index < shown.length - 1 && design.verifiedFact && copy.includes(normalize(design.verifiedFact))) academicFact = true
    if (design.topic && design.layout !== 'poster' && index !== shown.length - 1) {
      const topic = normalize(design.topic)
      if (coverage.includes(topic) && copy.includes(topic)) covered.add(topic)
      else add('正文设计主题须来自全稿覆盖清单，并出现在可见文案中')
    }
    if (design.layout === 'milestones' && slide.elements.filter(({ role, hidden }) => role === 'step-title' && !hidden).length !== 3) {
      add('阶段页须有三个可见步骤')
    }
    if (design.layout === 'poster' || design.layout === 'editorial' || design.materialId) {
      if (image?.type !== 'image' || !design.materialId || image.materialId !== design.materialId ||
        image.src !== 'material://' + design.materialId || !design.subject) {
        add('可见主图与已核对的题图来源不一致')
      } else {
        const subject = normalize(design.subject)
        if (subject.length < 3 || !copy.includes(subject)) add(`可见文案须包含题图主题「${design.subject}」`)
        photoSubjects.push(subject)
        if (photoIds.has(design.materialId)) add('主图与前页重复，请更换题图')
        photoIds.add(design.materialId)
        if (design.layout === 'editorial' && title.x < image.x + image.width && image.x < title.x + title.width &&
          title.y < image.y + image.height && image.y < title.y + title.height) add('正文标题和主图重叠')
      }
    }
    if (previous === design.layout && shown[index - 2]?.promotionDesign?.layout === design.layout) add('连续三页使用同一构图')
  }
  const layouts = new Set(shown.map(({ promotionDesign }) => promotionDesign?.layout))
  if (shown.length && (layouts.size < 3 || !layouts.has('editorial'))) {
    issues.push({ slide: shown[0]!, message: '全稿至少使用三种构图，且应有题图与论点匹配的图文正文' })
  }
  if (shown.length && (coverage.length < 2 || coverage.some((topic) => !covered.has(topic)))) {
    issues.push({ slide: shown[0]!, message: '为全稿计划至少两个不同的内容主题，并分别在正文页填写 design.topic 和对应文案' })
  }
  if (shown.length && photoSubjects.length >= 3 && new Set(photoSubjects).size < 2) {
    issues.push({ slide: shown[0]!, message: '三张以上题图须覆盖至少两种相关主体，避免全稿重复同一个地点或场景' })
  }
  if (university && shown.length && !academicFact) {
    issues.push({ slide: shown[1] ?? shown[0]!, message: '办学正文须呈现至少一条可核对的学科、培养项目或科研机构事实。将具体名称或事实原样放到标题或要点，并在该页引用含它的原文摘录。' })
  }
  return issues
}
