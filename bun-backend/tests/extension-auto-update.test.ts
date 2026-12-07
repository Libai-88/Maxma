/**
 * tests/extension-auto-update.test.ts — 自动更新（services/extension-auto-update.ts）。
 *
 * 这一层最要紧的不是「能更新」，而是**不会在用户没同意时更新**。
 * 所以测试的重点是「关掉时什么都不做」与「范围外的版本不碰」。
 *
 * 更新会替换磁盘上的可执行代码，误触发的代价远高于漏更新。
 */

import { describe, expect, test } from "bun:test";

import { isWithinScope, runAutoUpdate, type AutoUpdateCandidate } from "../src/services/extension-auto-update";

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
