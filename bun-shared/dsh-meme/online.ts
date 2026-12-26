/**
 * 在线表情包搜索与离线缓存飞轮（Maxma 原创；在线源 memecub.com，接口数据与代码 MIT）。
 *
 * 链路：本地图库优先 → 本地无好图且开启在线模式时查 memecub（免 Key 或可选 Bearer Key）
 *      → 结果做 24h 查询缓存（命中缓存不消耗每日额度）→ 图片下载进 `maxma_online_cache` 图库并写 SQLite 索引
 *      → 后续同词/近义词全部走本地检索（离线可用、跨进程可复用）。
 *
 * 安全约束：
 *   - 仅允许 HTTPS 且域名属于 `*.code-nav.cn` / `*.memecub.com` 白名单（API 与图片 CDN 均为该官方域）；
 *   - 跳转手动跟随（最多 2 跳），每一跳重新校验白名单与公网 IP（拒绝环回/内网/链路本地地址）；
 *   - 体积上限 8MB + 文件魔数嗅探（只认 png/jpg/gif/webp），不信任 URL 扩展名或 Content-Type；
 *   - 过滤 `profane` 粗俗条目；`onlineMode: "local"` 时完全不发起任何网络请求。
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dns from 'node:dns/promises';

import { ensurePackAt, openIndexWriter } from './memes';
import { moodForWord } from '../sticker-moods';

export const ONLINE_CACHE_PACK_ID = 'maxma_online_cache';
export const MEMECUB_API_BASE = 'https://memecub.com/api/v1/search';

export type OnlineMode = 'local' | 'hybrid' | 'online';

export interface OnlineSettingsLike {
  onlineMode?: string;
  onlineApiKey?: string;
  onlineDailyBudget?: number;
}

export interface OnlineMemeItem {
  title: string;
  url: string;
  thumbUrl: string;
  pageUrl: string;
  format: string;
  licenseCode: string;
  licenseName: string;
  attribution: string;
  commercialUse: boolean;
  attributionRequired: boolean;
}

export interface OnlineQuota {
  budget: number;
  used: number;
  remaining: number;
  date: string;
}

export interface CachedOnlineMeme {
  packId: string;
  path: string;
  tag: string;
  caption: string;
  keywords: string;
  file_name: string;
  license: string;
}

interface CacheRecord {
  rel: string;
  tag: string;
  caption: string;
  keywords: string;
  file_name: string;
  license: string;
  title: string;
  pageUrl: string;
  at: number;
}

interface QueryCacheEntry {
  at: number;
  items: OnlineMemeItem[];
}

interface OnlineState {
  usage: { date: string; searches: number };
  queries: Record<string, QueryCacheEntry>;
}

export interface OnlineCommonOptions {
  stateDir: string;
  settings?: OnlineSettingsLike;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** 仅用于单元测试注入假域名/假 fetch；线上永远做 DNS 公网校验。 */
  skipDnsCheck?: boolean;
}

const POS_TTL_MS = 24 * 60 * 60 * 1000;
const NEG_TTL_MS = 15 * 60 * 1000;
const MAX_QUERY_CACHE = 250;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_DIM = 4096;

export function normalizeOnlineMode(value: unknown): OnlineMode {
  return value === 'local' || value === 'online' ? value : 'hybrid';
}

export function effectiveOnlineApiKey(s?: OnlineSettingsLike): string {
  const fromSetting = String(s?.onlineApiKey || '').trim();
  return fromSetting || String(process.env.MAXMA_MEMECUB_API_KEY || '').trim();
}

export function effectiveOnlineBudget(s?: OnlineSettingsLike): number {
  const configured = Number(s?.onlineDailyBudget);
  if (Number.isFinite(configured) && configured > 0) return Math.min(10000, Math.floor(configured));
  return effectiveOnlineApiKey(s) ? 150 : 18;
}

function localDateString(now: number): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function stateFilePath(stateDir: string): string {
  return path.join(stateDir, 'online-state.json');
}

function emptyState(now: number): OnlineState {
  return { usage: { date: localDateString(now), searches: 0 }, queries: {} };
}

