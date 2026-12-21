/**
 * 表情选择：新增/删除 webp 后下一次调用立刻反映，不依赖目录 mtime（Windows 上会延迟落盘）。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { selectSticker } from "../src/routes/sticker-favorites";

let bundleRoot = "";
const previousBundleDir = process.env.MAXMA_BUNDLE_DIR;
const previousDataDir = process.env.MAXMA_DATA_DIR;

beforeEach(() => {
  bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-stickers-"));
  process.env.MAXMA_BUNDLE_DIR = bundleRoot;
  process.env.MAXMA_DATA_DIR = bundleRoot;
  fs.mkdirSync(path.join(bundleRoot, "config", "stickers", "happy"), { recursive: true });
});

afterEach(() => {
  if (previousBundleDir === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = previousBundleDir;
  if (previousDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = previousDataDir;
  fs.rmSync(bundleRoot, { recursive: true, force: true });
});

describe("表情选择", () => {
  test("空目录返回 null，不抛错", () => {
    expect(selectSticker("happy")).toBeNull();
    expect(selectSticker("missing")).toBeNull();
  });

  test("新增 webp 后能选中", () => {
    const dir = path.join(bundleRoot, "config", "stickers", "happy");
    expect(selectSticker("happy")).toBeNull();
    fs.writeFileSync(path.join(dir, "a.webp"), "x");
    expect(selectSticker("happy")).toBe("happy/a.webp");
    expect(selectSticker("happy")).toBe("happy/a.webp");
  });

  test("删除后回到 null", () => {
    const dir = path.join(bundleRoot, "config", "stickers", "happy");
    const file = path.join(dir, "a.webp");
    fs.writeFileSync(file, "x");
    expect(selectSticker("happy")).toBe("happy/a.webp");
    fs.rmSync(file);
    expect(selectSticker("happy")).toBeNull();
  });
});
