import { describe, expect, test } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { createNextPrompts, fallbackSuggestions } from "../src/plugins/next-prompt";

/**
 * 下一轮提示建议：解析器是这里最容易出错的地方（真机就遇到过模型不按 JSON 回）。
 * 用假 runtime 把"模型输出长什么样"固定下来，不依赖网络。
 */

const MODEL = { provider: "spark-direct", id: "spark-x2.6" } as unknown as Model<Api>;

function fakeRuntime(text: string) {
  return {
    completeSimple: async () => ({
      role: "assistant" as const,
      content: [{ type: "text" as const, text }],
      api: "openai-completions",
      provider: "spark-direct",
      model: "spark-x2.6",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      stopReason: "stop" as const,
      timestamp: Date.now(),
    }),
  };
}

function throwingRuntime() {
  return {
    completeSimple: async () => {
      throw new Error("上游 429");
    },
  };
}

const INPUT = { question: "怎么把这个页面改成暖色", answer: "改了 12 个 CSS 变量。" };

describe("next prompt suggestions", () => {
  test("合法 JSON：三条都洗干净并标记 source=model", async () => {
    const runtime = fakeRuntime('{"suggestions":["1. 把它写成一个主题包","暗色模式也一起改了吗","「再调一下对比度」"]}');
    const result = await createNextPrompts(INPUT, MODEL, runtime as never);
    expect(result.source).toBe("model");
    expect(result.suggestions).toEqual(["把它写成一个主题包", "暗色模式也一起改了吗", "再调一下对比度"]);
  });

  test("模型不按 JSON、直接给三行纯文本：行切分兜底仍算模型结果", async () => {
    const runtime = fakeRuntime("把它写成一个主题包\n暗色模式也一起改了吗\n再调一下对比度");
    const result = await createNextPrompts(INPUT, MODEL, runtime as never);
    expect(result.source).toBe("model");
    expect(result.suggestions).toHaveLength(3);
    expect(result.suggestions[0]).toBe("把它写成一个主题包");
  });

  test("行切分不会把过渡句塞进输入框", async () => {
    const runtime = fakeRuntime("好的，以下三条建议：\n把它写成一个主题包\n暗色模式也一起改了吗");
    const result = await createNextPrompts(INPUT, MODEL, runtime as never);
    expect(result.source).toBe("model");
    expect(result.suggestions).not.toContain("好的，以下三条建议：");
  });

  test("助手推销口吻被拒：不足两条就落兜底模板", async () => {
    const runtime = fakeRuntime('{"suggestions":["需要我帮你继续改吗","我还可以顺手把暗色模式也调了"]}');
    const result = await createNextPrompts(INPUT, MODEL, runtime as never);
    expect(result.source).toBe("fallback");
    expect(result.suggestions.length).toBe(3);
  });

  test("模型抛错不冒泡：返回兜底且按问题类型选模板", async () => {
    const result = await createNextPrompts(INPUT, MODEL, throwingRuntime() as never);
    expect(result.source).toBe("fallback");
    expect(result.suggestions).toHaveLength(3);
  });

  test("上游不响应取消时，预算到期仍按时回落模板", async () => {
    let signal: AbortSignal | undefined;
    const hangingRuntime = {
      completeSimple: (_model: unknown, _context: unknown, options?: { signal?: AbortSignal }) => {
        signal = options?.signal;
        return new Promise(() => {});
      },
    };
    const startedAt = Date.now();
    const result = await createNextPrompts(INPUT, MODEL, hangingRuntime as never, 25);
    expect(result.source).toBe("fallback");
    expect(result.suggestions).toHaveLength(3);
    expect(signal?.aborted).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  test("兜底模板按问题类型分流：解释类 / 操作类 / 通用", () => {
    expect(fallbackSuggestions("为什么会有缓存穿透")).toContain("举个具体例子");
    expect(fallbackSuggestions("帮我跑一下这个脚本")).toContain("再跑一遍看结果");
    expect(fallbackSuggestions("聊聊今天的进度")).toContain("再展开讲讲");
  });
});
