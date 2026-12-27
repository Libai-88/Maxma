import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { extname } from "node:path";
import { readWorkbookRows } from "../docintel/extract";
import { columnName } from "../tools/ooxml";
import { readDocxParagraphs } from '../tools/office-edit';

export type Locator =
  | { kind: "pdf"; page: number }
  | { kind: "text" | "docx"; start: number; end: number }
  | { kind: "xlsx"; sheet: string; range: string; headerRow: number; keyColumn: string };

export interface Passage {
  locator: Locator;
  excerpt: string;
  signature: string;
  anchor?: string;
  pdfContext?: { before: string; after: string };
  textContext?: { before: string[]; after: string[] };
  headerKey?: string;
}

export interface SourceSnapshot {
  version: string;
  bytes: Uint8Array;
}

const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const normalizeQuote = (value: string) => value.replace(/\s+/gu, " ").trim();
const fingerprint = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const sourceStamp = (info: BigIntStats) => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");

export async function readSnapshot(file: string): Promise<SourceSnapshot> {
  const handle = await open(file, "r");
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > MAX_SOURCE_BYTES) throw new Error("仅支持 32 MB 以内的普通文件");
    const bytes = new Uint8Array(Number(before.size));
    let bytesRead = 0;
    while (bytesRead < bytes.length) {
      const part = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
      if (!part.bytesRead) break;
      bytesRead += part.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const current = await stat(file, { bigint: true });
    const expected = sourceStamp(before);
    if (bytesRead !== bytes.length || expected !== sourceStamp(after) || expected !== sourceStamp(current)) {
      throw new Error("文件正在写入");
    }
    return { bytes, version: fingerprint(bytes) };
  } finally {
    await handle.close();
  }
}

function positive(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= max;
}

