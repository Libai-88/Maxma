/**
 * 工具结果的体量纪律。
 *
 * 模型上下文是有限资源，工具结果原样回传会把整份文档、整张图片塞进每一轮：
 * 13 页演示逐页 add_slide，单次回执约 29.5k 字符、12 次累计 234k
 * （`web/scripts/deck-result-size.ts` 实测）。这里做两件与具体工具无关的事：
 *
 *   1. 数据 URL 脱敏：base64 不进正文，只留 `<image/png 214KB 内嵌数据，已省略>`
 *   2. 预算裁剪：超过字符预算时按结构收缩（先封顶长字符串，再逐轮收缩数组），
 *      并附一条 `resultProjection` 说明，让模型知道该缩小读取范围
 *
 * 裁剪只作用于模型可见的 `content`；`details`（UI 用）始终原样。
 */
import type { MaxmaToolContent, MaxmaToolResult } from "./descriptor";

/** 单次工具结果的字符预算上限。 */
export const DEFAULT_RESULT_MAX_CHARS = 16_000;

/** 短于这个长度的 data URL 不脱敏（保留可能是正常文本里的极小内联图）。 */
export const DATA_URL_REDACT_MIN_CHARS = 256;

/** 单个字符串在裁剪中保留的最大字符数。 */
const STRING_CAP = 600;

/** 裁剪说明字段的固定开销；收缩时先留出它，避免说明本身把结果顶出预算。 */
const NOTE_RESERVE_CHARS = 600;

const MAX_ROUNDS = 6;
const MAX_NOTES = 8;
const MAX_DEPTH = 24;

const DATA_URL_HEAD_RE = /^data:([\w.+-]+\/[\w.+-]+)?(?:;[^,]{0,80})?;base64,/;
const INLINE_DATA_URL_RE = /data:[\w.+-]+\/[\w.+-]+(?:;[^,]{0,80})?;base64,[A-Za-z0-9+/=]{256,}/g;

export interface ResultBudget {
  /** 结果文本的字符预算；缺省 DEFAULT_RESULT_MAX_CHARS。 */
  maxChars?: number;
  /** 每个数组至少保留的项数。 */
  minArrayItems?: number;
}

export interface ProjectedPayload {
  payload: unknown;
  chars: number;
  truncated: boolean;
  notes: string[];
}

function humanBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

/** 内联数据 URL → 一句占位；不是数据 URL 返回 null。 */
export function describeDataUrl(value: string): string | null {
  if (!value.startsWith("data:")) return null;
  const match = DATA_URL_HEAD_RE.exec(value);
  if (!match) return null;
  const mime = match[1] ?? "application/octet-stream";
  const bytes = Math.floor((value.length - match[0].length) * 3 / 4);
  return `<${mime} ${humanBytes(bytes)} 内嵌数据，已省略>`;
}

function safeStringify(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? text : "null";
  } catch {
    return "null";
  }
}

export interface RedactionResult {
  value: unknown;
  count: number;
  omittedChars: number;
}

/** 递归把长 data URL 换成占位；返回新对象，不改入参。 */
export function redactDataUrls(
  value: unknown,
  options?: { minChars?: number },
): RedactionResult {
  const minChars = options?.minChars ?? DATA_URL_REDACT_MIN_CHARS;
  let count = 0;
  let omittedChars = 0;
  const walk = (node: unknown, depth: number): unknown => {
    if (depth > MAX_DEPTH) return node;
    if (typeof node === "string") {
      if (node.length >= minChars) {
        const placeholder = describeDataUrl(node);
        if (placeholder) {
          count += 1;
          omittedChars += node.length - placeholder.length;
          return placeholder;
        }
      }
      return node;
    }
    if (Array.isArray(node)) return node.map((item) => walk(item, depth + 1));
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(node as Record<string, unknown>)) {
        out[key] = walk(item, depth + 1);
      }
      return out;
    }
    return node;
  };
  return { value: walk(value, 0), count, omittedChars };
}

/** 纯文本里的内联 data URL 也脱敏（工具结果不总是 JSON）。 */
export function redactDataUrlsInText(text: string): { text: string; count: number } {
  let count = 0;
  const next = text.replace(INLINE_DATA_URL_RE, (match) => {
    const placeholder = describeDataUrl(match);
    if (!placeholder) return match;
    count += 1;
    return placeholder;
  });
  return { text: next, count };
}

function pushNote(notes: string[], note: string): void {
  if (notes.length >= MAX_NOTES || notes.includes(note)) return;
  notes.push(note);
}