function readState(stateDir: string, now: number): OnlineState {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFilePath(stateDir), 'utf8')) as Partial<OnlineState>;
    const today = localDateString(now);
    const usage = raw.usage?.date === today
      ? { date: today, searches: Math.max(0, Number(raw.usage.searches) || 0) }
      : { date: today, searches: 0 };
    const queries: Record<string, QueryCacheEntry> = {};
    for (const [k, v] of Object.entries(raw.queries || {})) {
      if (v && Array.isArray(v.items) && typeof v.at === 'number') queries[k] = { at: v.at, items: v.items };
    }
    return { usage, queries };
  } catch {
    return emptyState(now);
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.copyFileSync(tmp, file);
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
}

export function onlineQuota(stateDir: string, settings?: OnlineSettingsLike, now: () => number = () => Date.now()): OnlineQuota {
  const budget = effectiveOnlineBudget(settings);
  const s = readState(stateDir, now());
  const used = Math.min(s.usage.searches, budget);
  return { budget, used, remaining: Math.max(0, budget - used), date: s.usage.date };
}

/** 校验图片 URL 是否在可信 CDN 白名单内（仅 HTTPS、无 userinfo、无自定义端口）。 */
export function isAllowedOnlineImageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '443') return false;
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    return host === 'code-nav.cn' || host.endsWith('.code-nav.cn') || host === 'memecub.com' || host.endsWith('.memecub.com');
  } catch {
    return false;
  }
}

function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase();
  const mapped = v.startsWith('::ffff:') ? v.slice(7) : v;
  if (mapped.includes('.')) {
    const parts = mapped.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (!v.includes(':')) return true;
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
}

const dnsCache = new Map<string, { at: number; ok: boolean }>();

async function hostResolvesPublic(hostname: string, skipDnsCheck = false): Promise<boolean> {
  if (skipDnsCheck) return true;
  const cached = dnsCache.get(hostname);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.ok;
  let ok = false;
  try {
    const addrs = await dns.lookup(hostname, { all: true });
    ok = addrs.length > 0 && addrs.every((a) => !isPrivateAddress(a.address));
  } catch {
    ok = false;
  }
  dnsCache.set(hostname, { at: Date.now(), ok });
  return ok;
}

