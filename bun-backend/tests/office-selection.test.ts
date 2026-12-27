import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { capturePassage, comparePassage, parseSource } from '../../bun-sidecar/src/evidence/source';
import { inspectOfficeSelection, officeVersion, saveOfficeSelection } from '../src/services/office-selection';

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const word = (...blocks: string[]) => zipSync({
  'word/document.xml': strToU8(`<w:document><w:body>${blocks.join('')}</w:body></w:document>`),
  'word/styles.xml': strToU8('<w:styles/>'),
});

test('targets one Word paragraph and relocates its evidence after earlier insertions', async () => {
  const bytes = word(paragraph('保持原样 86'), paragraph('建议暂缓扩大'), paragraph('其他建议暂缓扩大'));
  const selected = inspectOfficeSelection(bytes, 'docx', { text: '建议暂缓扩大', paragraphText: '建议暂缓扩大' });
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
  const selected = inspectOfficeSelection(bytes, 'xlsx', { text: '86', sheet: 'Sheet1', cell: 'A1' });
  expect(selected.impact).toEqual({ count: 1, affected: ['Sheet1!B1'] });
  expect(strFromU8(unzipSync(selected.patch(94))[part]!)).toBe(worksheet.replace('<c r="A1"><v>86', '<c r="A1"><v>94'));
  expect(() => inspectOfficeSelection(bytes, 'xlsx', { text: '86', sheet: 'Sheet1', cell: 'B1' })).toThrow('公式');
  expect(() => selected.patch('94')).toThrow('单元格类型');
  const array = zipSync({ ...unzipSync(bytes), [part]: strToU8(worksheet
    .replace('<f>SUM($A$1:A2)</f>', '<f t="array" ref="B1:C1">A1</f>')
    .replace('</row>', '<c r="C1"><v>86</v></c></row>')) });
  expect(() => inspectOfficeSelection(array, 'xlsx', { text: '86', sheet: 'Sheet1', cell: 'C1' }).patch(94)).toThrow('公式结果区域');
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
