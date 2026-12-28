import * as fs from "node:fs/promises";
import * as path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

import { textResult, type MaxmaToolDescriptor, type MaxmaToolResult } from "./descriptor";
import { capture, columnName, decodeXmlText, docxPlainText, escapeXml } from "./ooxml";
import { editDocx, editPptx } from "./office-edit";
import { pptxGenerate, pptxText, type PptxSlide } from "./pptx";
import { commitOfficeFile, officeFileVersion, snapshotOfficeFile } from "./office-file";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_CHARS = 50_000;
const TEXT_EXTENSIONS = new Set([".csv", ".tsv", ".txt", ".md", ".json", ".yaml", ".yml"]);

function resolveWorkspaceFile(cwd: string, requestedPath: string): string {
  const root = path.resolve(cwd);
  const absolute = path.resolve(root, requestedPath);
  const relative = path.relative(root, absolute);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("文件必须位于当前工作区内。");
  }
  return absolute;
}

/** 读文件时同时允许 Cowork staging 写根，便于选改前读回刚生成的产物。 */
function resolveReadableFile(cwd: string, requestedPath: string, writeRoots?: string[]): string {
  if (!writeRoots || writeRoots.length === 0) return resolveWorkspaceFile(cwd, requestedPath);
  const absolute = path.resolve(cwd, requestedPath);
  const roots = [path.resolve(cwd), ...writeRoots.map((root) => path.resolve(root))];
  const inside = roots.some((root) => {
    const relative = path.relative(root, absolute);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  });
  if (!inside) throw new Error("文件必须位于当前工作区或任务 staging 内。");
  return absolute;
}

/** Cowork 的写根可能与 cwd 分离；显式写根存在时只允许落在这几个根内。 */
function resolveWritableFile(cwd: string, requestedPath: string, writeRoots?: string[]): string {
  if (!writeRoots || writeRoots.length === 0) return resolveWorkspaceFile(cwd, requestedPath);
  const absolute = path.resolve(cwd, requestedPath);
  const roots = writeRoots.map((root) => path.resolve(root));
  const inside = roots.some((root) => {
    const relative = path.relative(root, absolute);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  });
  if (!inside) throw new Error("写入目标必须在任务 staging 目录内。");
  return absolute;
}

function limitText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n[内容已截断，原始字符数：${text.length}]`;
}

/** 选区文本不允许跨段/跨页：一次结构化编辑只改一个可定位文本单元。 */
function assertSingleLine(find: string, replacement: string): void {
  if (!find.trim()) throw new Error("find 不能为空。");
  if (/[\r\n]/.test(find)) throw new Error("选区不能跨段或跨行，请一次只选一个段落/幻灯片文本。");
  if (/[\r\n]/.test(replacement)) throw new Error("替换文本不能包含换行；多段修改请拆成多次 edits。");
}
function xlsxCoordinate(reference: string) {
  const [, letters = '', row] = /^([A-Z]+)(\d+)$/.exec(reference) ?? [];
  return { column: [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0), row: Number(row) };
}

export function editXlsx(bytes: Uint8Array, sheetName: string, cell: string, rawValue: unknown, preserveFormula = false): Uint8Array {
  const files = unzipSync(bytes);
  const sheets = workbookSheets(files);
  const fallbackSheets = Object.keys(files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((filePath, index) => ({ name: `Sheet${index + 1}`, path: filePath }));
  const sheet = (sheets.length > 0 ? sheets : fallbackSheets).find((item) => item.name === sheetName);
  if (!sheet) throw new Error(`XLSX 中没有工作表“${sheetName}”。`);
  const worksheet = files[sheet.path];
  if (!worksheet) throw new Error(`XLSX 缺少工作表内容：${sheet.path}`);
  const reference = cell.trim().toUpperCase();
  if (!/^[A-Z]{1,3}[1-9]\d*$/.test(reference)) throw new Error(`单元格引用不合法：${cell}`);
  const xml = strFromU8(worksheet);
  const cellPattern = new RegExp(`<c\\b([^>]*\\br="${reference}"[^>]*?)(?:\\/>|>[\\s\\S]*?<\\/c>)`);
  const target = cellPattern.exec(xml);
  if (!target) throw new Error(`单元格 ${reference} 不存在；选改只修改已有单元格。`);
  if (preserveFormula && (/<f\b/.test(target[0]) || /\bt="(?:b|e|d)"/.test(target[1] ?? ''))) {
    throw new Error('当前选区是公式、日期、布尔值或错误值，请选择普通文本或数值。');
  }
  if (preserveFormula) {
    const type = /\bt="([^"]+)"/.exec(target[1] ?? '')?.[1];
    if ((type === undefined || type === 'n') !== (typeof rawValue === 'number')) throw new Error('请保留原来的单元格类型（数值或文本）。');
    const { row, column } = xlsxCoordinate(reference);
    for (const [, first, last] of xml.matchAll(/<f\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"[^>]*>/g)) {
      const a = xlsxCoordinate(first!);
      const b = xlsxCoordinate(last!);
      if (row >= a.row && row <= b.row && column >= a.column && column <= b.column) throw new Error('所选单元格属于公式结果区域。');
    }
  }
  const attributes = (target[1] ?? "").replace(/\s+t="[^"]*"/g, "");
  const text = String(rawValue ?? "");
  const numeric = preserveFormula ? typeof rawValue === 'number' : text.trim() !== "" && Number.isFinite(Number(text));
  const nextCell = numeric
    ? `<c${attributes}><v>${escapeXml(text)}</v></c>`
    : `<c${attributes} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
  files[sheet.path] = strToU8(xml.replace(target[0], () => nextCell));
  return zipSync(files);
}

