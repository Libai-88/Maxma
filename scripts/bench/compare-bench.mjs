#!/usr/bin/env node
/**
 * scripts/bench/compare-bench.mjs — 两份 BenchReport 的 A/B 对比。
 *
 * 判定规则（越低越好，全部指标同向）：
 *   - 延迟 / 内存类：当前值 > 基线 × (1 + 容忍度) 记为退化；
 *   - 计数类 streamLongTasksOver50Ms：当前值 > 基线 × (1 + 容忍度) + 1，
 *     即 0→1 视为噪声通过、0→2 记为退化；
 *   - 绝对上限：paneSwitchP95Ms ≤ 150、remotePatchApplyP95Ms ≤ 300，
 *     当前值越线无论基线多少都失败。
 * 退出码：0 通过、1 有退化或越线、2 输入非法（文件缺失 / schema 不符）。
 *
 *   node scripts/bench/compare-bench.mjs <baseline.json> <current.json>
 *        [--markdown <path>] [--json <path>] [--tolerance <pct>]
 */
import fs from "node:fs";
import path from "node:path";

const COUNT_EPSILON = 1;
const DEFAULT_TOLERANCE_PCT = 10;

/** 指标清单：点路径 → 名称 / 类型 / 绝对上限。 */
const METRICS = [
  { path: "backendHealthMs.p50", label: "冷启动到健康 p50 (ms)", kind: "latency" },
  { path: "backendHealthMs.p95", label: "冷启动到健康 p95 (ms)", kind: "latency" },
  { path: "paneSwitchP95Ms", label: "Pane 切换 P95 (ms)", kind: "latency", ceiling: 150 },
  { path: "remotePatchApplyP95Ms", label: "远端 patch 应用 P95 (ms)", kind: "latency", ceiling: 300 },
  { path: "streamLongTasksOver50Ms", label: "流式长任务数 (>50ms)", kind: "count" },
  { path: "streamFrameGapP95Ms", label: "流式帧间隔 P95 (ms)", kind: "latency" },
  { path: "idleRssMbPerActiveSession", label: "单会话空闲 RSS (MB)", kind: "latency" },
  { path: "promptRpcAckMsP95", label: "prompt→首 token P95 (ms)", kind: "latency" },
];

