/**
 * tools/web.ts — 一等 Web 研究工具：web_search + web_fetch。
 *
 * 安全边界：
 * - 只允许 http/https，拒绝 URL 凭据、localhost、云元数据地址、私网/链路本地/
 *   CGNAT/组播地址与常见内网服务端口。
 * - 每一跳重定向都重新做同一套 URL 检查；最多 5 跳。
 * - 响应只接受 text/html / text/plain / application/xhtml+xml，正文最多 2MB，
 *   超时 15s；二进制内容明确拒绝。
 * - 搜索优先走 Bing HTML，失败时回退 DuckDuckGo HTML，不依赖 API Key；结果保留来源 URL 与抓取时间。
 * - DNS 解析和实际连接之间仍存在 rebinding 窗口，这是本工具已知边界，不宣称
 *   等同于 OS 级网络沙箱。
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { textResult, type MaxmaToolDescriptor, type MaxmaToolResult } from "./descriptor";
import { readWebCache, WEB_PAGE_TTL_MS, WEB_SEARCH_TTL_MS, writeWebCache } from "./web-cache";
import { recordWebFetch, recordWebSearch } from "./web-ledger";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 15_000;

function withWebSignal(signal?: AbortSignal): typeof fetch | undefined {
  if (!signal) return undefined;
  return Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    fetch(input, { ...init, signal: AbortSignal.any([init?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS), signal]) }),
  { preconnect: fetch.preconnect });
}

/** 缓存里存的正文上限：缓存存全文，调用方按自己的 max_chars 截。 */
const CACHE_TEXT_LIMIT = 100_000;

/** 主容器抽出的正文少于这个长度时，退回整页——很多站点把正文放在 <div> 里。 */
const MIN_MAIN_TEXT_CHARS = 400;

/** `web_search` 默认连带抓取的正文条数。 */
export const SEARCH_HARVEST_DEFAULT = 2;
export const SEARCH_HARVEST_MAX = 3;
const HARVEST_PER_PAGE_CHARS = 2_000;
const HARVEST_TOTAL_CHARS = 8_000;
const HARVEST_TIMEOUT_MS = 20_000;
const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.azure.com",
  "instance-data.ec2.internal",
]);
const BLOCKED_PORTS = new Set([22, 23, 25, 135, 137, 138, 139, 445, 1433, 1521, 3306, 5432, 6379, 11211, 27017]);

function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
}

/** 私网/保留地址判定（IPv4 + IPv6，含 IPv4-mapped）。 */
export function isPrivateAddress(address: string): boolean {
  const normalized = normalizeHostname(address);

  if (isIP(normalized) === 4) {
    const [a, b] = normalized.split(".").map(Number);
    if (a === undefined || b === undefined) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  if (isIP(normalized) === 6) {
    const lower = normalized.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (lower.startsWith("ff")) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped?.[1]) return isPrivateAddress(mapped[1]);
    return false;
  }

  return true;
}

function assertUrlSyntax(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("URL 格式无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("只允许 http/https URL");
  if (url.username || url.password) throw new Error("URL 不允许包含凭据");
  const hostname = normalizeHostname(url.hostname);
  if (!hostname) throw new Error("URL 缺少主机名");
  if (BLOCKED_HOSTS.has(hostname) || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("拒绝访问本机/内网/云元数据地址");
  }
  if (url.port && BLOCKED_PORTS.has(Number(url.port))) throw new Error("拒绝访问常见内网服务端口");
  return url;
}

/** 解析 DNS 并拒绝任何私网结果；返回最终 URL。 */
export async function assertPublicUrl(raw: string, resolver: typeof lookup = lookup): Promise<URL> {
  const url = assertUrlSyntax(raw);
  const hostname = normalizeHostname(url.hostname);
  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new Error("拒绝访问私网/保留地址");
    return url;
  }
  let addresses: Array<{ address: string }> = [];
  try {
    addresses = await resolver(hostname, { all: true });
  } catch {
    throw new Error(`DNS 解析失败：${hostname}`);
  }
  if (addresses.length === 0) throw new Error(`DNS 无解析结果：${hostname}`);
  for (const item of addresses) {
    if (isPrivateAddress(item.address)) throw new Error(`域名解析到私网地址：${hostname} → ${item.address}`);
  }
  return url;
}