function docxStyleMap(files: Record<string, Uint8Array>): Map<string, { name: string; heading: number }> {
  const styles = files["word/styles.xml"];
  const map = new Map<string, { name: string; heading: number }>();
  if (!styles) return map;
  for (const match of strFromU8(styles).matchAll(/<w:style\s+[^>]*w:type="paragraph"[^>]*>(.*?)<\/w:style>/gs)) {
    const body = capture(match, 1);
    const tag = capture(match, 0);
    const id = /\bw:styleId="([^"]+)"/.exec(tag)?.[1];
    const name = /<w:name\s+w:val="([^"]+)"/.exec(body)?.[1] ?? "";
    if (!id) continue;
    const level = /heading\s*([1-6])/i.exec(name)?.[1] ?? /标题\s*([1-6])/.exec(name)?.[1] ?? /^Heading([1-6])$/i.exec(id)?.[1];
    map.set(id, { name: decodeXmlText(name), heading: level ? Number(level) : 0 });
  }
  return map;
}

function docxRelationships(files: Record<string, Uint8Array>): Map<string, string> {
  const rels = files["word/_rels/document.xml.rels"];
  const map = new Map<string, string>();
  if (!rels) return map;
  for (const match of strFromU8(rels).matchAll(/<Relationship\s+[^>]*>/g)) {
    const tag = capture(match, 0);
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target && !target.startsWith("http")) map.set(id, target);
  }
  return map;
}

interface DocxRun {
  text: string;
  bold: boolean;
  italic: boolean;
}

interface DocxParagraph {
  text: string;
  heading: number;
  bold: boolean;
  italic: boolean;
  images: string[];
}

function docxRuns(fragment: string): DocxRun[] {
  return [...fragment.matchAll(/<w:r(?:\s[^>]*)?>(.*?)<\/w:r>/gs)].map((runMatch) => {
    const body = capture(runMatch, 1);
    const text = [...body.matchAll(/<w:t(?:\s[^>]*)?>(.*?)<\/w:t>/gs)]
      .map((textMatch) => decodeXmlText(capture(textMatch)))
      .join("");
    const boldTag = /<w:b(?:\s[^>]*)?\/?>/.exec(body)?.[0] ?? "";
    const italicTag = /<w:i(?:\s[^>]*)?\/?>/.exec(body)?.[0] ?? "";
    return {
      text,
      bold: boldTag !== "" && !/w:val="(?:0|false)"/.test(boldTag),
      italic: italicTag !== "" && !/w:val="(?:0|false)"/.test(italicTag),
    };
  });
}

function docxParagraph(fragment: string, styles: Map<string, { heading: number }>, rels: Map<string, string>): DocxParagraph {
  const styleId = /<w:pStyle\s+w:val="([^"]+)"/.exec(fragment)?.[1];
  const heading = styleId ? styles.get(styleId)?.heading ?? 0 : 0;
  const runs = docxRuns(fragment);
  const textRuns = runs.filter((run) => run.text.trim() !== "");
  const text = runs.map((run) => run.text).join("");
  const bold = textRuns.length > 0 && textRuns.every((run) => run.bold);
  const italic = textRuns.length > 0 && textRuns.every((run) => run.italic);
  const images: string[] = [];
  const seenEmbeds = new Set<string>();
  for (const embedMatch of fragment.matchAll(/<a:blip\s+[^>]*r:embed="([^"]+)"/g)) {
    const embed = capture(embedMatch);
    if (seenEmbeds.has(embed)) continue;
    seenEmbeds.add(embed);
    const target = rels.get(embed) ?? embed;
    const descr = /<wp:docPr\s+[^>]*descr="([^"]*)"/.exec(fragment)?.[1]
      ?? /<pic:cNvPr\s+[^>]*descr="([^"]*)"/.exec(fragment)?.[1]
      ?? "";
    images.push(`[图片] ${decodeXmlText(descr).trim() || "（无替代文本）"}（${target}）`);
  }
  return { text, heading, bold, italic, images };
}

