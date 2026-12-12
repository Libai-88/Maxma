/**
 * tests/extension-auto-update.test.ts — 自动更新（services/extension-auto-update.ts）。
 *
 * 这一层最要紧的不是「能更新」，而是**不会在用户没同意时更新**。
 * 所以测试的重点是「关掉时什么都不做」与「范围外的版本不碰」。
 *
 * 更新会替换磁盘上的可执行代码，误触发的代价远高于漏更新。
 */

import { afterEach, beforeEach, describe, expect, test, jest } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { isWithinScope, runAutoUpdate, scheduleAutoUpdate, type AutoUpdateCandidate } from "../src/services/extension-auto-update";

// 这一组用例里有多个走「真更新」分支，runAutoUpdate 会把结果写进
// <data>/api/data/extension-auto-update-last.json。不隔离的话会写进仓库的
// api/data（全量测试后 git status 多一个改动文件）。
let testDataDir = "";
let prevDataDir: string | undefined;

beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-au-test-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = testDataDir;
});

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

const OFF = {
  check_on_startup: false,
  auto_update: false,
  auto_update_scope: "patch" as const,
  check_interval_minutes: 0,
};

const ON_PATCH = { ...OFF, auto_update: true };
const ON_ALL = { ...OFF, auto_update: true, auto_update_scope: "all" as const };

function candidate(over: Partial<AutoUpdateCandidate>): AutoUpdateCandidate {
  return {
    id: "demo",
    version: "1.0.1",
    installed: true,
    installed_version: "1.0.0",
    update_available: true,
    ...over,
  };
}

describe("默认关闭：更新权在用户手上", () => {
  test("auto_update 关闭时，连 list 都不调用", async () => {
    let listed = 0;
    const outcome = await runAutoUpdate({
      list: async () => {
        listed++;
        return [candidate({})];
      },
      update: async () => {},
      settings: OFF,
    });
    // 关掉的开关不该在后台发网络请求——那也是一种偷偷摸摸。
    expect(listed).toBe(0);
    expect(outcome.checked).toBe(0);
    expect(outcome.updated).toEqual([]);
  });

  test("auto_update 关闭时即使有可用更新也不更新", async () => {
    let updated = 0;
    const outcome = await runAutoUpdate({
      list: async () => [candidate({})],
      update: async () => {
        updated++;
      },
      settings: OFF,
    });
    expect(updated).toBe(0);
    expect(outcome.updated).toEqual([]);
  });
});

describe("开启后按范围更新", () => {
  test("patch 范围内自动更新", async () => {
    const done: string[] = [];
    const outcome = await runAutoUpdate({
      list: async () => [candidate({ version: "1.0.1", installed_version: "1.0.0" })],
      update: async (id) => void done.push(id),
      settings: ON_PATCH,
    });
    expect(done).toEqual(["demo"]);
    expect(outcome.updated).toEqual([{ id: "demo", from: "1.0.0", to: "1.0.1" }]);
  });

  test("patch 模式下 minor 变化被跳过", async () => {
    const done: string[] = [];
    const outcome = await runAutoUpdate({
      list: async () => [candidate({ version: "1.1.0", installed_version: "1.0.0" })],
      update: async (id) => void done.push(id),
      settings: ON_PATCH,
    });
    expect(done).toEqual([]);
    expect(outcome.skipped[0]!.reason).toContain("超出自动更新范围");
  });

  test("all 模式下 minor 变化也更新", async () => {
    const done: string[] = [];
    await runAutoUpdate({
      list: async () => [candidate({ version: "1.1.0", installed_version: "1.0.0" })],
      update: async (id) => void done.push(id),
      settings: ON_ALL,
    });
    expect(done).toEqual(["demo"]);
  });

  test("版本号没变但摘要变了 → 跳过（不静默替换同一版本号的内容）", async () => {
    const done: string[] = [];
    const outcome = await runAutoUpdate({
      list: async () => [
        candidate({ version: "1.0.0", installed_version: "1.0.0", digest_changed: true }),
      ],
      update: async (id) => void done.push(id),
      settings: ON_ALL,
    });
    expect(done).toEqual([]);
    expect(outcome.skipped[0]!.reason).toContain("版本号未变");
  });

  test("未安装的条目不碰", async () => {
    const done: string[] = [];
    await runAutoUpdate({
      list: async () => [candidate({ installed: false, installed_version: null })],
      update: async (id) => void done.push(id),
      settings: ON_ALL,
    });
    expect(done).toEqual([]);
  });

  test("没有可用更新时不调用 update", async () => {
    let updated = 0;
    await runAutoUpdate({
      list: async () => [candidate({ update_available: false })],
      update: async () => {
        updated++;
      },
      settings: ON_ALL,
    });
    expect(updated).toBe(0);
  });
});

