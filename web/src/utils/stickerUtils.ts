/**
 * 表情指令解析：把模型写的 `[表情: 描述]` / 旧的 `[表情包: 分类]`
 * 解析成 dsh-meme 的 `<sticker:packId/path>` 标记。
 *
 * 本地快速路径（精确 caption / 情绪桶轮换 / 关键词候选抽样）保证 0 网络延迟且不重复出同一张；
 * 本地不确定的短语统一交给后端 L1–L3 混合检索 + 曝光衰减 + 在线缓存飞轮（/api/stickers/resolve），
 * 并用「合批 + 在飞去重 + 短 TTL 缓存」避免流式 token 风暴打爆后端或在线额度。
 */
import { request } from '@/api'
import { resolveStickersBatch } from '@/api/stickers'
import type { StickerMeme } from '@/types/sticker'
import { replaceStickerMarkers, stickerMarkers } from '../../../bun-shared/conversation-intent'

const STICKER_DIRECTIVE_RE = /\[表情(?:包)?[:：]\s*([^\]\n]+)\]/g
const directiveRe = () => new RegExp(STICKER_DIRECTIVE_RE.source, 'g')

let cached: { at: number; memes: StickerMeme[] } | null = null
let inflight: Promise<StickerMeme[]> | null = null

/** 拉取全量启用图库索引；10 秒内复用，避免流式阶段每条消息都打后端。 */
export const STICKER_INDEX_EVENT = 'maxma:sticker-index-changed'

export async function loadStickerIndex(force = false): Promise<StickerMeme[]> {
  if (!force && cached && Date.now() - cached.at < 10_000) return cached.memes
  if (!force && inflight) return inflight
  inflight = request<{ memes?: StickerMeme[] }>('/stickers/index?packId=all')
    .then((data) => {
      const memes = Array.isArray(data.memes) ? data.memes : []
      cached = { at: Date.now(), memes }
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(STICKER_INDEX_EVENT))
      return memes
    })
    .catch(() => [])
    .finally(() => { inflight = null })
  return inflight
}

/** 图库增删/启停/导入在线缓存后调用：清索引缓存与待解析缓存，并通知已挂载组件刷新。 */
export function invalidateStickerIndex(): void {
  cached = null
  resolveCache.clear()
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(STICKER_INDEX_EVENT))
}

/** 与后端 packUrl 一致的安全本地图片地址（永远带 packId，避免跨图库 404）。 */
export function stickerFileUrl(packId: string, rel: string): string {
  const encodedRel = rel.split('/').filter(Boolean).map((s) => encodeURIComponent(s)).join('/')
  return `/api/stickers/file/${encodeURIComponent(packId)}/${encodedRel}`
}

