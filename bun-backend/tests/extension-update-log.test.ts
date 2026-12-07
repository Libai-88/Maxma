/**
 * tests/extension-update-log.test.ts — 自动更新结果落盘（services/extension-update-log.ts）。
 *
 * 落盘的目的只有一个：**更新了但没人知道**。所以测的重点是
 * 「该记的记下来、该读的读得回、已读位不会反过来吞掉新结果」。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  markUpdateLogSeen,
  readUpdateLog,
  recordUpdateRun,
} from "../src/services/extension-update-log";

let dataDir = "";
let prevDataDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-updlog-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
});

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("extension-update-log", () => {
  test("没有记录时读回 null", () => {
    expect(readUpdateLog()).toBeNull();
  });

  test("写入后能原样读回，seen 默认 false", () => {
    recordUpdateRun({
      checked: 3,
      available: [{ id: "a", from: "1.0.0", to: "1.0.1" }],
      updated: [{ id: "a", from: "1.0.0", to: "1.0.1" }],
      skipped: [],
      failed: [],
    });

    const log = readUpdateLog();
    expect(log).not.toBeNull();
    expect(log!.checked).toBe(3);
    expect(log!.updated).toEqual([{ id: "a", from: "1.0.0", to: "1.0.1" }]);
    expect(log!.seen).toBe(false);
    expect(typeof log!.at).toBe("string");
  });

  test("空跑（checked=0）不写记录", () => {
    recordUpdateRun({ checked: 0, available: [], updated: [], skipped: [], failed: [] });
    expect(readUpdateLog()).toBeNull();
  });

  test("标记已读后 seen=true", () => {
    recordUpdateRun({
      checked: 1,
      available: [],
      updated: [{ id: "a", from: "1.0.0", to: "1.0.1" }],
      skipped: [],
      failed: [],
    });
    markUpdateLogSeen();
    expect(readUpdateLog()!.seen).toBe(true);
  });

  test("新结果重置 seen（否则第二次更新不会提示）", () => {
    recordUpdateRun({
      checked: 1,
      available: [],
      updated: [{ id: "a", from: "1.0.0", to: "1.0.1" }],
      skipped: [],
      failed: [],
    });
    markUpdateLogSeen();
    expect(readUpdateLog()!.seen).toBe(true);

    recordUpdateRun({
      checked: 1,
      available: [],
      updated: [{ id: "a", from: "1.0.1", to: "1.0.2" }],
      skipped: [],
      failed: [],
    });
    expect(readUpdateLog()!.seen).toBe(false);
    expect(readUpdateLog()!.updated[0]!.to).toBe("1.0.2");
  });

  test("文件损坏时读回 null，不抛错", () => {
    const file = path.join(dataDir, "api", "data", "extension-auto-update-last.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{ not json");
    expect(readUpdateLog()).toBeNull();
  });

  test("结构不完整（缺 at）时读回 null", () => {
    const file = path.join(dataDir, "api", "data", "extension-auto-update-last.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ checked: 2 }));
    expect(readUpdateLog()).toBeNull();
  });

  test("markUpdateLogSeen 在没有记录时是 no-op", () => {
    expect(() => markUpdateLogSeen()).not.toThrow();
    expect(readUpdateLog()).toBeNull();
  });
});
