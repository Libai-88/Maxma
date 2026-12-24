/**
 * tools/conversation-search.ts — 会话内历史检索（R22 上下文自检索核心）。
 *
 * 压缩摘要与滚动窗口会让早期细节离开模型上下文，本模块让 `object_search`
 * 在同一个会话里按关键词回到早期内容，只读、不写 session。
 *
 * 游标语义：`cursor` 是 index 的**不含上界**（`index < cursor`）。命中按 index
 * 倒序返回（越新越前），`nextCursor` 是本页最后一条的 index 且只在还有更早命中
 * 时给出，因此 `cursor = nextCursor` 一路向前翻页既不重复也不漏。
 *
 * 噪声过滤：只取 user/assistant 的文本块；图片 base64、thinking 块与超长工具
 * 输出不进入命中与 snippet，任何长 base64 串在截断前先被替换成占位符。
 */

import * as fs from "node:fs";

import { findPersistedSession } from "../kernel/session-catalog";

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;
const SNIPPET_MAX_CHARS = 800;
/** 命中点之前保留的上下文字符数，保证早期细节不被截在窗外。 */
const SNIPPET_LEAD_CHARS = 240;
/** 超过该长度的工具输出视为大输出噪声，不进检索。 */
const TOOL_RESULT_MAX_CHARS = 1_200;
const ELLIPSIS = "…";
const DATA_URI_IMAGE = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*/gi;
/** 连续的 base64 样式长串（≥160 字符）整体替换，避免任何编码正文进入 snippet。 */
const LONG_BASE64_RUN = /[A-Za-z0-9+/=]{160,}/g;

export interface ConversationSearchItem {
  /** 消息在 messages 数组里的下标；压缩摘要为负下标（越新越接近 -1）。 */
  index: number;
  role: string;
  snippet: string;
  timestamp?: number;
  sourceRef?: string;
}

export interface ConversationSearchResult {
  items: ConversationSearchItem[];
  nextCursor: number | null;
  totalScanned: number;
}

export interface ConversationSearchInput {
  messages?: unknown[];
  entries?: unknown[];
  query: string;
  cursor?: number;
  limit?: number;
}

interface Candidate {
  index: number;
  role: string;
  text: string;
  timestamp?: number;
  sourceRef: string;
}

function searchLimit(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(number)));
}

function sanitizeText(raw: string): string {
  return raw
    .replace(DATA_URI_IMAGE, "[image]")
    .replace(LONG_BASE64_RUN, "[blob]")
    .replace(/\s+/g, " ")
    .trim();
}

/** 只保留文本块：image/thinking/toolCall 等块一律不参与检索。 */
function textBlocks(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const typed = block as { type?: unknown; text?: unknown };
    if (typed.type === "text" && typeof typed.text === "string") parts.push(typed.text);
  }
  return parts;
}

function candidateOfMessage(message: unknown, index: number): Candidate | null {
  if (!message || typeof message !== "object") return null;
  const raw = message as { role?: unknown; content?: unknown; summary?: unknown; timestamp?: unknown };
  const role = typeof raw.role === "string" && raw.role ? raw.role : "unknown";
  const timestamp = typeof raw.timestamp === "number" && Number.isFinite(raw.timestamp) ? raw.timestamp : undefined;
  const sourceRef = `message:${index}`;
  // pi 把压缩/分支摘要放在消息的 summary 字段（role: compactionSummary / branchSummary）。
  if (role === "compactionSummary" || role === "branchSummary" || role === "compaction") {
    const summary = typeof raw.summary === "string" ? raw.summary : textBlocks(raw.content).join(" ");
    const text = sanitizeText(summary);
    return text ? { index, role: "compaction", text, ...(timestamp !== undefined ? { timestamp } : {}), sourceRef } : null;
  }
  const rawText = textBlocks(raw.content).join(" ");
  if (!rawText.trim()) return null;
  // 大输出按**原始**长度判定：占位符替换后长度会塌缩，不能拿清洗后的文本当噪声判据。
  if (role === "toolResult" && rawText.length > TOOL_RESULT_MAX_CHARS) return null;
  const text = sanitizeText(rawText);
  if (!text) return null;
  return { index, role, text, ...(timestamp !== undefined ? { timestamp } : {}), sourceRef };
}

function entryTime(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * `sessionManager` entry 树里的压缩摘要（pi 形状：`{ type: "compaction", summary, id, timestamp }`）。
 * 摘要覆盖的是比现存消息更早的内容，因此用递减的负下标排在所有消息之后：
 * 最新的压缩是 -1，越老越小。游标规则对负下标同样成立。
 */
function compactionCandidates(entries: unknown[]): Candidate[] {
  const summaries: Array<{ text: string; id?: string; timestamp?: number }> = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const typed = entry as { type?: unknown; summary?: unknown; id?: unknown; timestamp?: unknown };
    if (typed.type !== "compaction" || typeof typed.summary !== "string") continue;
    const text = sanitizeText(typed.summary);
    if (!text) continue;
    const timestamp = entryTime(typed.timestamp);
    summaries.push({ text, ...(typeof typed.id === "string" && typed.id ? { id: typed.id } : {}), ...(timestamp !== undefined ? { timestamp } : {}) });
  }
  return summaries.map((item, position) => {
    const index = -(summaries.length - position);
    return {
      index,
      role: "compaction",
      text: item.text,
      ...(item.timestamp !== undefined ? { timestamp: item.timestamp } : {}),
      sourceRef: item.id ? `entry:${item.id}` : `compaction:${index}`,
    };
  });
}

