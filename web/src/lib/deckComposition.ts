import type { DeckChartElement, DeckDoc, DeckEvidenceBinding, DeckEvidencePointer, DeckPhotoPosition, DeckSlideSeed } from '@/types/deck'
import { buildDeckFromCreate } from './deckCreate'
import { preflightDeck, type DeckPreflightIssue } from './deckPreflight'
import { extractClaimNumbers } from './deckRubric'
import { readDeckGap, verifiedThreshold } from './deckEvidenceLayouts'
import { deckPhotoElements, normalizePhotoPosition, photoSize, pickDeckPhoto, type PhotoAsset } from './deckPhoto'
import { deckTheme } from './deckThemes'
import { hasUniversityCoverIdentity, isUniversityPromotion, promotionIssues, promotionLayouts, promotionMilestones,
  promotionStatement, promotionSubjectMatches, universityAcademicFact, type PromotionLayout } from './deckPromotion'

export interface DeckEvidence {
  materialId?: string
  excerpt?: string
  source?: DeckEvidencePointer
}

export interface DeckPoint extends DeckEvidence {
  label: string
  value: number
  unit: string
}

export interface DeckPageBrief {
  title: string
  kind?: 'cover' | 'explanation' | 'process' | 'trend' | 'comparison' | 'lookup' | 'image' | 'closing' | 'conclusion-evidence'
  bullets?: string[]
  evidence?: DeckEvidence[]
  metric?: string
  points?: DeckPoint[]
  gap?: { actualLabel: string; target: number; targetSource: DeckEvidencePointer }
  image?: { materialId: string; caption: string; focus?: DeckPhotoPosition; alternatives?: Array<{ materialId: string; caption: string }> }
  design?: { layout: PromotionLayout; subject?: string; topic?: string }
}

export interface DeckBrief {
  title: string
  audience: string
  objective: string
  themeId?: string
  profile?: 'promotion'
  coverage?: string[]
  pages: DeckPageBrief[]
}

interface Material {
  kind: 'image' | 'text'
  title: string
  content: string
  source: string
  summary?: string
}

const tidy = (text: string) => text.trim().replace(/\s+/g, ' ')

export interface DeckSourceMeasure { label: string; header: string; value: number }
export type DeckEvidenceResolver = (pointer: DeckEvidencePointer) => {
  binding: DeckEvidenceBinding
  currentBinding: DeckEvidenceBinding
  claimText?: string
  measure: DeckSourceMeasure | null
}

export function chartEvidenceKey(chart: Pick<DeckChartElement, 'labels' | 'series' | 'chartType'>) {
  return JSON.stringify([chart.chartType, chart.labels, chart.series.map(({ name, values }) => [name, values])])
}

function hasMeasure(text: string, point: DeckPoint, metric: string): boolean {
  if (/[\r\n;；。]/.test(text)) return false
  const normalized = text.replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
  const unit = point.unit.trim()
  const measurements: number[] = []
  for (const match of normalized.matchAll(/[+-]?\d+(?:\.\d+)?/g)) {
    const before = normalized.slice(0, match.index)
    const after = normalized.slice(match.index + match[0].length).trimStart()
    if (!after.startsWith(unit) || /^[\p{L}\p{N}%‰]/u.test(after.slice(unit.length))) continue
    if (/(?:约|超过|至少|不足|近|不低于|不超过|~|≈|[<>])\s*$/.test(before) ||
        /^\s*[-~–—至到]\s*\d/.test(after.slice(unit.length))) return false
    if (!before.includes(point.label) || !before.includes(metric)) return false
    measurements.push(Number(match[0]))
  }
  return measurements.length === 1 && measurements[0] === point.value
}

// Month/quarter labels include the year so ordering across year boundaries is unambiguous.
function period(label: string): number | undefined {
  const month = /^(\d{4})(?:[-/.]|年)(0?[1-9]|1[0-2])月?$/.exec(label)
  if (month) return Number(month[1]) * 12 + Number(month[2])
  const quarter = /^(\d{4})[- ]?Q([1-4])$/i.exec(label)
  if (quarter) return Number(quarter[1]) * 12 + Number(quarter[2]) * 3
  if (/^\d{4}$/.test(label)) return Number(label) * 12
  return undefined
}