function formatDocxParagraph(paragraph: DocxParagraph): string {
  const body = paragraph.text.trim();
  const decorated = body
    ? `${paragraph.bold ? "**" : ""}${paragraph.italic ? "*" : ""}${body}${paragraph.italic ? "*" : ""}${paragraph.bold ? "**" : ""}`
    : "";
  const heading = paragraph.heading > 0 && body ? `${"#".repeat(Math.min(paragraph.heading, 6))} ${body}` : decorated;
  return [heading, ...paragraph.images].filter(Boolean).join("\n");
}

function docxText(bytes: Uint8Array): string {
  const files = unzipSync(bytes);
  const documentXml = files["word/document.xml"];
  if (!documentXml) throw new Error("DOCX 缺少 word/document.xml。");
  const xml = strFromU8(documentXml);
  const styles = docxStyleMap(files);
  const rels = docxRelationships(files);

  // 按文档顺序同时提取段落与表格；表格保留行/列结构，便于后续整理。
  const blocks: string[] = [];
  for (const match of xml.matchAll(/<w:tbl(?:\s[^>]*)?>.*?<\/w:tbl>|<w:p(?:\s[^>]*)?>.*?<\/w:p>/gs)) {
    const block = capture(match, 0);
    if (block.startsWith("<w:tbl")) {
      const rows = [...block.matchAll(/<w:tr(?:\s[^>]*)?>.*?<\/w:tr>/gs)]
        .map((rowMatch) => {
          const cells = [...capture(rowMatch, 0).matchAll(/<w:tc(?:\s[^>]*)?>.*?<\/w:tc>/gs)]
            .map((cellMatch) => docxPlainText(capture(cellMatch, 0)).replace(/\s+/g, " ").trim());
          return `| ${cells.join(" | ")} |`;
        })
        .filter(Boolean);
      if (rows.length > 0) blocks.push(`[表格]\n${rows.join("\n")}`);
      continue;
    }
    const paragraph = docxParagraph(block, styles, rels);
    const formatted = formatDocxParagraph(paragraph);
    if (formatted.trim()) blocks.push(formatted);
  }
  return blocks.join("\n");
}

interface WorkbookSheet {
  name: string;
  path: string;
}

function workbookSharedStrings(files: Record<string, Uint8Array>): string[] {
  const shared = files["xl/sharedStrings.xml"];
  if (!shared) return [];
  return [...strFromU8(shared).matchAll(/<si(?:\s[^>]*)?>(.*?)<\/si>/gs)].map((match) =>
    [...capture(match).matchAll(/<t(?:\s[^>]*)?>(.*?)<\/t>/gs)]
      .map((textMatch) => decodeXmlText(capture(textMatch)))
      .join(""),
  );
}

function workbookSheets(files: Record<string, Uint8Array>): WorkbookSheet[] {
  const workbook = files["xl/workbook.xml"];
  const rels = files["xl/_rels/workbook.xml.rels"];
  if (!workbook) return [];
  const relMap = new Map<string, string>();
  if (rels) {
    for (const match of strFromU8(rels).matchAll(/<Relationship\s+[^>]*>/g)) {
      const tag = capture(match, 0);
      const id = /\bId="([^"]+)"/.exec(tag)?.[1];
      const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
      if (id && target) relMap.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    }
  }
  return [...strFromU8(workbook).matchAll(/<sheet\s+[^>]*>/g)].map((match, index) => {
    const tag = capture(match, 0);
    const name = decodeXmlText(/\bname="([^"]+)"/.exec(tag)?.[1] ?? `Sheet${index + 1}`);
    const relId = /\br:id="([^"]+)"/.exec(tag)?.[1];
    return { name, path: (relId ? relMap.get(relId) : undefined) ?? `xl/worksheets/sheet${index + 1}.xml` };
  });
}

