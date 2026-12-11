/**
 * 成品布局自检：`server.js` 旁边有 portable.flag 或 web/dist/index.html 时，
 * 打包资源根必须就是这个目录，而不是它的上一层。
 *
 * 为什么值得一条测试：用户绕过 MaxmaHere.bat 直接跑 server.js 时，旧实现的
 * 根会退到上一层，导致随包技能（.maxma/skills）与前端（web/dist）都“找不到”，
 * 表现为「文件都在，但读不到 skills、生成式 UI 不可用、页面 404」。
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { looksPackaged } from "../src/app-paths";

const made: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-packaged-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("looksPackaged", () => {
  test("识别便携布局：同级有 portable.flag", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "portable.flag"), "version=v0.0.0");
    expect(looksPackaged(dir)).toBe(true);
  });

  test("识别成品布局：同级有 web/dist/index.html", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "web", "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "web", "dist", "index.html"), "<html></html>");
    expect(looksPackaged(dir)).toBe(true);
  });

  test("开发布局不误判：既无 flag 也无前端产物", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    expect(looksPackaged(dir)).toBe(false);
  });

  test("目录不存在时返回 false 而不是抛错", () => {
    expect(looksPackaged(path.join(tmp(), "missing"))).toBe(false);
  });
});
