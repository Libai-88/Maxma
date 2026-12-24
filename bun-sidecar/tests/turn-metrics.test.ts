import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { appendTurnMetric, createTurnMetrics, measureToolResult, turnMetricsFile } from "../src/kernel/turn-metrics";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  delete process.env.MAXMA_TURN_METRICS;
  delete process.env.MAXMA_TURN_METRICS_FILE;
});

function tempFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-turn-metrics-"));
  tempDirs.push(dir);
  return path.join(dir, "nested", "turn-metrics.jsonl");
}

describe("turn metrics", () => {
  test("工具结果体量把文本与图片分开计", () => {
    const textOnly = measureToolResult({ content: [{ type: "text", text: "12345" }] });
    expect(textOnly).toEqual({ chars: 5, imageChars: 0 });

    const withImage = measureToolResult({
      content: [
        { type: "text", text: "abcd" },
        { type: "image", data: "9".repeat(100), mimeType: "image/png" },
      ],
    });
    expect(withImage).toEqual({ chars: 104, imageChars: 100 });
  });

  test("MAXMA_TURN_METRICS_FILE 决定落盘位置，目录不存在时自建", () => {
    const file = tempFile();
    process.env.MAXMA_TURN_METRICS_FILE = file;
    expect(turnMetricsFile()).toBe(path.resolve(file));
    appendTurnMetric({
      at: 1,
      sessionId: "s1",
      outcome: "done",
      rounds: 3,
      toolCalls: 2,
      toolResultChars: 120,
      toolImageChars: 0,
      toolNames: { deck_apply: 2 },
      wallMs: 4_000,
    });
    const lines = fs.readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).toolNames).toEqual({ deck_apply: 2 });
  });

  test("MAXMA_TURN_METRICS=0 时不落盘", () => {
    const file = tempFile();
    process.env.MAXMA_TURN_METRICS_FILE = file;
    process.env.MAXMA_TURN_METRICS = "0";
    appendTurnMetric({
      at: 1, sessionId: "s1", outcome: "done", rounds: 1, toolCalls: 0,
      toolResultChars: 0, toolImageChars: 0, toolNames: {}, wallMs: 1,
    });
    expect(fs.existsSync(file)).toBe(false);
  });

  test("游标从零开始且各回合互不串", () => {
    const first = createTurnMetrics();
    first.rounds += 1;
    first.toolCalls += 2;
    const second = createTurnMetrics();
    expect(second.rounds).toBe(0);
    expect(second.toolCalls).toBe(0);
    expect(second.toolNames).toEqual({});
  });
});
