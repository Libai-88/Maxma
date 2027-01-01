import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { makeTempDataDir } from "./_helpers/tmp";

let dataDir = "";
let previousDataDir: string | undefined;

beforeEach(() => {
  dataDir = makeTempDataDir("maxma-evolution");
  previousDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
});

afterEach(async () => {
  const { resetDbInitForTest } = await import("../src/db/core");
  resetDbInitForTest();
  if (previousDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("EvoCore behavior ledger", () => {
  test("普通喜好、临时要求和明确记忆请求都不会从对话另写一份偏好", async () => {
    const { enrichWithEvolutionContext } = await import("../src/routes/chat-evolution");
    const evolution = await import("../src/evolution-ledger");
    for (const text of ["我喜欢咖啡", "接下来请把格式改一下", "以后这次先输出摘要", "请记住我习惯用公制", "不要记住这条"]) {
      expect(enrichWithEvolutionContext(text, "s", "t")).toBe(text);
    }
    expect(evolution.listEvolutionRules()).toEqual([]);
    const request = "以后写周报时先说进度";
    expect(enrichWithEvolutionContext(request, "s", "t")).toBe(request);
    expect(evolution.listEvolutionRules()).toHaveLength(1);
    expect(enrichWithEvolutionContext("帮我写个周报", "s", "t")).toContain("先说进度");
    expect(enrichWithEvolutionContext("请回答一个问题", "s", "t")).toBe("请回答一个问题");
    expect(enrichWithEvolutionContext("这次写周报先说风险", "s", "t")).toBe("这次写周报先说风险");
    expect(enrichWithEvolutionContext("不用记忆，帮我写周报", "s", "t")).toBe("不用记忆，帮我写周报");
  });
  test("learns explicit preferences and injects only matching compact context", async () => {
    const evolution = await import("../src/evolution-ledger");
    const rule = evolution.learnFromUserMessage("以后回答代码时先给出最小可运行示例", "session-1", "turn-1");
    expect(rule?.status).toBe("active");
    expect(rule?.source).toBe("explicit_user");

    const matching = evolution.getEvolutionContext("请帮我修改这段代码");
    expect(matching).toContain("最小可运行示例");
    expect(evolution.getEvolutionContext("今天天气怎么样")).toBe("");

    const stats = evolution.evolutionStats();
    expect(stats.active).toBe(1);
    expect(stats.total).toBe(1);
  });

  test("supports reversible negative feedback without storing the original prompt", async () => {
    const evolution = await import("../src/evolution-ledger");
    const rule = evolution.learnFromUserMessage("请记住我喜欢简洁的列表", "session-2", "turn-2");
    if (!rule) throw new Error("expected a learned rule");
    const updated = evolution.recordEvolutionFeedback(rule.id, "negative");
    expect(updated?.negative_count).toBe(1);
    expect(updated?.confidence).toBeLessThan(rule.confidence);
    const listed = evolution.listEvolutionRules();
    expect(listed[0]?.rule_text).toContain("简洁的列表");
    expect(listed[0]?.rule_text).not.toContain("请记住");
  });
});
