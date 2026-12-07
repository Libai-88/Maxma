/**
 * tests/plugin-models.test.ts — 插件模型注册器插槽（kernel/plugin-models.ts）。
 *
 * 为什么补：`plugin-models.ts` 挂在覆盖率 DEBT 名单（下限 57%），覆盖完全靠
 * `kernel/model.ts` 的解析分支间接带出来。间接覆盖对平台敏感：Windows 58.82%、
 * ubuntu CI 46.67%，跌破下限。
 *
 * 这个模块本身只有三件事，直接测最省事：
 * 1. 注册器能装上、能卸掉；
 * 2. 多个注册器按顺序尝试，第一个返回 true 就停；
 * 3. **单个注册器抛错不传染**——插件炸了不该让内建 provider 的模型解析失败。
 */

import { beforeEach, describe, expect, test } from "bun:test";

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

import { registerPluginProviderOn, registerPluginProviderRegistrar } from "../src/kernel/plugin-models";

/** 注册器只用到 runtime 的引用透传，单测里给个占位即可。 */
const runtime = {} as ModelRuntime;

describe("registerPluginProviderOn", () => {
  const disposers: Array<() => void> = [];
  beforeEach(() => {
    // 每个用例开始前清空已装的注册器（模块级 Set，跨用例会累积）
    while (disposers.length) disposers.pop()!();
  });

  test("没有注册器时返回 false（插件模型只是「不存在」）", async () => {
    await expect(registerPluginProviderOn(runtime, "plugin-route", "m1")).resolves.toBe(false);
  });

  test("注册器接管时返回 true", async () => {
    disposers.push(registerPluginProviderRegistrar(() => true));
    await expect(registerPluginProviderOn(runtime, "plugin-route", "m1")).resolves.toBe(true);
  });

  test("注册器不接管时返回 false", async () => {
    disposers.push(registerPluginProviderRegistrar(() => false));
    await expect(registerPluginProviderOn(runtime, "plugin-route", "m1")).resolves.toBe(false);
  });

  test("第一个返回 true 的注册器终止后续尝试", async () => {
    const calls: string[] = [];
    disposers.push(
      registerPluginProviderRegistrar(() => {
        calls.push("first");
        return false;
      }),
    );
    disposers.push(
      registerPluginProviderRegistrar(() => {
        calls.push("second");
        return true;
      }),
    );
    disposers.push(
      registerPluginProviderRegistrar(() => {
        calls.push("third");
        return true;
      }),
    );

    await expect(registerPluginProviderOn(runtime, "p", "m")).resolves.toBe(true);
    expect(calls).toEqual(["first", "second"]);
  });

  test("异步注册器被 await", async () => {
    disposers.push(registerPluginProviderRegistrar(async () => true));
    await expect(registerPluginProviderOn(runtime, "p", "m")).resolves.toBe(true);
  });

  test("单个注册器抛错只记日志并继续下一个", async () => {
    const calls: string[] = [];
    disposers.push(
      registerPluginProviderRegistrar(() => {
        calls.push("boom");
        throw new Error("registrar exploded");
      }),
    );
    disposers.push(
      registerPluginProviderRegistrar(() => {
        calls.push("ok");
        return true;
      }),
    );

    // 关键：不 reject，而是继续尝试后面的注册器
    await expect(registerPluginProviderOn(runtime, "p", "m")).resolves.toBe(true);
    expect(calls).toEqual(["boom", "ok"]);
  });

  test("卸载函数把注册器摘掉", async () => {
    const dispose = registerPluginProviderRegistrar(() => true);
    await expect(registerPluginProviderOn(runtime, "p", "m")).resolves.toBe(true);
    dispose();
    await expect(registerPluginProviderOn(runtime, "p", "m")).resolves.toBe(false);
  });

  test("重复卸载是幂等的", () => {
    const dispose = registerPluginProviderRegistrar(() => true);
    expect(() => {
      dispose();
      dispose();
    }).not.toThrow();
  });

  test("透传 provider / modelId 给注册器", async () => {
    let seen: [string, string] | null = null;
    disposers.push(
      registerPluginProviderRegistrar((_rt, provider, modelId) => {
        seen = [provider, modelId];
        return true;
      }),
    );
    await registerPluginProviderOn(runtime, "jet-hub", "group/never-stuck");
    expect(seen).toEqual(["jet-hub", "group/never-stuck"]);
  });
});