describe("失败不传染", () => {
  test("一个扩展更新失败，其它照常更新", async () => {
    const done: string[] = [];
    const outcome = await runAutoUpdate({
      list: async () => [
        candidate({ id: "bad", version: "1.0.1" }),
        candidate({ id: "good", version: "1.0.2" }),
      ],
      update: async (id) => {
        if (id === "bad") throw new Error("依赖缺失");
        done.push(id);
      },
      settings: ON_ALL,
    });
    expect(done).toEqual(["good"]);
    expect(outcome.failed).toHaveLength(1);
    expect(outcome.failed[0]!.id).toBe("bad");
    expect(outcome.updated.map((u) => u.id)).toEqual(["good"]);
  });

  test("全部失败也不抛异常（调用方只记日志）", async () => {
    await expect(
      runAutoUpdate({
        list: async () => [candidate({})],
        update: async () => {
          throw new Error("boom");
        },
        settings: ON_ALL,
      }),
    ).resolves.toBeDefined();
  });
});

describe("isWithinScope", () => {
  test("patch 模式：同主次版本、补丁更大才允许", () => {
    expect(isWithinScope("1.0.0", "1.0.1", "patch")).toBe(true);
    expect(isWithinScope("1.0.0", "1.0.9", "patch")).toBe(true);
    expect(isWithinScope("1.0.1", "1.0.0", "patch")).toBe(false);
    expect(isWithinScope("1.0.0", "1.1.0", "patch")).toBe(false);
    expect(isWithinScope("1.0.0", "2.0.0", "patch")).toBe(false);
  });

  test("0.x 下 minor 变化不算补丁更新（语义化版本里 0.x 的 minor 是破坏性的）", () => {
    expect(isWithinScope("0.1.0", "0.1.1", "patch")).toBe(true);
    expect(isWithinScope("0.1.0", "0.2.0", "patch")).toBe(false);
  });

  test("all 模式任何前进都允许", () => {
    expect(isWithinScope("1.0.0", "2.0.0", "all")).toBe(true);
    expect(isWithinScope("0.1.0", "0.2.0", "all")).toBe(true);
  });

  test("相同版本不算更新", () => {
    expect(isWithinScope("1.0.0", "1.0.0", "patch")).toBe(false);
    expect(isWithinScope("1.0.0", "1.0.0", "all")).toBe(false);
  });

  test("段数不足按 0 补齐", () => {
    expect(isWithinScope("1.0", "1.0.1", "patch")).toBe(true);
    expect(isWithinScope("1", "1.0.1", "patch")).toBe(true);
  });
});

describe("check_on_startup 与 auto_update 分开", () => {
  test("只开检查：列出可更新项但不安装", async () => {
    let updated = 0;
    const outcome = await runAutoUpdate({
      settings: { check_on_startup: true, auto_update: false, auto_update_scope: "patch", check_interval_minutes: 0 },
      list: async () => [
        { id: "a", version: "1.0.1", installed: true, installed_version: "1.0.0", update_available: true },
        { id: "b", version: "2.0.0", installed: true, installed_version: "1.0.0", update_available: true },
      ],
      update: async () => { updated++; },
    });
    expect(outcome.checked).toBe(2);
    expect(outcome.available.length).toBe(2);
    expect(outcome.updated.length).toBe(0);
    expect(updated).toBe(0);
  });

  test("两个开关都关：不检查、不发请求", async () => {
    let listed = 0;
    const outcome = await runAutoUpdate({
      settings: { check_on_startup: false, auto_update: false, auto_update_scope: "patch", check_interval_minutes: 0 },
      list: async () => { listed++; return []; },
      update: async () => {},
    });
    expect(listed).toBe(0);
    expect(outcome.checked).toBe(0);
    expect(outcome.available.length).toBe(0);
  });

  test("开自动更新：既报告也安装", async () => {
    const done: string[] = [];
    const outcome = await runAutoUpdate({
      settings: { check_on_startup: false, auto_update: true, auto_update_scope: "patch", check_interval_minutes: 0 },
      list: async () => [
        { id: "a", version: "1.0.1", installed: true, installed_version: "1.0.0", update_available: true },
      ],
      update: async (id) => { done.push(id); },
    });
    expect(outcome.available.length).toBe(1);
    expect(outcome.updated.length).toBe(1);
    expect(done).toEqual(["a"]);
  });
});

