/**
 * 来源账本：本会话真正抓过/搜过的 URL，用来核对 `add_research` 的 `source`。
 *
 * 为什么需要它：研究阶段是闸门，但 `source` 只是模型写的字符串，编一个也照样通过。
 * 账本把「引用」变成可核对的事实——`web_search` / `web_fetch` 成功时登记，
 * `add_research` 之前拿 `source` 来对，对不上的不接受。会话级内存账本，有上限。
 */
import * as fs from "node:fs";
import * as path from "node:path";

const MAX_URLS_PER_SESSION = 400;
const MAX_SESSIONS = 64;

export type LedgerKind = "search" | "fetch";

interface LedgerEntry {
  kind: LedgerKind;
  url: string;
  at: number;
}

const sessions = new Map<string, Map<string, LedgerEntry>>();

/** 归一化成可比较的键：忽略协议、`www.`、查询参数、锚点与尾斜杠。 */
export function normalizeResearchUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  return `${host}${pathname}`;
}

function ledgerFor(sessionId: string): Map<string, LedgerEntry> {
  const existing = sessions.get(sessionId);
  if (existing) return existing;
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next();
    if (!oldest.done) sessions.delete(oldest.value);
  }
  const created = new Map<string, LedgerEntry>();
  sessions.set(sessionId, created);
  return created;
}

function record(sessionId: string, kind: LedgerKind, rawUrl: string): void {
  const key = normalizeResearchUrl(rawUrl);
  if (!key) return;
  const ledger = ledgerFor(sessionId);
  ledger.set(key, { kind, url: rawUrl.trim(), at: Date.now() });
  while (ledger.size > MAX_URLS_PER_SESSION) {
    const oldest = ledger.keys().next();
    if (oldest.done) break;
    ledger.delete(oldest.value);
  }
}

/** `web_search` 命中后登记（命中 URL 可以被引用）。 */
export function recordWebSearch(sessionId: string, urls: readonly string[]): void {
  for (const url of urls) record(sessionId, "search", url);
}

/** `web_fetch` 抓取成功后登记（正文级证据）。 */
export function recordWebFetch(sessionId: string, url: string): void {
  record(sessionId, "fetch", url);
}

export function ledgerSize(sessionId: string): number {
  return sessions.get(sessionId)?.size ?? 0;
}

export function clearResearchLedger(sessionId?: string): void {
  if (sessionId) sessions.delete(sessionId);
  else sessions.clear();
}

export type SourceVerdict = "verified" | "local" | "user" | "unverified";

export interface SourceCheck {
  verdict: SourceVerdict;
  /** verified 时给出命中的账本 URL；其余情况给出原因。 */
  matched?: string;
  reason?: string;
}

const USER_SOURCE_RE = /^(用户|对方|提问人)/;
const PATH_CANDIDATE_RE = /[A-Za-z]:[\\/][^\s"'<>|]+|(?:[\w.-]+[\\/])+[\w.-]+\.[A-Za-z0-9]{1,8}/g;
const URL_CANDIDATE_RE = /https?:\/\/[^\s"'<>，,。；;）)】\]]+/g;

/**
 * 核对一条来源。
 *
 * 判定顺序：账本里的 URL → 工作区内存在的文件 → 明写「用户提供」→ 其余不接受。
 * 这样「我编了个看起来像的链接」会失败，而真实引用不会因为写法差异被误杀。
 */
export function verifyResearchSource(
  sessionId: string,
  source: string,
  options?: { cwd?: string; exists?: (file: string) => boolean },
): SourceCheck {
  const text = typeof source === "string" ? source.trim() : "";
  if (!text) return { verdict: "unverified", reason: "source 为空" };

  const ledger = sessions.get(sessionId);
  const urls = text.match(URL_CANDIDATE_RE) ?? [];
  for (const url of urls) {
    const key = normalizeResearchUrl(url);
    if (!key) continue;
    const entry = ledger?.get(key);
    if (entry) return { verdict: "verified", matched: entry.url };
  }

  const base = options?.cwd || process.cwd();
  const exists = options?.exists ?? ((file: string) => {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
  for (const candidate of [text, ...(text.match(PATH_CANDIDATE_RE) ?? [])]) {
    const resolved = path.isAbsolute(candidate) ? candidate : path.resolve(base, candidate);
    if (exists(resolved)) return { verdict: "local", matched: resolved };
  }

  if (USER_SOURCE_RE.test(text)) return { verdict: "user" };

  return {
    verdict: "unverified",
    reason: urls.length > 0
      ? "引用的 URL 不在本会话的抓取/搜索记录里"
      : "既没有本会话抓取过的 URL，也不是工作区内的文件路径，也没写明是用户提供",
  };
}
