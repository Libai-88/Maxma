/**
 * 回合度量：一轮对话里模型往返几次、调了几次工具、工具结果一共多少字符、跑了多久。
 *
 * 落成本地 JSONL（`<data>/logs/turn-metrics.jsonl`），**不新增 WS 事件**：
 * 它的用途是量出改造前后的差（工具结果预算有没有真的把上下文压下来），
 * 不是给界面用的实时数据。`MAXMA_TURN_METRICS=0` 可整体关闭。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { maxmaDataRoot } from "./project-paths";

const MAX_LOG_BYTES = 8 * 1024 * 1024;

export interface TurnMetricsCursor {
  startedAt: number;
  /** 模型往返数（一次 assistant 请求计一次）。 */
  rounds: number;
  toolCalls: number;
  /** 工具结果序列化后的字符数合计（含图片 base64）。 */
  toolResultChars: number;
  /** 其中来自图片内容块的字符数——视觉审阅的真实成本。 */
  toolImageChars: number;
  toolNames: Record<string, number>;
  /** 每个工具的累计执行耗时（毫秒）。 */
  toolMs: Record<string, number>;
  /** 本回合是否已经发过预算告警（只发一次）。 */
  budgetWarned?: boolean;
  flushed?: boolean;
}

export interface TurnMetricRecord {
  at: number;
  sessionId: string;
  outcome: "done" | "error" | "limit";
  reason?: string;
  rounds: number;
  toolCalls: number;
  toolResultChars: number;
  toolImageChars: number;
  toolNames: Record<string, number>;
  toolMs: Record<string, number>;
  wallMs: number;
  model?: string;
  provider?: string;
}

export function createTurnMetrics(): TurnMetricsCursor {
  return {
    startedAt: Date.now(),
    rounds: 0,
    toolCalls: 0,
    toolResultChars: 0,
    toolImageChars: 0,
    toolNames: {},
    toolMs: {},
  };
}

/** 取（必要时补建）游标：手写 record 与恢复流程可能没挂游标或字段不全。 */
export function ensureTurnMetrics(record: { turnMetrics?: TurnMetricsCursor }): TurnMetricsCursor {
  if (!record.turnMetrics) {
    record.turnMetrics = createTurnMetrics();
    return record.turnMetrics;
  }
  const current = record.turnMetrics;
  if (!current.toolNames) current.toolNames = {};
  if (!current.toolMs) current.toolMs = {};
  if (typeof current.rounds !== "number") current.rounds = 0;
  if (typeof current.toolCalls !== "number") current.toolCalls = 0;
  if (typeof current.toolResultChars !== "number") current.toolResultChars = 0;
  if (typeof current.toolImageChars !== "number") current.toolImageChars = 0;
  if (typeof current.startedAt !== "number") current.startedAt = Date.now();
  return current;
}

/** 工具结果的体量：文本与图片分开计，图片决定视觉审阅要不要跑两轮。 */
export function measureToolResult(result: unknown): { chars: number; imageChars: number } {
  let chars = 0;
  let imageChars = 0;
  const content = (result as { content?: unknown } | null)?.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const record = block as { type?: unknown; text?: unknown; data?: unknown };
      if (record.type === "image" && typeof record.data === "string") {
        chars += record.data.length;
        imageChars += record.data.length;
        continue;
      }
      if (typeof record.text === "string") {
        chars += record.text.length;
        continue;
      }
      chars += safeLength(block);
    }
    return { chars, imageChars };
  }
  return { chars: safeLength(result), imageChars: 0 };
}

function safeLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

export function turnMetricsFile(): string {
  const override = process.env.MAXMA_TURN_METRICS_FILE;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(maxmaDataRoot(), "logs", "turn-metrics.jsonl");
}

/** 追加一行度量；写失败只吞掉（度量不该影响对话）。 */
export function appendTurnMetric(record: TurnMetricRecord): void {
  if (process.env.MAXMA_TURN_METRICS === "0") return;
  try {
    const file = turnMetricsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > MAX_LOG_BYTES) {
        fs.renameSync(file, `${file}.1`);
      }
    } catch {
      /* 文件还不存在：直接追加 */
    }
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  } catch {
    /* 度量失败不影响对话 */
  }
}