function decodeEntities(value: string): string {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&ensp;|&emsp;/g, " ")
    .replace(/&middot;/g, "·")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

function stripHtml(html: string, maxChars: number): string {
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|iframe|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<\/(p|div|section|article|main|header|footer|li|tr|h[1-6]|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decodeEntities(withoutNoise)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
  return capText(text, maxChars);
}

/** 按字符上限截断正文，并在截断时标明原始长度。 */
function capText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n\n[内容已截断，原始字符数：${text.length}]` : text;
}

export interface ParsedPage {
  title: string;
  text: string;
  links: Array<{ title: string; url: string }>;
}

export function parseHtmlPage(html: string, pageUrl: string, maxChars = 20_000): ParsedPage {
  const title = decodeEntities(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").trim();
  const body = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html;
  const main = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(html)?.[2] ?? body;
  const mainText = stripHtml(main, maxChars);
  // 拿 <article>/<main> 抽出来太空时退回整页：宁可多几行导航，也别让模型拿到一段空白。
  const text = mainText.length >= MIN_MAIN_TEXT_CHARS || main === body
    ? mainText
    : stripHtml(body, maxChars);
  const links: Array<{ title: string; url: string }> = [];
  for (const match of (main === body ? body : main).matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (links.length >= 50) break;
    const label = decodeEntities(match[2] ?? "").replace(/\s+/g, " ").trim();
    if (!label) continue;
    try {
      const url = new URL(match[1] ?? "", pageUrl);
      if (url.protocol === "http:" || url.protocol === "https:") links.push({ title: label.slice(0, 160), url: url.toString() });
    } catch {
      // 忽略坏链接
    }
  }
  return { title, text, links };
}

async function readLimited(response: Response): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(0), truncated: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(`响应超过 ${MAX_BYTES / 1024 / 1024}MB 上限`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated: false };
}

export interface FetchPageResult {
  url: string;
  title: string;
  text: string;
  links: Array<{ title: string; url: string }>;
  fetchedAt: string;
  redirected: number;
  bytes: number;
  /** 命中缓存：正文不是这一轮抓的，`fetchedAt` 是当初抓的时间。 */
  cached?: boolean;
}

/** 页缓存的键：去掉锚点、统一主机大小写，避免同一页因写法不同各存一份。 */
export function pageCacheKey(rawUrl: string): string {
  try {
    const url = new URL(rawUrl.trim());
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    return `page:${url.toString()}`;
  } catch {
    return `page:${rawUrl.trim()}`;
  }
}

export async function fetchPublicPage(
  rawUrl: string,
  options: { maxChars?: number; resolver?: typeof lookup; fetchImpl?: typeof fetch } = {},
): Promise<FetchPageResult> {
  const maxChars = Math.min(Math.max(options.maxChars ?? 20_000, 1000), 100_000);
  const resolver = options.resolver ?? lookup;
  const fetchImpl = options.fetchImpl ?? fetch;
  // 先校验原始 URL，再读缓存；否则恶意调用方可能用一个曾被缓存的私网 URL 绕过校验。
  const validated = await assertPublicUrl(rawUrl, resolver);

  // 缓存里存的是完整正文（CACHE_TEXT_LIMIT），这里按调用方的上限再截一次。
  const cacheKey = pageCacheKey(validated.toString());
  const hit = readWebCache<FetchPageResult>(cacheKey, WEB_PAGE_TTL_MS);
  if (hit) {
    return { ...hit.value, text: capText(hit.value.text, maxChars), cached: true };
  }

  let current = validated;
  let redirected = 0;
  while (true) {
    let response: Response;
    try {
      response = await fetchImpl(current, {
        redirect: "manual",
        headers: { "user-agent": "Maxma/1.0 (+local research)", accept: "text/html,application/xhtml+xml,text/plain;q=0.9" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(`抓取失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error(`HTTP ${response.status} 重定向缺少 Location`);
      redirected += 1;
      if (redirected > MAX_REDIRECTS) throw new Error(`重定向超过 ${MAX_REDIRECTS} 跳`);
      current = await assertPublicUrl(new URL(location, current).toString(), resolver);
      continue;
    }
    if (!response.ok) throw new Error(`服务器返回 HTTP ${response.status}`);
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (contentType && !/text\/html|application\/xhtml\+xml|text\/plain/.test(contentType)) {
      throw new Error(`不支持的内容类型：${contentType.split(";")[0]}`);
    }
    const { bytes } = await readLimited(response);
    const body = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const parsed = contentType.includes("text/plain")
      ? { title: "", text: capText(body, CACHE_TEXT_LIMIT), links: [] }
      : parseHtmlPage(body, current.toString(), CACHE_TEXT_LIMIT);
    const result: FetchPageResult = {
      url: current.toString(),
      title: parsed.title,
      text: parsed.text,
      links: parsed.links,
      fetchedAt: new Date().toISOString(),
      redirected,
      bytes: bytes.byteLength,
    };
    writeWebCache(cacheKey, result);
    return { ...result, text: capText(parsed.text, maxChars) };
  }
}

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

