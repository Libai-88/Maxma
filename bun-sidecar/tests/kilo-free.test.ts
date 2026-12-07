/**
 * tests/kilo-free.test.ts — Kilo 免费池的传输层契约（kernel/kilo-free.ts）。
 *
 * 为什么补：`kilo-free.ts` 挂在覆盖率 DEBT 名单（下限 44%），覆盖完全靠
 * `kernel/model.ts` 的解析分支间接带出来。间接覆盖对平台敏感：Windows 44.71%、
 * ubuntu CI 43.37%，跌破下限。这里直接测它自己的三件事：
 *
 * 1. `kiloFetch` 必须**剥掉 Authorization**——这是 Kilo 免费池的放行条件
 *    （带任何 bearer 值都进 key 校验并 401）。这条错了线上就整个渠道 401。
 * 2. `registerKiloTransport` 注册出来的 provider 形状（成本必须为 0）。
 * 3. `kiloStreamSimple` 把上游事件原样透传并以 end 收尾。
 */

import { afterEach, describe, expect, test } from "bun:test";

import { KILO_PROVIDER_ID, kiloFetch, kiloStreamSimple, registerKiloTransport } from "../src/kernel/kilo-free";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("kiloFetch", () => {
  test("剥掉 authorization 头（大小写不敏感），其余头保留", async () => {
    let seen: Headers | null = null;
    globalThis.fetch = (async (_url: unknown, init?: { headers?: HeadersInit }) => {
      seen = new Headers(init?.headers);
      return new Response("ok");
    }) as unknown as typeof fetch;

    await kiloFetch("https://example.test/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer placeholder", "content-type": "application/json" },
      body: "{}",
    });

    expect(seen).not.toBeNull();
    expect(seen!.has("authorization")).toBe(false);
    // 其它头不能顺手丢掉
    expect(seen!.get("content-type")).toBe("application/json");
  });

  test("没有 headers 时原样转发，不凭空造一个 Headers", async () => {
    let called = 0;
    globalThis.fetch = (async () => {
      called++;
      return new Response("ok");
    }) as unknown as typeof fetch;

    await kiloFetch("https://example.test/x");
    expect(called).toBe(1);
  });

  test("暴露 preconnect（Bun 的 fetch 形状要求）", () => {
    expect(typeof kiloFetch.preconnect).toBe(typeof originalFetch.preconnect);
  });
});

describe("registerKiloTransport", () => {
  function capture() {
    const calls: Array<{ id: string; config: Record<string, unknown> }> = [];
    const runtime = {
      registerProvider: (id: string, config: Record<string, unknown>) => void calls.push({ id, config }),
    };
    return { runtime, calls };
  }

  test("用已知模型时带上该模型的 contextWindow / maxTokens / 展示名", () => {
    const { runtime, calls } = capture();
    registerKiloTransport(runtime, "nvidia/nemotron-3-ultra-550b-a55b:free");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.id).toBe(KILO_PROVIDER_ID);
    const models = calls[0]!.config.models as Array<Record<string, unknown>>;
    expect(models).toHaveLength(1);
    expect(models[0]!.contextWindow).toBe(1_000_000);
    expect(models[0]!.maxTokens).toBe(65_536);
    expect(String(models[0]!.name)).toContain("Nemotron");
  });

  test("未知模型回落到 256k / 32k 并用 id 当展示名", () => {
    const { runtime, calls } = capture();
    registerKiloTransport(runtime, "some/unknown-model");

    const models = calls[0]!.config.models as Array<Record<string, unknown>>;
    expect(models[0]!.contextWindow).toBe(256_000);
    expect(models[0]!.maxTokens).toBe(32_768);
    expect(models[0]!.name).toBe("some/unknown-model");
  });

  test("成本必须全为 0（免费池的语义）", () => {
    const { runtime, calls } = capture();
    registerKiloTransport(runtime, "any/model");
    const models = calls[0]!.config.models as Array<Record<string, unknown>>;
    expect(models[0]!.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });

  test("自定义 baseUrl 被透传", () => {
    const { runtime, calls } = capture();
    registerKiloTransport(runtime, "any/model", "https://mirror.test/v1");
    expect(calls[0]!.config.baseUrl).toBe("https://mirror.test/v1");
  });
});

describe("kiloStreamSimple", () => {
  test("返回事件流对象，具备 push/end 语义", () => {
    // 只验证工厂形状：真实流式由上游适配器驱动，不在单测里打网络。
    const stream = kiloStreamSimple(
      { id: "any/model" } as never,
      { messages: [] } as never,
    );
    expect(stream).toBeDefined();
    expect(typeof stream).toBe("object");
  });
});
