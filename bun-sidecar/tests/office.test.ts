import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { zipSync, strToU8, unzipSync, strFromU8 } from "fflate";
import { afterEach, describe, expect, test } from "bun:test";

import { editOfficeFileTool, readOfficeFileTool, writeOfficeFileTool } from "../src/tools/office";
import { commitOfficeFile, restoreOfficeFile, type OfficeFileReceipt } from "../src/tools/office-file";

async function writeZip(root: string, name: string, files: Record<string, string>): Promise<string> {
  const archive = zipSync(Object.fromEntries(Object.entries(files).map(([file, content]) => [file, strToU8(content)])));
  const filePath = path.join(root, name);
  await fs.writeFile(filePath, archive);
  return filePath;
}

/**
 * 每个用例都开一个临时工作区。此前没有任何清理：一次全量测试就在 %TEMP%
 * 留下 17 个 `maxma-office-*`（实测累积 2500+ 个）。清理放 afterEach——
 * 用例中途断言失败也照样执行，不必让 17 个用例各自写 try/finally。
 */
const tempDirs: string[] = [];

async function makeTemp(prefix = "maxma-office-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  const dirs = tempDirs.splice(0);
  // Windows 上句柄偶尔晚几十毫秒释放；删不掉不判红，系统临时目录会兜底。
  await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => {})));
});