function invalid(message) {
  console.error(`✗ ${message}`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const positional = [];
let markdownOut = "";
let jsonOut = "";
let tolerancePct = DEFAULT_TOLERANCE_PCT;
for (let i = 0; i < argv.length; i += 1) {
  const flag = argv[i];
  if (flag === "--markdown") markdownOut = path.resolve(String(argv[++i] ?? ""));
  else if (flag === "--json") jsonOut = path.resolve(String(argv[++i] ?? ""));
  else if (flag === "--tolerance") tolerancePct = Number(argv[++i]);
  else if (flag === "--help" || flag === "-h") {
    console.log("node scripts/bench/compare-bench.mjs <baseline.json> <current.json> [--markdown <path>] [--json <path>] [--tolerance <pct>]");
    process.exit(0);
  } else if (flag.startsWith("--")) invalid(`未知参数：${flag}`);
  else positional.push(flag);
}
if (positional.length !== 2) invalid("需要两个位置参数：<baseline.json> <current.json>");
if (!Number.isFinite(tolerancePct) || tolerancePct < 0) invalid("--tolerance 必须是非负数百分比");

function readReport(file, what) {
  if (!fs.existsSync(file)) invalid(`${what} 不存在：${file}`);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    invalid(`${what} 不是合法 JSON：${file}（${error.message}）`);
  }
  if (!parsed || typeof parsed !== "object" || parsed.schemaVersion !== 1) {
    invalid(`${what} 的 schemaVersion 必须是 1：${file}`);
  }
  if (!parsed.metrics || typeof parsed.metrics !== "object") invalid(`${what} 缺少 metrics 对象：${file}`);
  return parsed;
}

function readMetric(report, dotted, what) {
  const value = dotted.split(".").reduce((cursor, key) => (cursor && typeof cursor === "object" ? cursor[key] : undefined), report.metrics);
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(`${what} 的指标 ${dotted} 缺失或不是有限数值：${JSON.stringify(value)}`);
  return value;
}

const [baselineFile, currentFile] = positional.map((item) => path.resolve(item));
const baseline = readReport(baselineFile, "基线报告");
const current = readReport(currentFile, "当前报告");

const rows = [];
const regressions = [];
for (const metric of METRICS) {
  const base = readMetric(baseline, metric.path, "基线报告");
  const cur = readMetric(current, metric.path, "当前报告");
  const allowed = metric.kind === "count"
    ? base * (1 + tolerancePct / 100) + COUNT_EPSILON
    : base * (1 + tolerancePct / 100);
  const delta = cur - base;
  const deltaPct = base === 0 ? (cur === 0 ? 0 : null) : (delta / base) * 100;
  const reasons = [];
  if (cur > allowed) {
    reasons.push(metric.kind === "count"
      ? `超出容忍上限 ${Math.round(allowed * 100) / 100}（基线×${1 + tolerancePct / 100}+${COUNT_EPSILON}）`
      : `超出容忍上限 ${Math.round(allowed * 100) / 100}（基线 +${tolerancePct}%）`);
  }
  if (metric.ceiling !== undefined && cur > metric.ceiling) {
    reasons.push(`超过绝对阈值 ${metric.ceiling}ms`);
  }
  const row = {
    metric: metric.path,
    label: metric.label,
    baseline: base,
    current: cur,
    delta: Math.round(delta * 100) / 100,
    deltaPct: deltaPct === null ? null : Math.round(deltaPct * 100) / 100,
    tolerancePct,
    ceiling: metric.ceiling ?? null,
    verdict: reasons.length ? "regression" : "ok",
    reasons,
  };
  rows.push(row);
  if (reasons.length) regressions.push(row);
}

const summary = {
  schemaVersion: 1,
  baseline: { file: baselineFile, commit: baseline.commit, label: baseline.label ?? "", samples: baseline.samples },
  current: { file: currentFile, commit: current.commit, label: current.label ?? "", samples: current.samples },
  tolerancePct,
  verdict: regressions.length ? "regression" : "pass",
  regressions: regressions.map((row) => ({ metric: row.metric, baseline: row.baseline, current: row.current, reasons: row.reasons })),
  rows,
};

const fmt = (value) => (Number.isInteger(value) ? String(value) : String(Math.round(value * 1000) / 1000));
const pct = (value) => (value === null ? "n/a" : `${value > 0 ? "+" : ""}${value}%`);
const markdown = [
  `| 指标 | 基线 | 当前 | 变化 | 变化% | 判定 |`,
  `| --- | --- | --- | --- | --- | --- |`,
  ...rows.map((row) => `| ${row.label} (\`${row.metric}\`) | ${fmt(row.baseline)} | ${fmt(row.current)} | `
    + `${row.delta > 0 ? "+" : ""}${fmt(row.delta)} | ${pct(row.deltaPct)} | `
    + `${row.verdict === "ok" ? "通过" : `退化：${row.reasons.join("；")}`} |`),
  ``,
  `基线 \`${path.basename(baselineFile)}\`（commit ${baseline.commit}，${baseline.samples} 样本）`
    + ` → 当前 \`${path.basename(currentFile)}\`（commit ${current.commit}，${current.samples} 样本），容忍度 ${tolerancePct}%。`,
  ``,
  regressions.length
    ? `结论：${regressions.length} 项退化（${regressions.map((row) => row.metric).join("、")}）。`
    : "结论：全部指标在容忍度与绝对阈值内。",
  "",
].join("\n");

if (markdownOut) {
  fs.mkdirSync(path.dirname(markdownOut), { recursive: true });
  fs.writeFileSync(markdownOut, markdown, "utf8");
  console.log(`[bench] Markdown 已写入 ${markdownOut}`);
}
if (jsonOut) {
  fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
  fs.writeFileSync(jsonOut, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(`[bench] JSON 已写入 ${jsonOut}`);
}
console.log(markdown);
console.log("BENCH_COMPARE_RESULT " + JSON.stringify({ verdict: summary.verdict, regressions: summary.regressions }));
process.exit(regressions.length ? 1 : 0);
