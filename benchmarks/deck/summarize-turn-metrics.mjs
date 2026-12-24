#!/usr/bin/env node
/**
 * 汇总 `<data>/logs/turn-metrics.jsonl`：每轮多少次模型往返、多少次工具调用、
 * 工具结果一共多少字符、跑了多久、有没有被工具调用上限掐断。
 *
 * 用法：
 *   node benchmarks/deck/summarize-turn-metrics.mjs [路径] [--json]
 * 默认路径按 MAXMA_TURN_METRICS_FILE → MAXMA_DATA_DIR/logs/turn-metrics.jsonl → logs/turn-metrics.jsonl 依次查找。
 */
import fs from "node:fs";
import path from "node:path";

function resolveFile() {
  const explicit = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
  if (explicit) return explicit;
  if (process.env.MAXMA_TURN_METRICS_FILE) return process.env.MAXMA_TURN_METRICS_FILE;
  if (process.env.MAXMA_DATA_DIR) return path.join(process.env.MAXMA_DATA_DIR, "logs", "turn-metrics.jsonl");
  return path.join("logs", "turn-metrics.jsonl");
}

const file = resolveFile();
if (!fs.existsSync(file)) {
  console.error(`找不到度量文件：${file}`);
  console.error("先跑一轮任务（度量由 sidecar 写入），或用 MAXMA_TURN_METRICS_FILE 指定路径。");
  process.exit(1);
}

const records = fs
  .readFileSync(file, "utf8")
  .split("\n")
  .filter((line) => line.trim())
  .flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

if (records.length === 0) {
  console.log(`${file} 里没有可解析的记录。`);
  process.exit(0);
}

const asJson = process.argv.includes("--json");
const sum = (list, key) => list.reduce((total, item) => total + (Number(item[key]) || 0), 0);
const rows = records.map((item) => ({
  time: new Date(item.at).toLocaleString(),
  session: String(item.sessionId ?? "").slice(0, 8),
  outcome: item.outcome ?? "-",
  rounds: Number(item.rounds) || 0,
  toolCalls: Number(item.toolCalls) || 0,
  resultChars: Number(item.toolResultChars) || 0,
  imageChars: Number(item.toolImageChars) || 0,
  wallMs: Number(item.wallMs) || 0,
  model: item.model ?? "-",
}));

if (asJson) {
  console.log(JSON.stringify({ file, count: rows.length, totals: totalsOf(records), rows }, null, 2));
  process.exit(0);
}

function totalsOf(list) {
  return {
    rounds: sum(list, "rounds"),
    toolCalls: sum(list, "toolCalls"),
    toolResultChars: sum(list, "toolResultChars"),
    toolImageChars: sum(list, "toolImageChars"),
    wallMs: sum(list, "wallMs"),
  };
}

const width = (value, size) => String(value).padEnd(size);
console.log(`度量文件：${file}（${rows.length} 轮）\n`);
console.log([
  width("时间", 20),
  width("会话", 9),
  width("结果", 7),
  width("往返", 5),
  width("工具", 5),
  width("结果字符", 10),
  width("其中图片", 10),
  width("耗时ms", 8),
  "模型",
].join(" "));
for (const row of rows) {
  console.log([
    width(row.time, 20),
    width(row.session, 9),
    width(row.outcome, 7),
    width(row.rounds, 5),
    width(row.toolCalls, 5),
    width(row.resultChars.toLocaleString(), 10),
    width(row.imageChars.toLocaleString(), 10),
    width(row.wallMs, 8),
    row.model,
  ].join(" "));
}

const totals = totalsOf(records);
const avg = (key) => Math.round(totals[key] / records.length);
console.log(`\n合计：往返 ${totals.rounds} · 工具 ${totals.toolCalls} · 结果字符 ${totals.toolResultChars.toLocaleString()}（其中图片 ${totals.toolImageChars.toLocaleString()}）· 耗时 ${Math.round(totals.wallMs / 1000)}s`);
console.log(`平均每轮：往返 ${avg("rounds")} · 工具 ${avg("toolCalls")} · 结果字符 ${avg("toolResultChars").toLocaleString()} · 耗时 ${(avg("wallMs") / 1000).toFixed(1)}s`);
const limited = records.filter((item) => item.outcome === "limit").length;
console.log(`被工具调用上限掐断：${limited}/${records.length} 轮`);

const toolMs = {};
for (const item of records) {
  for (const [name, ms] of Object.entries(item.toolMs ?? {})) {
    toolMs[name] = (toolMs[name] ?? 0) + (Number(ms) || 0);
  }
}
const slowest = Object.entries(toolMs).sort((a, b) => b[1] - a[1]).slice(0, 5);
if (slowest.length > 0) {
  console.log(`\n最花时间的工具（累计毫秒）：${slowest.map(([name, ms]) => `${name} ${ms}`).join(" · ")}`);
}
