import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { applyHunksToLines, parseCodexPatch, validatePatchPath, PatchParseError } from "../src/tools/patch-parser";
import { codexApplyPatchTool } from "../src/tools/apply-patch";

let dir = "";
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-patch-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const patchWrap = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;

describe("patch-parser / apply_patch 兼容层（Codex 格式）", () => {
  test("01 Add File 解析与纯函数内容提取", () => {
    const ops = parseCodexPatch(patchWrap("*** Add File: src/a.ts\n+export const a = 1;\n+"));
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: "add", path: "src/a.ts", contentLines: ["export const a = 1;", ""] });
  });

  test("02 Add File 经工具真实落盘", async () => {
    const t = codexApplyPatchTool(dir);
    const r = await t.execute("c1", { patch: patchWrap("*** Add File: hello.txt\n+line1\n+line2") });
    expect((r.details as { ok: boolean }).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "hello.txt"), "utf8")).toBe("line1\nline2\n");
  });

  test("03 Update File 精确上下文匹配替换", () => {
    const ops = parseCodexPatch(patchWrap("*** Update File: a.txt\n@@\n keep\n-old\n+new\n keep2"));
    const out = applyHunksToLines("keep\nold\nkeep2\n", (ops[0] as { hunks: never[] }).hunks, "a.txt");
    expect(out.text).toBe("keep\nnew\nkeep2\n");
    expect(out).toMatchObject({ added: 1, removed: 1 });
  });

  test("04 Update File 多 hunk 顺序应用且 cursor 前进不重复命中", () => {
    const ops = parseCodexPatch(patchWrap("*** Update File: a.txt\n@@\n first\n-x\n+y\n@@\n second\n-x\n+z"));
    const out = applyHunksToLines("first\nx\nsecond\nx\n", (ops[0] as { hunks: never[] }).hunks, "a.txt");
    expect(out.text).toBe("first\ny\nsecond\nz\n");
  });

  test("05 Delete File 经工具真实删除文件", async () => {
    fs.writeFileSync(path.join(dir, "del.txt"), "bye");
    const r = await codexApplyPatchTool(dir).execute("c2", { patch: patchWrap("*** Delete File: del.txt") });
    expect((r.details as { ok: boolean }).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, "del.txt"))).toBe(false);
  });

  test("06 Add/Update/Delete 混合补丁一次事务完成", async () => {
    fs.writeFileSync(path.join(dir, "u.txt"), "a\nb\n");
    fs.writeFileSync(path.join(dir, "d.txt"), "gone\n");
    const body = [
      "*** Add File: n.txt", "+new file content",
      "*** Update File: u.txt", " a", "-b", "+B2",
      "*** Delete File: d.txt",
    ].join("\n");
    const r = await codexApplyPatchTool(dir).execute("c3", { patch: patchWrap(body) });
    expect((r.details as { ok: boolean }).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "n.txt"), "utf8")).toContain("new file content");
    expect(fs.readFileSync(path.join(dir, "u.txt"), "utf8")).toBe("a\nB2\n");
    expect(fs.existsSync(path.join(dir, "d.txt"))).toBe(false);
  });

  test("07 缩进漂移容错：文件整体多 4 空格缩进仍能模糊唯一命中", () => {
    const ops = parseCodexPatch(patchWrap("*** Update File: f.ts\n@@\n function f() {\n-  return 1;\n+  return 2;\n }"));
    const out = applyHunksToLines("      function f() {\n        return 1;\n      }\n", (ops[0] as { hunks: never[] }).hunks, "f.ts");
    expect(out.text).toContain("return 2;");
  });

  test("08 多空格空白归一模糊匹配命中", () => {
    const ops = parseCodexPatch(patchWrap("*** Update File: a.txt\n@@\n const   x   =   1;\n-old();"));
    const lines = "const x = 1;\nold();\n";
    // 第一行多空格漂移 + 第二行 del 精确：首行不精确匹配整段失败 → 归一后命中
    const out = applyHunksToLines(lines, (ops[0] as { hunks: never[] }).hunks, "a.txt");
    expect(out.text).toContain("const   x   =   1;");
  });

  test("09 精确匹配歧义：多处相同上下文拒绝并列出候选行号、不改文件", async () => {
    fs.writeFileSync(path.join(dir, "amb.txt"), "dup\nx\n\nmid\n\ndup\nx\n");
    const r = await codexApplyPatchTool(dir).execute("c4", { patch: patchWrap("*** Update File: amb.txt\n dup\n-x\n+y") });
    expect((r.details as { ok: boolean }).ok).toBe(false);
    expect(r.content[0]!.text).toContain("歧义");
    expect(r.content[0]!.text).toContain("1");
    expect(r.content[0]!.text).toContain("6");
    expect(fs.readFileSync(path.join(dir, "amb.txt"), "utf8")).toBe("dup\nx\n\nmid\n\ndup\nx\n");
  });

  test("10 模糊匹配歧义同样拒绝盲改", () => {
    const ops = parseCodexPatch(patchWrap("*** Update File: a\n@@\n-  target();\n+done()"));
    expect(() => applyHunksToLines("      target();\nother\n          target();\n", (ops[0] as { hunks: never[] }).hunks, "a")).toThrow(/歧义/);
  });

  test("11 @@ 上下文锚点消歧：相同代码块只改指定函数下的那一个", () => {
    const src = "function alpha() {\n  return 1;\n}\n\nfunction beta() {\n  return 1;\n}\n";
    const ops = parseCodexPatch(patchWrap("*** Update File: f\n@@ beta\n-  return 1;\n+  return 99;"));
    const out = applyHunksToLines(src, (ops[0] as { hunks: never[] }).hunks, "f");
    expect(out.text).toContain("function alpha() {\n  return 1;");
    expect(out.text).toContain("function beta() {\n  return 99;");
  });

  test("12 @@ 锚点不存在时报错而不改文件", () => {
    const ops = parseCodexPatch(patchWrap("*** Update File: f\n@@ nonexistent_anchor_xyz\n-a\n+b"));
    expect(() => applyHunksToLines("a\n", (ops[0] as { hunks: never[] }).hunks, "f")).toThrow(/锚点/);
  });

  test("13 缺少 *** End Patch 拒绝解析", () => {
    expect(() => parseCodexPatch("*** Begin Patch\n*** Add File: a\n+x")).toThrow(/End Patch/);
  });

  test("14 缺少 *** Begin Patch 拒绝解析", () => {
    expect(() => parseCodexPatch("*** Update File: a\n-a\n+b\n*** End Patch")).toThrow(/Begin Patch/);
  });

  test("15 End Patch 之后有额外垃圾内容拒绝解析", () => {
    expect(() => parseCodexPatch("*** Begin Patch\n*** Add File: a\n+x\n*** End Patch\nEXTRA")).toThrow(/End Patch/);
  });

  test("16 空补丁（无文件操作）拒绝执行", async () => {
    const r = await codexApplyPatchTool(dir).execute("c5", { patch: patchWrap("") });
    expect((r.details as { ok: boolean }).ok).toBe(false);
  });

  test("17 路径越界 ../outside.txt 被拦截", () => {
    expect(() => validatePatchPath("../outside.txt")).toThrow(PatchParseError);
  });

  test("18 嵌套路径越界 a/../../b.txt 被拦截", () => {
    expect(() => validatePatchPath("a/../../b.txt")).toThrow(/越界|\.\./);
  });

  test("19 Windows 盘符绝对路径 C:/evil.txt 被拦截", () => {
    expect(() => validatePatchPath("C:/evil.txt")).toThrow(/绝对路径/);
  });

  test("20 POSIX 绝对路径 /etc/passwd 被拦截", () => {
    expect(() => validatePatchPath("/etc/passwd")).toThrow(/绝对路径/);
  });

  test("21 .git 内部文件禁止补丁修改", () => {
    expect(() => validatePatchPath(".git/config")).toThrow(/\.git/);
  });

  test("22 经工具执行越界路径时工作区外文件不受影响", async () => {
    const r = await codexApplyPatchTool(dir).execute("c6", { patch: patchWrap("*** Add File: ../evil-rt07.txt\n+pwn") });
    expect((r.details as { ok: boolean }).ok).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(dir), "evil-rt07.txt"))).toBe(false);
  });

  test("23 符号链接/Junction 逃逸被 resolveInside 拦截", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-out-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.txt"), "orig\n");
      const link = path.join(dir, "linked");
      fs.symlinkSync(outside, link, "junction");
      const r = await codexApplyPatchTool(dir).execute("c7", { patch: patchWrap("*** Update File: linked/secret.txt\n@@\n-orig\n+pwn") });
      expect((r.details as { ok: boolean }).ok).toBe(false);
      expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("orig\n");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test("24 Add File 不允许覆盖已存在文件", async () => {
    fs.writeFileSync(path.join(dir, "exist.txt"), "keep me");
    const r = await codexApplyPatchTool(dir).execute("c8", { patch: patchWrap("*** Add File: exist.txt\n+overwrite") });
    expect((r.details as { ok: boolean }).ok).toBe(false);
    expect(fs.readFileSync(path.join(dir, "exist.txt"), "utf8")).toBe("keep me");
  });

  test("25 事务原子性：第 2 个文件匹配失败时第 1 个文件也不落盘", async () => {
    fs.writeFileSync(path.join(dir, "one.txt"), "hello\n");
    fs.writeFileSync(path.join(dir, "two.txt"), "world\n");
    const body = "*** Update File: one.txt\n-hello\n+changed\n*** Update File: two.txt\n-not-in-file\n+x";
    const r = await codexApplyPatchTool(dir).execute("c9", { patch: patchWrap(body) });
    expect((r.details as { ok: boolean }).ok).toBe(false);
    expect(fs.readFileSync(path.join(dir, "one.txt"), "utf8")).toBe("hello\n");
    expect(fs.readFileSync(path.join(dir, "two.txt"), "utf8")).toBe("world\n");
  });

  test("26 Move to 重命名迁移文件并应用修改", async () => {
    fs.writeFileSync(path.join(dir, "old-name.txt"), "v1\n");
    const body = "*** Update File: old-name.txt\n*** Move to: sub/new-name.txt\n-v1\n+v2";
    const r = await codexApplyPatchTool(dir).execute("c10", { patch: patchWrap(body) });
    expect((r.details as { ok: boolean }).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, "old-name.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "sub", "new-name.txt"), "utf8")).toBe("v2\n");
  });

  test("27 *** End of File 标记支持与 CRLF 换行风格保留", () => {
    const ops = parseCodexPatch("*** Begin Patch\r\n*** Update File: w.txt\r\n last\r\n*** End of File\r\n*** End Patch\r\n");
    // End of File 无正文行时直接忽略；带上下文在 EOF 处插入验证换行保留
    const ops2 = parseCodexPatch(patchWrap("*** Update File: w.txt\n@@\n last\n+tail\n*** End of File"));
    const out = applyHunksToLines("first\r\nlast\r\n", (ops2[0] as { hunks: never[] }).hunks, "w.txt");
    expect(ops).toHaveLength(1);
    expect(out.text).toBe("first\r\nlast\r\ntail\r\n");
  });

  test("28 工具 JSON schema 尺寸 ≤968 且 approval 为 write、真实临时 Git 仓库端到端应用成功", async () => {
    const t = codexApplyPatchTool(dir);
    const size = JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }).length;
    expect(size).toBeLessThanOrEqual(968);
    expect(t.approval).toBe("write");

    const git = (args: string[]) => {
      const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    };
    git(["init", "-q"]);
    git(["config", "user.email", "rt07@test.local"]);
    git(["config", "user.name", "rt07"]);
    fs.writeFileSync(path.join(dir, "calc.ts"), "export function sum(a: number, b: number) {\n  return a - b;\n}\n");
    git(["add", "."]);
    git(["commit", "-qm", "base"]);
    const patch = patchWrap("*** Update File: calc.ts\n@@\n export function sum(a: number, b: number) {\n-  return a - b;\n+  return a + b;\n }");
    const r = await t.execute("c-git", { patch });
    expect((r.details as { ok: boolean }).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "calc.ts"), "utf8")).toContain("return a + b;");
    const diff = git(["diff", "--unified=1"]);
    expect(diff).toContain("+  return a + b;");
  });
});