function columnIndex(reference: string | undefined, fallback: number): number {
  const letters = /\b([A-Z]+)\d+\b/.exec(reference ?? "")?.[1];
  if (!letters) return fallback;
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function worksheetRows(xml: string, sharedStrings: string[]): string[] {
  return [...xml.matchAll(/<row(?:\s[^>]*)?>(.*?)<\/row>/gs)].map((rowMatch) => {
    const values: string[] = [];
    const cells = [...capture(rowMatch).matchAll(/<c(?:\s[^>]*)?>(.*?)<\/c>/gs)];
    cells.forEach((cellMatch, cellIndex) => {
      const cellXml = cellMatch[0];
      const reference = /\br="([^"]+)"/.exec(cellXml)?.[1];
      const type = /\bt="([^"']+)"/.exec(cellXml)?.[1];
      const inline = [...cellXml.matchAll(/<t(?:\s[^>]*)?>(.*?)<\/t>/gs)]
        .map((textMatch) => decodeXmlText(capture(textMatch)))
        .join("");
      const raw = /<v(?:\s[^>]*)?>(.*?)<\/v>/s.exec(cellXml)?.[1] ?? inline;
      const value = decodeXmlText(raw);
      const column = columnIndex(reference, cellIndex);
      values[column] = type === "s" ? (sharedStrings[Number(value)] ?? "") : value;
    });
    // 补齐空列，保留表格列位。
    for (let i = 0; i < values.length; i += 1) if (values[i] === undefined) values[i] = "";
    return values.join("\t");
  });
}

function xlsxText(bytes: Uint8Array): string {
  const files = unzipSync(bytes);
  const sharedStrings = workbookSharedStrings(files);
  const sheets = workbookSheets(files);
  const fallbackSheets = Object.keys(files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((filePath, index) => ({ name: `Sheet${index + 1}`, path: filePath }));
  const targets = sheets.length > 0 ? sheets : fallbackSheets;
  if (targets.length === 0) throw new Error("XLSX 缺少工作表。");
  return targets.map((sheet) => {
    const worksheet = files[sheet.path];
    if (!worksheet) throw new Error(`XLSX 缺少工作表内容: ${sheet.path}`);
    const rows = worksheetRows(strFromU8(worksheet), sharedStrings);
    return `## 工作表：${sheet.name}\n${rows.join("\n")}`;
  }).join("\n\n");
}

function docxBody(content: string): string {
  const parts: string[] = [];
  const lines = content.split(/\r?\n/);
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.includes("|") && lines[index + 1]?.includes("|")) {
      const header = cells(line);
      const separator = cells(lines[index + 1]!);
      if (header.length > 1 && header.length === separator.length && separator.every((cell) => /^:?-{3,}:?$/.test(cell))) {
        const rows = [header];
        index++;
        while (lines[index + 1]?.includes("|")) {
          const row = cells(lines[index + 1]!);
          if (row.length !== header.length) break;
          rows.push(row);
          index++;
        }
        const columns = header.map(() => "<w:gridCol/>").join("");
        const border = ["top", "left", "bottom", "right", "insideH", "insideV"].map((edge) => `<w:${edge} w:val="single" w:sz="4" w:color="D1D5DB"/>`).join("");
        const table = rows.map((row, rowIndex) => `<w:tr>${rowIndex === 0 ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${row.map((value) =>
          `<w:tc><w:p><w:r>${rowIndex === 0 ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r></w:p></w:tc>`,
        ).join("")}</w:tr>`).join("");
        parts.push(`<w:tbl><w:tblPr><w:tblBorders>${border}</w:tblBorders></w:tblPr><w:tblGrid>${columns}</w:tblGrid>${table}</w:tbl>`);
        continue;
      }
    }
    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!;
      parts.push(`<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`);
      continue;
    }
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const text = bullet ? `• ${bullet[1]}` : line;
    parts.push(`<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`);
  }
  return parts.join("");
}

