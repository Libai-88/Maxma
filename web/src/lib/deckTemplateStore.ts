/**
 * 用户自定义模板的本地存储。
 *
 * 用户可以把一份 PPTX 存成模板：导入后按页保留结构，颜色收敛成语义 token，
 * 于是它和内置模板一样跟随主题换肤。存储走独立 IndexedDB，避免与 deck 文档
 * 共用版本号时互相牵制；localStorage 作兜底（隐私模式/测试环境）。
 */
import type { DeckDoc, DeckElement, DeckSlide, DeckTheme } from '@/types/deck'
import type { DeckTemplateElement, DeckTemplatePack, DeckTemplatePage } from '@/types/deckTemplate'
import { deckTheme } from './deckThemes'
import { deckTokenColors } from './deckTokens'

const DB_NAME = 'maxma-deck-templates'
const DB_VERSION = 1
const STORE = 'packs'
export const templateBackupStore = { name: STORE, open: openDb }
const FALLBACK_PREFIX = 'maxma.deck.template.'
const MAX_CUSTOM_PACKS = 40

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('无法打开模板数据库'))
  })
}

function newId(): string {
  return `custom_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
}

/**
 * 反解时的 token 优先级。
 *
 * 浅色主题下 `@inverse`（反差面板色）与 `@text` 可能是同一个色值，深色主题下
 * `@inverseText` 与 `@text` 又会撞在一起。语义上正文用 `@text`、反白文字用
 * `@inverseText` 更贴近原意，所以把它们排在派生色之前。
 */
const TOKEN_PRIORITY = [
  'text',
  'inverseText',
  'inverse',
  'background',
  'surface',
  'surfaceAlt',
  'muted',
  'accent',
  'border',
  'borderStrong',
  'textSoft',
  'imageSlot',
  'inverseSoft',
  'inverseSoftText',
]

function orderedTokens(table: Record<string, string>): Array<[string, string]> {
  const entries = Object.entries(table)
  const rank = (name: string) => {
    const index = TOKEN_PRIORITY.indexOf(name)
    return index < 0 ? TOKEN_PRIORITY.length : index
  }
  return entries.sort((a, b) => rank(a[0]) - rank(b[0]))
}

/**
 * 把真实色值反解成 token。
 *
 * 只认主题调色板里出现过的颜色（含由主题派生的反差色/边框色），
 * 其余保留原色值——用户自定义的品牌色不该被主题吃掉。
 */
function toToken(value: string, table: Record<string, string>): string {
  if (!value || !value.startsWith('#')) return value
  const upper = value.toUpperCase()
  const ordered = orderedTokens(table)
  for (const [token, color] of ordered) {
    if (color.toUpperCase() === upper) return `@${token}`
  }
  // 近似匹配：与某个 token 的通道差都在 6 以内就认为同色（导入时颜色常有微小偏移）。
  const parse = (hex: string) => {
    const clean = hex.replace('#', '').slice(0, 6)
    if (clean.length !== 6) return null
    const num = Number.parseInt(clean, 16)
    if (!Number.isFinite(num)) return null
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255] as [number, number, number]
  }
  const target = parse(upper)
  if (!target) return value
  for (const [token, color] of ordered) {
    const candidate = parse(color)
    if (!candidate) continue
    if (target.every((channel, index) => Math.abs(channel - candidate[index]!) <= 6)) return `@${token}`
  }
  return value
}

function slideToTemplateElement(
  element: DeckElement,
  table: Record<string, string>,
): DeckTemplateElement | null {
  const base = {
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height,
  }
  if (element.type === 'shape') {
    return {
      ...base,
      type: 'shape',
      role: 'decoration',
      shape: element.shape,
      ...(element.radius ? { radius: element.radius } : {}),
      fill: toToken(element.fill, table),
      stroke: toToken(element.stroke, table),
      strokeWidth: element.strokeWidth,
    }
  }
  if (element.type === 'image') {
    // 模板不该带上某份文档的图片内容；统一换成图片占位。
    return {
      ...base,
      type: 'image',
      role: 'picture',
      name: element.name || '图片占位',
      src: element.src.startsWith('data:image/svg+xml') ? element.src : IMAGE_PLACEHOLDER,
      alt: element.alt || '图片占位',
      fit: element.fit,
    }
  }
  if (element.type === 'text') {
    return {
      ...base,
      type: 'text',
      role: element.role || 'text',
      name: element.name || element.text.slice(0, 24),
      text: element.text,
      fontSize: element.fontSize,
      fontWeight: element.fontWeight,
      fontFamily: element.fontFamily,
      color: toToken(element.color, table),
      align: element.align,
      valign: element.valign,
      lineHeight: element.lineHeight,
      letterSpacing: element.letterSpacing,
    }
  }
  // 表格与图表结构过于依赖具体数据，不适合做模板骨架。
  return null
}

const IMAGE_PLACEHOLDER = (() => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450">'
    + '<rect width="800" height="450" fill="#EEF2F6"/>'
    + '<g fill="none" stroke="#CBD5E1" stroke-width="6" stroke-linejoin="round">'
    + '<rect x="316" y="168" width="168" height="118" rx="10"/>'
    + '<path d="M316 250l44-44 42 42 32-32 50 50"/></g>'
    + '<circle cx="382" cy="204" r="13" fill="#CBD5E1"/></svg>'
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
})()

const ROLE_BY_LAYOUT: Record<string, DeckTemplatePage['role']> = {
  cover: 'cover',
  section: 'section',
  closing: 'closing',
  blank: 'blank',
  imported: 'content',
}

/** 把一份 DeckDoc 转成模板包；元素颜色尽量收敛成语义 token。 */
export function deckToTemplatePack(
  deck: DeckDoc,
  options: { name?: string; sourcePath?: string } = {},
): DeckTemplatePack {
  const theme = deckTheme(deck.themeId)
  const table = deckTokenColors(theme)
  const pages: DeckTemplatePage[] = deck.slides
    .map((slide: DeckSlide): DeckTemplatePage => {
      const elements = slide.elements
        .map((element) => slideToTemplateElement(element, table))
        .filter((element): element is DeckTemplateElement => element !== null)
      return {
        layout: slide.layout || 'imported',
        name: slide.layout || '导入版式',
        role: ROLE_BY_LAYOUT[slide.layout] ?? 'content',
        background: toToken(slide.background, table),
        elements,
        source: slide.id,
      }
    })
    .filter((page) => page.elements.length > 0)
  return {
    id: newId(),
    name: (options.name || deck.title || '自定义模板').slice(0, 60),
    summary: `来自 ${options.sourcePath || deck.title || '本地文件'} 的 ${pages.length} 页版式。`,
    aspect: deck.aspect,
    themeId: deck.themeId,
    source: {
      repo: 'local',
      license: '用户自有素材',
      path: options.sourcePath || deck.title || '',
    },
    pages,
  }
}

function fallbackReadAll(): DeckTemplatePack[] {
  if (typeof localStorage === 'undefined') return []
  const out: DeckTemplatePack[] = []
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index) ?? ''
      if (!key.startsWith(FALLBACK_PREFIX)) continue
      const raw = localStorage.getItem(key)
      if (!raw) continue
      try {
        const parsed = JSON.parse(raw) as DeckTemplatePack
        if (parsed?.id && Array.isArray(parsed.pages)) out.push(parsed)
      } catch { /* 跳过损坏项 */ }
    }
  } catch { /* 存储被禁用 */ }
  return out
}

function fallbackWrite(pack: DeckTemplatePack): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(FALLBACK_PREFIX + pack.id, JSON.stringify(pack))
    return true
  } catch {
    return false
  }
}

function fallbackDelete(id: string): void {
  if (typeof localStorage === 'undefined') return
  try { localStorage.removeItem(FALLBACK_PREFIX + id) } catch { /* ignore */ }
}

/** 读取全部自定义模板，按名称排序。 */
export async function listCustomTemplatePacks(): Promise<DeckTemplatePack[]> {
  if (!hasIndexedDb()) return fallbackReadAll()
  try {
    const db = await openDb()
    try {
      const values = await new Promise<unknown[]>((resolve, reject) => {
        const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll()
        request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : [])
        request.onerror = () => reject(request.error)
      })
      return values
        .filter((value): value is DeckTemplatePack => Boolean(value && typeof value === 'object' && Array.isArray((value as DeckTemplatePack).pages)))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    } finally {
      db.close()
    }
  } catch {
    return fallbackReadAll()
  }
}

/** 保存（或覆盖）一份自定义模板。 */
export async function saveCustomTemplatePack(pack: DeckTemplatePack): Promise<boolean> {
  if (!pack?.id || pack.pages.length === 0) return false
  if (!hasIndexedDb()) return fallbackWrite(pack)
  try {
    const db = await openDb()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite')
        tx.objectStore(STORE).put(pack)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error ?? new Error('模板保存被中止'))
      })
      return true
    } finally {
      db.close()
    }
  } catch {
    return fallbackWrite(pack)
  }
}

export async function deleteCustomTemplatePack(id: string): Promise<void> {
  if (!id) return
  if (hasIndexedDb()) {
    try {
      const db = await openDb()
      try {
        await new Promise<void>((resolve) => {
          const tx = db.transaction(STORE, 'readwrite')
          tx.objectStore(STORE).delete(id)
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
        })
      } finally {
        db.close()
      }
    } catch { /* 走兜底清理 */ }
  }
  fallbackDelete(id)
}

/** 自定义模板上限校验，超出时拒绝新增（覆盖同名不受限）。 */
export async function canAddCustomTemplatePack(): Promise<boolean> {
  const packs = await listCustomTemplatePacks()
  return packs.length < MAX_CUSTOM_PACKS
}

export { MAX_CUSTOM_PACKS }

/** 供测试与预览：把任意主题色映射回 token 的纯函数。 */
export function colorToTemplateToken(value: string, theme: DeckTheme): string {
  return toToken(value, deckTokenColors(theme))
}