function columnIndex(value: string) {
  if (!/^[A-Z]{1,3}$/.test(value)) return -1;
  return [...value].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

export function cellWindow(range: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/.exec(range);
  if (!match) throw new Error("单元格范围示例：F125:H125");
  const left = columnIndex(match[1]!);
  const right = columnIndex(match[3] ?? match[1]!);
  const top = Number(match[2]);
  const bottom = Number(match[4] ?? match[2]);
  if (right < left || right >= 16384 || bottom < top || bottom > 1048576 || right - left >= 12 || bottom - top >= 20) {
    throw new Error("引用范围最多 20 行、12 列");
  }
  return { left, right, top, bottom };
}

export function parseLocator(value: unknown): Locator {
  const loc = (value ?? {}) as Record<string, unknown>;
  if (loc.kind === "pdf" && positive(loc.page, 2000)) return { kind: "pdf", page: loc.page };
  if ((loc.kind === "text" || loc.kind === 'docx') && positive(loc.start, 2000000) && positive(loc.end, 2000000)
      && loc.end >= loc.start && loc.end - loc.start < 30) return { kind: loc.kind, start: loc.start, end: loc.end };
  if (loc.kind === "xlsx" && typeof loc.sheet === "string" && loc.sheet.trim() && loc.sheet.length <= 31
      && typeof loc.range === "string" && positive(loc.headerRow, 1048576) && typeof loc.keyColumn === "string"
      && columnIndex(loc.keyColumn) >= 0 && columnIndex(loc.keyColumn) < 16384) {
    cellWindow(loc.range);
    return { kind: "xlsx", sheet: loc.sheet, range: loc.range, headerRow: loc.headerRow, keyColumn: loc.keyColumn };
  }
  throw new Error("来源坐标格式无效");
}

type Workbook = ReturnType<typeof readWorkbookRows>;
export type SourceContent =
  | { kind: "pdf"; pages: string[] }
  | { kind: "text" | "docx"; lines: string[] }
  | { kind: "xlsx"; workbook: Workbook };

export async function parseSource(file: string, bytes: Uint8Array): Promise<SourceContent> {
  const extension = extname(file).toLowerCase();
  if (extension === ".xlsx") return { kind: "xlsx", workbook: readWorkbookRows(bytes) };
  if (extension === '.docx') return { kind: 'docx', lines: readDocxParagraphs(bytes) };
  if (extension === ".pdf") {
    const { getDocumentProxy, extractText } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    try {
      if (pdf.numPages > 2000) throw new Error("PDF 超过 2000 页");
      const extracted = await extractText(pdf, { mergePages: false });
      return { kind: "pdf", pages: extracted.text };
    } finally {
      await pdf.loadingTask.destroy();
    }
  }
  if (![".md", ".markdown", ".txt"].includes(extension) || bytes.includes(0)) throw new Error("资料格式无法核验");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { kind: "text", lines: text.replace(/\r\n?/g, "\n").split("\n") };
}

function passage(locator: Locator, excerpt: string, signature = excerpt, anchor?: string): Passage {
  if (!excerpt.trim() || excerpt.length > 8000) throw new Error("证据为空或过长，请缩小引用范围");
  return { locator, excerpt, signature, ...(anchor === undefined ? {} : { anchor }) };
}

function workbookPassage(workbook: Workbook, locator: Extract<Locator, { kind: "xlsx" }>): Passage {
  const sheet = workbook.find(({ name }) => name === locator.sheet);
  if (!sheet) throw new Error("工作表不存在");
  const { left, right, top, bottom } = cellWindow(locator.range);
  const rows = new Map(sheet.rows.map((row) => [row.number, new Map(row.cells.map((cell) => [cell.reference, cell]))]));
  const columns = Array.from({ length: right - left + 1 }, (_, index) => columnName(left + index));
  const cell = (column: string, row: number) => {
    const entry = rows.get(row)?.get(column + row);
    if (entry?.error) throw new Error("引用包含错误值或无缓存结果的公式");
    return entry ? [entry.value, entry.formula ?? "", entry.style ?? ""] : ["", "", ""];
  };
  const headers = columns.map((column) => cell(column, locator.headerRow));
  if (headers.some(([value]) => !value)) throw new Error("引用列必须有可读列标题");
  const keys: string[][] = [];
  const values: string[][][] = [];
  for (let row = top; row <= bottom; row++) {
    keys.push(cell(locator.keyColumn, row));
    values.push(columns.map((column) => cell(column, row)));
  }
  if (keys.some(([value]) => !value) || values.flat().every(([value]) => !value)) throw new Error("引用范围缺少行标识或可读数据");
  const excerpt = [
    ["行标识", ...headers.map(([value]) => value)].join("\t"),
    ...values.map((row, index) => [keys[index]?.[0], ...row.map(([value, , format]) => evidenceCellValue(value ?? "", format))].join("\t")),
  ].join("\n");
  return {
    ...passage(locator, excerpt, JSON.stringify([headers, keys, values]), JSON.stringify(keys.map(([value]) => value))),
    headerKey: cell(locator.keyColumn, locator.headerRow)[0],
  };
}

export function evidenceCellValue(value: string, format?: string): string {
  if (!value || !format) return value;
  if (/^0(?:\.0+)?%$/.test(format) && Number.isFinite(Number(value))) {
    const decimals = format.includes(".") ? format.length - 3 : 0;
    return (Number(value) * 100).toFixed(decimals) + "%";
  }
  return `${value}（格式 ${format}）`;
}

function occurrences(value: string, target: string): number {
  if (!target) return 0;
  const first = value.indexOf(target);
  return first < 0 ? 0 : value.includes(target, first + 1) ? 2 : 1;
}

export function capturePassage(source: SourceContent, locator: Locator, quote?: string): Passage {
  if (source.kind === "pdf" && locator.kind === "pdf") {
    const page = source.pages[locator.page - 1] ?? "";
    const selected = quote === undefined ? page.trim().slice(0, 7500) : normalizeQuote(quote);
    const normalized = normalizeQuote(page);
    const original = normalizeQuote(selected);
    if (occurrences(normalized, original) !== 1) throw new Error("该页无法唯一匹配原句");
    const index = normalized.indexOf(original);
    return {
      ...passage(locator, selected, original),
      pdfContext: {
        before: normalized.slice(Math.max(0, index - 48), index),
        after: normalized.slice(index + original.length, index + original.length + 48),
      },
    };
  }
  if ((source.kind === "text" || source.kind === 'docx') && locator.kind === source.kind && (locator.kind === 'text' || locator.kind === 'docx') && locator.end <= source.lines.length) {
    return {
      ...passage(locator, source.lines.slice(locator.start - 1, locator.end).join("\n")),
      textContext: {
        before: source.lines.slice(Math.max(0, locator.start - 3), locator.start - 1),
        after: source.lines.slice(locator.end, locator.end + 2),
      },
    };
  }
  if (source.kind === "xlsx" && locator.kind === "xlsx") return workbookPassage(source.workbook, locator);
  throw new Error("文件格式与来源坐标不匹配，或引用超出文件范围");
}

export type Recheck = { current: Passage | null; reason: "changed" | "ambiguous" | "unavailable" | null };

function changedTextPassage(lines: string[], previous: Passage): Recheck {
  const context = previous.textContext;
  if (!context || ![...context.before, ...context.after].some((line) => line.trim())) {
    return { current: null, reason: "changed" };
  }
  const { before, after } = context;
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i <= lines.length; i++) {
    if (before.length ? before.every((line, j) => lines[i - before.length + j] === line) : i === 0) starts.push(i);
    if (after.length ? after.every((line, j) => lines[i + j] === line) : i === lines.length) ends.push(i);
    if (starts.length > 1 || ends.length > 1) return { current: null, reason: "ambiguous" };
  }
  const start = starts[0];
  const end = ends[0];
  if (start === undefined || end === undefined || end <= start || end - start > 30) return { current: null, reason: "changed" };
  try {
    const kind = previous.locator.kind === 'docx' ? 'docx' : 'text';
    return { current: capturePassage({ kind, lines }, { kind, start: start + 1, end }), reason: "changed" };
  } catch {
    return { current: null, reason: "changed" };
  }
}

