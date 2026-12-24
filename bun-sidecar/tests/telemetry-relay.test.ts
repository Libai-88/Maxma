import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { appendRealtimePerf, extractTokenUsage, realtimePerfLogFile } from "../src/kernel/telemetry-relay";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.MAXMA_REALTIME_PERF_FILE;
  delete process.env.MAXMA_REALTIME_PERF;
});

describe("extractTokenUsage 缓存字段归一化", () => {
  test("OpenAI prompt_tokens_details.cached_tokens 与显式 0 都如实提取", () => {
    expect(extractTokenUsage({ prompt_tokens: 200, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 160 } }))
      .toEqual({ promptTokens: 200, cachedTokens: 160, completionTokens: 30 });
    expect(extractTokenUsage({ prompt_tokens: 200, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 0 } }))
      .toEqual({ promptTokens: 200, cachedTokens: 0, completionTokens: 30 });
  });

  test("DeepSeek prompt_cache_hit_tokens 与 Anthropic cache_read_input_tokens", () => {
    expect(extractTokenUsage({ prompt_tokens: 300, completion_tokens: 40, prompt_cache_hit_tokens: 256 }))
      .toEqual({ promptTokens: 300, cachedTokens: 256, completionTokens: 40 });
    expect(extractTokenUsage({ input_tokens: 120, output_tokens: 25, cache_read_input_tokens: 90 }))
      .toEqual({ promptTokens: 120, cachedTokens: 90, completionTokens: 25 });
  });

  test("无缓存字段时记 null 而非伪造 0，支持嵌套 rawUsage 与 Pi 归一化字段", () => {
    expect(extractTokenUsage({ prompt_tokens: 88, completion_tokens: 12 }))
      .toEqual({ promptTokens: 88, cachedTokens: null, completionTokens: 12 });
    expect(extractTokenUsage(null)).toEqual({ promptTokens: null, cachedTokens: null, completionTokens: null });
    expect(extractTokenUsage({ input: 50, output: 10, cacheRead: 40 })).toEqual({ promptTokens: 50, cachedTokens: 40, completionTokens: 10 });
    expect(extractTokenUsage({ input: 50, output: 10, cacheRead: 0 })).toEqual({ promptTokens: 50, cachedTokens: null, completionTokens: 10 });
    expect(extractTokenUsage({}, { prompt_tokens: 60, prompt_tokens_details: { cached_tokens: 32 } }))
      .toEqual({ promptTokens: 60, cachedTokens: 32, completionTokens: null });
  });
});

describe("appendRealtimePerf 落盘", () => {
  test("追加 JSONL 且尊重关闭开关", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-rt-perf-"));
    tempDirs.push(dir);
    const file = path.join(dir, "nested", "realtime-perf.jsonl");
    process.env.MAXMA_REALTIME_PERF_FILE = file;
    expect(realtimePerfLogFile()).toBe(file);
    appendRealtimePerf({ at: 1, kind: "voice", asrMs: 42, localExecMs: 120 });
    appendRealtimePerf({ at: 2, kind: "llm", ttftMs: 380, cachedTokens: null, toolSearchCount: 0 });
    const rows = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(rows).toHaveLength(2);
    expect(rows[1].cachedTokens).toBeNull();
    process.env.MAXMA_REALTIME_PERF = "off";
    appendRealtimePerf({ at: 3, kind: "llm" });
    expect(fs.readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
  });
});
