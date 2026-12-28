import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { capturePassage, comparePassage, parseSource } from '../../bun-sidecar/src/evidence/source';
import { readWorkbookRows, readWorkbookSheet } from '../../bun-sidecar/src/docintel/extract';
import { inspectOfficeSelection, officeVersion, saveOfficeSelection } from '../src/services/office-selection';

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const word = (...blocks: string[]) => zipSync({
  'word/document.xml': strToU8(`<w:document><w:body>${blocks.join('')}</w:body></w:document>`),
  'word/styles.xml': strToU8('<w:styles/>'),
});

test('targets one Word paragraph and relocates its evidence after earlier insertions', async () => {
  const bytes = word(paragraph('保持原样 86'), paragraph('建议暂缓扩大'), paragraph('其他建议暂缓扩大'));
  const selected = inspectOfficeSelection(bytes, 'docx', { text: '建议暂缓扩大', paragraphText: '建议暂缓扩大' }, 'preview');
  const edited = selected.patch('建议达到 90 单再评估');
  expect(strFromU8(unzipSync(selected.patch('预算 $$ 与 $&'))['word/document.xml']!)).toContain('预算 $$ 与 $&amp;');
  const xml = unzipSync(edited);
  expect(strFromU8(xml['word/document.xml']!)).toContain('其他建议暂缓扩大');
  expect(xml['word/styles.xml']).toEqual(unzipSync(bytes)['word/styles.xml']);
  const passage = capturePassage(await parseSource('x.docx', edited), { kind: 'docx', start: 2, end: 2 });
  const inserted = word(paragraph('前言'), paragraph('保持原样 86'), paragraph('建议达到 90 单再评估'), paragraph('其他建议暂缓扩大'));
  expect(comparePassage(await parseSource('x.docx', inserted), passage)).toMatchObject({ reason: null, current: { locator: { kind: 'docx', start: 3 } } });
});

test('previews formula impact and changes only the selected Excel value', () => {
  const part = 'xl/worksheets/sheet1.xml';
  const worksheet = '<worksheet><sheetData><row r="1"><c r="A1"><v>86</v></c><c r="B1"><f>SUM($A$1:A2)</f><v>86</v></c></row></sheetData></worksheet>';
  const bytes = zipSync({ [part]: strToU8(worksheet),
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
  });
  const target = { text: '86', sheet: 'Sheet1', cell: 'A1' };
  const selected = inspectOfficeSelection(bytes, 'xlsx', target, 'preview');
  expect(selected.impact).toEqual({ count: 1, affected: ['Sheet1!B1'] });
  const confirmed = inspectOfficeSelection(bytes, 'xlsx', target, 'apply');
  expect(confirmed.impact).toBeNull();
  expect(confirmed.patch(94)).toEqual(selected.patch(94));
  expect(strFromU8(unzipSync(confirmed.patch(94))[part]!)).toBe(worksheet.replace('<c r="A1"><v>86', '<c r="A1"><v>94'));
  expect(() => inspectOfficeSelection(bytes, 'xlsx', { text: '86', sheet: 'Sheet1', cell: 'B1' }, 'apply')).toThrow('公式');
  expect(() => selected.patch('94')).toThrow('单元格类型');
  const array = zipSync({ ...unzipSync(bytes), [part]: strToU8(worksheet
    .replace('<f>SUM($A$1:A2)</f>', '<f t="array" ref="B1:C1">A1</f>')
    .replace('</row>', '<c r="C1"><v>86</v></c></row>')) });
  expect(() => inspectOfficeSelection(array, 'xlsx', { text: '86', sheet: 'Sheet1', cell: 'C1' }, 'apply').patch(94)).toThrow('公式结果区域');
});

test('selects the requested worksheet with the same row numbers, styles and strings as a full read', () => {
  const bytes = zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="概览" r:id="id1"/><sheet name="华东" r:id="id2"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="id2" Target="/xl/worksheets/custom.xml"/><Relationship Id="id1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData><row r="2"><c r="A2"><v>7</v></c></row></sheetData></worksheet>'),
    'xl/worksheets/custom.xml': strToU8('<worksheet><sheetData><row r="125"><c r="A125" t="s"><v>0</v></c><c r="F125" s="1"><v>0.86</v></c></row></sheetData></worksheet>'),
    'xl/sharedStrings.xml': strToU8('<sst><si><t>试点</t></si></sst>'),
    'xl/styles.xml': strToU8('<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="9"/></cellXfs></styleSheet>'),
  });
  const full = readWorkbookRows(bytes);
  const page = readWorkbookSheet(bytes, '华东');
  expect(page).toEqual({ ...full[1]!, sheets: ['概览', '华东'] });
  expect(page?.rows[0]).toMatchObject({ number: 125, cells: [{ reference: 'A125', value: '试点' }, { reference: 'F125', value: '0.86', style: '0%' }] });
  expect(readWorkbookSheet(bytes)?.name).toBe('概览');
  expect(readWorkbookSheet(bytes, '未知表')).toBeNull();
});

test('leaves an externally edited file untouched when confirmation uses a stale snapshot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maxma-office-cas-'));
  const file = join(dir, 'memo.docx');
  const original = word(paragraph('原稿'));
  const external = word(paragraph('外部更新'));
  try {
    writeFileSync(file, external);
    expect(() => saveOfficeSelection(file, officeVersion(original), word(paragraph('模型提案')))).toThrow('外部修改');
    expect(new Uint8Array(readFileSync(file))).toEqual(external);
  } finally { rmSync(dir, { recursive: true }); }
});