function unwrapSearchUrl(href: string): string {
  try {
    const url = new URL(href, "https://duckduckgo.com");
    const target = url.searchParams.get("uddg");
    return target ? decodeURIComponent(target) : url.toString();
  } catch {
    return href;
  }
}

/** 解析 DuckDuckGo HTML 搜索结果（导出以便离线测试）。 */
export function parseDuckDuckGoResults(html: string, limit = 8): SearchHit[] {
  const hits: SearchHit[] = [];
  const anchorRe = /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...html.matchAll(anchorRe)];
  for (let index = 0; index < anchors.length && hits.length < limit; index += 1) {
    const anchor = anchors[index];
    if (!anchor) continue;
    const url = unwrapSearchUrl(decodeEntities(anchor[1] ?? ""));
    if (!/^https?:\/\//.test(url)) continue;
    const title = decodeEntities(anchor[2] ?? "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    const nextStart = anchors[index + 1]?.index ?? html.length;
    const slice = html.slice((anchor.index ?? 0) + anchor[0].length, nextStart);
    const snippet = decodeEntities(/result__snippet[^>]*>([\s\S]*?)</i.exec(slice)?.[1] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    hits.push({ title, url, snippet });
  }
  return hits;
}

/** 解析 Bing HTML 搜索结果（导出以便离线测试）。 */
export function parseBingResults(html: string, limit = 8): SearchHit[] {
  const hits: SearchHit[] = [];
  const blocks = [...html.matchAll(/<li\b[^>]*class="[^"]*b_algo[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)];
  for (const block of blocks) {
    const chunk = block[1] ?? "";
    const anchor = /<h2\b[^>]*>[\s\S]*?<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(chunk)
      ?? /<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(chunk);
    if (!anchor) continue;
    const url = decodeEntities(anchor[1] ?? "");
    const title = decodeEntities(anchor[2] ?? "").replace(/\s+/g, " ").trim();
    const snippet = decodeEntities(/<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(chunk)?.[1] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (!title || !/^https?:\/\//.test(url)) continue;
    hits.push({ title, url, snippet });
    if (hits.length >= limit) break;
  }
  return hits;
}

async function searchWeb(query: string, limit: number, fetchImpl: typeof fetch = fetch): Promise<SearchHit[]> {
  const headers = { "user-agent": "Mozilla/5.0 (compatible; Maxma/1.0; local research)", accept: "text/html" };
  try {
    const bing = await fetchImpl(`https://www.bing.com/search?q=${encodeURIComponent(query)}&count=${Math.max(limit, 10)}`, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (bing.ok) {
      const hits = parseBingResults(await bing.text(), limit);
      if (hits.length > 0) return hits;
    }
  } catch {
    // 继续尝试 DuckDuckGo
  }
  const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetchImpl(endpoint, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
  return parseDuckDuckGoResults(await response.text(), limit);
}

export interface HarvestedPage {
  url: string;
  title: string;
  /** 正文摘录（≤ perPage）；抓取失败时为空串。 */
  excerpt: string;
  /** 对应第几条搜索命中（用于把摘录挂回结果行）。 */
  hitIndex: number;
  cached?: boolean;
  error?: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** 按句末标点收尾的摘录：截在句子中间比不截更糟，模型会引半句话。 */
export function excerptOf(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  const window = flat.slice(0, limit);
  const cutAt = Math.max(
    window.lastIndexOf("。"),
    window.lastIndexOf("！"),
    window.lastIndexOf("？"),
    window.lastIndexOf(". "),
  );
  return cutAt > limit * 0.6 ? window.slice(0, cutAt + 1) : `${window}…`;
}

/**
 * 把搜索命中抓成正文摘录——「一次搜索拿到能引用的内容」是研究阶段的常态动作，
 * 让模型为每条结果再单独 `web_fetch` 一次，等于把往返数翻倍。
 *
 * 同一域名只抓一条（同站两条结果通常讲同一件事）；单页 ≤ perPage、总量 ≤ totalChars；
 * 有整体超时，超时就返回已抓到的部分，不因为一条慢页拖垮整次搜索。
 */
export async function harvestHits(
  hits: readonly SearchHit[],
  count: number,
  options: {
    fetchImpl?: typeof fetch;
    resolver?: typeof lookup;
    maxPerPage?: number;
    totalChars?: number;
    timeoutMs?: number;
  } = {},
): Promise<{ pages: HarvestedPage[]; attempted: number; timedOut: boolean }> {
  const wanted = Math.min(Math.max(Math.floor(count), 0), SEARCH_HARVEST_MAX);
  if (wanted === 0) return { pages: [], attempted: 0, timedOut: false };
  const perPage = options.maxPerPage ?? HARVEST_PER_PAGE_CHARS;
  const totalChars = options.totalChars ?? HARVEST_TOTAL_CHARS;

  const picked: Array<{ hit: SearchHit; index: number }> = [];
  const seenHosts = new Set<string>();
  for (let index = 0; index < hits.length && picked.length < wanted; index += 1) {
    const hit = hits[index];
    if (!hit) continue;
    const host = hostOf(hit.url);
    if (!host || seenHosts.has(host)) continue;
    seenHosts.add(host);
    picked.push({ hit, index });
  }

  const settled: Array<{ index: number; page: HarvestedPage }> = [];
  const jobs = picked.map(async ({ hit, index }) => {
    try {
      const page = await fetchPublicPage(hit.url, {
        maxChars: perPage,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.resolver ? { resolver: options.resolver } : {}),
      });
      // 摘录里不要带 "内容已截断" 这类标记：那是给完整抓取看的，塞进摘录会占掉正文的预算。
      const body = page.text.replace(/\n*\[内容已截断，原始字符数：\d+\]\s*$/, "");
      settled.push({
        index,
        page: {
          url: page.url,
          title: page.title || hit.title,
          excerpt: excerptOf(body, perPage),
          hitIndex: index,
          ...(page.cached ? { cached: true } : {}),
        },
      });
    } catch (error) {
      settled.push({
        index,
        page: {
          url: hit.url,
          title: hit.title,
          excerpt: "",
          hitIndex: index,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  });

  let timedOut = false;
  await Promise.race([
    Promise.all(jobs),
    new Promise<void>((resolve) => {
      setTimeout(() => {
        timedOut = true;
        resolve();
      }, options.timeoutMs ?? HARVEST_TIMEOUT_MS);
    }),
  ]);

  const pages: HarvestedPage[] = [];
  let used = 0;
  for (const item of settled.sort((a, b) => a.index - b.index)) {
    if (item.page.excerpt && used + item.page.excerpt.length > totalChars) continue;
    used += item.page.excerpt.length;
    pages.push(item.page);
  }
  return { pages, attempted: picked.length, timedOut };
}

export function webFetchTool(context?: { sessionId?: string }): MaxmaToolDescriptor {
  return {
    name: "web_fetch",
    label: "抓取网页",
    description: "抓取公开 http/https 网页并转成可引用文本；拒绝本机、私网、云元数据地址与二进制内容。返回来源 URL、标题、抓取时间、正文和页面链接。",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "公开网页 URL（http/https）" },
        max_chars: { type: "integer", minimum: 1000, maximum: 100000, description: "最多返回正文字符数，默认 20000" },
      },
      required: ["url"],
      additionalProperties: false,
    },
    approval: "read",
    async execute(_toolCallId, params, signal) {
      try {
        const url = String(params.url ?? "").trim();
        if (!url) return textResult("url 不能为空。", { ok: false });
        const page = await fetchPublicPage(url, { maxChars: Number(params.max_chars ?? 20_000), fetchImpl: withWebSignal(signal) });
        if (context?.sessionId) recordWebFetch(context.sessionId, page.url);
        const header = [
          page.title || "(无标题)",
          page.url,
          `抓取时间：${page.fetchedAt}${page.cached ? "（命中缓存）" : ""}`,
        ].join("\n");
        return textResult(`${header}\n\n${page.text}`, {
          ok: true,
          url: page.url,
          title: page.title,
          fetchedAt: page.fetchedAt,
          ...(page.cached ? { cached: true } : {}),
          redirected: page.redirected,
          bytes: page.bytes,
          links: page.links,
        });
      } catch (error) {
        return textResult(`抓取失败：${error instanceof Error ? error.message : String(error)}`, { ok: false });
      }
    },
  };
}

export interface SearchResultRow extends SearchHit {
  excerpt?: string;
  fetchedUrl?: string;
  harvestError?: string;
  cached?: boolean;
}

export interface SearchPayload {
  query: string;
  fetchedAt: string;
  results: SearchResultRow[];
  /** 抓到的正文条数 / 计划抓取条数。 */
  harvested: number;
  attemptedHarvest: number;
  harvestTimedOut?: boolean;
  /** 实际抓到正文的 URL（来源账本按它登记）。 */
  harvestedUrls: string[];
}

async function searchBroad(
  query: string,
  limit: number,
  harvest: number,
  options: { fetchImpl?: typeof fetch; resolver?: typeof lookup } = {},
): Promise<SearchPayload> {
  const hits = await searchWeb(query, limit, options.fetchImpl ?? fetch);
  if (hits.length === 0) {
    return { query, fetchedAt: new Date().toISOString(), results: [], harvested: 0, attemptedHarvest: 0, harvestedUrls: [] };
  }
  const { pages, attempted, timedOut } = await harvestHits(hits, harvest, {
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.resolver ? { resolver: options.resolver } : {}),
  });
  const byHit = new Map(pages.map((page) => [page.hitIndex, page]));
  const results: SearchResultRow[] = hits.map((hit, index) => {
    const page = byHit.get(index);
    if (!page) return { ...hit };
    return {
      ...hit,
      ...(page.excerpt ? { excerpt: page.excerpt } : {}),
      ...(page.url !== hit.url ? { fetchedUrl: page.url } : {}),
      ...(page.error ? { harvestError: page.error } : {}),
      ...(page.cached ? { cached: true } : {}),
    };
  });
  const harvestedUrls = pages.filter((page) => page.excerpt).map((page) => page.url);
  return {
    query,
    fetchedAt: new Date().toISOString(),
    results,
    harvested: harvestedUrls.length,
    attemptedHarvest: attempted,
    ...(timedOut ? { harvestTimedOut: true } : {}),
    harvestedUrls,
  };
}

export interface PublicWebSearchOptions {
  limit?: number;
  harvest?: number;
  fetchImpl?: typeof fetch;
  resolver?: typeof lookup;
}

/** 供高层材料编排器复用的搜索入口：共用缓存、正文摘录和安全抓取实现。 */
export async function searchPublicWeb(
  query: string,
  options: PublicWebSearchOptions = {},
): Promise<{ payload: SearchPayload; cached: boolean }> {
  const normalized = query.trim();
  if (!normalized) throw new Error("query 不能为空");
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 8), 1), 10);
  const harvestRaw = Number(options.harvest ?? SEARCH_HARVEST_DEFAULT);
  const harvest = Number.isFinite(harvestRaw)
    ? Math.min(Math.max(Math.floor(harvestRaw), 0), SEARCH_HARVEST_MAX)
    : SEARCH_HARVEST_DEFAULT;
  const cacheKey = `search:${normalized.toLowerCase()}|${limit}|${harvest}`;
  const hit = readWebCache<SearchPayload>(cacheKey, WEB_SEARCH_TTL_MS);
  if (hit) return { payload: hit.value, cached: true };
  const payload = await searchBroad(normalized, limit, harvest, options);
  writeWebCache(cacheKey, payload);
  return { payload, cached: false };
}

function renderSearchText(payload: SearchPayload, cached: boolean): string {
  const rows = payload.results.map((row, index) => {
    const lines = [`${index + 1}. ${row.title}`, `   ${row.url}`];
    if (row.snippet) lines.push(`   ${row.snippet}`);
    if (row.excerpt) lines.push(`   正文摘录：${row.excerpt}`);
    return lines.join("\n");
  });
  const note = payload.attemptedHarvest > 0
    ? `（已抓取 ${payload.harvested}/${payload.attemptedHarvest} 条正文摘录${payload.harvestTimedOut ? "，部分超时" : ""}）`
    : "";
  return `搜索「${payload.query}」返回 ${payload.results.length} 条${cached ? "（命中缓存）" : ""}${note}：\n\n${rows.join("\n\n")}`;
}

export function webSearchTool(context?: { sessionId?: string }): MaxmaToolDescriptor {
  return {
    name: "web_search",
    label: "网页搜索",
    description:
      "网页搜索：返回标题、URL 与摘要，并默认抓取前 2 条正文摘录；需要更完整的正文再用 web_fetch。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词" },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "返回结果数，默认 8" },
        harvest: { type: "integer", minimum: 0, maximum: SEARCH_HARVEST_MAX, description: "连带抓取的正文条数，默认 2；0 只要摘要" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    approval: "read",
    async execute(_toolCallId, params, signal) {
      try {
        const query = String(params.query ?? "").trim();
        if (!query) return textResult("query 不能为空。", { ok: false });
        const limit = Math.min(Math.max(Number(params.limit ?? 8), 1), 10);
        const harvestRaw = Number(params.harvest ?? SEARCH_HARVEST_DEFAULT);
        const harvest = Number.isFinite(harvestRaw)
          ? Math.min(Math.max(Math.floor(harvestRaw), 0), SEARCH_HARVEST_MAX)
          : SEARCH_HARVEST_DEFAULT;

        const { payload, cached } = await searchPublicWeb(query, { limit, harvest, fetchImpl: withWebSignal(signal) });

        // 缓存的正文当初也是真抓下来的，所以命中时照常登记来源账本。
        if (context?.sessionId) {
          recordWebSearch(context.sessionId, payload.results.map((row) => row.url));
          for (const url of payload.harvestedUrls) recordWebFetch(context.sessionId, url);
        }
        if (payload.results.length === 0) {
          return textResult(`没有搜到「${query}」的结果；可能是搜索端点限流，请稍后重试。`, {
            ok: true,
            query,
            results: [],
          });
        }
        return textResult(renderSearchText(payload, cached), {
          ok: true,
          query: payload.query,
          fetchedAt: payload.fetchedAt,
          cached,
          harvested: payload.harvested,
          attemptedHarvest: payload.attemptedHarvest,
          results: payload.results,
        });
      } catch (error) {
        return textResult(`搜索失败：${error instanceof Error ? error.message : String(error)}`, { ok: false });
      }
    },
  };
}
