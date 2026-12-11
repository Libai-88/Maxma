/**
 * 随包技能必须"发现了就读得到"：只读根目录要允许 read、拒绝 write。
 * 真机曾出现 GenUI 技能出现在提示词里，但模型 read SKILL.md 被判 PATH_OUTSIDE_ROOT。
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PathPolicy } from "../src/kernel/path-policy";

const made: string[] = [];
function dir(name: string): string {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-policy-" + name + "-"));
  made.push(p);
  return p;
}
afterEach(() => {
  for (const p of made.splice(0)) fs.rmSync(p, { recursive: true, force: true });
});

describe("bundled skills read-only root", () => {
  test("readRoots 里的随包技能可读，但写仍受 roots 限制", () => {
    const workspace = dir("workspace");
    const skills = dir("skills");
    const skillFile = path.join(skills, "genui", "SKILL.md");
    fs.mkdirSync(path.dirname(skillFile), { recursive: true });
    fs.writeFileSync(skillFile, "# genui");

    const policy = new PathPolicy({
      cwd: workspace,
      roots: [workspace],
      readRoots: [workspace, skills],
    });

    expect(policy.check(skillFile, "read").allowed).toBe(true);
    expect(policy.check(skillFile, "write").allowed).toBe(false);
    expect(policy.check(path.join(workspace, "note.md"), "write").allowed).toBe(true);
  });
});