/** 以第一个命中 token 为中心截窗，命中点之前的细节不会因为消息太长而看不到。 */
function snippetFor(text: string, tokens: string[]): string {
  if (text.length <= SNIPPET_MAX_CHARS) return text;
  const lower = text.toLowerCase();
  let hit = -1;
  for (const token of tokens) {
    const at = lower.indexOf(token);
    if (at >= 0 && (hit < 0 || at < hit)) hit = at;
  }
  const anchor = hit < 0 ? 0 : hit;
  const budget = SNIPPET_MAX_CHARS - 2;
  let start = Math.max(0, anchor - SNIPPET_LEAD_CHARS);
  const end = Math.min(text.length, start + budget);
  start = Math.max(0, end - budget);
  return `${start > 0 ? ELLIPSIS : ""}${text.slice(start, end)}${end < text.length ? ELLIPSIS : ""}`;
}

function queryTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter((token) => token.length > 0);
}

/**
 * 在会话历史里按关键词检索（大小写不敏感子串）。
 *
 * - 多 token 查询默认要求全部命中；整段窗口里一条都命中不到时退回「任一 token」，
 *   保证宽泛提问仍能拿到线索。
 * - 空 query 等价于「列出最近消息」，配合 `cursor` 可一路翻完整个会话。
 * - 排序恒为 index 倒序（确定性），与游标语义一致。
 */
export function searchConversationMessages(input: ConversationSearchInput): ConversationSearchResult {
  const query = typeof input.query === "string" ? input.query : "";
  const tokens = queryTokens(query);
  const limit = searchLimit(input.limit);
  const messages = Array.isArray(input.messages) ? input.messages : [];
  const entries = Array.isArray(input.entries) ? input.entries : [];

  const candidates: Candidate[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const candidate = candidateOfMessage(messages[index], index);
    if (candidate) candidates.push(candidate);
  }
  candidates.push(...compactionCandidates(entries));
  candidates.sort((a, b) => b.index - a.index);

  const rawCursor = input.cursor === undefined || input.cursor === null ? Number.NaN : Number(input.cursor);
  const cursor = Number.isFinite(rawCursor) ? Math.trunc(rawCursor) : Number.POSITIVE_INFINITY;
  const window = cursor === Number.POSITIVE_INFINITY
    ? candidates
    : candidates.filter((candidate) => candidate.index < cursor);

  let hits = tokens.length
    ? window.filter((candidate) => {
        const hay = candidate.text.toLowerCase();
        return tokens.every((token) => hay.includes(token));
      })
    : window;
  if (tokens.length > 1 && hits.length === 0) {
    hits = window.filter((candidate) => {
      const hay = candidate.text.toLowerCase();
      return tokens.some((token) => hay.includes(token));
    });
  }
  // 避免 toolResult 回放把上一次检索词再喂回模型形成回声：只要存在人/助手/摘要命中就不混入工具结果。
  if (hits.some((candidate) => candidate.role !== "toolResult")) {
    hits = hits.filter((candidate) => candidate.role !== "toolResult");
  }

  const page = hits.slice(0, limit);
  const nextCursor = hits.length > page.length && page.length > 0 ? page[page.length - 1]!.index : null;
  const items: ConversationSearchItem[] = page.map((candidate) => ({
    index: candidate.index,
    role: candidate.role,
    snippet: snippetFor(candidate.text, tokens),
    ...(candidate.timestamp !== undefined ? { timestamp: candidate.timestamp } : {}),
    sourceRef: candidate.sourceRef,
  }));
  return { items, nextCursor, totalScanned: window.length };
}

/** 只读逐行解析 session JSONL；坏行跳过，崩溃写入的半截文件不影响检索。 */
function readSessionEntries(file: string): unknown[] {
  const entries: unknown[] = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed) as unknown);
    } catch {
      // 半截行跳过
    }
  }
  return entries;
}

function entryToTimelineMessage(entry: unknown): unknown | null {
  if (!entry || typeof entry !== "object") return null;
  const typed = entry as { type?: unknown; message?: unknown; summary?: unknown; timestamp?: unknown };
  if (typed.type === "message" && typed.message) return typed.message;
  if (typed.type === "compaction" && typeof typed.summary === "string") {
    const timestamp = entryTime(typed.timestamp);
    return { role: "compaction", summary: typed.summary, ...(timestamp !== undefined ? { timestamp } : {}) };
  }
  return null;
}

/**
 * 从 sessionManager 分支 entries（含压缩点之前的全部历史条目）还原完整时间线。
 * 压缩只改变活跃上下文投影，不删除 JSONL/entry 树中的早期消息，因此从这里才能搜到压缩前细节。
 */
export function conversationTimelineFromEntries(entries: unknown[]): unknown[] {
  if (!Array.isArray(entries)) return [];
  const timeline: unknown[] = [];
  for (const entry of entries) {
    const item = entryToTimelineMessage(entry);
    if (item !== null) timeline.push(item);
  }
  return timeline;
}

/**
 * 磁盘回落：会话不在内存里时从 pi 的 session JSONL 还原完整时间线（不受 compaction 活跃投影截断影响）。
 */
export function loadPersistedConversation(sessionId: string): unknown[] | null {
  const found = findPersistedSession(sessionId);
  if (!found) return null;
  try {
    return conversationTimelineFromEntries(readSessionEntries(found.file));
  } catch {
    return null;
  }
}