function cleanCaptionText(raw: string, maxLen = 40): string {
  return String(raw || '')
    .replace(/[【】\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function parseMemecubPayload(json: unknown): OnlineMemeItem[] {
  const data = (json as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const out: OnlineMemeItem[] = [];
  for (const raw of data) {
    const it = raw as Record<string, unknown>;
    if (!it || it.profane === true) continue;
    const url = String(it.url || '');
    if (!isAllowedOnlineImageUrl(url)) continue;
    const titleZh = cleanCaptionText(String(it.title_zh || ''), 40);
    const titleEn = cleanCaptionText(String(it.title || ''), 40);
    const title = titleZh || titleEn || '表情';
    const tagsZh = Array.isArray(it.tags_zh) ? it.tags_zh.map((t) => cleanCaptionText(String(t), 20)).filter(Boolean).slice(0, 8) : [];
    const thumbCandidate = String(it.thumb_url || '');
    const thumbUrl = isAllowedOnlineImageUrl(thumbCandidate) ? thumbCandidate : url;
    const license = (it.license && typeof it.license === 'object' ? it.license : {}) as Record<string, unknown>;
    out.push({
      title,
      url,
      thumbUrl,
      pageUrl: String(it.page_url || 'https://memecub.com/').slice(0, 300),
      format: String(it.format || '').toLowerCase(),
      licenseCode: String(license.code || 'web'),
      licenseName: String(license.name || license.code || 'Web collected'),
      attribution: String(it.attribution || ''),
      commercialUse: license.commercial_use === true,
      attributionRequired: license.attribution_required === true,
      // 额外中文标签通过非枚举临时字段带出（JSON.stringify 不含，搜索侧显式取）
      ...( { _tagsZh: tagsZh.join(' ') } as { _tagsZh?: string } ),
    } as OnlineMemeItem);
  }
  return out;
}

function itemSearchTags(item: OnlineMemeItem): string {
  const extra = (item as unknown as { _tagsZh?: string })._tagsZh || '';
  return extra;
}

/** 在线搜图（带 24h 正缓存 / 15min 负缓存 / 每日额度预扣）。 */
export async function searchOnlineMemes(
  query: string,
  opts: OnlineCommonOptions & { limit?: number; forceRefresh?: boolean },
): Promise<
  | { ok: true; items: OnlineMemeItem[]; quota: OnlineQuota; fromCache: boolean }
  | { ok: false; items: OnlineMemeItem[]; quota: OnlineQuota; code: string; error: string }
> {
  const nowFn = opts.now || (() => Date.now());
  const settings = opts.settings || {};
  const qDisplay = String(query || '').trim().slice(0, 60);
  const qKey = qDisplay.toLowerCase().replace(/\s+/g, ' ');
  let quota = onlineQuota(opts.stateDir, settings, nowFn);
  if (!qKey) return { ok: false, items: [], quota, code: 'empty_query', error: '搜索词不能为空' };

  const state = readState(opts.stateDir, nowFn());
  if (!opts.forceRefresh) {
    const hit = state.queries[qKey];
    if (hit) {
      const ttl = hit.items.length > 0 ? POS_TTL_MS : NEG_TTL_MS;
      if (nowFn() - hit.at < ttl) {
        const limit = Math.max(1, Math.min(20, Number(opts.limit) || 8));
        return { ok: true, items: hit.items.slice(0, limit), quota, fromCache: true };
      }
    }
  }

  if (state.usage.searches >= quota.budget) {
    return {
      ok: false,
      items: [],
      quota,
      code: 'quota_exceeded',
      error: `今日在线搜索次数已用完（${quota.used}/${quota.budget}，缓存命中不计次数）。可在设置里提高额度或填写 memecub 免费 API Key。`,
    };
  }

  // 先同步预扣额度再发请求，避免并发请求同时通过额度检查把免 Key 配额打穿。
  state.usage.searches += 1;
  state.queries[qKey] = state.queries[qKey] || { at: 0, items: [] };
  pruneQueryCache(state, nowFn());
  writeJsonAtomic(stateFilePath(opts.stateDir), state);
  quota = onlineQuota(opts.stateDir, settings, nowFn);

  const limit = Math.max(1, Math.min(20, Number(opts.limit) || 8));
  const url = `${MEMECUB_API_BASE}?q=${encodeURIComponent(qDisplay)}&limit=${Math.max(limit, 8)}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'MaxmaHere-Sticker/2.8 (meme search)',
  };
  const apiKey = effectiveOnlineApiKey(settings);
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const doFetch = opts.fetchImpl || fetch;
  try {
    const res = await doFetch(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      const code = res.status === 429 ? 'rate_limited' : 'http_error';
      return { ok: false, items: [], quota, code, error: `在线表情源返回 HTTP ${res.status}（剩余 ${quota.remaining} 次）` };
    }
    const parsed = parseMemecubPayload(await res.json());
    // 写入正/负查询缓存：下次同词直接免费走缓存
    const fresh = readState(opts.stateDir, nowFn());
    fresh.queries[qKey] = { at: nowFn(), items: parsed };
    pruneQueryCache(fresh, nowFn());
    writeJsonAtomic(stateFilePath(opts.stateDir), fresh);
    return { ok: true, items: parsed.slice(0, limit), quota: onlineQuota(opts.stateDir, settings, nowFn), fromCache: false };
  } catch (err) {
    const msg = err instanceof Error && err.name === 'TimeoutError' ? '在线表情源请求超时' : `网络异常：${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, items: [], quota, code: 'network_error', error: msg };
  }
}

function pruneQueryCache(state: OnlineState, now: number): void {
  const entries = Object.entries(state.queries)
    .filter(([, v]) => now - v.at < POS_TTL_MS)
    .sort((a, b) => b[1].at - a[1].at);
  state.queries = Object.fromEntries(entries.slice(0, MAX_QUERY_CACHE));
}

// —— 本地离线缓存图库 ——

export function onlineCachePackDir(stateDir: string): string {
  return path.join(stateDir, 'packs', ONLINE_CACHE_PACK_ID);
}

function cacheMapPath(packDir: string): string {
  return path.join(packDir, '.online-cache.json');
}

function readCacheMap(packDir: string): Record<string, CacheRecord> {
  try {
    return JSON.parse(fs.readFileSync(cacheMapPath(packDir), 'utf8')) as Record<string, CacheRecord>;
  } catch {
    return {};
  }
}

function urlHash(url: string): string {
  return crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
}

export function findCachedOnlineMeme(stateDir: string, itemOrUrl: OnlineMemeItem | string): CachedOnlineMeme | null {
  const url = typeof itemOrUrl === 'string' ? itemOrUrl : itemOrUrl.url;
  const packDir = onlineCachePackDir(stateDir);
  const rec = readCacheMap(packDir)[urlHash(url)];
  if (!rec) return null;
  if (!fs.existsSync(path.join(packDir, ...rec.rel.split('/')))) return null;
  return {
    packId: ONLINE_CACHE_PACK_ID,
    path: rec.rel,
    tag: rec.tag,
    caption: rec.caption,
    keywords: rec.keywords,
    file_name: rec.file_name,
    license: rec.license,
  };
}

export function onlineCacheCount(stateDir: string): number {
  const dir = onlineCachePackDir(stateDir);
  try {
    return Object.keys(readCacheMap(dir)).length;
  } catch {
    return 0;
  }
}

function sniffImageExt(buf: Buffer): { ext: '.png' | '.jpg' | '.gif' | '.webp'; ok: boolean } {
  if (buf.length < 24) return { ext: '.jpg', ok: false };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    return { ext: '.png', ok: w > 0 && h > 0 && w <= MAX_DIM && h <= MAX_DIM };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: '.jpg', ok: true };
  if (buf.toString('ascii', 0, 4) === 'GIF8') {
    const w = buf.readUInt16LE(6);
    const h = buf.readUInt16LE(8);
    return { ext: '.gif', ok: w > 0 && h > 0 && w <= MAX_DIM && h <= MAX_DIM };
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { ext: '.webp', ok: buf.length >= 30 };
  }
  return { ext: '.jpg', ok: false };
}

async function fetchImageBytesWithRedirects(
  initialUrl: string,
  opts: OnlineCommonOptions,
): Promise<Buffer> {
  const doFetch = opts.fetchImpl || fetch;
  let current = initialUrl;
  for (let hop = 0; hop < 3; hop++) {
    if (!isAllowedOnlineImageUrl(current)) throw new Error('图片地址不在可信 CDN 白名单内');
    if (!(await hostResolvesPublic(new URL(current).hostname, opts.skipDnsCheck))) {
      throw new Error('图片域名解析到非公网地址，已拦截');
    }
    const res = await doFetch(current, {
      method: 'GET',
      headers: { 'User-Agent': 'MaxmaHere-Sticker/2.8 (image cache)', Accept: 'image/*' },
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc || hop === 2) throw new Error('图片跳转过多或缺少跳转地址');
      current = new URL(loc, current).href;
      continue;
    }
    if (!res.ok) throw new Error(`下载表情失败 HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_IMAGE_BYTES) throw new Error('图片超过 8MB 上限');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) throw new Error('图片体积为空或超限');
    return buf;
  }
  throw new Error('图片下载失败');
}

export interface ImportOnlineResult {
  ok: boolean;
  cachedLocal?: boolean;
  error?: string;
  meme?: CachedOnlineMeme;
}

/** 把一张在线图片落盘到 `maxma_online_cache` 并写入 SQLite 索引（URL 级去重，命中本地直接返回）。 */
export async function importOnlineMemeToCache(
  item: OnlineMemeItem,
  query: string,
  opts: OnlineCommonOptions & { onIndexed?: (packDir: string) => void },
): Promise<ImportOnlineResult> {
  if (!isAllowedOnlineImageUrl(item.url)) return { ok: false, error: '图片地址不在白名单内' };
  const existing = findCachedOnlineMeme(opts.stateDir, item.url);
  if (existing) return { ok: true, cachedLocal: true, meme: existing };

  const packDir = onlineCachePackDir(opts.stateDir);
  const key = urlHash(item.url);
  try {
    const buf = await fetchImageBytesWithRedirects(item.url, opts);
    const sniff = sniffImageExt(buf);
    if (!sniff.ok) return { ok: false, error: '图片内容不是有效的 PNG/JPG/GIF/WebP 或尺寸超限' };

    ensurePackAt(packDir, {
      id: ONLINE_CACHE_PACK_ID,
      name: '在线缓存',
      description: '在线搜到的表情自动缓存到这里，搜过一次就能离线复用。来源与授权信息见包内说明。',
    });

    const hash = key.slice(0, 16);
    // 同一 URL 并发下载去重后再次检查（避免两个并发任务重复落盘）
    const mapNow = readCacheMap(packDir);
    if (mapNow[key] && fs.existsSync(path.join(packDir, ...mapNow[key].rel.split('/')))) {
      const rec = mapNow[key];
      return {
        ok: true,
        cachedLocal: true,
        meme: { packId: ONLINE_CACHE_PACK_ID, path: rec.rel, tag: rec.tag, caption: rec.caption, keywords: rec.keywords, file_name: rec.file_name, license: rec.license },
      };
    }

    const qClean = cleanCaptionText(query, 24);
    const moodTag = moodForWord(qClean || item.title);
    const caption = cleanCaptionText(item.title, 40) || qClean || '表情';
    const kwSource = `${qClean} ${item.title} ${itemSearchTags(item)} ${moodTag}`;
    const kwWords = [...new Set(kwSource.split(/[\s,，、;；/|]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 20);
    const keywords = kwWords.join(' ').slice(0, 200);
    const fileName = `m_${hash}${sniff.ext}`;
    const rel = `memes/${moodTag}/${fileName}`;
    const abs = path.join(packDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (!fs.existsSync(abs)) {
      const tmpFile = `${abs}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, buf);
      fs.renameSync(tmpFile, abs);
    }

    const writer = openIndexWriter(packDir);
    try {
      writer
        .prepare('INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(rel, moodTag, fileName, caption, keywords, Date.now(), Date.now());
    } finally {
      writer.close();
    }

    const map = readCacheMap(packDir);
    map[key] = {
      rel,
      tag: moodTag,
      caption,
      keywords,
      file_name: fileName,
      license: item.licenseCode,
      title: caption,
      pageUrl: item.pageUrl,
      at: Date.now(),
    };
    writeJsonAtomic(cacheMapPath(packDir), map);

    // 写一份来源与授权说明（memecub 的 web 类素材商用标注 non-commercial，尊重署名与出处）
    const metaPath = path.join(packDir, 'ATTRIBUTION.md');
    const line = `- \`${rel}\`：${caption} · 来源 ${item.pageUrl || item.url} · 授权 ${item.licenseName}${item.attribution ? ` · ${item.attribution}` : ''}\n`;
    try {
      if (!fs.existsSync(metaPath)) fs.writeFileSync(metaPath, `# 在线缓存图库来源与授权\n\n来自 memecub.com 在线搜图缓存，请遵守各图片自身的授权与使用范围。\n\n`, 'utf8');
      fs.appendFileSync(metaPath, line, 'utf8');
    } catch { /* 说明文件失败不影响主链路 */ }

    opts.onIndexed?.(packDir);
    return {
      ok: true,
      cachedLocal: false,
      meme: { packId: ONLINE_CACHE_PACK_ID, path: rel, tag: moodTag, caption, keywords, file_name: fileName, license: item.licenseCode },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 在线搜索并自动缓存前 N 张，返回本地可用的 CachedOnlineMeme 列表（供 AI 工具/解析器直接使用）。 */
export async function ensureOnlineMatches(
  query: string,
  opts: OnlineCommonOptions & {
    maxDownloads?: number;
    forceRefresh?: boolean;
    onIndexed?: (packDir: string) => void;
  },
): Promise<{ ok: boolean; items: CachedOnlineMeme[]; quota: OnlineQuota; code?: string; error?: string }> {
  const quota0 = onlineQuota(opts.stateDir, opts.settings, opts.now);
  if (normalizeOnlineMode(opts.settings?.onlineMode) === 'local') {
    return { ok: false, items: [], quota: quota0, code: 'online_disabled', error: '当前为纯离线模式，已关闭在线表情源' };
  }
  const search = await searchOnlineMemes(query, opts);
  if (!search.ok) return { ok: false, items: [], quota: search.quota, code: search.code, error: search.error };

  const maxDownloads = Math.max(1, Math.min(6, Number(opts.maxDownloads) || 3));
  const collected: CachedOnlineMeme[] = [];
  const seenRel = new Set<string>();
  let downloadsStarted = 0;

  for (const item of search.items) {
    // 已缓存在本地的同搜索结果直接收进池子（零网络下载、不占新下载名额），提供轮换多样性
    const local = findCachedOnlineMeme(opts.stateDir, item.url);
    if (local) {
      if (!seenRel.has(local.path)) {
        seenRel.add(local.path);
        collected.push(local);
      }
      continue;
    }
    if (downloadsStarted >= maxDownloads) continue;
    downloadsStarted++;
    const res = await importOnlineMemeToCache(item, query, opts);
    if (res.ok && res.meme && !seenRel.has(res.meme.path)) {
      seenRel.add(res.meme.path);
      collected.push(res.meme);
    }
  }

  return {
    ok: collected.length > 0,
    items: collected,
    quota: search.quota,
    ...(collected.length === 0 ? { code: 'no_usable_result', error: '在线结果下载或校验未通过' } : {}),
  };
}