export function compileDeckBrief(brief: DeckBrief, lookup: (id: string) => Material | null, resolve?: DeckEvidenceResolver,
  profiles?: Readonly<Record<string, Partial<PhotoAsset>>>) {
  const diagnostics: Array<{ page: number; message: string }> = []
  const links: Array<{ title: DeckEvidenceBinding[]; chart: DeckEvidenceBinding[]; extras: Map<string, DeckEvidenceBinding[]> }> = []
  const titles = new Set<string>()
  const photos = new Map<number, { pick: NonNullable<ReturnType<typeof pickDeckPhoto>>; caption: string; focus?: DeckPhotoPosition; cover: boolean }>()
  const promotion = brief.profile === 'promotion'
  const university = promotion && isUniversityPromotion(brief.title)
  const usedPromotionPhotos = new Set<string>()
  const academicFacts = new Map<number, string>()
  let previousImage = ''
  const seeds = brief.pages.map((page, index): DeckSlideSeed => {
    const warn = (message: string) => diagnostics.push({ page: index + 1, message })
    const title = tidy(page.title)
    if (titles.has(title)) warn('标题重复，请写成该页独有的结论')
    if (/^(项目进展|项目概述|总结与展望|工作汇报|持续优化|稳步推进)[：:。\s]*$/.test(title) && page.kind !== 'cover') warn('标题缺少具体结论')
    titles.add(title)
    const rawBullets = [...new Set((page.bullets ?? []).map(tidy).filter(Boolean))]
    if (rawBullets.length > 4 || rawBullets.some((bullet) => bullet.length > 64)) warn('文字密度偏高，请删减至四条简短要点')
    const bullets = rawBullets.slice(0, 4)
    const references = new Set<string>()
    const verifiedExcerpts: string[] = []
    const bindings = { title: [] as DeckEvidenceBinding[], chart: [] as DeckEvidenceBinding[], extras: new Map<string, DeckEvidenceBinding[]>() }
    links.push(bindings)
    const fromSource = (evidence: DeckEvidence) => {
      if (!evidence.source || !resolve) throw new Error('无法读取所选资料证据')
      return resolve(evidence.source)
    }
    const validEvidence = (evidence: DeckEvidence): boolean => {
      if (!evidence.materialId || typeof evidence.excerpt !== 'string') return false
      const material = lookup(evidence.materialId)
      const excerpt = tidy(evidence.excerpt)
      if (material?.kind !== 'text' || !excerpt || !tidy(material.content).includes(excerpt)) return false
      references.add(`${material.source || material.title || evidence.materialId} · ${excerpt}`)
      verifiedExcerpts.push(excerpt)
      return true
    }
    let missingEvidence = false
    const proof = new Map<string, { text: string; evidence: DeckEvidenceBinding[] }>()
    for (const item of page.evidence ?? []) {
      if (item.source) {
        const source = fromSource(item)
        if (university && item.excerpt && !tidy(source.currentBinding.excerpt).includes(tidy(item.excerpt))) {
          // An exact excerpt in the session material can stand on its own as a source note.
          if (!validEvidence(item)) warn('引用定位的原文与给定摘录不一致，请重新定位并引用实际原文')
          continue
        }
        if (bindings.title.some((link) => link.claimId === source.binding.claimId && link.referenceId === source.binding.referenceId)) continue
        bindings.title.push(source.binding)
        verifiedExcerpts.push(source.currentBinding.excerpt)
        if (source.claimText) {
          const entry = proof.get(source.binding.claimId) ?? { text: tidy(source.claimText), evidence: [] }
          entry.evidence.push(source.binding)
          proof.set(source.binding.claimId, entry)
        }
      }
      else if (!validEvidence(item)) missingEvidence = true
    }
    if (missingEvidence) warn('部分结论的摘录无法在引用材料里找到')
    if (!references.size && !bindings.title.length && !(page.points?.length) && extractClaimNumbers([title, ...bullets].join(' ')).length > 0) {
      warn('本页数值结论缺少原文摘录，请补充证据或删掉未确认的数字')
    }
    const points = page.points ?? []
    const unit = points[0]?.unit?.trim()
    const metric = page.metric?.trim()
    const sourcedPoints = points.filter((point) => point.source)
    if (sourcedPoints.length && (sourcedPoints.length !== points.length || !unit || !metric)) {
      throw new Error(`第 ${index + 1} 页需要为所有数据点提供 XLSX 证据、指标与单位`)
    }
    for (const point of sourcedPoints) {
      const result = fromSource(point)
      const label = tidy(point.label)
      if (!result.measure || result.measure.label !== label || result.measure.value !== point.value ||
          result.measure.header !== `${metric}（${unit}）`) {
        throw new Error(`第 ${index + 1} 页「${label}」与单元格的标签、数值、指标或单位不一致`)
      }
      bindings.chart.push({ ...result.currentBinding, point: label })
    }
    const matched = points.length > 0 && points.length <= 8 && unit && metric &&
      new Set(points.map(({ label }) => tidy(label))).size === points.length &&
      points.every((point) => Number.isFinite(point.value) && point.unit.trim() === unit && tidy(point.label) &&
        (point.source || (hasMeasure(point.excerpt ?? '', point, metric) && validEvidence(point))))
    const base: DeckSlideSeed = { title, bullets }
    const finish = (seed: DeckSlideSeed) => ({ ...base, ...seed, notes: [...references].map((ref) => `来源 · ${ref}`).join('\n') })
    const design = promotion ? page.design : undefined
    if (university && index > 0 && index < brief.pages.length - 1) {
      const fact = universityAcademicFact([title, ...bullets], verifiedExcerpts)
      if (fact) academicFacts.set(index, fact)
    }
    if (design?.layout === 'statement') return finish({ layout: index === brief.pages.length - 1 ? 'closing' : 'blank' })
    if (design?.layout === 'milestones' && !page.image) return finish({ layout: 'steps' })
    if ((!points.length && !page.gap && page.image && (page.kind === 'cover' || page.kind === 'image')) ||
      (page.image && design && ['poster', 'editorial', 'milestones'].includes(design.layout))) {
      const cover = design ? design.layout === 'poster' : page.kind === 'cover'
      const focus = normalizePhotoPosition(page.image.focus)
      const choices = [page.image, ...(page.image.alternatives ?? []).slice(0, 7)].flatMap(({ materialId, caption }) => {
        const material = lookup(materialId)
        const size = material?.kind === 'image' && photoSize(material.content)
        const scan = profiles?.[materialId]
        return size && /^mat_[a-z0-9]{1,32}$/.test(materialId) && caption?.trim() &&
          (!promotion || (scan && !scan.unavailable && (!cover || !scan.darkField) &&
            promotionSubjectMatches(design?.subject ?? '', [title, ...bullets, ...(cover ? [caption] : [])].join(' '), material)))
          ? [{ ...scan, id: materialId, ...size, caption: tidy(caption), source: material.source, content: material.content }] : []
      })
      const recent = [...photos.entries()].filter(([pageIndex]) => index - pageIndex <= 2).map(([, { pick }]) => ({
        id: pick.asset.id, heading: pick.heading,
      }))
      const distinct = promotion ? choices.filter(({ content }) => !usedPromotionPhotos.has(content)) : choices
      const eligible = university && cover ? distinct.filter(({ id }) => {
        const material = lookup(id)
        return material && hasUniversityCoverIdentity(material)
      }) : distinct
      const pick = pickDeckPhoto(eligible, recent, eligible.length === 1 && eligible[0]?.id === page.image.materialId ? focus : undefined, false, cover ? 16 / 9 : 550 / 526)
      const selected = eligible.find(({ id }) => id === pick?.asset.id)
      if (pick && selected) {
        if (promotion) usedPromotionPhotos.add(selected.content)
        if (selected.source) references.add(`${selected.caption} · ${selected.source}（版面裁切）`)
        photos.set(index, { pick, caption: selected.caption, focus: selected.id === page.image.materialId ? focus : undefined, cover })
        previousImage = selected.id
        return finish({ layout: cover ? 'image-cover' : 'image-right',
          image: { src: `material://${selected.id}`, materialId: selected.id, caption: selected.caption, fit: 'cover' } })
      }
      if (university && cover) warn('大学封面须选用资料标题或摘要明确标出校门、广场、图书馆等可辨识主体的清晰照片。')
      else if (promotion && choices.length > eligible.length) warn('候选主图与前页重复，请改用同题材的其他照片或换成有证据的文字页。')
      else warn(promotion ? '主图未通过构图或素材核对。使用清晰原图，题图主题须同时出现在页面文字和材料的标题或摘要中，封面使用曝光充足的照片。' :
        '候选主图不可用或分辨率不足，请提供至少 960 × 540 的清晰原图')
      return finish({ layout: cover ? 'cover' : 'bullets' })
    }
    if (page.gap) {
      const gap = readDeckGap({ actualLabel: page.gap.actualLabel, target: page.gap.target, metric, unit })
      const actual = bindings.chart.find((item) => item.point === gap?.actualLabel)
      if (!gap || !matched || !actual || sourcedPoints.length < 2 || !page.gap.targetSource) {
        throw new Error(`第 ${index + 1} 页：关键差值页需要已核验的对比数据、实际值标签和门槛出处`)
      }
      if (gap.target < 0 || points.some((point) => point.value < 0)) throw new Error(`第 ${index + 1} 页：关键差值页只接受非负数据`)
      const target = fromSource({ source: page.gap.targetSource })
      if (verifiedThreshold(target.currentBinding.excerpt, target.measure, gap.metric, gap.unit) !== gap.target) {
        throw new Error(`第 ${index + 1} 页：门槛值、指标和单位须在选定出处中明确出现`)
      }
      const actualSource = { ...actual, point: undefined }
      bindings.extras.set('gap-hero', [actualSource, target.currentBinding])
      bindings.extras.set('gap-actual', [actualSource])
      bindings.extras.set('gap-target', [target.currentBinding])
      return finish({ layout: 'key-gap', gap, chart: { chartType: 'bar',
        labels: points.map(({ label }) => tidy(label)), series: [{ name: `${metric}（${unit}）`, values: points.map(({ value }) => value) }],
      } })
    }
    if (!points.length && (page.kind === 'conclusion-evidence' || (page.kind === 'closing' && !bullets.length)) && proof.size >= 2) {
      const displayed = [...proof.values()].slice(0, 3)
      displayed.forEach(({ evidence }, i) => bindings.extras.set(`evidence-${i + 1}`, evidence))
      return finish({ layout: 'conclusion-evidence', bullets: displayed.map(({ text }) => text) })
    }
    if (page.kind === 'conclusion-evidence' && proof.size < 2) warn('结论与证据页需要至少两条可定位的结论')
    if (points.length > 0 && !matched) {
      const sample = points.find((point) => !metric || !hasMeasure(point.excerpt ?? '', point, metric)) ?? points[0]!
      warn(`已省去数据图形。请核对「${sample.label}」的原文「${(sample.excerpt ?? '').slice(0, 90)}」，指标「${metric || '未填写'}」须与原文一致，且每条只包含一个同单位的精确值。`)
    }
    if (matched && metric && unit) {
      const labels = points.map(({ label }) => tidy(label))
      const values = points.map(({ value }) => value)
      const dates = labels.map(period)
      const trend = page.kind === 'trend' && dates.length >= 3 &&
        dates.every((date, i) => date !== undefined && (i === 0 || date > (dates[i - 1] ?? Infinity)))
      if (page.kind === 'trend' && !trend) warn('时间点不足或未按时间排序，使用明细表')
      if (values.length === 1) return finish({ layout: 'stats', stats: [{ value: `${values[0]} ${unit}`, label: `${metric} · ${labels[0]}` }] })
      if (page.kind === 'lookup' || (page.kind === 'trend' && !trend) || labels.some((label) => label.length > 8)) {
        return finish({ layout: 'table', table: { headerRow: true, rows: [['项目', `${metric}（${unit}）`], ...labels.map((label, i) => [label, String(values[i])])] } })
      }
      return finish({ layout: 'chart', chart: { chartType: trend ? 'line' : 'bar', labels, series: [{ name: `${metric}（${unit}）`, values }] } })
    }
    if (page.image) {
      const image = lookup(page.image.materialId)
      const caption = tidy(page.image.caption)
      if (image?.kind === 'image' && image.content.startsWith('data:image/') && caption && previousImage !== page.image.materialId) {
        previousImage = page.image.materialId
        if (image.source) references.add(image.source)
        return finish({ layout: 'image-right', image: { src: `material://${page.image.materialId}`, caption, alt: caption, fit: 'contain', materialId: page.image.materialId } })
      }
      warn('图片缺失、相邻页重复或缺少图注，已使用文字版式')
    }
    if (page.kind === 'image' && !page.image) warn('本页缺少可用图片')
    const layout = page.kind === 'cover' ? 'cover' : page.kind === 'closing' ? 'closing' :
      page.kind === 'process' && bullets.length >= 2 && bullets.every((item) => item.length <= 32) ? 'steps' : 'bullets'
    return finish({ layout, ...(layout === 'cover' ? { subtitle: brief.audience } : {}) })
  })
  const base = buildDeckFromCreate({ title: brief.title, themeId: brief.themeId ?? 'paper', slides: seeds })
  const deck: DeckDoc = { ...base, composed: true, ...(promotion ? { promotion: true, promotionCoverage: brief.coverage?.slice(0, 4) } : {}),
    ...(university ? { universityPromotion: true } : {}), slides: base.slides.map((slide, index) => {
    const chart = slide.elements.find((item) => item.type === 'chart')
    const binding = links[index]!
    if (!chart && binding.chart.length) binding.title.push(...binding.chart.map(({ point: _point, ...source }) => source))
    const photo = photos.get(index)
    const design = promotion ? brief.pages[index]?.design : undefined
    const { title = '', bullets = [] } = seeds[index]!
    const theme = deckTheme(base.themeId)
    const composed = design?.layout === 'milestones' ? promotionMilestones(title, bullets.slice(0, 3), theme,
      photo ? { asset: photo.pick.asset, caption: photo.caption } : undefined)
      : design?.layout === 'statement' ? promotionStatement(title, bullets[0] ?? '', theme)
      : photo ? deckPhotoElements({ ...photo, title, subtitle: bullets[0] ?? '', bullets, theme,
        ...(design?.layout === 'poster' && design.subject ? { coverCredit: photo.caption.includes(design.subject) ? photo.caption : `${design.subject} · ${photo.caption}` } : {}),
      }) : slide.elements
    const elements = composed.map((element) => {
      const evidence = element.type === 'chart' ? binding.chart : element.type === 'text' && element.role === 'title' ? binding.title
        : binding.extras.get(element.role ?? '') ?? []
      return evidence.length ? { ...element, evidence } : element
    })
    const warnings = diagnostics.filter(({ page }) => page === index + 1).map(({ message }) => message)
    return { ...slide, elements, ...(design && promotionLayouts.includes(design.layout) ? { promotionDesign: {
      layout: design.layout, subject: design.subject, materialId: photo?.pick.asset.id, topic: design.topic,
      ...(academicFacts.has(index) ? { verifiedFact: academicFacts.get(index) } : {}),
    } } : {}), ...(photo && !photo.cover && photo.pick.heading.x > .6 ? { layout: 'image-left' } : {}),
      ...(chart ? { chartEvidence: chartEvidenceKey(chart) } : {}),
      ...(warnings.length ? { layoutWarnings: [...(slide.layoutWarnings ?? []), ...warnings] } : {}) }
  }) }
  return { deck, diagnostics }
}

