/**
 * 升级版 L1 + L2 + L3 表情包混合检索引擎（纯 TS，零 node/bun 依赖）。
 *
 * 来源：https://github.com/yyh-001/dsh-meme v0.2.1 `src/server/search/search.js`（MIT）
 * 上游版权：Copyright (c) 2026 Selfloom contributors，MIT License。
 * Maxma 适配：
 *   - 严格 TypeScript 泛型（保留调用方行类型）；
 *   - `searchRows` 与旧版 `searchRows(rows, query, limit)` 向后兼容。
 *
 * 分层职责：
 *   - L1 噪音抑制：剔除全库与同 (pack, tag) 组内模板词（有 caption/file_name 印证的保留）；
 *   - L2 多字段加权 + IDF + 同义词桥接 + 2-gram 软回退 + 温度采样 + 跨库多样性；
 *   - L3 曝光公平：近期已展示/已发图权重衰减，从未曝光过的图温和加权。
 */
import { denoiseRowsKeywords, keywordWords } from './denoise';
import { expandSynonyms } from './synonyms';

export const FIELD_WEIGHTS = Object.freeze({
  caption: 3.0,
  ocrText: 2.6,
  fileName: 2.5,
  useWhen: 2.2,
  keywords: 1.5,
  tag: 0.8,
});

export const SYNONYM_WEIGHT = 0.55;
export const BIGRAM_WEIGHT = 0.35;

const PURE_ASCII_WORD_RE = /^[a-z0-9]+$/;
const PURE_DIGITS_RE = /^\d+$/;
const SHORT_NUMBER_TOKEN_RE = /^\d{1,2}$/;
const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|bmp|avif|svg)$/i;
const HEX_HASH_RE = /^[0-9a-f]{8,}$/;
const GENERIC_UPLOAD_NUM_RE = /^(?:img|image|pic|photo|tmp|temp|file|sticker|meme|emote|qq|wx|wechat|screenshot|unnamed)\d+$/;

export interface SearchableRow {
  path?: string;
  tag?: string;
  file_name?: string;
  caption?: string;
  keywords?: string | string[];
  packId?: string;
  pack?: string;
  use_when?: string;
  ocr_text?: string;
}

interface RowFields {
  tag: string;
  caption: string;
  fileName: string;
  fileNameClean: string;
  useWhen: string;
  ocrText: string;
  keywords: string;
  denoisedKeywords: string;
  keywordTokens: string[];
  keywordTokenSet: Set<string>;
  denoised: boolean;
  hay: string;
}

function isAsciiAlnumCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

/** 清洗文件名（剥离扩展名、纯数字编号、长哈希与无意义上传前缀）。 */
export function cleanFileNameForSearch(fileName?: string): string {
  const stem = String(fileName || '').trim().toLowerCase().replace(IMAGE_EXT_RE, '');
  if (!stem) return '';
  const rawParts = stem.split(/[\s._\-()[\]+]+/).filter(Boolean);
  const kept: string[] = [];
  for (const part of rawParts) {
    if (PURE_DIGITS_RE.test(part) || HEX_HASH_RE.test(part) || GENERIC_UPLOAD_NUM_RE.test(part)) continue;
    const cleaned = part.replace(/\d{3,}/g, ' ').trim();
    if (!cleaned) continue;
    for (const sub of cleaned.split(/\s+/)) {
      if (!sub || PURE_DIGITS_RE.test(sub)) continue;
      if (sub.length === 1 && /^[a-z]$/.test(sub)) continue;
      kept.push(sub);
    }
  }
  return kept.join(' ');
}

/** 字段匹配：纯 ASCII 词要求词边界（避免 ai 误中 daily），中文保持子串匹配。 */
export function fieldContains(text: string, term: string): boolean {
  if (!text || !term) return false;
  if (!PURE_ASCII_WORD_RE.test(term)) return text.includes(term);
  let from = 0;
  const len = term.length;
  while (from <= text.length - len) {
    const idx = text.indexOf(term, from);
    if (idx < 0) return false;
    const beforeOk = idx === 0 || !isAsciiAlnumCode(text.charCodeAt(idx - 1));
    const afterOk = idx + len >= text.length || !isAsciiAlnumCode(text.charCodeAt(idx + len));
    if (beforeOk && afterOk) return true;
    from = idx + 1;
  }
  return false;
}

