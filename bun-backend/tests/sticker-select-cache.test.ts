/**
 * 表情选择缓存：目录 mtime 不变就复用「首个 webp」，新增/删除后下一次调用立刻反映。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { resetFirstStickerCache, selectSticker } from "../src/routes/sticker-favorites";

let bundleRoot = "";
const previousBundleDir = process.env.MAXMA_BUNDLE_DIR;
const previousDataDir = process.env.MAXMA_DATA_DIR;

beforeEach(() => {
  bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-stickers-"));
  process.env.MAXMA_BUNDLE_DIR = bundleRoot;
  process.env.MAXMA_DATA_DIR = bundleRoot;
  fs.mkdirSync(path.join(bundleRoot, "config", "stickers", "happy"), { recursive: true });
  resetFirstStickerCache();
});

afterEach(() => {
  if (previousBundleDir === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = previousBundleDir;
  if (previousDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = previousDataDir;
  resetFirstStickerCache();
  fs.rmSync(bundleRoot, { recursive: true, force: true });
});

describe("表情选择缓存", () => {
  test("空目录返回 null，不抛错", () => {
    expect(selectSticker("happy")).toBeNull();
    expect(selectSticker("missing")).toBeNull();
  });

  test("新增 webp 后能选中", async () => {
    expect(selectSticker("happy")).toBeNull();
    fs.writeFileSync(path.join(bundleRoot, "config", "stickers", "happy", "a.webp"), "x");
    await Bun.sleep(20);
    expect(selectSticker("happy")).toBe("happy/a.webp");
    expect(selectSticker("happy")).toBe("happy/a.webp");
  });

  test("删除后回到 null", async () => {
    const file = path.join(bundleRoot, "config", "stickers", "happy", "a.webp");
    fs.writeFileSync(file, "x");
    await Bun.sleep(20);
    expect(selectSticker("happy")).toBe("happy/a.webp");
    fs.rmSync(file);
    await Bun.sleep(20);
    expect(selectSticker("happy")).toBeNull();
  });
});