function docxArchive(content: string): Uint8Array {
  const paragraphs = docxBody(content);
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
    [1, 2, 3].map((level) =>
      `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${32 - level * 4}"/></w:rPr></w:style>`,
    ).join("") + `</w:styles>`;
  return zipSync({
    "[Content_Types].xml": strToU8("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>"),
    "_rels/.rels": strToU8("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>"),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr/></w:body></w:document>`),
    "word/styles.xml": strToU8(stylesXml),
    "word/_rels/document.xml.rels": strToU8("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rIdStyles\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>"),
  });
}

interface XlsxSheetInput {
  name: string;
  rows: unknown[][];
}

function normalizedSheets(rows: unknown[][], sheets: unknown): XlsxSheetInput[] {
  if (Array.isArray(sheets) && sheets.length > 0) {
    return sheets.map((sheet, index) => {
      const item = (sheet ?? {}) as { name?: unknown; rows?: unknown };
      const name = String(item.name ?? `Sheet${index + 1}`).replace(/[\[\]:*?/\\]/g, "_").slice(0, 31) || `Sheet${index + 1}`;
      const sheetRows = Array.isArray(item.rows) ? item.rows : [];
      if (!sheetRows.every((row) => Array.isArray(row))) throw new Error("XLSX 每个 sheet 的 rows 必须是二维数组。");
      return { name, rows: sheetRows as unknown[][] };
    }).slice(0, 20);
  }
  return [{ name: "Sheet1", rows }];
}

const xlsxRowLimit = 10_000;
const xlsxColumnLimit = 16_384;
const xlsxRowsDescription = 'XLSX 二维行数组。汇总单元格可用 {"formula":{"operation":"SUM","sheet":"明细","range":"B2:B10"}}，operation 为 SUM 或 COUNT，范围只引用同一工作簿里的原始单元格。';

function xlsxFormulaXml(input: unknown, targets: Map<string, XlsxSheetInput>, location: string): string {
  const formula = input as { operation?: unknown; sheet?: unknown; range?: unknown } | null | undefined;
  const operation = formula?.operation;
  const sheet = typeof formula?.sheet === "string" ? targets.get(formula.sheet.toLowerCase()) : undefined;
  const range = typeof formula?.range === "string" ? formula.range : "";
  const [, start, end] = /^([A-Z]{1,3}[1-9]\d{0,4}):([A-Z]{1,3}[1-9]\d{0,4})$/.exec(range) ?? [];
  if ((operation !== "SUM" && operation !== "COUNT") || !sheet || !start || !end) {
    throw new Error(`XLSX ${location} 的汇总公式需要 SUM 或 COUNT、有效工作表名及 A1:B2 格式的区域。`);
  }
  const firstRow = Number(start.replace(/^[A-Z]+/, "")) - 1;
  const lastRow = Number(end.replace(/^[A-Z]+/, "")) - 1;
  const firstColumn = columnIndex(start, -1);
  const lastColumn = columnIndex(end, -1);
  if (firstRow > lastRow || lastRow >= xlsxRowLimit || firstColumn > lastColumn || lastColumn >= xlsxColumnLimit) {
    throw new Error(`XLSX ${location} 的汇总区域超出工作表范围。`);
  }
  let result = 0;
  for (let row = firstRow; row <= lastRow && row < sheet.rows.length; row++) {
    const values = sheet.rows[row] ?? [];
    for (let column = firstColumn; column <= lastColumn && column < values.length; column++) {
      const value = values[column];
      if (value && typeof value === "object" && "formula" in value) {
        throw new Error(`XLSX ${location} 的汇总区域包含公式，请引用原始单元格。`);
      }
      if (typeof value === "number" && Number.isFinite(value)) result += operation === "SUM" ? value : 1;
    }
  }
  if (!Number.isFinite(result)) throw new Error(`XLSX ${location} 的汇总值超出数值范围。`);
  const sheetRef = sheet.name.replaceAll("'", "''");
  return `<f>${escapeXml(`${operation}('${sheetRef}'!${range})`)}</f><v>${result}</v>`;
}

function sheetXml(sheet: XlsxSheetInput, targets: Map<string, XlsxSheetInput>): string {
  const rowXml = sheet.rows.slice(0, xlsxRowLimit).map((row, rowIndex) => {
    const cells = row.map((value, columnIndex) => {
      const reference = `${columnName(columnIndex)}${rowIndex + 1}`;
      if (value && typeof value === "object" && "formula" in value) {
        return `<c r="${reference}">${xlsxFormulaXml(value.formula, targets, `${sheet.name}!${reference}`)}</c>`;
      }
      const text = String(value ?? "");
      if (typeof value === "boolean") return `<c r="${reference}" t="b"><v>${value ? 1 : 0}</v></c>`;
      return typeof value === "number" && Number.isFinite(value)
        ? `<c r="${reference}"><v>${escapeXml(text)}</v></c>`
        : `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;
}

function xlsxArchive(rows: unknown[][], sheets?: unknown): Uint8Array {
  const targets = normalizedSheets(rows, sheets);
  const used = new Map<string, XlsxSheetInput>();
  for (const sheet of targets) {
    const base = sheet.name;
    let name = base;
    let suffix = 2;
    while (used.has(name.toLowerCase())) {
      name = `${base.slice(0, 27)}_${suffix}`;
      suffix += 1;
    }
    sheet.name = name;
    used.set(name.toLowerCase(), sheet);
  }
  const sheetEntries = targets.map((sheet, index) => [
    `xl/worksheets/sheet${index + 1}.xml`,
    strToU8(sheetXml(sheet, used)),
  ] as const);
  const overrides = targets.map((_sheet, index) =>
    `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join("");
  const workbookSheetsXml = targets.map((sheet, index) =>
    `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
  ).join("");
  const workbookRels = targets.map((_sheet, index) =>
    `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join("");
  return zipSync({
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}</Types>`),
    "_rels/.rels": strToU8("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>"),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${workbookSheetsXml}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${workbookRels}</Relationships>`),
    ...Object.fromEntries(sheetEntries),
  });
}

function pptxInputSlides(value: unknown): PptxSlide[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  return value.map((raw, index) => {
    const item = (raw ?? {}) as { title?: unknown; subtitle?: unknown; bullets?: unknown; body?: unknown; notes?: unknown };
    const title = String(item.title ?? "").trim();
    if (!title) throw new Error(`slides[${index}] 缺少 title。`);
    const bullets = [
      ...(Array.isArray(item.bullets) ? item.bullets.map((line) => String(line ?? "")) : []),
      ...(item.body ? String(item.body).split(/\r?\n/) : []),
    ].map((line) => line.trim()).filter(Boolean);
    return {
      title,
      subtitle: item.subtitle ? String(item.subtitle).trim() : undefined,
      bullets,
      notes: item.notes ? String(item.notes).trim() : undefined,
    };
  });
}

/** 没有结构化 slides 时，把 Markdown 当作最小可读回退：`#` 封面，`##` 分页，`-` 要点。 */
function pptxInputFromMarkdown(content: string, title: string): PptxSlide[] {
  const lines = content.split(/\r?\n/);
  const slides: PptxSlide[] = [];
  let deckTitle = title.trim();
  let current: PptxSlide | null = null;
  const coverLines: string[] = [];
  let sawCover = false;

  const pushCurrent = () => {
    if (current) slides.push(current);
    current = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (h1 && !sawCover && slides.length === 0) {
      deckTitle = h1[1]!.trim();
      sawCover = true;
      continue;
    }
    const h2 = /^##\s+(.+)$/.exec(trimmed);
    if (h2) {
      pushCurrent();
      current = { title: h2[1]!.trim(), bullets: [] };
      continue;
    }
    const h3 = /^###\s+(.+)$/.exec(trimmed);
    if (h3) {
      (current ? current.bullets! : coverLines).push(h3[1]!.trim());
      continue;
    }
    const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
    if (bullet) {
      (current ? current.bullets! : coverLines).push(bullet[1]!.trim());
      continue;
    }
    (current ? current.bullets! : coverLines).push(trimmed);
  }
  pushCurrent();

  if (slides.length === 0) {
    slides.push({
      title: deckTitle || "未命名演示",
      bullets: coverLines,
    });
  } else if (sawCover) {
    slides.unshift({
      title: deckTitle,
      subtitle: coverLines.join("\n") || undefined,
      bullets: [],
    });
  } else if (coverLines.length > 0) {
    slides[0] = { ...slides[0]!, subtitle: coverLines.join("\n") };
  }
  return slides;
}

function pptxDeckInput(params: Record<string, unknown>, content: string, title: string): { title: string; subtitle?: string; slides: PptxSlide[] } {
  const explicit = pptxInputSlides(params.slides);
  if (explicit) {
    const subtitle = params.subtitle ? String(params.subtitle).trim() : explicit[0]?.subtitle;
    return { title: title || explicit[0]?.title || "未命名演示", subtitle, slides: explicit };
  }
  const parsed = pptxInputFromMarkdown(content, title);
  return {
    title: title || parsed[0]?.title || "未命名演示",
    subtitle: params.subtitle ? String(params.subtitle).trim() : parsed[0]?.subtitle,
    slides: parsed,
  };
}

async function pdfText(bytes: Parameters<typeof unzipSync>[0]): Promise<string> {
  try {
    const unpdf = await import("unpdf");
    const pdf = await unpdf.getDocumentProxy(bytes);
    const extracted = await unpdf.extractText(pdf, { mergePages: true });
    return Array.isArray(extracted.text) ? extracted.text.join("\n\n") : String(extracted.text ?? "");
  } catch (error) {
    throw new Error(`PDF 解析失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function readFileContent(cwd: string, requestedPath: string, writeRoots?: string[]): Promise<{ text: string; format: string; path: string; version: string }> {
  const absolutePath = resolveReadableFile(cwd, requestedPath, writeRoots);
  const stat = await fs.stat(absolutePath);
  if (!stat.isFile()) throw new Error("目标路径不是文件。");
  if (stat.size > MAX_FILE_BYTES) throw new Error(`文件超过 ${MAX_FILE_BYTES / 1024 / 1024} MB 限制。`);
  const extension = path.extname(absolutePath).toLowerCase();
  const bytes = new Uint8Array(await fs.readFile(absolutePath));
  const metadata = { format: extension.slice(1), path: absolutePath, version: officeFileVersion(bytes) };
  if (TEXT_EXTENSIONS.has(extension)) {
    return { ...metadata, text: strFromU8(bytes) };
  }
  if (extension === ".docx") return { ...metadata, text: docxText(bytes) };
  if (extension === ".xlsx") return { ...metadata, text: xlsxText(bytes) };
  if (extension === ".pptx") return { ...metadata, text: pptxText(bytes) };
  if (extension === ".pdf") return { ...metadata, text: await pdfText(bytes) };
  throw new Error("支持的格式：DOCX、XLSX、PPTX、PDF、CSV、TSV、TXT、Markdown、JSON、YAML。");
}

export function readOfficeFileTool(cwd: string, writeRoots?: string[]): MaxmaToolDescriptor {
  return {
    name: "read_office_file",
    label: "Read Office File",
    description: "在当前工作区或任务 staging 内读取 DOCX、XLSX、PPTX、PDF 或常见文本办公文件，返回可供整理和总结的文本内容。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "相对于当前工作区的文件路径，或任务 staging 内的绝对路径" },
        max_chars: { type: "integer", minimum: 1000, maximum: 200000, description: "最多返回字符数，默认 50000" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    approval: "read",
    async execute(_toolCallId, params) {
      try {
        const requestedPath = String(params.path ?? "").trim();
        if (!requestedPath) return textResult("path 不能为空。", { ok: false });
        const maxChars = Math.min(Math.max(Number(params.max_chars ?? DEFAULT_MAX_CHARS), 1000), 200000);
        const file = await readFileContent(cwd, requestedPath, writeRoots);
        return textResult(`文件版本：${file.version}\n${limitText(file.text, maxChars)}`, {
          ok: true,
          format: file.format,
          path: path.relative(cwd, file.path),
          truncated: file.text.length > maxChars,
          version: file.version,
        });
      } catch (error) {
        return textResult(`读取失败：${error instanceof Error ? error.message : String(error)}`, { ok: false });
      }
    },
  };
}

export function editOfficeFileTool(cwd: string, writeRoots?: string[]): MaxmaToolDescriptor {
  return {
    name: "edit_office_file",
    label: "Edit Office Selection",
    description: "对已有 DOCX/PPTX 选中的一段文本做精确替换，或修改 XLSX 的单个已有单元格；保留文件其余内容和版式。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "相对于当前工作区的文件路径，或任务 staging 内的绝对路径" },
        expected_version: { type: "string", description: "改稿前读取文件得到的版本值。版本不同则重新读取。" },
        edits: {
          type: "array",
          description: "结构化编辑列表；每项只改一个段落/幻灯片文本或一个单元格",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["docx", "pptx", "xlsx"] },
              find: { type: "string", description: "原文（须唯一且不跨段）" },
              replace: { type: "string", description: "新文本（单行）" },
              slide: { type: "integer", minimum: 1, description: "页码（1起）" },
              sheet: { type: "string" },
              cell: { type: "string", description: "如 B4" },
              value: { type: "string" },
            },
            required: ["kind"],
          },
        },
      },
      required: ["path", "edits"],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, params, signal) {
      try {
        const requestedPath = String(params.path ?? "").trim();
        if (!requestedPath) return textResult("path 不能为空。", { ok: false });
        const absolutePath = resolveWritableFile(cwd, requestedPath, writeRoots);
        const extension = path.extname(absolutePath).toLowerCase();
        const edits = Array.isArray(params.edits) ? params.edits : [];
        if (edits.length === 0) return textResult("edits 不能为空。", { ok: false });
        if (edits.length > 30) return textResult("一次最多 30 处结构化编辑。", { ok: false });
        const stat = await fs.stat(absolutePath);
        if (!stat.isFile()) return textResult("目标不是文件。", { ok: false });
        if (stat.size > MAX_FILE_BYTES) return textResult("文件超过 20 MB 限制。", { ok: false });
        const original = snapshotOfficeFile(absolutePath);
        if (!original) throw new Error("文件已移除，请重新打开。");
        if (params.expected_version !== undefined && params.expected_version !== original.version) {
          throw new Error("文件已在外部修改，请重新读取后再改稿。");
        }
        let bytes: Uint8Array<ArrayBufferLike> = original.bytes;
        let applied = 0;
        for (const [index, raw] of edits.entries()) {
          const edit = (raw ?? {}) as Record<string, unknown>;
          const kind = String(edit.kind ?? "");
          if (kind === "docx") {
            if (extension !== ".docx") throw new Error(`edits[${index}] 是 DOCX，目标却是 ${extension}。`);
            const find = String(edit.find ?? "");
            const replacement = String(edit.replace ?? "");
            assertSingleLine(find, replacement);
            bytes = editDocx(bytes, find, replacement);
          } else if (kind === "pptx") {
            if (extension !== ".pptx") throw new Error(`edits[${index}] 是 PPTX，目标却是 ${extension}。`);
            const find = String(edit.find ?? "");
            const replacement = String(edit.replace ?? "");
            assertSingleLine(find, replacement);
            const slide = edit.slide === undefined ? undefined : Number(edit.slide);
            if (slide !== undefined && (!Number.isInteger(slide) || slide < 1)) throw new Error(`edits[${index}] 的 slide 必须是正整数。`);
            bytes = editPptx(bytes, find, replacement, slide);
          } else if (kind === "xlsx") {
            if (extension !== ".xlsx") throw new Error(`edits[${index}] 是 XLSX，目标却是 ${extension}。`);
            const sheet = String(edit.sheet ?? "").trim();
            const cell = String(edit.cell ?? "").trim();
            if (!sheet || !cell) throw new Error(`edits[${index}] 缺少 sheet 或 cell。`);
            bytes = editXlsx(bytes, sheet, cell, edit.value);
          } else {
            throw new Error(`edits[${index}] 的 kind 只支持 docx/pptx/xlsx。`);
          }
          applied += 1;
        }
        const receipt = commitOfficeFile(absolutePath, original.version, bytes, signal);
        const backup = receipt.backupPath ? `\n原件副本：${receipt.backupPath}` : "";
        return textResult(`已核对 ${applied} 处选区编辑：${absolutePath}${backup}`, { ok: true, edits: applied, ...receipt });
      } catch (error) {
        return textResult(`编辑失败：${error instanceof Error ? error.message : String(error)}`, { ok: false });
      }
    },
  };
}

export function writeOfficeFileTool(cwd: string, writeRoots?: string[]): MaxmaToolDescriptor {
  return {
    name: "write_office_file",
    label: "Write Office File",
    description: "在当前工作区内生成 DOCX、XLSX、可编辑 PPTX、CSV 或常见文本办公文件；默认不覆盖已有文件。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区输出路径" },
        content: { type: "string", description: "正文（PPTX 无 slides 时按 Markdown）；XLSX 用 rows/sheets" },
        rows: { type: "array", description: xlsxRowsDescription },
        sheets: {
          type: "array",
          description: "XLSX 多表 [{name,rows}]，最多20个",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              rows: { type: "array", description: xlsxRowsDescription },
            },
            required: ["name", "rows"],
          },
        },
        title: { type: "string" },
        subtitle: { type: "string" },
        slides: {
          type: "array",
          description: "PPTX 页数组，首张为封面，最多80页",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              subtitle: { type: "string" },
              bullets: { type: "array", items: { type: "string" } },
              body: { type: "string" },
              notes: { type: "string" },
            },
            required: ["title"],
          },
        },
        overwrite: { type: "boolean", description: "默认 false" },
        expected_version: { type: "string", description: "覆盖已有文件时使用读取工具返回的版本。" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    approval: "write",
    async execute(_toolCallId, params, signal) {
      try {
        const requestedPath = String(params.path ?? "").trim();
        if (!requestedPath) return textResult("path 不能为空。", { ok: false });
        const absolutePath = resolveWritableFile(cwd, requestedPath, writeRoots);
        const extension = path.extname(absolutePath).toLowerCase();
        const overwrite = params.overwrite === true;
        const previous = snapshotOfficeFile(absolutePath);
        if (!overwrite && previous) {
          return textResult("目标文件已存在；如需覆盖，请明确传入 overwrite=true。", { ok: false });
        }
        if (params.expected_version !== undefined && params.expected_version !== previous?.version) {
          throw new Error("文件已在外部修改，请重新读取后再覆盖。");
        }
        let bytes: Uint8Array;
        if (extension === ".docx") {
          bytes = docxArchive(String(params.content ?? ""));
        } else if (extension === ".xlsx") {
          const rows = Array.isArray(params.rows) ? params.rows : [];
          if (!rows.every((row) => Array.isArray(row))) return textResult("XLSX 的 rows 必须是二维数组。", { ok: false });
          bytes = xlsxArchive(rows as unknown[][], params.sheets);
        } else if (extension === ".pptx") {
          const deck = pptxDeckInput(
            params,
            String(params.content ?? ""),
            String(params.title ?? ""),
          );
          bytes = await pptxGenerate(deck);
        } else if (TEXT_EXTENSIONS.has(extension)) {
          bytes = new TextEncoder().encode(String(params.content ?? ""));
        } else {
          return textResult("支持的输出格式：DOCX、XLSX、PPTX、CSV、TSV、TXT、Markdown、JSON、YAML。", { ok: false });
        }
        const receipt = commitOfficeFile(absolutePath, previous?.version ?? null, bytes, signal);
        const backup = receipt.backupPath ? `\n原件副本：${receipt.backupPath}` : "";
        return textResult(`已写入并回读校验 ${absolutePath}${backup}`, { ok: true, format: extension.slice(1), ...receipt });
      } catch (error) {
        return textResult(`写入失败：${error instanceof Error ? error.message : String(error)}`, { ok: false });
      }
    },
  };
}