export function keywordTokens(query: string): string[] {
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return [];
  return [...new Set(raw.split(/[\s,，、;；/|]+/).filter(Boolean))];
}

export function biGrams(tokens: string | string[]): string[] {
  const out: string[] = [];
  const list = Array.isArray(tokens) ? tokens : [tokens];
  for (const t of list) {
    const s = String(t || '');
    if (s.length < 3 || !/[\u4e00-\u9fff]/.test(s)) continue;
    for (let i = 0; i + 2 <= s.length; i++) out.push(s.slice(i, i + 2));
  }
  return [...new Set(out)];
}

function extractChineseBigrams(text: string, targetSet: Set<string>): void {
  const s = String(text || '');
  for (let i = 0; i + 1 < s.length; i++) {
    const c1 = s.charCodeAt(i);
    const c2 = s.charCodeAt(i + 1);
    if (c1 >= 0x4e00 && c1 <= 0x9fff && c2 >= 0x4e00 && c2 <= 0x9fff) targetSet.add(s.slice(i, i + 2));
  }
}

export function buildRowFields(row: SearchableRow, denoisedKeywords?: string): RowFields {
  const tag = String(row?.tag || '').toLowerCase();
  const caption = String(row?.caption || '').toLowerCase();
  const fileName = String(row?.file_name || '').toLowerCase();
  const fileNameClean = cleanFileNameForSearch(fileName);
  const useWhen = String(row?.use_when || '').toLowerCase();
  const ocrText = String(row?.ocr_text || '').toLowerCase();
  const rawKeywords = Array.isArray(row?.keywords) ? row.keywords.join(' ') : String(row?.keywords || '');
  const keywords = rawKeywords.toLowerCase();
  const effectiveKeywords = (denoisedKeywords !== undefined ? denoisedKeywords : rawKeywords).toLowerCase();
  const kwList = keywordWords(effectiveKeywords);
  const keywordTokenSet = new Set(kwList);
  const extraHay = `${useWhen ? ` ${useWhen}` : ''}${ocrText ? ` ${ocrText}` : ''}`;
  const hay = `${tag} ${caption} ${keywords} ${fileNameClean}${extraHay}`.trim();
  return {
    tag,
    caption,
    fileName,
    fileNameClean,
    useWhen,
    ocrText,
    keywords,
    denoisedKeywords: effectiveKeywords,
    keywordTokens: kwList,
    keywordTokenSet,
    denoised: denoisedKeywords !== undefined,
    hay,
  };
}

const fieldsCache = new WeakMap<object, RowFields>();
const denoisedCache = new WeakMap<object, boolean>();

export function prepareSearchRow<T extends SearchableRow>(row: T, denoisedKeywords?: string): T {
  if (!row || typeof row !== 'object') return row;
  fieldsCache.set(row, buildRowFields(row, denoisedKeywords));
  denoisedCache.set(row, denoisedKeywords !== undefined);
  return row;
}

function cachedFields<T extends SearchableRow>(row: T): RowFields {
  let f = fieldsCache.get(row);
  if (!f) {
    f = buildRowFields(row);
    fieldsCache.set(row, f);
  }
  return f;
}

export interface CorpusStats {
  totalDocs: number;
  tokenDf: Map<string, number>;
  bigramDf: Map<string, number>;
  getDf(term: string): number;
  idf(term: string, localDf?: number): number;
}

