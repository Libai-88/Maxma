import { expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { capturePassage, comparePassage, evidenceCellValue, parseSource, type SourceContent } from "../src/evidence/source";

test("PDF changes rebind only to a unique passage with matching context", () => {
  const before: SourceContent = { kind: "pdf", pages: ["Policy for regional sales. Target is 86 orders. Reviewed by operations."] };
  const baseline = capturePassage(before, { kind: "pdf", page: 1 }, "Target is 86 orders.");
  const after: SourceContent = { kind: "pdf", pages: ["Cover", "Policy for regional sales. Target is 94 orders. Reviewed by operations."] };
  expect(comparePassage(after, baseline)).toMatchObject({
    reason: "changed",
    current: { locator: { page: 2 }, excerpt: "Target is 94 orders." },
  });
  expect(comparePassage({ kind: "pdf", pages: ["Target is 86 orders.", "Target is 86 orders."] }, baseline))
    .toEqual({ reason: "ambiguous", current: null });
  expect(comparePassage({ kind: "pdf", pages: ["Different content"] }, baseline))
    .toEqual({ reason: "changed", current: null });
});

test("text evidence uses exact lines after insertion and does not pick among duplicates", () => {
  const baseline = capturePassage({ kind: "text", lines: ["Context", "Evidence"] }, { kind: "text", start: 2, end: 2 });
  expect(comparePassage({ kind: "text", lines: ["New", "Context", "Evidence"] }, baseline)).toMatchObject({
    reason: null, current: { locator: { start: 3, end: 3 } },
  });
  expect(comparePassage({ kind: "text", lines: ["Evidence", "Context", "Evidence"] }, baseline))
    .toEqual({ reason: "ambiguous", current: null });
});

test("spreadsheet formats preserve the meaning of percentage values", () => {
  expect(evidenceCellValue("0.86", "0%")).toBe("86%");
  expect(evidenceCellValue("0.8645", "0.00%")).toBe("86.45%");
  expect(evidenceCellValue("86", '0"单"')).toContain("单");
});

test("changed text rebinds between matching context instead of guessing from the old line number", () => {
  const baseline = capturePassage({ kind: "text", lines: ["Before", "Total 86", "After"] }, { kind: "text", start: 2, end: 2 });
  expect(comparePassage({ kind: "text", lines: ["New cover", "Before", "Total 94", "After"] }, baseline)).toMatchObject({
    reason: "changed", current: { locator: { start: 3, end: 3 }, excerpt: "Total 94" },
  });
  expect(comparePassage({ kind: "text", lines: ["Before", "After", "Unrelated"] }, baseline))
    .toEqual({ reason: "changed", current: null });
});

test("self-closing XLSX cells keep their neighbors' values and column insertion relocates evidence", async () => {
  const inline = (address: string, text: string) => `<c r="${address}" t="inlineStr"><is><t>${text}</t></is></c>`;
  async function sheet(column: string) {
    return parseSource("sales.xlsx", zipSync({
      "xl/workbook.xml": strToU8('<workbook><sheet name="Sales" /></workbook>'),
      "xl/worksheets/sheet1.xml": strToU8('<worksheet><sheetData><row r="1">'
        + inline("A1", "Region") + inline(column + "1", "Orders") + '</row><row r="2"/>'
        + '<row r="125">' + inline("A125", "Pilot") + '<c r="D125" s="1"/><c r="' + column + '125"><v>86</v></c></row>'
        + '</sheetData></worksheet>'),
    }));
  }
  const before = await sheet("E");
  const baseline = capturePassage(before, { kind: "xlsx", sheet: "Sales", range: "E125", headerRow: 1, keyColumn: "A" });
  expect(baseline.excerpt).toContain("Pilot\t86");
  expect(comparePassage(await sheet("F"), baseline)).toMatchObject({
    reason: null, current: { locator: { range: "F125:F125" } },
  });
});