function makeSimplePdf(text: string) {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = `BT /F1 14 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let output = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(output.length);
    output += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = output.length;
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    output += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output, "latin1");
}

describe("office tools", () => {
  test("confirms generated files, does not overwrite stale content, and restores the exact previous bytes", async () => {
    const root = await makeTemp();
    const target = path.join(root, "memo.docx");
    const write = writeOfficeFileTool(root);
    const original = await write.execute("write", { path: "memo.docx", content: "# 会议纪要\n项目仍在核对" });
    const baseline = await fs.readFile(target);
    const { version } = original.details as OfficeFileReceipt;
    const edited = await editOfficeFileTool(root).execute("edit", { path: "memo.docx", expected_version: version,
      edits: [{ kind: "docx", find: "项目仍在核对", replace: "项目已核对" }] });
    expect(edited.details).toMatchObject({ ok: true, verified: true, previousVersion: version });
    const receipt = edited.details as OfficeFileReceipt;
    const latest = await fs.readFile(target);
    const stale = await write.execute("stale", { path: "memo.docx", content: "旧方案", overwrite: true, expected_version: version });
    expect(stale.details).toMatchObject({ ok: false });
    expect(await fs.readFile(target)).toEqual(latest);
    expect(() => commitOfficeFile(target, receipt.version, strToU8("invalid office package"))).toThrow();
    expect(await fs.readFile(target)).toEqual(latest);
    const aborted = AbortSignal.abort(new Error("用户已取消"));
    expect(() => commitOfficeFile(target, receipt.version, baseline, aborted)).toThrow("用户已取消");
    expect(await fs.readFile(target)).toEqual(latest);
    const replay = commitOfficeFile(target, version, latest);
    expect(replay).toMatchObject({ changed: false, backupPath: null, verified: true });
    expect(await fs.readFile(receipt.backupPath!)).toEqual(baseline);
    const external = await write.execute("external", { path: "memo.docx", content: "# 外部修改", overwrite: true, expected_version: receipt.version });
    const externalBytes = await fs.readFile(target);
    expect(() => restoreOfficeFile(receipt)).toThrow("外部修改");
    expect(await fs.readFile(target)).toEqual(externalBytes);
    restoreOfficeFile(external.details as OfficeFileReceipt);
    expect(restoreOfficeFile(receipt).version).toBe(version);
    expect(await fs.readFile(target)).toEqual(baseline);
    expect((await fs.readdir(root)).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  test("exports editable Word tables and preserves explicit Excel cell types", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    const memo = await write.execute("memo", { path: "memo.docx", content: "# 会议纪要\n\n| 待办 | 负责人 |\n| --- | --- |\n| 核对预算 | 王工 |\n\n确认后提交。" });
    expect(memo.details).toMatchObject({ ok: true, verified: true });
    const doc = strFromU8(unzipSync(await fs.readFile(path.join(root, "memo.docx")))["word/document.xml"]!);
    expect(doc).toContain("<w:tblHeader/>");
    expect(doc).not.toContain("| 待办 |");
    const workbook = await write.execute("book", { path: "summary.xlsx", rows: [["编号", "金额", "通过"], ["0012", 42, true]] });
    expect(workbook.details).toMatchObject({ ok: true, verified: true });
    const sheet = strFromU8(unzipSync(await fs.readFile(path.join(root, "summary.xlsx")))["xl/worksheets/sheet1.xml"]!);
    expect(sheet).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">0012');
    expect(sheet).toContain('<c r="B2"><v>42</v>');
    expect(sheet).toContain('<c r="C2" t="b"><v>1</v>');
  });
  test("writes native Excel summary formulas and rejects unsupported references", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    const summary = (operation: string, sheet: string, range = "B2:B5") => ({ formula: { operation, sheet, range } });
    const sheets = [
      { name: "总览", rows: [[summary("SUM", "O'Brien"), summary("COUNT", "O'Brien"), "=SUM(1,2)"]] },
      { name: "O'Brien", rows: [["编号", "金额"], ["001", 12], ["002", 3.5], ["003", "5"], ["004", true]] },
    ];
    const result = await write.execute("formulas", { path: "summary.xlsx", sheets });
    expect(result.details).toMatchObject({ ok: true, verified: true });
    const files = unzipSync(await fs.readFile(path.join(root, "summary.xlsx")));
    const workbook = strFromU8(files["xl/workbook.xml"]!);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]!);
    expect(workbook).toContain('<calcPr fullCalcOnLoad="1"/>');
    expect(sheet).toContain('<f>SUM(&apos;O&apos;&apos;Brien&apos;!B2:B5)</f><v>15.5</v>');
    expect(sheet).toContain('<f>COUNT(&apos;O&apos;&apos;Brien&apos;!B2:B5)</f><v>2</v>');
    expect(sheet).toContain('<c r="C1" t="inlineStr"><is><t xml:space="preserve">=SUM(1,2)</t>');
    for (const cell of [
      summary("INDIRECT", "O'Brien"),
      summary("SUM", "[external.xlsx]Sheet1"),
      summary("SUM", "总览", "A1:B1"),
      summary("SUM", "O'Brien", "B2:XFE10"),
    ]) {
      const bad = await write.execute("invalid", { path: "invalid.xlsx", sheets: [{ name: "总览", rows: [[cell]] }, sheets[1]] });
      expect(bad.details).toMatchObject({ ok: false });
    }
    expect(await fs.readdir(root)).toEqual(["summary.xlsx"]);
  });

  test("reads DOCX paragraph text inside the workspace", async () => {
    const root = await makeTemp();
    await writeZip(root, "brief.docx", {
      "word/document.xml": "<w:document><w:body><w:p><w:r><w:t>会议纪要</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>",
    });
    const output = await readOfficeFileTool(root).execute("test", { path: "brief.docx" });
    expect(output.content[0]?.text).toContain("会议纪要\n第二段");
    expect(output.details).toMatchObject({ ok: true, format: "docx" });
  });

  test("reads the first XLSX worksheet and shared strings", async () => {
    const root = await makeTemp();
    await writeZip(root, "budget.xlsx", {
      "xl/sharedStrings.xml": "<sst><si><t>项目</t></si><si><t>金额</t></si></sst>",
      "xl/worksheets/sheet1.xml": "<worksheet><sheetData><row><c t=\"s\"><v>0</v></c><c t=\"s\"><v>1</v></c></row><row><c><v>42</v></c></row></sheetData></worksheet>",
    });
    const output = await readOfficeFileTool(root).execute("test", { path: "budget.xlsx" });
    expect(output.content[0]?.text).toContain("## 工作表：Sheet1\n项目\t金额\n42");
    expect(output.details).toMatchObject({ ok: true, format: "xlsx" });
  });

  test("reads all XLSX worksheets by workbook metadata and preserves columns", async () => {
    const root = await makeTemp();
    await writeZip(root, "multi.xlsx", {
      "xl/workbook.xml": "<workbook xmlns:r=\"r\"><sheets><sheet name=\"汇总\" sheetId=\"1\" r:id=\"rId1\"/><sheet name=\"明细\" sheetId=\"2\" r:id=\"rId2\"/></sheets></workbook>",
      "xl/_rels/workbook.xml.rels": "<Relationships><Relationship Id=\"rId1\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId2\" Target=\"worksheets/sheet2.xml\"/></Relationships>",
      "xl/worksheets/sheet1.xml": "<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>合计</t></is></c><c r=\"C1\"><v>9</v></c></row></sheetData></worksheet>",
      "xl/worksheets/sheet2.xml": "<worksheet><sheetData><row><c t=\"inlineStr\"><is><t>备注</t></is></c></row></sheetData></worksheet>",
    });
    const output = await readOfficeFileTool(root).execute("test", { path: "multi.xlsx" });
    const text = String(output.content[0]?.text ?? "");
    expect(text).toContain("## 工作表：汇总");
    expect(text).toContain("合计\t\t9");
    expect(text).toContain("## 工作表：明细");
  });

  test("preserves DOCX table rows and columns", async () => {
    const root = await makeTemp();
    await writeZip(root, "table.docx", {
      "word/document.xml": "<w:document><w:body><w:p><w:r><w:t>说明</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>金额</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>",
    });
    const output = await readOfficeFileTool(root).execute("test", { path: "table.docx" });
    expect(output.content[0]?.text).toContain("[表格]\n| 项目 | 金额 |\n| A | 42 |");
  });

  test("writes XLSX with multiple named sheets and reads them back", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    const output = await write.execute("test", {
      path: "multi.xlsx",
      sheets: [
        { name: "汇总", rows: [["项目", "金额"], ["A", 42]] },
        { name: "明细", rows: [["备注", "状态"], ["第一条", "完成"]] },
      ],
    });
    expect(output.details).toMatchObject({ ok: true, format: "xlsx" });
    const read = await readOfficeFileTool(root).execute("test", { path: "multi.xlsx" });
    const text = String(read.content[0]?.text ?? "");
    expect(text).toContain("## 工作表：汇总");
    expect(text).toContain("## 工作表：明细");
  });

  test("reads DOCX heading styles, bold text and images with relationship target", async () => {
    const root = await makeTemp();
    await writeZip(root, "styled.docx", {
      "word/styles.xml": "<w:styles><w:style w:type=\"paragraph\" w:styleId=\"Heading1\"><w:name w:val=\"heading 1\"/></w:style></w:styles>",
      "word/_rels/document.xml.rels": "<Relationships><Relationship Id=\"rId5\" Target=\"media/image1.png\"/></Relationships>",
      "word/document.xml": "<w:document><w:body>" +
        "<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr><w:r><w:t>一级标题</w:t></w:r></w:p>" +
        "<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>加粗结论</w:t></w:r></w:p>" +
        "<w:p><w:r><w:drawing><wp:docPr descr=\"示意图\"/><a:blip r:embed=\"rId5\"/></w:drawing></w:r></w:p>" +
        "</w:body></w:document>",
    });
    const output = await readOfficeFileTool(root).execute("test", { path: "styled.docx" });
    const text = String(output.content[0]?.text ?? "");
    expect(text).toContain("# 一级标题");
    expect(text).toContain("**加粗结论**");
    expect(text).toContain("[图片] 示意图（media/image1.png）");
  });

  test("writes markdown-like DOCX with heading styles and reads it back", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    const output = await write.execute("test", { path: "report.docx", content: "# 周报\n正文\n- 要点一" });
    expect(output.details).toMatchObject({ ok: true });
    const read = await readOfficeFileTool(root).execute("test", { path: "report.docx" });
    const text = String(read.content[0]?.text ?? "");
    expect(text).toContain("# 周报");
    expect(text).toContain("• 要点一");
  });

  test("writes native editable PPTX slides and reads them back per slide", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    const output = await write.execute("test", {
      path: "deck.pptx",
      title: "M2 办公能力",
      subtitle: "可编辑 PPTX · 2026",
      slides: [
        { title: "封面不需要重复", bullets: [] },
        { title: "实时预览", bullets: ["DOCX / XLSX / PPTX", "落盘后 2 秒内刷新", "只读，不抢编辑"] },
        { title: "结构化选改", bullets: ["选中段落再下指令", "产物保留版本"] },
      ],
    });
    expect(output.details).toMatchObject({ ok: true, format: "pptx" });

    const file = await fs.readFile(path.join(root, "deck.pptx"));
    const zip = unzipSync(file);
    const contentTypes = strFromU8(zip["[Content_Types].xml"]!);
    const declaredParts = [...contentTypes.matchAll(/<Override\b[^>]*PartName="\/([^"]+)"/g)]
      .map((match) => match[1]!);
    for (const part of declaredParts) {
      expect(zip[part]).toBeDefined();
    }
    const slideFiles = Object.keys(zip).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    expect(slideFiles.length).toBe(3);
    for (const name of slideFiles) {
      const xml = strFromU8(zip[name]!);
      // 原生形状 + 文本节点：PowerPoint 里能直接改字，不是图片幻灯片。
      expect(xml).toContain("<p:sp>");
      expect(xml).toContain("<a:t>");
      expect(xml).not.toContain("<a:blip");
      expect(xml).not.toContain("r:embed=");
    }

    const read = await readOfficeFileTool(root).execute("test", { path: "deck.pptx" });
    const text = String(read.content[0]?.text ?? "");
    expect(text).toContain("## 幻灯片 1");
    expect(text).toContain("M2 办公能力");
    expect(text).toContain("可编辑 PPTX · 2026");
    expect(text).toContain("## 幻灯片 2");
    expect(text).toContain("实时预览");
    expect(text).toContain("落盘后 2 秒内刷新");
    expect(read.details).toMatchObject({ ok: true, format: "pptx" });
  });

  test("falls back to Markdown headings when PPTX slides are omitted", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    const output = await write.execute("test", {
      path: "outline.pptx",
      content: "# 周会汇报\n季度进展与风险\n## 本周完成\n- 预览链路\n- PPTX 生成\n## 下周计划\n- 版本历史",
    });
    expect(output.details).toMatchObject({ ok: true, format: "pptx" });
    const read = await readOfficeFileTool(root).execute("test", { path: "outline.pptx" });
    const text = String(read.content[0]?.text ?? "");
    expect(text).toContain("## 幻灯片 1\n周会汇报\n季度进展与风险");
    expect(text).toContain("## 幻灯片 2\n本周完成\n预览链路\nPPTX 生成");
    expect(text).toContain("## 幻灯片 3\n下周计划\n版本历史");
  });

  test("rejects PPTX slides without a title", async () => {
    const root = await makeTemp();
    const output = await writeOfficeFileTool(root).execute("test", {
      path: "bad.pptx",
      slides: [{ bullets: ["没有标题"] }],
    });
    expect(output.details).toMatchObject({ ok: false });
    expect(String(output.content[0]?.text ?? "")).toContain("slides[0] 缺少 title");
  });

  test("rejects files outside the workspace", async () => {
    const root = await makeTemp();
    const output = await readOfficeFileTool(root).execute("test", { path: "../outside.txt" });
    expect(output.content[0]?.text).toContain("文件必须位于当前工作区内");
    expect(output.details).toMatchObject({ ok: false });
  });

  test("reads an Office artifact inside an explicit staging write root", async () => {
    const root = await makeTemp();
    const staging = await makeTemp("maxma-office-staging-");
    const output = await writeOfficeFileTool(root, [staging]).execute("test", {
      path: path.join(staging, "brief.docx"),
      content: "# 选改产物\n原段落",
    });
    expect(output.details).toMatchObject({ ok: true, format: "docx" });
    const read = await readOfficeFileTool(root, [staging]).execute("test", {
      path: path.join(staging, "brief.docx"),
    });
    expect(String(read.content[0]?.text ?? "")).toContain("原段落");
    expect(read.details).toMatchObject({ ok: true, format: "docx" });
  });

  test("edits a selected DOCX paragraph without rewriting the document", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    await write.execute("test", { path: "edit.docx", content: "# 标题\n正文保留\n- 要点保留" });
    const edit = editOfficeFileTool(root);
    const output = await edit.execute("test", {
      path: "edit.docx",
      edits: [{ kind: "docx", find: "正文保留", replace: "正文已改" }],
    });
    expect(output.details).toMatchObject({ ok: true, edits: 1 });
    const read = await readOfficeFileTool(root).execute("test", { path: "edit.docx" });
    const text = String(read.content[0]?.text ?? "");
    expect(text).toContain("# 标题");
    expect(text).toContain("正文已改");
    expect(text).toContain("• 要点保留");
  });

  test("applies multiple annotation edits in one DOCX update without losing untouched text", async () => {
    const root = await makeTemp();
    await writeOfficeFileTool(root).execute("test", {
      path: "annotated.docx",
      content: "# 季度总结\n收入待确认\n成本待确认\n保留段",
    });
    const output = await editOfficeFileTool(root).execute("test", {
      path: "annotated.docx",
      edits: [
        { kind: "docx", find: "收入待确认", replace: "收入已确认" },
        { kind: "docx", find: "成本待确认", replace: "成本已确认" },
      ],
    });
    expect(output.details).toMatchObject({ ok: true, edits: 2 });
    const read = await readOfficeFileTool(root).execute("test", { path: "annotated.docx" });
    const text = String(read.content[0]?.text ?? "");
    expect(text).toContain("# 季度总结");
    expect(text).toContain("收入已确认");
    expect(text).toContain("成本已确认");
    expect(text).toContain("保留段");
    expect(text).not.toContain("待确认");
  });

  test("edits a selected PPTX slide title in place", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    await write.execute("test", {
      path: "edit.pptx",
      slides: [
        { title: "封面" },
        { title: "原副标题", bullets: ["要点一", "要点二"] },
      ],
    });
    const output = await editOfficeFileTool(root).execute("test", {
      path: "edit.pptx",
      edits: [{ kind: "pptx", slide: 2, find: "原副标题", replace: "新副标题" }],
    });
    expect(output.details).toMatchObject({ ok: true, edits: 1 });
    const read = await readOfficeFileTool(root).execute("test", { path: "edit.pptx" });
    const text = String(read.content[0]?.text ?? "");
    expect(text).toContain("新副标题");
    expect(text).toContain("要点一");
    expect(text).not.toContain("原副标题");
  });

  test("edits an existing XLSX cell and keeps other cells intact", async () => {
    const root = await makeTemp();
    const write = writeOfficeFileTool(root);
    await write.execute("test", {
      path: "edit.xlsx",
      sheets: [{ name: "明细", rows: [["项目", "金额"], ["A", 42], ["B", 7]] }],
    });
    const output = await editOfficeFileTool(root).execute("test", {
      path: "edit.xlsx",
      edits: [{ kind: "xlsx", sheet: "明细", cell: "B2", value: "99" }],
    });
    expect(output.details).toMatchObject({ ok: true, edits: 1 });
    const read = await readOfficeFileTool(root).execute("test", { path: "edit.xlsx" });
    const text = String(read.content[0]?.text ?? "");
    expect(text).toContain("项目\t金额");
    expect(text).toContain("A\t99");
    expect(text).toContain("B\t7");
  });

  test("rejects ambiguous DOCX selection instead of changing the wrong paragraph", async () => {
    const root = await makeTemp();
    await writeOfficeFileTool(root).execute("test", { path: "dup.docx", content: "重复\n重复" });
    const output = await editOfficeFileTool(root).execute("test", {
      path: "dup.docx",
      edits: [{ kind: "docx", find: "重复", replace: "改掉" }],
    });
    expect(output.details).toMatchObject({ ok: false });
    expect(String(output.content[0]?.text ?? "")).toContain("出现 2 次");
  });

  test("reads PDF text through bundled unpdf without external pdftotext", async () => {
    const root = await makeTemp();
    await fs.writeFile(path.join(root, "memo.pdf"), makeSimplePdf("Maxma PDF annotation test"));
    const output = await readOfficeFileTool(root).execute("test", { path: "memo.pdf" });
    expect(output.details).toMatchObject({ ok: true, format: "pdf" });
    expect(String(output.content[0]?.text ?? "")).toContain("Maxma PDF annotation test");
  });

  test("writes DOCX and XLSX without overwriting by default", async () => {
    const root = await makeTemp();
    const tool = writeOfficeFileTool(root);
    const docx = await tool.execute("test", { path: "out.docx", content: "标题\n正文" });
    const xlsx = await tool.execute("test", { path: "out.xlsx", rows: [["项目", "金额"], ["A", 42]] });
    const duplicate = await tool.execute("test", { path: "out.docx", content: "覆盖" });
    expect(docx.details).toMatchObject({ ok: true, format: "docx" });
    expect(xlsx.details).toMatchObject({ ok: true, format: "xlsx" });
    expect(duplicate.content[0]?.text).toContain("目标文件已存在");
    expect((await fs.stat(path.join(root, "out.docx"))).size).toBeGreaterThan(0);
    expect((await fs.stat(path.join(root, "out.xlsx"))).size).toBeGreaterThan(0);
  });
});