export function buildCorpusStats(rows: SearchableRow[]): CorpusStats {
  const list = Array.isArray(rows) ? rows : [];
  const totalDocs = list.length;
  const tokenDf = new Map<string, number>();
  const bigramDf = new Map<string, number>();

  for (const row of list) {
    const f = cachedFields(row);
    const seenTokens = new Set<string>();
    const seenBigrams = new Set<string>();
    for (const kw of f.keywordTokens) seenTokens.add(kw);
    if (f.tag) seenTokens.add(f.tag);
    const splitRe = /[\s,，。！？、;；:：()（）“”"'【】\[\]\-_/]+/;
    for (const part of f.caption.split(splitRe)) if (part) seenTokens.add(part);
    for (const text of [f.useWhen, f.ocrText]) {
      if (!text) continue;
      for (const part of text.split(splitRe)) if (part) seenTokens.add(part);
      extractChineseBigrams(text, seenBigrams);
    }
    extractChineseBigrams(f.caption, seenBigrams);
    extractChineseBigrams(f.fileName, seenBigrams);
    extractChineseBigrams(f.denoisedKeywords, seenBigrams);
    for (const tok of seenTokens) tokenDf.set(tok, (tokenDf.get(tok) || 0) + 1);
    for (const bg of seenBigrams) bigramDf.set(bg, (bigramDf.get(bg) || 0) + 1);
  }

  const getDf = (term: string): number => {
    const t = String(term || '').toLowerCase();
    if (!t) return 0;
    const exact = tokenDf.get(t) || 0;
    if (t.length === 2 && /[\u4e00-\u9fff]{2}/.test(t)) return Math.max(exact, bigramDf.get(t) || 0);
    if (exact > 0) return exact;
    if (t.length >= 3 && /[\u4e00-\u9fff]/.test(t)) {
      let minDf = Infinity;
      for (const g of biGrams([t])) minDf = Math.min(minDf, bigramDf.get(g) || 0);
      if (Number.isFinite(minDf)) return minDf;
    }
    return 0;
  };
  return {
    totalDocs,
    tokenDf,
    bigramDf,
    getDf,
    idf(term: string, localDf = 0): number {
      const df = Math.max(localDf, getDf(term));
      return Math.log(1 + Math.max(1, totalDocs) / (df + 1));
    },
  };
}

function exposureKeyOf(rowOrKey: SearchableRow | string | null | undefined): string {
  if (typeof rowOrKey === 'string') return rowOrKey;
  if (!rowOrKey || typeof rowOrKey !== 'object') return '';
  if (rowOrKey.path === undefined && rowOrKey.caption === undefined) return '';
  const pack = String(rowOrKey.packId || rowOrKey.pack || '');
  const p = String(rowOrKey.path || '');
  if (!p) return pack && rowOrKey.caption ? `${pack}:${String(rowOrKey.caption)}` : String(rowOrKey.caption || '');
  return pack && !p.startsWith(`${pack}/`) ? `${pack}/${p}` : p;
}

export interface ExposureOptions {
  windowSize?: number;
  recentTtlMs?: number;
  recentDecay?: number;
  coldBoost?: number;
  maxTracked?: number;
  now?: () => number;
}

/** L3 曝光追踪：近期已发图降权，冷门图轻加权，防止复读同一张图。 */
export class ExposureTracker {
  private readonly windowSize: number;
  private readonly recentTtlMs: number;
  private readonly recentDecay: number;
  private readonly coldBoost: number;
  private readonly maxTracked: number;
  private readonly nowFn: () => number;
  private _recent: Array<{ key: string; at: number }> = [];
  private _counts = new Map<string, number>();

  constructor({
    windowSize = 24,
    recentTtlMs = 30 * 60 * 1000,
    recentDecay = 0.4,
    coldBoost = 1.15,
    maxTracked = 5000,
    now,
  }: ExposureOptions = {}) {
    this.windowSize = Math.max(1, Number(windowSize) || 24);
    this.recentTtlMs = Math.max(0, Number(recentTtlMs) || 0);
    this.recentDecay = Number(recentDecay) > 0 ? Number(recentDecay) : 0.4;
    this.coldBoost = Number(coldBoost) > 0 ? Number(coldBoost) : 1.15;
    this.maxTracked = Math.max(100, Number(maxTracked) || 5000);
    this.nowFn = typeof now === 'function' ? now : () => Date.now();
  }

  get size(): number {
    return this._counts.size;
  }

  private _pruneExpired(ts: number): void {
    if (this.recentTtlMs > 0 && this._recent.length > 0) {
      const cutoff = ts - this.recentTtlMs;
      let firstAlive = 0;
      while (firstAlive < this._recent.length && this._recent[firstAlive]!.at < cutoff) firstAlive++;
      if (firstAlive > 0) this._recent.splice(0, firstAlive);
    }
    if (this._recent.length > this.windowSize) this._recent.splice(0, this._recent.length - this.windowSize);
  }

  private _recordOne(rowOrKey: SearchableRow | string): void {
    const key = exposureKeyOf(rowOrKey);
    if (!key) return;
    const ts = this.nowFn();
    this._pruneExpired(ts);
    this._recent.push({ key, at: ts });
    if (this._recent.length > this.windowSize) this._recent.splice(0, this._recent.length - this.windowSize);
    this._counts.set(key, (this._counts.get(key) || 0) + 1);
    if (this._counts.size > this.maxTracked) {
      const oldest = this._counts.keys().next().value;
      if (oldest !== undefined) this._counts.delete(oldest);
    }
  }

  recordShown(rowsOrKeys: Array<SearchableRow | string> | SearchableRow | string | null): void {
    if (Array.isArray(rowsOrKeys)) for (const item of rowsOrKeys) this._recordOne(item);
    else if (rowsOrKeys != null) this._recordOne(rowsOrKeys);
  }

  recordSent(rowOrKey: SearchableRow | string): void {
    this._recordOne(rowOrKey);
  }

  getCount(rowOrKey: SearchableRow | string): number {
    const key = exposureKeyOf(rowOrKey);
    return key ? this._counts.get(key) || 0 : 0;
  }

  isRecent(rowOrKey: SearchableRow | string): boolean {
    const key = exposureKeyOf(rowOrKey);
    if (!key) return false;
    this._pruneExpired(this.nowFn());
    for (let i = this._recent.length - 1; i >= 0; i--) {
      if (this._recent[i]!.key === key) return true;
    }
    return false;
  }

  multiplier(rowOrKey: SearchableRow | string): number {
    const key = exposureKeyOf(rowOrKey);
    if (!key) return 1.0;
    if (this.isRecent(key)) return this.recentDecay;
    const count = this._counts.get(key) || 0;
    return count === 0 ? this.coldBoost : 1.0;
  }

  reset(): void {
    this._recent = [];
    this._counts.clear();
  }
}

function scoreFieldMatch(f: RowFields, term: string): number {
  let best = 0;
  let sum = 0;
  const add = (w: number): void => {
    if (w > best) best = w;
    sum += w;
  };
  const isPureDigits = PURE_DIGITS_RE.test(term);
  const cleanFile = f.fileNameClean;
  if (f.caption && fieldContains(f.caption, term)) add(FIELD_WEIGHTS.caption);
  if (f.ocrText && fieldContains(f.ocrText, term)) add(FIELD_WEIGHTS.ocrText);
  if (!isPureDigits && cleanFile && fieldContains(cleanFile, term)) add(FIELD_WEIGHTS.fileName);
  if (f.useWhen && fieldContains(f.useWhen, term)) add(FIELD_WEIGHTS.useWhen);
  if (f.denoisedKeywords && fieldContains(f.denoisedKeywords, term)) {
    add(f.keywordTokenSet.has(term) ? FIELD_WEIGHTS.keywords : FIELD_WEIGHTS.keywords * 0.78);
  }
  if (f.tag && fieldContains(f.tag, term)) add(FIELD_WEIGHTS.tag);
  if (best === 0) return 0;
  return best + (sum - best) * 0.25;
}

export interface SearchOptions {
  corpusStats?: CorpusStats | null;
  exposureTracker?: ExposureTracker | null;
  recordExposure?: boolean;
  denoise?: boolean;
  synonyms?: boolean;
  bigrams?: boolean;
  diversify?: boolean;
  maxPerPack?: number;
  temperature?: number;
  deterministic?: boolean;
  rng?: () => number;
}

export interface LexicalHit<T extends SearchableRow> {
  row: T;
  perToken: number[];
  directHits: number;
  expandedHits: number;
  /** 通过显式同义词/场景桥接命中的查询词个数（区分于 2-gram 碎片软回退）。 */
  synonymHits?: number;
  score: number;
}

/** 软 Top-K 温度加权无放回抽样 + 跨库多样性交错。 */
export function sampleWithDiversity<T extends SearchableRow>(
  candidates: Array<LexicalHit<T>>,
  limit: number,
  options: SearchOptions = {},
): T[] {
  if (candidates.length === 0 || limit <= 0) return [];
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const deterministic = options.deterministic === true || options.temperature === 0;
  const temperature = deterministic ? 0 : typeof options.temperature === 'number' ? options.temperature : 0.28;
  const bestScore = candidates[0]!.score || 1;

  const packKeyOf = (row: T): string => String(row?.packId || row?.pack || '');
  const distinctPacks = new Set<string>();
  for (const c of candidates) {
    const pk = packKeyOf(c.row);
    if (pk) distinctPacks.add(pk);
  }
  const diversify = options.diversify !== false && distinctPacks.size >= 2 && limit >= 2;
  const maxPerPack = diversify
    ? Number.isFinite(options.maxPerPack)
      ? Math.max(1, options.maxPerPack!)
      : limit <= 2
        ? 1
        : Math.max(2, Math.ceil(limit / Math.min(distinctPacks.size, 4)))
    : limit;

  const poolLimit = Math.max(limit * 6, 48);
  let working: Array<LexicalHit<T>>;
  if (candidates.length <= poolLimit) {
    working = candidates.slice();
  } else if (diversify) {
    working = [];
    const seenByPack = new Map<string, number>();
    const overflow: Array<LexicalHit<T>> = [];
    const perPackPoolCap = Math.max(limit, 8);
    for (const c of candidates) {
      const pk = packKeyOf(c.row);
      const cnt = seenByPack.get(pk) || 0;
      if (cnt < perPackPoolCap) {
        working.push(c);
        seenByPack.set(pk, cnt + 1);
      } else {
        overflow.push(c);
      }
      if (working.length >= poolLimit) break;
    }
    for (const c of overflow) {
      if (working.length >= poolLimit) break;
      working.push(c);
    }
  } else {
    working = candidates.slice(0, poolLimit);
  }

  const weights = working.map((c) => {
    if (deterministic) return c.score;
    const rel = (c.score - bestScore) / Math.max(bestScore, 1e-6);
    return Math.exp(rel / temperature);
  });

  const picked: T[] = [];
  const used = new Uint8Array(working.length);
  const packCounts = new Map<string, number>();

  const pickOne = (respectPackCap: boolean): number => {
    if (deterministic) {
      for (let i = 0; i < working.length; i++) {
        if (used[i]) continue;
        if (respectPackCap && diversify) {
          const pk = packKeyOf(working[i]!.row);
          if (pk && (packCounts.get(pk) || 0) >= maxPerPack) continue;
        }
        return i;
      }
      return -1;
    }
    let totalW = 0;
    for (let i = 0; i < working.length; i++) {
      if (used[i]) continue;
      if (respectPackCap && diversify) {
        const pk = packKeyOf(working[i]!.row);
        if (pk && (packCounts.get(pk) || 0) >= maxPerPack) continue;
      }
      totalW += weights[i]!;
    }
    if (totalW <= 0) return -1;
    let r = rng() * totalW;
    let lastValid = -1;
    for (let i = 0; i < working.length; i++) {
      if (used[i]) continue;
      if (respectPackCap && diversify) {
        const pk = packKeyOf(working[i]!.row);
        if (pk && (packCounts.get(pk) || 0) >= maxPerPack) continue;
      }
      lastValid = i;
      r -= weights[i]!;
      if (r <= 0) return i;
    }
    return lastValid;
  };

  while (picked.length < limit) {
    const idx = pickOne(true);
    if (idx < 0) break;
    used[idx] = 1;
    const pk = packKeyOf(working[idx]!.row);
    if (pk) packCounts.set(pk, (packCounts.get(pk) || 0) + 1);
    picked.push(working[idx]!.row);
  }

  while (picked.length < limit) {
    const idx = pickOne(false);
    if (idx < 0) break;
    used[idx] = 1;
    picked.push(working[idx]!.row);
  }

  return picked;
}

export function rankRowsLexical<T extends SearchableRow>(
  rows: T[],
  query: string,
  limit = 8,
  options: SearchOptions = {},
): { query: string; tokens: string[]; hits: Array<LexicalHit<T>>; pool: Array<LexicalHit<T>> } {
  const tokens = keywordTokens(query);
  if (tokens.length === 0) return { query: '', tokens: [], hits: [], pool: [] };
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return { query: tokens.join(' '), tokens, hits: [], pool: [] };

  const needRuntimeDenoise = options.denoise !== false && list.some((r) => !denoisedCache.get(r));
  let fieldsList: RowFields[];
  if (needRuntimeDenoise) {
    const { denoised } = denoiseRowsKeywords(list);
    fieldsList = list.map((r, idx) => {
      const existing = fieldsCache.get(r);
      if (existing?.denoised && denoisedCache.get(r)) return existing;
      const f = buildRowFields(r, denoised[idx]);
      fieldsCache.set(r, f);
      denoisedCache.set(r, true);
      return f;
    });
  } else {
    fieldsList = list.map((r) => cachedFields(r));
  }

  const hasNonNumericToken = tokens.some((t) => !PURE_DIGITS_RE.test(t));
  const activeTokens = tokens.length >= 2 && hasNonNumericToken
    ? tokens.filter((t) => !SHORT_NUMBER_TOKEN_RE.test(t))
    : tokens;
  const evalTokens = activeTokens.length > 0 ? activeTokens : tokens;

  const useSynonyms = options.synonyms !== false;
  const useBigrams = options.bigrams !== false;
  const tokenSynonyms = evalTokens.map((t) => (useSynonyms ? expandSynonyms(t) : []));
  const tokenGrams = evalTokens.map((t) => (useBigrams ? biGrams([t]) : []));

  const directDf = new Array<number>(evalTokens.length).fill(0);
  const expandedDf = new Array<number>(evalTokens.length).fill(0);
  const rawHits: Array<LexicalHit<T>> = [];

  for (let rIdx = 0; rIdx < list.length; rIdx++) {
    const f = fieldsList[rIdx]!;
    let directHits = 0;
    let synonymHits = 0;
    let expandedHits = 0;
    let maxGramHits = 0;
    let matchedAny = false;
    const perToken = new Array<number>(evalTokens.length);

    for (let tIdx = 0; tIdx < evalTokens.length; tIdx++) {
      const t = evalTokens[tIdx]!;
      const directScore = scoreFieldMatch(f, t);
      if (directScore > 0) {
        directHits++;
        expandedHits++;
        directDf[tIdx] = directDf[tIdx]! + 1;
        expandedDf[tIdx] = expandedDf[tIdx]! + 1;
        perToken[tIdx] = directScore;
        matchedAny = true;
        continue;
      }

      let bestSoft = 0;
      let hitSynonym = false;
      const syns = tokenSynonyms[tIdx]!;
      for (let sIdx = 0; sIdx < syns.length; sIdx++) {
        const syn = syns[sIdx]!;
        const sScore = scoreFieldMatch(f, syn);
        if (sScore > 0) {
          const factor = syn.length === 1 ? SYNONYM_WEIGHT * 0.78 : SYNONYM_WEIGHT;
          const weighted = sScore * factor;
          if (weighted > bestSoft) {
            bestSoft = weighted;
            hitSynonym = true;
          }
        }
      }

      const grams = tokenGrams[tIdx]!;
      if (grams.length > 0) {
        let bestGram = 0;
        let hitGrams = 0;
        for (let gIdx = 0; gIdx < grams.length; gIdx++) {
          const gScore = scoreFieldMatch(f, grams[gIdx]!);
          if (gScore > 0) {
            hitGrams++;
            if (gScore > bestGram) bestGram = gScore;
          }
        }
        const minGrams = grams.length >= 4 ? 2 : 1;
        if (hitGrams >= minGrams) {
          const gramWeighted = bestGram * BIGRAM_WEIGHT * (1 + 0.25 * (hitGrams - 1));
          if (gramWeighted > bestSoft) {
            bestSoft = gramWeighted;
            hitSynonym = false;
          }
          if (hitGrams > maxGramHits) maxGramHits = hitGrams;
        }
      }

      if (bestSoft > 0) {
        expandedHits++;
        if (hitSynonym) synonymHits++;
        expandedDf[tIdx] = expandedDf[tIdx]! + 1;
        perToken[tIdx] = bestSoft;
        matchedAny = true;
      } else {
        perToken[tIdx] = 0;
      }
    }

    if (matchedAny && evalTokens.length >= 2 && directHits === 0 && synonymHits === 0 && expandedHits < 2 && maxGramHits < 2) {
      matchedAny = false;
    }

    if (matchedAny) rawHits.push({ row: list[rIdx]!, perToken, directHits, expandedHits, synonymHits, score: 0 });
  }

  if (rawHits.length === 0) return { query: tokens.join(' '), tokens, hits: [], pool: [] };

  const corpusStats = options.corpusStats || null;
  const N = Math.max(list.length, corpusStats ? corpusStats.totalDocs : 0, 1);
  const idfWeights = evalTokens.map((t, i) => {
    const localDf = directDf[i]! > 0 ? directDf[i]! : expandedDf[i]!;
    const globalDf = corpusStats ? corpusStats.getDf(t) : 0;
    const df = Math.max(localDf, globalDf);
    return Math.log(1 + N / (df + 1));
  });

  const tracker = options.exposureTracker || null;
  for (const hit of rawHits) {
    let sum = 0;
    for (let i = 0; i < evalTokens.length; i++) {
      if (hit.perToken[i]! > 0) sum += hit.perToken[i]! * idfWeights[i]!;
    }
    if (evalTokens.length > 1) {
      const effectiveCov = (hit.directHits + 0.6 * (hit.expandedHits - hit.directHits)) / evalTokens.length;
      sum *= 0.45 + 0.55 * effectiveCov;
      if (hit.directHits === evalTokens.length) sum *= 1.5;
      else if (hit.expandedHits === evalTokens.length) sum *= 1.2;
    }
    if (tracker) sum *= tracker.multiplier(hit.row);
    hit.score = sum;
  }

  rawHits.sort((a, b) => b.score - a.score);

  let pool: Array<LexicalHit<T>>;
  if (evalTokens.length >= 2) {
    const fullDirect = rawHits.filter((h) => h.directHits === evalTokens.length);
    if (fullDirect.length >= limit) {
      const floor = fullDirect[0]!.score * 0.25;
      pool = fullDirect.filter((h) => h.score >= floor);
    } else if (fullDirect.length > 0) {
      const minExpanded = evalTokens.length === 2 ? 2 : Math.max(2, evalTokens.length - 1);
      const floor = fullDirect[0]!.score * 0.25;
      pool = rawHits.filter((h) => h.expandedHits >= minExpanded && h.score >= floor);
    } else {
      const floor = rawHits[0]!.score * 0.3;
      pool = rawHits.filter((h) => h.score >= floor);
    }
  } else {
    const directOnly = rawHits.filter((h) => h.directHits > 0);
    if (directOnly.length >= limit) {
      const floor = directOnly[0]!.score * 0.25;
      pool = directOnly.filter((h) => h.score >= floor);
    } else if (directOnly.length > 0) {
      const floor = rawHits[0]!.score * 0.2;
      pool = rawHits.filter((h) => h.directHits > 0 || h.score >= floor);
    } else {
      const floor = rawHits[0]!.score * 0.25;
      pool = rawHits.filter((h) => h.score >= floor);
    }
  }

  return { query: tokens.join(' '), tokens, hits: rawHits, pool };
}

export function searchRows<T extends SearchableRow>(
  rows: T[],
  query: string,
  limit = 8,
  options: SearchOptions = {},
): { query: string; tokens: string[]; memes: T[] } {
  const ranked = rankRowsLexical(rows, query, limit, options);
  if (ranked.pool.length === 0) return { query: ranked.query, tokens: ranked.tokens, memes: [] };

  const selected = sampleWithDiversity(ranked.pool, limit, options);
  const tracker = options.exposureTracker || null;
  if (tracker && options.recordExposure === true && selected.length > 0) {
    tracker.recordShown(selected);
  }
  return { query: ranked.query, tokens: ranked.tokens, memes: selected };
}