export function stickerImageSrc(meme: Pick<StickerMeme, 'url' | 'packId' | 'path'>): string {
  return meme.url && meme.url.startsWith('/api/') ? meme.url : stickerFileUrl(meme.packId, meme.path)
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

/**
 * 情绪词 → 六桶。**与 bun-shared/sticker-moods.ts 保持一致**。
 *
 * 为什么前端不能直接 import 那份共享模块：`layer-isolation` 规定前端只能走
 * REST/WS，不许 import bun-shared/（会把前端钉死在后端内部形状上）。
 * 所以这里是镜像副本，由 `bun-sidecar/tests/sticker-moods.test.ts` 对账：
 * 两份表不一致就红，新增情绪词时两侧必须同步。
 */
const EMOTION_TAG_ALIASES: Record<string, string> = {
  开心: 'happy', 高兴: 'happy', 哈哈: 'happy', 嘻嘻: 'happy', 真好: 'happy',
  得意: 'happy', 厉害吧: 'happy', 棒: 'happy',
  爱心: 'happy', 爱你: 'happy', 想你: 'happy', 喜欢: 'happy', 亲: 'happy',
  撒娇: 'happy', 好不好嘛: 'happy', 人家: 'happy',
  生气: 'angry', 气死: 'angry', 哼: 'angry',
  委屈: 'sad', 难过: 'sad', 伤心: 'sad', 呜呜: 'sad', 哭: 'sad',
  悲伤: 'sad', 泪: 'sad',
  害羞: 'shy', 不好意思: 'shy', 羞: 'shy',
  尴尬: 'confused', 无语: 'confused', 晕: 'confused', 服了: 'confused',
  惊讶: 'confused', 真的吗: 'confused', 哇: 'confused', 天哪: 'confused',
  困惑: 'confused',
  日常: 'daily',
}
const MOOD_NAMES = ['happy', 'angry', 'sad', 'shy', 'confused', 'daily']

// 本地兜底轮换：记录每个键最近选过的 8 张（packId\0path），优先从其余候选里抽，避免「开心永远同一张」。
const recentLocalPicks = new Map<string, string[]>()

function pickVaried(key: string, pool: StickerMeme[]): StickerMeme | null {
  if (pool.length === 0) return null
  if (pool.length === 1) return pool[0]!
  const recent = recentLocalPicks.get(key) ?? []
  const fresh = pool.filter((m) => !recent.includes(`${m.packId}\u0000${m.path}`))
  const list = fresh.length > 0 ? fresh : pool
  const chosen = list[Math.floor(Math.random() * list.length)] || list[0]!
  const next = [...recent.filter((k) => k !== `${chosen.packId}\u0000${chosen.path}`), `${chosen.packId}\u0000${chosen.path}`]
  recentLocalPicks.set(key, next.slice(-8))
  return chosen
}

function resolveOne(token: string, memes: StickerMeme[]): StickerMeme | null {
  const raw = String(token || '').trim()
  if (!raw) return null
  // 精确 packId/rel（选择器点选用此内文，确保「点哪张发哪张」且输入框仍是方括号可读格式）
  if (raw.includes('/')) {
    const direct = memes.find((m) => `${m.packId}/${m.path}` === raw)
    if (direct) return direct
  }
  const value = normalize(token)
  const exact = memes.filter((m) => normalize(m.caption) === value)
  if (exact.length > 0) return pickVaried(`cap:${value}`, exact)
  // 只有确实命中别名或桶名时才按桶挑图；未知词走关键词/子串候选池抽样，
  // 绝不无条件落到 daily 桶，保持「未命中保留原文」契约。
  const known = EMOTION_TAG_ALIASES[value] ?? (MOOD_NAMES.includes(value) ? value : '')
  if (known) {
    const byTag = pickVaried(`tag:${known}`, memes.filter((m) => m.tag === known))
    if (byTag) return byTag
  }
  const byKeywordPool = memes.filter((m) => normalize(m.keywords).split(/\s+/).includes(value))
  if (byKeywordPool.length > 0) return pickVaried(`kw:${value}`, byKeywordPool)
  const byCaptionPool = memes.filter((m) => normalize(m.caption).includes(value))
  if (byCaptionPool.length > 0) return pickVaried(`sub:${value}`, byCaptionPool.slice(0, 60))
  return null
}

export function resolveStickerMeme(token: string, memes: StickerMeme[]): StickerMeme | null {
  return resolveOne(token, memes)
}

// ── 后端智能解析（微任务合批 + 在飞去重 + 短 TTL 结果缓存） ─────────────

const RESOLVE_POS_TTL = 8_000
const RESOLVE_NEG_TTL = 60_000
const RESOLVE_ERR_TTL = 5_000

const resolveCache = new Map<string, { at: number; marker: string | null; ttl: number }>()
const inflightByToken = new Map<string, Promise<string | null>>()
let batchQueue: Map<string, Array<(marker: string | null) => void>> = new Map()
let batchTimer: ReturnType<typeof setTimeout> | null = null

function readResolveCache(key: string): string | null | undefined {
  const entry = resolveCache.get(key)
  if (!entry) return undefined
  if (Date.now() - entry.at > entry.ttl) {
    resolveCache.delete(key)
    return undefined
  }
  return entry.marker
}

function writeResolveCache(key: string, marker: string | null, ttl: number): void {
  if (resolveCache.size > 600) {
    const oldest = resolveCache.keys().next().value
    if (oldest !== undefined) resolveCache.delete(oldest)
  }
  resolveCache.set(key, { at: Date.now(), marker, ttl })
}

async function flushResolveBatch(): Promise<void> {
  batchTimer = null
  const batch = batchQueue
  batchQueue = new Map()
  const tokens = [...batch.keys()].slice(0, 24)
  const extraTokens = [...batch.keys()].slice(24)
  if (extraTokens.length > 0) {
    // 超出单批 24 上限的转入下一轮（极罕见）
    for (const t of extraTokens) {
      const q = batchQueue.get(t) || []
      batchQueue.set(t, [...q, ...(batch.get(t) || [])])
    }
    if (!batchTimer) batchTimer = setTimeout(() => { void flushResolveBatch() }, 30)
  }
  try {
    const res = await resolveStickersBatch(tokens)
    const byToken = new Map(res.results.map((r) => [r.token.trim(), r.meme]))
    let hasOnlineNew = false
    for (const token of tokens) {
      const m = byToken.get(token)
      const marker = m ? `<sticker:${m.packId}/${m.path}>` : null
      if (m?.origin === 'online-cache') hasOnlineNew = true
      writeResolveCache(token, marker, marker ? RESOLVE_POS_TTL : RESOLVE_NEG_TTL)
      for (const cb of batch.get(token) || []) cb(marker)
    }
    if (hasOnlineNew) void loadStickerIndex(true).catch(() => [])
  } catch {
    // 网络/后端异常：不缓存失败（仅 5s 防抖），交给本地兜底
    for (const token of tokens) {
      writeResolveCache(token, null, RESOLVE_ERR_TTL)
      for (const cb of batch.get(token) || []) cb(null)
    }
  }
}

function requestRemoteMarker(token: string): Promise<string | null> {
  const key = normalize(token)
  if (!key) return Promise.resolve(null)
  const hit = readResolveCache(key)
  if (hit !== undefined) return Promise.resolve(hit)
  const existing = inflightByToken.get(key)
  if (existing) return existing

  const p = new Promise<string | null>((resolve) => {
    const cbs = batchQueue.get(key) || []
    batchQueue.set(key, [...cbs, resolve])
    if (!batchTimer) batchTimer = setTimeout(() => { void flushResolveBatch() }, 25)
  }).finally(() => {
    inflightByToken.delete(key)
  })
  inflightByToken.set(key, p)
  return p
}

function toMarker(meme: StickerMeme | null): string | null {
  return meme ? `<sticker:${meme.packId}/${meme.path}>` : null
}

/** 智能解析单个内文 token → `<sticker:...>` 标记（本地精确 caption 秒回，其余走后端混合/在线解析）。 */
export async function resolveStickerMarkerAsync(rawToken: string, memes?: StickerMeme[]): Promise<string | null> {
  const token = String(rawToken || '').trim()
  if (!token) return null
  const list = memes ?? (await loadStickerIndex().catch(() => []))
  if (token.includes('/')) {
    const exactPath = list.find((m) => `${m.packId}/${m.path}` === token)
    if (exactPath) return toMarker(exactPath)
  }
  const exact = list.filter((m) => normalize(m.caption) === normalize(token))
  if (exact.length > 0) {
    // 精确描述直接本地轮换；后端 /resolve 也认同 caption，省一次往返
    return toMarker(pickVaried(`cap:${normalize(token)}`, exact))
  }
  const remote = await requestRemoteMarker(token)
  if (remote) return remote
  return toMarker(resolveOne(token, list))
}

/** 解析一段文本中所有指令 → Map<原始指令串（含方括号）, `<sticker:...>`>。 */
export async function resolveDirectiveMarkerMap(text: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!text) return out
  const rawMatches = [...new Set(stickerMarkers(text).map((m) => m[0]).filter((raw) => raw.startsWith('[')))]
  if (rawMatches.length === 0) return out
  const innerTokens = rawMatches.map((raw) => raw.replace(/^\[表情(?:包)?[:：]\s*/, '').replace(/\]$/, ''))
  const resolved = await Promise.all(innerTokens.map((t) => resolveStickerMarkerAsync(t)))
  rawMatches.forEach((raw, i) => {
    const marker = resolved[i]
    if (marker) out.set(raw, marker)
  })
  return out
}

