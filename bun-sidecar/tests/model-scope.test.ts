/**
 * R5：模型范围（enabledModels / scoped models）回归。
 *
 * 这里只测纯内核能力：catalog 是否把同渠道的**全部**模型注册进 runtime，
 * 以及 pi 官方 resolver 是否按 `provider/model` 精确命中。RPC/HTTP 形状由
 * engine-boundary 与真实接口验收覆盖。
 */

import { describe, expect, test } from "bun:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

import { registerMaxmaModelCatalog, resolveMaxmaModelScope } from "../src/kernel/model";

describe("R5 model scope", () => {
  test("catalog registers all models of one provider and resolver returns them", async () => {
    const runtime = await ModelRuntime.create();
    await registerMaxmaModelCatalog(runtime, [{
      provider: "r5-demo",
      name: "R5 Demo",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "test-key",
      providerType: "openai-completions",
      models: ["alpha", "beta"],
      contextWindow: 16_000,
      maxTokens: 1_024,
    }]);

    const result = await resolveMaxmaModelScope(
      ["r5-demo/alpha", "r5-demo/beta"],
      runtime,
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.scopedModels.map((entry) => `${entry.model.provider}/${entry.model.id}`))
      .toEqual(["r5-demo/alpha", "r5-demo/beta"]);
  });

  test("visionModels 按模型覆盖渠道级 supportsVision", async () => {
    const runtime = await ModelRuntime.create();
    await registerMaxmaModelCatalog(runtime, [{
      provider: "r5-vision",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "test-key",
      providerType: "openai-completions",
      models: ["text-model", "vision-model"],
      supportsVision: false,
      visionModels: ["vision-model"],
    }]);

    expect(runtime.getModel("r5-vision", "text-model")?.input).toEqual(["text"]);
    expect(runtime.getModel("r5-vision", "vision-model")?.input).toEqual(["text", "image"]);
  });

  test("empty scope means unrestricted, and a non-matching pattern is diagnosed", async () => {
    const runtime = await ModelRuntime.create();
    await registerMaxmaModelCatalog(runtime, [{
      provider: "r5-demo",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "test-key",
      providerType: "openai-completions",
      models: ["alpha"],
    }]);

    const unrestricted = await resolveMaxmaModelScope([], runtime);
    expect(unrestricted.scopedModels).toEqual([]);
    expect(unrestricted.diagnostics).toEqual([]);

    const missing = await resolveMaxmaModelScope(["r5-demo/missing"], runtime);
    expect(missing.scopedModels).toEqual([]);
    expect(missing.diagnostics.some((diagnostic) => diagnostic.code === "no-match")).toBe(true);
  });

  test("free lane gets a sentinel credential so scope sees its models", async () => {
    const runtime = await ModelRuntime.create();
    await registerMaxmaModelCatalog(runtime, [{
      provider: "opencode-zen",
      baseUrl: "https://opencode.ai/inference/v1",
      providerType: "openai",
      models: ["mimo-v2.6-flash-free", "nemotron-3.5-lightning-free"],
    }]);

    const result = await resolveMaxmaModelScope([
      "opencode-zen/mimo-v2.6-flash-free",
      "opencode-zen/nemotron-3.5-lightning-free",
    ], runtime);

    expect(result.diagnostics).toEqual([]);
    expect(result.scopedModels.map((entry) => `${entry.model.provider}/${entry.model.id}`))
      .toEqual(["opencode-zen/mimo-v2.6-flash-free", "opencode-zen/nemotron-3.5-lightning-free"]);
  });
});