describe("scheduleAutoUpdate", () => {
  function withSettings(check: boolean): { dir: string; restore: () => void } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-au-"));
    const prev = process.env.MAXMA_DATA_DIR;
    process.env.MAXMA_DATA_DIR = dir;
    fs.mkdirSync(path.join(dir, "api", "data"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "api", "data", "panel_configs.json"),
      JSON.stringify({ extension_updates: { check_on_startup: check, auto_update: false } }),
    );
    return {
      dir,
      restore: () => {
        if (prev === undefined) delete process.env.MAXMA_DATA_DIR;
        else process.env.MAXMA_DATA_DIR = prev;
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  test("stop 之后启动检查不再触发", async () => {
    const ctx = withSettings(true);
    jest.useFakeTimers();
    try {
      let listed = 0;
      const handle = scheduleAutoUpdate({
        list: async () => { listed++; return []; },
        update: async () => {},
      });
      handle.stop();
      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(listed).toBe(0);
    } finally {
      jest.useRealTimers();
      ctx.restore();
    }
  });

  test("未 stop 时启动检查会触发（证明上一例的 0 不是假绿）", async () => {
    const ctx = withSettings(true);
    jest.useFakeTimers();
    try {
      let listed = 0;
      const handle = scheduleAutoUpdate({
        list: async () => { listed++; return []; },
        update: async () => {},
      });
      jest.advanceTimersByTime(10_500);
      await Promise.resolve();
      handle.stop();
      expect(listed).toBe(1);
    } finally {
      jest.useRealTimers();
      ctx.restore();
    }
  });

  test("stop 幂等", () => {
    const ctx = withSettings(false);
    jest.useFakeTimers();
    try {
      const handle = scheduleAutoUpdate({ list: async () => [], update: async () => {} });
      handle.stop();
      expect(() => handle.stop()).not.toThrow();
    } finally {
      jest.useRealTimers();
      ctx.restore();
    }
  });
});

describe("runAutoUpdate 落盘", () => {
  test("检查过就写记录，界面能读到 updated", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-au-log-"));
    const prev = process.env.MAXMA_DATA_DIR;
    process.env.MAXMA_DATA_DIR = dir;
    try {
      await runAutoUpdate({
        settings: { check_on_startup: false, auto_update: true, auto_update_scope: "patch", check_interval_minutes: 0 },
        list: async () => [
          { id: "x", version: "1.0.1", installed: true, installed_version: "1.0.0", update_available: true },
        ],
        update: async () => {},
      });
      const { readUpdateLog } = await import("../src/services/extension-update-log");
      const log = readUpdateLog();
      expect(log).not.toBeNull();
      expect(log!.checked).toBe(1);
      expect(log!.updated).toEqual([{ id: "x", from: "1.0.0", to: "1.0.1" }]);
      expect(log!.seen).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.MAXMA_DATA_DIR;
      else process.env.MAXMA_DATA_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("两个开关都关时不落盘", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-au-log-"));
    const prev = process.env.MAXMA_DATA_DIR;
    process.env.MAXMA_DATA_DIR = dir;
    try {
      await runAutoUpdate({
        settings: { check_on_startup: false, auto_update: false, auto_update_scope: "patch", check_interval_minutes: 0 },
        list: async () => [],
        update: async () => {},
      });
      const { readUpdateLog } = await import("../src/services/extension-update-log");
      expect(readUpdateLog()).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.MAXMA_DATA_DIR;
      else process.env.MAXMA_DATA_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});