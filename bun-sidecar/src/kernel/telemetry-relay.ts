/**
 * telemetry-relay.ts — 实时链路遥测归一化（缓存命中 token 与阶段耗时）。
 * 不同 API 渠道缓存字段不一：统一提取，渠道未给字段时记 null（绝不伪造 0）。
 * 记录以 JSONL 落到 <data>/logs/realtime-perf.jsonl，供后端只读路由聚合展示。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { maxmaDataRoot } from "./project-paths";

export interface TokenUsageTelemetry {
  promptTokens: number | null;
  cachedTokens: number | null;
  completionTokens: number | null;
}

export interface RealtimePerfEntry {
  at: number;
  kind: "llm" | "voice";
  sessionId?: string;
  outcome?: string;
  promptTokens?: number | null;
  cachedTokens?: number | null;
  completionTokens?: number | null;
  ttftMs?: number | null;
  firstToolCallMs?: number | null;
  toolRoundtrips?: number | null;
  toolSearchCount?: number | null;
  asrMs?: number | null;
  vadPauseMs?: number | null;
  firstTtsChunkMs?: number | null;
  bargeCancelMs?: number | null;
  localExecMs?: number | null;
  source?: string;
}

const MAX_PERF_LOG_BYTES = 4 * 1024 * 1024;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function rec(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function firstNum(...values: unknown[]): number | null {
  for (const v of values) {
    const n = num(v);
    if (n !== null) return n;
  }
  return null;
}

function pickCached(o: Record<string, unknown> | null): number | null {
  if (!o) return null;
  const details = rec(o.prompt_tokens_details);
  return firstNum(
    details ? details.cached_tokens : undefined,
    o.prompt_cache_hit_tokens,
    o.cache_read_input_tokens,
    o.cached_tokens,
  );
}

export function extractTokenUsage(usage: unknown, rawUsage?: unknown): TokenUsageTelemetry {
  const u = rec(usage) ?? {};
  const r = rec(rawUsage);
  let cachedTokens = pickCached(u) ?? pickCached(r);
  if (cachedTokens === null) {
    // Pi 归一化 cacheRead：>0 说明确实发生了缓存读；0 无法区分「未命中」与「渠道没返回」，记 null。
    const piCache = firstNum(u.cacheRead, r ? r.cacheRead : undefined);
    if (piCache !== null && piCache > 0) cachedTokens = piCache;
  }
  return {
    promptTokens: firstNum(u.prompt_tokens, r?.prompt_tokens, u.input_tokens, r?.input_tokens, u.input, r?.input),
    cachedTokens,
    completionTokens: firstNum(u.completion_tokens, r?.completion_tokens, u.output_tokens, r?.output_tokens, u.output, r?.output),
  };
}

export function realtimePerfLogFile(): string {
  const override = process.env.MAXMA_REALTIME_PERF_FILE;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(maxmaDataRoot(), "logs", "realtime-perf.jsonl");
}

export function appendRealtimePerf(entry: RealtimePerfEntry): void {
  if (process.env.MAXMA_REALTIME_PERF === "off") return;
  try {
    const file = realtimePerfLogFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > MAX_PERF_LOG_BYTES) fs.renameSync(file, `${file}.1`);
    } catch {
      /* 首次写入文件尚不存在 */
    }
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    /* 遥测失败绝不影响对话与语音 */
  }
}
