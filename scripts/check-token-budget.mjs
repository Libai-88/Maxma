#!/usr/bin/env node
/**
 * scripts/check-token-budget.mjs — 常驻上下文/token 预算棘轮（只准降，不准涨）。
 *
 * 为什么需要它：功能越加越多时，最贵的不是代码行数，而是每一轮都发给模型的
 * 东西——30 个工具的描述与参数 schema、常驻系统提示词、以及注入上下文的硬上限。
 * 之前没有任何闸门盯这块：新功能往工具描述里多写两段说明，表面没有报错，
 * 实际是每个用户、每个回合都在多付钱。
 *
 * 度量由 scripts/token-budget-probe.mjs（bun 运行）完成并输出纯 JSON；
 * 基线在 dev_docs/token-budget-baseline.json。
 * 规则与 type budget / file size 一致：当前值高于基线 → 红；下降后可用 --write 收紧。
 *
 * 用法：node scripts/check-token-budget.mjs            （校验）
 *       node scripts/check-token-budget.mjs --write    （把当前实测写回基线，通常用于下调）
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE_FILE = path.join(ROOT, "dev_docs", "token-budget-baseline.json");
const PROBE_FILE = path.join(ROOT, "scripts", "token-budget-probe.mjs");
const WRITE = process.argv.includes("--write");

const DEFAULT_COMMENT =
  "上下文/token 预算棘轮基线，由 scripts/check-token-budget.mjs 校验。只准降不准升：" +
  "任一指标高于基线即失败，需要收紧时跑 node scripts/check-token-budget.mjs --write 记账。" +
  "度量口径见 scripts/token-budget-probe.mjs：tool.count/totalChars/max* 只统计直接声明给模型的常驻工具" +
  "（exposure 为 direct/model-only），tool.deferred* 单独统计按需加载（deferred）工具；" +
  "系统提示词用干净数据目录 + 随包模板人格组装；injection.* 是注入上下文的硬上限。";

/** 同 check-type-budget：本机 PATH 里常没有 bun，找不到就红，绝不静默当成 0。 */
function resolveBun() {
  const candidates = [];
  if (process.env.BUN_BIN) candidates.push(process.env.BUN_BIN);
  candidates.push("bun");
  candidates.push(path.join(ROOT, "bun-sidecar", "bun.exe"));
  candidates.push(path.join(ROOT, "bun-sidecar", "bun"));
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["--version"], { encoding: "utf8", stdio: "ignore" });
      return candidate;
    } catch {
      // 下一个候选
    }
  }
  return null;
}

const BUN = resolveBun();
if (!BUN) {
  console.error("✗ 找不到可执行的 bun（PATH、BUN_BIN、bun-sidecar/bun(.exe) 都试过了）");
  console.error("  token 预算棘轮无法校验——这是工具链缺失，不是「预算通过」。");
  process.exit(1);
}

function runProbe() {
  let stdout = "";
  try {
    stdout = execFileSync(BUN, [PROBE_FILE], {
      cwd: ROOT,
      encoding: "utf8",
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const detail = `${error?.stdout ?? ""}${error?.stderr ?? ""}`.trim().split(/\r?\n/).slice(-3).join(" | ");
    console.error(`✗ token 预算探针运行失败（exit ${error?.status ?? "?"}）：${detail || String(error)}`);
    console.error("  拒绝把「跑不动的探针」当成预算通过。");
    process.exit(1);
  }
  const lastLine = String(stdout).trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
  let parsed;
  try {
    parsed = JSON.parse(lastLine);
  } catch {
    console.error(`✗ token 预算探针输出不是 JSON：${lastLine.slice(0, 200) || "（空）"}`);
    process.exit(1);
  }
  const metrics = parsed?.metrics;
  if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) {
    console.error("✗ token 预算探针输出缺少 metrics 对象");
    process.exit(1);
  }
  const out = {};
  for (const [key, value] of Object.entries(metrics)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      console.error(`✗ token 预算探针指标 ${key} 不是数字：${String(value)}`);
      process.exit(1);
    }
    out[key] = value;
  }
  return out;
}

const metrics = runProbe();
const rawBaseline = existsSync(BASELINE_FILE)
  ? JSON.parse(readFileSync(BASELINE_FILE, "utf8"))
  : {};
const baseline = rawBaseline.baseline ?? {};

if (WRITE) {
  const previous = baseline;
  const ordered = {};
  for (const key of Object.keys(metrics).sort()) ordered[key] = metrics[key];
  writeFileSync(
    BASELINE_FILE,
    `${JSON.stringify({
      _comment: typeof rawBaseline._comment === "string" && rawBaseline._comment.trim()
        ? rawBaseline._comment
        : DEFAULT_COMMENT,
      baseline: ordered,
    }, null, 2)}\n`,
    "utf8",
  );
  for (const key of Object.keys(ordered)) {
    const before = previous[key];
    const arrow = typeof before === "number" && before !== ordered[key]
      ? `（原 ${before} → ${ordered[key]}${ordered[key] > before ? "，注意：上调了预算" : ""}）`
      : "";
    console.log(`${key}: ${ordered[key]}${arrow}`);
  }
  console.log(`基线已写入 ${path.relative(ROOT, BASELINE_FILE)}`);
  process.exit(0);
}

const keys = [...new Set([...Object.keys(baseline), ...Object.keys(metrics)])].sort();
const decreases = [];
let failed = false;

for (const key of keys) {
  const limit = baseline[key];
  const current = metrics[key];
  if (typeof current !== "number") {
    console.error(`✗ ${key}: 探针不再产出该指标（更新探针或 --write 基线）`);
    failed = true;
    continue;
  }
  if (typeof limit !== "number") {
    console.error(`✗ ${key}: 基线缺少该项（先跑 --write 记账）`);
    failed = true;
    continue;
  }
  if (current > limit) {
    console.error(`✗ ${key}: ${current} > 基线 ${limit}（上涨 ${current - limit}）`);
    failed = true;
  } else if (current < limit) {
    decreases.push(`${key}: ${current} < 基线 ${limit}（还回 ${limit - current}，可 --write 收紧）`);
  }
}

if (failed) {
  console.error("\n结论：常驻上下文体量上涨。精简工具描述/提示词，或把能力改为按需注册——不要直接调高基线。");
  process.exit(1);
}

const fmt = new Intl.NumberFormat("en-US");
const approxTokens = ((metrics["tool.totalChars"] ?? 0) + (metrics["systemPrompt.chars"] ?? 0)) / 3.2 / 1000;
console.log(
  `✓ token 预算持平（${keys.length} 项）：工具 ${metrics["tool.count"]} 个 / ${fmt.format(metrics["tool.totalChars"] ?? 0)} 字符，` +
  `单工具最大 ${fmt.format(metrics["tool.maxToolChars"] ?? 0)}；系统提示词 ${fmt.format(metrics["systemPrompt.chars"] ?? 0)} 字符` +
  `（粗估合计 ≈${approxTokens.toFixed(1)}k tokens/回合）`,
);
for (const line of decreases) console.log(`↓ ${line}`);