function capStrings(node: unknown, notes: string[], depth = 0): unknown {
  if (depth > MAX_DEPTH) return node;
  if (typeof node === "string") {
    if (node.length <= STRING_CAP) return node;
    pushNote(notes, `长字符串封顶 ${STRING_CAP} 字符`);
    return `${node.slice(0, STRING_CAP)}…[+${node.length - STRING_CAP} 字符]`;
  }
  if (Array.isArray(node)) return node.map((item) => capStrings(item, notes, depth + 1));
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(node as Record<string, unknown>)) {
      out[key] = capStrings(item, notes, depth + 1);
    }
    return out;
  }
  return node;
}

function shrinkArrays(node: unknown, factor: number, minItems: number, notes: string[], depth = 0): unknown {
  if (depth > MAX_DEPTH) return node;
  if (Array.isArray(node)) {
    const target = node.length <= minItems
      ? node.length
      : Math.max(minItems, Math.ceil(node.length * factor));
    if (target < node.length) pushNote(notes, `数组从 ${node.length} 项截到 ${target} 项`);
    return node.slice(0, target).map((item) => shrinkArrays(item, factor, minItems, notes, depth + 1));
  }
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(node as Record<string, unknown>)) {
      out[key] = shrinkArrays(item, factor, minItems, notes, depth + 1);
    }
    return out;
  }
  return node;
}

/** 按字符预算裁剪一个可序列化载荷；结果一定 ≤ maxChars。 */
export function boundResult(payload: unknown, budget: ResultBudget = {}): ProjectedPayload {
  const maxChars = Math.max(512, Math.floor(budget.maxChars ?? DEFAULT_RESULT_MAX_CHARS));
  const minItems = Math.max(1, Math.floor(budget.minArrayItems ?? 2));
  // 收缩目标先留出裁剪说明的开销；最终文本（含说明）因此仍落在预算内。
  const shrinkTarget = Math.max(512, maxChars - NOTE_RESERVE_CHARS);
  const notes: string[] = [];

  let current = payload;
  let text = safeStringify(current);
  if (text.length <= maxChars) {
    return { payload: current, chars: text.length, truncated: false, notes: [] };
  }

  current = capStrings(current, notes);
  text = safeStringify(current);
  for (let round = 0; round < MAX_ROUNDS && text.length > shrinkTarget; round += 1) {
    current = shrinkArrays(current, 0.6 - round * 0.05, minItems, notes);
    text = safeStringify(current);
  }

  if (text.length > shrinkTarget) {
    // 病态载荷（既没数组也没长字符串）：给一段明确标注的预览，不静默丢内容。
    const preview: Record<string, unknown> = {
      truncated: true,
      note: `结果超出预算（${text.length} 字符 > ${maxChars}），已截断；请缩小读取范围后重试。`,
      preview: text.slice(0, shrinkTarget),
    };
    const previewText = safeStringify(preview);
    return { payload: preview, chars: previewText.length, truncated: true, notes: [...notes, "按字符预算截断"] };
  }

  return { payload: current, chars: text.length, truncated: notes.length > 0, notes };
}

function projectTextBlock(text: string, budget: ResultBudget): string {
  const redactedText = redactDataUrlsInText(text);
  let parsed: unknown;
  let isJson = true;
  try {
    parsed = JSON.parse(redactedText.text);
  } catch {
    isJson = false;
  }

  if (!isJson) {
    const maxChars = Math.max(512, Math.floor(budget.maxChars ?? DEFAULT_RESULT_MAX_CHARS));
    if (redactedText.text.length <= maxChars) return redactedText.text;
    return `${redactedText.text.slice(0, maxChars)}\n…[结果超出预算已截断：原始 ${redactedText.text.length} 字符]`;
  }

  const redacted = redactDataUrls(parsed);
  const bounded = boundResult(redacted.value, budget);
  let payload = bounded.payload;
  if (bounded.notes.length > 0 && payload && typeof payload === "object" && !Array.isArray(payload)) {
    payload = {
      ...(payload as Record<string, unknown>),
      resultProjection: {
        truncated: true,
        notes: bounded.notes,
        hint: "结果已按预算裁剪；需要明细时缩小读取范围（如只读某一页、分页读取）。",
      },
    };
  }
  // 紧凑输出：缩进对模型没有收益，却让每个字符都要付一次上下文钱。
  return safeStringify(payload);
}

/** 对整份工具结果应用脱敏 + 预算；`details` 原样保留（UI 用）。 */
export function projectToolResult(result: MaxmaToolResult, budget?: ResultBudget): MaxmaToolResult {
  const effective = budget ?? {};
  const content: MaxmaToolContent[] = result.content.map((block) => (
    block.type === "text"
      ? { ...block, text: projectTextBlock(block.text, effective) }
      : block
  ));
  return { ...result, content };
}
