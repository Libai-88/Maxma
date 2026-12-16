import { describe, expect, test } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai";

import { applyRequestedThinking } from "../src/kernel/model";

function model(overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: "demo-model",
    name: "Demo Model",
    provider: "demo",
    baseUrl: "https://example.com/v1",
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_000,
    maxTokens: 4_096,
    ...overrides,
  } as Model<Api>;
}

describe("requested thinking", () => {
  test("Spark 选择任意档位时都不要求先改渠道配置", () => {
    const spark = model({
      id: "spark-x2.6",
      provider: "spark-direct",
      baseUrl: "https://maas-api.cn-huabei-1.xf-yun.com/v2",
    });

    for (const level of ["off", "low", "medium", "high"]) {
      const adapted = applyRequestedThinking(spark, level);
      expect(adapted).not.toBe(spark);
      expect(adapted.reasoning).toBe(true);
      expect(adapted.thinkingLevelMap?.off).toBe("none");
    }
  });

  test("Spark 已有 off 映射时复用原模型对象", () => {
    const spark = model({
      id: "spark-x2.6",
      provider: "spark-direct",
      reasoning: true,
      thinkingLevelMap: { off: "none" },
    });
    expect(applyRequestedThinking(spark, "high")).toBe(spark);
  });

  test("普通模型仅在用户选择开启档位时临时启用", () => {
    const plain = model();
    expect(applyRequestedThinking(plain, "off")).toBe(plain);
    const enabled = applyRequestedThinking(plain, "high");
    expect(enabled.reasoning).toBe(true);
    expect(enabled.thinkingLevelMap).toBe(plain.thinkingLevelMap);
  });

  test("未传档位时保持原样", () => {
    const plain = model();
    expect(applyRequestedThinking(plain, undefined)).toBe(plain);
  });
});