/** 把一段指令文本解析成贴纸标记；解析不到时保留原文，避免正文消失。 */
export async function replaceStickerDirectives(text: string): Promise<string> {
  if (!text) return text
  const map = await resolveDirectiveMarkerMap(text)
  if (map.size === 0) return text
  return replaceStickerMarkers(text, map)
}

/** 同步版本，供已加载索引的渲染组件或测试用。 */
export function resolveStickerDirectiveSync(text: string, memes: StickerMeme[]): string {
  const map = new Map<string, string>()
  for (const match of stickerMarkers(text)) {
    const raw = match[0]
    if (!raw.startsWith('[') || map.has(raw)) continue
    const token = raw.replace(/^\[表情(?:包)?[:：]\s*/, '').replace(/\]$/, '')
    const marker = toMarker(resolveOne(token, memes))
    if (marker) map.set(raw, marker)
  }
  return map.size ? replaceStickerMarkers(text, map) : text
}

/** 判断文本中是否含表情指令（新协议或旧协议）。 */
export function hasStickerDirective(text: string): boolean {
  return text.includes('[表情') && stickerMarkers(text).some((match) => match[0].startsWith('['))
}

export const EMOTION_TAG_RE = new RegExp(`\\[(${Object.keys(EMOTION_TAG_ALIASES).join('|')})\\]`, 'g')

/** 移除 agent-only 指令（旧调用点保留）。 */
export function stripStickerDirectives(text: string): string {
  const cleaned = text
    .replace(directiveRe(), '')
    .replace(EMOTION_TAG_RE, '')
    .replace(/\n{2,}/g, '\n')
    .trim()
  return cleaned
}