export function deckDeliveryCheck(deck: DeckDoc) {
  const report = preflightDeck(deck)
  if (!deck.composed) return report
  const promotion: DeckPreflightIssue[] = deck.promotion ? promotionIssues(deck.slides, deck.promotionCoverage, deck.universityPromotion).map(({ slide, message }) => ({
    code: 'PROMOTION_DESIGN', severity: 'block' as const, slideIndex: deck.slides.indexOf(slide), slideId: slide.id, message,
  })) : []
  const unsupported = deck.slides.flatMap((slide, slideIndex) => {
    const charts = slide.elements.filter((element) => element.type === 'chart')
    return charts.filter((chart) => charts.length > 1 || slide.chartEvidence !== chartEvidenceKey(chart))
      .map((chart) => ({ code: 'CHART_DATA_CHANGED', severity: 'block' as const, slideIndex, slideId: slide.id, elementId: chart.id,
        message: '图表数据与已核对的来源不一致，请用原始数据重新生成该图表' }))
  })
  const illegible = deck.slides.flatMap((slide, slideIndex) => slide.elements.flatMap((element) => {
    if (element.hidden || element.type !== 'text' || !element.text.trim()) return []
    const floor = element.role === 'title' ? 24 : element.role === 'body' ? 17 : 0
    return element.fontSize >= floor ? [] : [{ code: 'COMPOSITION_TEXT_TOO_SMALL', severity: 'block' as const,
      slideIndex, slideId: slide.id, elementId: element.id, message: `字号低于 ${floor}px，请缩短文字或调整版式` }]
  }))
  return { ...report, issues: [...report.issues, ...promotion, ...unsupported, ...illegible], blockers: [...report.blockers, ...promotion, ...unsupported, ...illegible] }
}
