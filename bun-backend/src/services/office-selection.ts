import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { readWorkbookRows, readWorkbookSheet } from '../../../bun-sidecar/src/docintel/extract';
import { editDocx, readDocxParagraphs } from '../../../bun-sidecar/src/tools/office-edit';
import { editXlsx } from '../../../bun-sidecar/src/tools/office';
import { columnName } from '../../../bun-sidecar/src/tools/ooxml';
import { capturePassage, evidenceCellValue, normalizeQuote } from '../../../bun-sidecar/src/evidence/source';

export type OfficeTarget = { text: string; paragraphText?: string; sheet?: string; cell?: string };
export type OfficeValue = string | number;
export const officeVersion = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function coordinate(value: string) {
  const match = /^([A-Z]+)(\d+)$/.exec(value)!;
  return { column: [...match[1]!].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0), row: Number(match[2]) };
}

function formulaImpact(workbook: ReturnType<typeof readWorkbookRows>, sheetName: string, ref: string) {
  const target = coordinate(ref);
  const affected: string[] = [];
  let count = 0;
  for (const sheet of workbook) for (const row of sheet.rows) for (const cell of row.cells) {
    if (!cell.formula) continue;
    const formula = cell.formula.replace(/^<f\b[^>]*>|<\/f>$/g, '').replace(/"(?:""|[^"])*"/g, '');
    const references = formula.matchAll(/(?<![\w.])(?:(?:'((?:''|[^'])+)'|([\p{L}\p{N}_.]+))!)?(\$?[A-Z]{1,3}\$?[1-9]\d*)(?::(\$?[A-Z]{1,3}\$?[1-9]\d*))?(?![\w(])/giu);
    for (const [, quoted, plain, first, last] of references) {
      if ((quoted?.replace(/''/g, "'") ?? plain ?? sheet.name).toLowerCase() !== sheetName.toLowerCase()) continue;
      const a = coordinate(first!.replace(/\$/g, '').toUpperCase());
      const b = last ? coordinate(last.replace(/\$/g, '').toUpperCase()) : a;
      if (target.row < Math.min(a.row, b.row) || target.row > Math.max(a.row, b.row)
        || target.column < Math.min(a.column, b.column) || target.column > Math.max(a.column, b.column)) continue;
      count += 1;
      if (affected.length < 20) affected.push(`${sheet.name}!${cell.reference}`);
      break;
    }
  }
  return { affected, count };
}

export function inspectOfficeSelection(bytes: Uint8Array, format: 'docx' | 'xlsx', target: OfficeTarget, mode: 'preview' | 'apply') {
  if (format === 'docx') {
    const paragraphs = readDocxParagraphs(bytes);
    const anchor = target.paragraphText ? normalizeQuote(target.paragraphText) : null;
    const hits = paragraphs.flatMap((text, index) => text.includes(target.text)
      && (anchor === null || normalizeQuote(text) === anchor) ? [index] : []);
    if (hits.length !== 1) throw new Error('无法唯一定位 Word 选区，请选择包含更多上下文的同一段文字。');
    const index = hits[0]!;
    const paragraph = paragraphs[index]!;
    return { location: `第 ${index + 1} 段`, before: target.text, display: String, context: { paragraph: paragraph.slice(0, 1400) },
      impact: null, paragraph: index + 1, patch: (value: OfficeValue) => editDocx(bytes, target.text, String(value), paragraph) };
  }
  const cell = target.cell?.toUpperCase() ?? '';
  if (!target.sheet || !/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(cell)) throw new Error('请选择一个已有单元格。');
  const workbook = mode === 'preview' ? readWorkbookRows(bytes) : null;
  const sheet = workbook ? workbook.find(({name}) => name === target.sheet) : readWorkbookSheet(bytes, target.sheet);
  const { row, column } = coordinate(cell);
  const contents = sheet?.rows.find(({number}) => number === row)?.cells;
  const selected = contents?.find(({ reference }) => reference === cell);
  if (selected?.formula) throw new Error('公式单元格受保护，请选择普通文本或数值。');
  if (!selected || selected.error || ['b', 'd', 'e'].includes(selected.type ?? '')
    || selected.style && /[ydh]/i.test(selected.style.replace(/"[^"]*"/g, ''))) throw new Error('请选择已有的普通文本或数值单元格。');
  const header = sheet?.rows.find(({number}) => number === 1)?.cells.find(({reference}) => reference === `${columnName(column - 1)}1`)?.value;
  const display = (value: OfficeValue) => evidenceCellValue(String(value), selected.style);
  const locator = { kind: 'xlsx' as const, sheet: sheet!.name, range: cell, headerRow: 1, keyColumn: 'A' };
  return { location: `${sheet!.name}!${cell}`, before: selected.value, paragraph: null, display,
    context: { header: header?.slice(0, 250), rowLabel: contents?.find(({ reference }) => reference === `A${row}`)?.value.slice(0, 250),
      valueType: selected.type === undefined || selected.type === 'n' ? 'number' : 'string', displayValue: display(selected.value) },
    locate: (data: Uint8Array) => {
      const updated = readWorkbookSheet(data, locator.sheet);
      return capturePassage({ kind: 'xlsx', workbook: updated ? [updated] : [] }, locator);
    },
    get impact() { return workbook ? formulaImpact(workbook, sheet!.name, cell) : null; },
    patch: (value: OfficeValue) => editXlsx(bytes, sheet!.name, cell, value, true) };
}

export function saveOfficeSelection(file: string, version: string, bytes: Uint8Array) {
  const temp = `${file}.maxma-${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: statSync(file).mode });
    if (officeVersion(readFileSync(file)) !== version) throw new Error('文件已在外部修改，请重新打开文件后再改。');
    renameSync(temp, file);
  } finally {
    try { unlinkSync(temp); } catch { /* renamed or no temporary file */ }
  }
}
