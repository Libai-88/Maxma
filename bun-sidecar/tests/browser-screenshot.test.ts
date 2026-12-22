import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { saveScreenshotData } from "../src/tools/browser";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-shot-"));
  dirs.push(dir);
  return dir;
}

describe("browser screenshot saving", () => {
  test("保存 base64 PNG 到工作区并拒绝越界路径", () => {
    const dir = tempDir();
    const base64 = Buffer.from([1, 2, 3, 4]).toString("base64");
    const target = path.join("deck-assets", "ref-1.png");
    const saved = saveScreenshotData(base64, target, { cwd: dir });
    expect(saved.startsWith(dir)).toBe(true);
    expect(fs.readFileSync(saved).equals(Buffer.from([1, 2, 3, 4]))).toBe(true);

    const outside = path.join(os.tmpdir(), "maxma-shot-outside.png");
    expect(() => saveScreenshotData(base64, outside, { cwd: dir })).toThrow(/路径被拒绝/);
    expect(fs.existsSync(outside)).toBe(false);
  });

  test("接受带 data URL 前缀的数据", () => {
    const dir = tempDir();
    const base64 = Buffer.from([9, 8, 7]).toString("base64");
    const saved = saveScreenshotData(`data:image/png;base64,${base64}`, "shot.png", { cwd: dir });
    expect(fs.readFileSync(saved).equals(Buffer.from([9, 8, 7]))).toBe(true);
  });
});
