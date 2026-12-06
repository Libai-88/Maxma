/**
 * tests/magpie.test.ts — Magpie 网关渠道的契约。
 *
 * 重点锁住两条「弄错了会静默坏掉」的行为：
 * 1. **不可达时不清空现有模型**：用户只是关掉 magpie 去做别的事，
 *    清空会让下次启动的渠道选择器变成空的（与 zen 的「离线也注兜底」相反）。
 * 2. **模型 id 原样透传**：magpie 的 id 形如 `auto/deepseek-v4.1-flash`、
 *    `group/never-stuck`，它就是 magpie 侧的唯一寻址键；任何重写都会让路由失配。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  ensureMagpieProvider,
  fetchMagpieModels,
  probeMagpie,
  syncMagpieModels,
} from "../src/services/magpie";
import { BunYamlSafeParse, writeYamlAtomic } from "../src/yaml-store";

let dataDir = "";
let prevDataDir: string | undefined;
let prevBundleDir: string | undefined;
let originalFetch: typeof fetch;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-magpie-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  prevBundleDir = process.env.MAXMA_BUNDLE_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  if (prevBundleDir === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = prevBundleDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** providers.yaml 的真实序列化格式是 YAML（writeYamlAtomic），不是 JSON。 */
function providersFile(): string {
  return path.join(dataDir, "api", "data", "providers.yaml");
}

function writeProvidersYaml(entries: unknown[]) {
  writeYamlAtomic(providersFile(), { providers: entries });
}

function readProvidersYaml(): { providers: Array<Record<string, unknown>> } {
  const parsed = BunYamlSafeParse(fs.readFileSync(providersFile(), "utf8"));
  return parsed as { providers: Array<Record<string, unknown>> };
}

describe("magpie provider", () => {
  test("probe 认 magpie 的身份探针，别的东西一律不算", async () => {

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ name: "magpie", version: "0.1.0" }))) as unknown as typeof fetch;
    expect(await probeMagpie()).toBe(true);

    // 同名服务不是 magpie 时要拒绝：否则会把任意本地服务当渠道注入。
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ name: "ollama" }))) as unknown as typeof fetch;
    expect(await probeMagpie()).toBe(false);

    // 连接失败不能抛，只能返回 false。
    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await probeMagpie()).toBe(false);
  });

  test("模型 id 原样透传，并带出 context_window 与 reasoning", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({
        data: [
          { id: "group/never-stuck", display_name: "永不卡住", context_window: 1048576, max_output_tokens: 524288, reasoning: true },
          { id: "auto/deepseek-v4.1-flash", display_name: "DeepSeek V4.1 Flash", context_window: 1048576, reasoning: true },
          // 重复 id 只留一条
          { id: "auto/deepseek-v4.1-flash", display_name: "dup" },
        ],
      }))) as unknown as typeof fetch;

    const models = await fetchMagpieModels();
    expect(models.map((m) => m.id)).toEqual(["group/never-stuck", "auto/deepseek-v4.1-flash"]);
    expect(models[0]!.contextWindow).toBe(1048576);
    expect(models[0]!.reasoning).toBe(true);
  });

  test("magpie 不可达时同步失败但**保留**现有模型", async () => {
    writeProvidersYaml([
      {
        id: "magpie",
        provider_type: "openai",
        label: "Magpie 网关",
        base_url: "http://127.0.0.1:3425/v1",
        models: ["auto/deepseek-v4.1-flash", "group/never-stuck"],
        enabled: true,
      },
    ]);

    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const result = await syncMagpieModels();
    expect(result.synced).toBe(false);
    // 关键：列表没被清空
    expect(result.models).toEqual(["auto/deepseek-v4.1-flash", "group/never-stuck"]);
    expect(readProvidersYaml().providers[0]!.models).toEqual([
      "auto/deepseek-v4.1-flash",
      "group/never-stuck",
    ]);
  });

  test("同步成功时写入 models 与 model_meta", async () => {
    writeProvidersYaml([
      {
        id: "magpie",
        provider_type: "openai",
        label: "Magpie 网关",
        base_url: "http://127.0.0.1:3425/v1",
        models: [],
        enabled: true,
      },
    ]);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({
        data: [{ id: "auto/gpt-6.1-sol", display_name: "GPT 6.1 Sol", context_window: 272000, reasoning: true }],
      }))) as unknown as typeof fetch;

    const result = await syncMagpieModels();
    expect(result.synced).toBe(true);
    expect(result.models).toEqual(["auto/gpt-6.1-sol"]);

    const persisted = readProvidersYaml().providers[0]!;
    expect(persisted.models).toEqual(["auto/gpt-6.1-sol"]);
    const meta = persisted.model_meta as Record<string, Record<string, unknown>>;
    expect(meta["auto/gpt-6.1-sol"]!.context_window).toBe(272000);
    expect(meta["auto/gpt-6.1-sol"]!.reasoning).toBe(true);
  });

  test("magpie 没跑时不注入渠道，避免给出选中必报错的空条目", async () => {
    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const provider = await ensureMagpieProvider();
    expect(provider).toBeNull();
    // providers.yaml 未被创建或未被写入 magpie
    if (fs.existsSync(providersFile())) {
      expect(readProvidersYaml().providers.some((p) => p.id === "magpie")).toBe(false);
    }
  });

  test("已存在的 magpie 条目不被覆盖（用户可能改过端口）", async () => {
    writeProvidersYaml([
      {
        id: "magpie",
        provider_type: "openai",
        label: "我的 Magpie",
        base_url: "http://127.0.0.1:9999/v1",
        models: ["x/y"],
        enabled: true,
      },
    ]);
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ name: "magpie" }))) as unknown as typeof fetch;

    const provider = await ensureMagpieProvider();
    expect(provider).not.toBeNull();
    const persisted = readProvidersYaml().providers.find((p) => p.id === "magpie")!;
    expect(persisted.base_url).toBe("http://127.0.0.1:9999/v1");
    expect(persisted.label).toBe("我的 Magpie");
  });
});