export function comparePassage(source: SourceContent, previous: Passage): Recheck {
  const locator = previous.locator;
  const matches: Passage[] = [];
  let current: Passage | null = null;

  if (source.kind === "pdf" && locator.kind === "pdf") {
    const quote = normalizeQuote(previous.excerpt);
    const contextualMatches: Passage[] = [];
    const context = previous.pdfContext;
    let duplicate = false;
    for (let i = 0; i < source.pages.length; i++) {
      const pageText = normalizeQuote(source.pages[i]!);
      const location = { kind: "pdf" as const, page: i + 1 };
      const count = occurrences(pageText, quote);
      if (count > 1) duplicate = true;
      if (count === 1) matches.push(capturePassage(source, location, quote));
      if (!context || context.before.trim().length < 8 || context.after.trim().length < 8
          || occurrences(pageText, context.before) !== 1 || occurrences(pageText, context.after) !== 1) continue;
      const start = pageText.indexOf(context.before) + context.before.length;
      const end = pageText.indexOf(context.after, start);
      if (end <= start || end - start > 2000) continue;
      try {
        contextualMatches.push(capturePassage(source, location, pageText.slice(start, end)));
      } catch { /* 上下文内的新原句还需可唯一定位 */ }
    }
    if (contextualMatches.length > 1) return { current: null, reason: "ambiguous" };
    if (contextualMatches.length === 1) {
      const candidate = contextualMatches[0]!;
      return { current: candidate, reason: candidate.signature === previous.signature ? null : "changed" };
    }
    if (duplicate) return { current: null, reason: "ambiguous" };
    current = null; // 无法定位时不能把旧页码当成当前原文。
  } else if ((source.kind === "text" || source.kind === 'docx') && locator.kind === source.kind && (locator.kind === 'text' || locator.kind === 'docx')) {
    const length = locator.end - locator.start + 1;
    const first = previous.excerpt.split("\n")[0];
    for (let i = 0; i <= source.lines.length - length; i++) {
      if (source.lines[i] !== first) continue;
      if (source.lines.slice(i, i + length).join("\n") === previous.signature) {
        matches.push(capturePassage(source, { kind: locator.kind, start: i + 1, end: i + length }));
        if (matches.length > 1) break;
      }
    }
    if (!matches.length) return changedTextPassage(source.lines, previous);
  } else if (source.kind === "xlsx" && locator.kind === "xlsx") {
    const { left, right, top, bottom } = cellWindow(locator.range);
    const sheet = source.workbook.find(({ name }) => name === locator.sheet);
    const firstKey = (JSON.parse(previous.anchor ?? "[]") as string[])[0];
    const headerSignature = (JSON.parse(previous.signature) as string[][][])[0];
    const rowsByNumber = new Map(sheet?.rows.map((row) => [row.number, row]));
    const layouts: Array<{ headerRow: number; keyColumn: string; left: number; right: number }> = [];
    const unchangedLayouts: typeof layouts = [];
    const oldKey = columnIndex(locator.keyColumn);
    const width = right - left;
    for (const row of sheet?.rows ?? []) {
      const candidates = row.cells.filter((cell) => previous.headerKey
        ? cell.value === previous.headerKey
        : row.number === locator.headerRow && cell.reference === locator.keyColumn + row.number);
      if (!candidates.length) continue;
      const cells = new Map(row.cells.map((cell) => [cell.reference, cell]));
      for (const key of candidates) {
        const keyColumn = key.reference.replace(/\d+$/, "");
        const shiftedLeft = left + columnIndex(keyColumn) - oldKey;
        if (shiftedLeft >= 0 && shiftedLeft + width < 16384) {
          layouts.push({ headerRow: row.number, keyColumn, left: shiftedLeft, right: shiftedLeft + width });
        }
        for (const cell of row.cells) {
          const first = columnIndex(cell.reference.replace(/\d+$/, ""));
          if (first < 0 || first + width >= 16384 || cell.value !== headerSignature?.[0]?.[0]) continue;
          const headers = Array.from({ length: width + 1 }, (_, index) => {
            const candidate = cells.get(columnName(first + index) + row.number);
            return [candidate?.value ?? "", candidate?.formula ?? "", candidate?.style ?? ""];
          });
          if (JSON.stringify(headers) === JSON.stringify(headerSignature)) {
            unchangedLayouts.push({ headerRow: row.number, keyColumn, left: first, right: first + width });
          }
        }
      }
    }
    const candidates = unchangedLayouts.length ? unchangedLayouts : layouts;
    if (candidates.length > 1) return { current: null, reason: "ambiguous" };
    const layout = candidates[0];
    if (!layout) return { current: null, reason: "changed" };
    const { headerRow, keyColumn } = layout;
    const records: number[] = [];
    for (const row of sheet?.rows ?? []) {
      if (!firstKey || !row.cells.some((cell) => cell.reference === keyColumn + row.number && cell.value === firstKey)) continue;
      const keys = Array.from({ length: bottom - top + 1 }, (_, index) => {
        const number = row.number + index;
        return rowsByNumber.get(number)?.cells.find((cell) => cell.reference === keyColumn + number)?.value ?? "";
      });
      if (JSON.stringify(keys) === previous.anchor) records.push(row.number);
      if (records.length > 1) return { current: null, reason: "ambiguous" };
    }
    current = null;
    if (records.length === 1) {
      const row = records[0]!;
      const range = columnName(layout.left) + row + ":" + columnName(layout.right) + (row + bottom - top);
      try {
        current = workbookPassage(source.workbook, { ...locator, range, headerRow, keyColumn });
        if (current.signature === previous.signature) matches.push(current);
      } catch { /* 当前单元格不可核验 */ }
    }
  }
  if (matches.length === 1) return { current: matches[0]!, reason: null };
  if (matches.length > 1) return { current: null, reason: "ambiguous" };
  return { current, reason: "changed" };
}
