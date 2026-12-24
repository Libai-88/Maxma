#!/usr/bin/env node
/**
 * scripts/bench/mutation-check.mjs — 变异测试基线（只覆盖纯逻辑模块与它们的定向单测）。
 *
 * 安全约束：
 *   - 绝不改动源文件：每次只把「一份被变异的副本」写到原模块同目录的
 *     `.<base>.mutant-<pid>-<idx>.ts`（同目录才能让它的相对 import 原样解析）；
 *   - 用 OS 临时目录里的 `--preload` 文件注册 `mock.module(原模块, () => import(变异副本))`，
 *     再把**既有单测文件**原样跑一遍——既有单测里没有 `.test.ts` 之外的临时文件，
 *     因此其它人并发跑 `bun test` 不会捡到它；
 *   - 每个变异体跑完立即删除副本，`finally` 再兜底清一次。
 *
 *   node scripts/bench/mutation-check.mjs [--write-baseline] [--out <file>] [--module <key>]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BENCH_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(BENCH_DIR, "..", "..");
const BASELINE_FILE = path.join(BENCH_DIR, "mutation-baseline.json");
const DEFAULT_OUT = path.join(REPO, "artifacts", "bench", "mutation-report.json");
const TEST_TIMEOUT_MS = 30_000;

const MODULES = [
  {
    key: "bun-sidecar/src/plugins/plugin-loader.ts",
    pkgDir: "bun-sidecar",
    testFile: "tests/plugin-registry.test.ts",
    maxMutants: 24,
  },
  {
    key: "web/src/hooks/chatTurns.ts",
    pkgDir: "web",
    testFile: "tests/chatTurns.test.ts",
    maxMutants: 30,
  },
  {
    key: "web/src/lib/runbook.ts",
    pkgDir: "web",
    testFile: "tests/runbook.test.ts",
    maxMutants: 30,
  },
];

const argv = process.argv.slice(2);
const WRITE_BASELINE = argv.includes("--write-baseline");
let outFile = DEFAULT_OUT;
let onlyModule = "";
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--out") outFile = path.resolve(String(argv[++i] ?? ""));
  else if (argv[i] === "--module") onlyModule = String(argv[++i] ?? "");
  else if (argv[i] === "--help" || argv[i] === "-h") {
    console.log("node scripts/bench/mutation-check.mjs [--write-baseline] [--out <file>] [--module <key>]");
    process.exit(0);
  } else if (argv[i] !== "--write-baseline") {
    console.error(`✗ 未知参数：${argv[i]}`);
    process.exit(2);
  }
}

function resolveBun() {
  for (const candidate of [process.env.MAXMA_BUN, process.env.BUN_BIN,
    path.join(REPO, "bun-sidecar", "bun.exe"), path.join(REPO, "bun-sidecar", "bun"), "bun"].filter(Boolean)) {
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status === 0) return candidate;
  }
  console.error("✗ 找不到可执行的 bun");
  process.exit(2);
}

const BUN = resolveBun();
const posix = (target) => target.split(path.sep).join("/");

/** 单行变异规则：先比操作符（长符号优先），再比布尔字面量。 */
const MUTATIONS = [
  { find: /<=/, replace: ">=" },
  { find: />=/, replace: "<=" },
  { find: /===/, replace: "!==" },
  { find: /!==/, replace: "===" },
  { find: /(?<![=!<>])==(?!=)/, replace: "!=" },
  { find: /!=(?!=)/, replace: "==" },
  { find: /&&/, replace: "||" },
  { find: /\|\|/, replace: "&&" },
  // 单字符 < / > 只认两侧带空白的比较写法：代码里的泛型实参写作 Array<Foo>，
  // 翻转它必然语法坏掉，会白白把变异体排除出分母。
  { find: /\s<\s/, replace: " > " },
  { find: /\s>\s/, replace: " < " },
  { find: /\btrue\b/, replace: "false" },
  { find: /\bfalse\b/, replace: "true" },
];

/** 收集所有可变异点，按出现顺序返回（行号 + 命中位置 + 替换文本）。 */
function collectSites(source) {
  const lines = source.split("\n");
  const sites = [];
  lines.forEach((line, lineIndex) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
    if (/^\s*(import|export\s+type)\b/.test(line)) return;
    const commentAt = line.indexOf("// ");
    for (const rule of MUTATIONS) {
      const match = rule.find.exec(line);
      if (!match) continue;
      if (commentAt >= 0 && match.index > commentAt) continue;
      sites.push({ lineIndex, index: match.index, text: match[0], replace: rule.replace });
      return;
    }
  });
  return sites;
}

/** 从候选点里均匀取样，保证覆盖整个文件且数量有界。 */
function pickSites(sites, maxMutants) {
  if (sites.length <= maxMutants) return sites;
  const picked = [];
  for (let i = 0; i < maxMutants; i += 1) picked.push(sites[Math.floor((i * sites.length) / maxMutants)]);
  return picked;
}

function applySite(source, site) {
  const lines = source.split("\n");
  const line = lines[site.lineIndex];
  lines[site.lineIndex] = line.slice(0, site.index) + site.replace + line.slice(site.index + site.text.length);
  return lines.join("\n");
}

function runSpawn(args, cwd) {
  const result = spawnSync(BUN, args, {
    cwd, encoding: "utf8", timeout: TEST_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  return { status: result.status, timedOut: result.signal !== null && result.status === null, output };
}

/** 语法坏掉的变异体不计入分母：先用 bun 编译一遍确认能解析。 */
function compiles(mutantFile) {
  const result = runSpawn(["build", mutantFile, "--target=bun", "--no-bundle"], path.dirname(mutantFile));
  return result.status === 0;
}

const createdFiles = [];
function track(file) {
  createdFiles.push(file);
  return file;
}

function cleanup(file) {
  try { fs.rmSync(file, { force: true }); } catch { /* 已被清理 */ }
  const index = createdFiles.indexOf(file);
  if (index >= 0) createdFiles.splice(index, 1);
}

function measureModule(mod) {
  const sourceFile = path.join(REPO, mod.key);
  const pkgDir = path.join(REPO, mod.pkgDir);
  if (!fs.existsSync(sourceFile)) throw new Error(`模块不存在：${mod.key}`);
  if (!fs.existsSync(path.join(pkgDir, mod.testFile))) throw new Error(`单测不存在：${mod.pkgDir}/${mod.testFile}`);

  const baselineRun = runSpawn(["test", mod.testFile], pkgDir);
  if (baselineRun.status !== 0) {
    throw new Error(`未变异时单测已经不通过（${mod.key}）：\n${baselineRun.output.slice(-1200)}`);
  }

  const source = fs.readFileSync(sourceFile, "utf8");
  const sites = pickSites(collectSites(source), mod.maxMutants);
  if (!sites.length) throw new Error(`没有找到可变异点：${mod.key}`);

  const preloadFile = track(path.join(os.tmpdir(), `.maxma-mutant-preload-${process.pid}-${mod.pkgDir}.ts`));
  const result = { mutants: 0, killed: 0, survived: 0, scorePct: 0 };
  let invalid = 0;
  const survivedSites = [];

  for (let i = 0; i < sites.length; i += 1) {
    const site = sites[i];
    const dir = path.dirname(sourceFile);
    const base = path.basename(sourceFile);
    const mutantFile = track(path.join(dir, `.${base}.mutant-${process.pid}-${i}.ts`));
    const mutantSource = applySite(source, site);
    let killed = false;
    try {
      fs.writeFileSync(mutantFile, mutantSource, "utf8");
      if (!compiles(mutantFile)) {
        invalid += 1;
        continue;
      }
      fs.writeFileSync(preloadFile, [
        'import { mock } from "bun:test";',
        `mock.module(${JSON.stringify(posix(sourceFile))}, () => import(${JSON.stringify(posix(mutantFile))}));`,
        "",
      ].join("\n"), "utf8");
      const run = runSpawn(["test", "--preload", preloadFile, mod.testFile], pkgDir);
      killed = run.status !== 0;
    } finally {
      cleanup(mutantFile);
    }
    result.mutants += 1;
    if (killed) result.killed += 1;
    else {
      result.survived += 1;
      survivedSites.push(`L${site.lineIndex + 1}:${site.text}→${site.replace}`);
    }
  }
  cleanup(preloadFile);
  result.scorePct = result.mutants ? Math.round((result.killed / result.mutants) * 1000) / 10 : 0;
  return { result, invalid, survivedSites, baselineMs: baselineRun.output.match(/Ran \d+ tests .*\[([\d.]+)(ms|s)\]/)?.[0] || "" };
}

function main() {
  const targets = onlyModule ? MODULES.filter((mod) => mod.key.includes(onlyModule)) : MODULES;
  if (!targets.length) {
    console.error(`✗ --module 没有匹配到任何模块：${onlyModule}`);
    process.exit(2);
  }
  const report = { schemaVersion: 1, modules: {} };
  const details = [];
  for (const mod of targets) {
    const startedAt = Date.now();
    const { result, invalid, survivedSites } = measureModule(mod);
    report.modules[mod.key] = result;
    details.push({ key: mod.key, ...result, invalid, elapsedMs: Date.now() - startedAt, survivedSites });
    console.log(`[mutation] ${mod.key}: ${result.killed}/${result.mutants} 杀死（${result.scorePct}%）`
      + `，语法无效已排除 ${invalid}，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`[mutation] 报告已写入 ${path.relative(REPO, outFile)}`);
  console.log(JSON.stringify(report, null, 2));

  if (WRITE_BASELINE) {
    const previous = fs.existsSync(BASELINE_FILE) ? JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8")) : { modules: {} };
    const modules = { ...(previous.modules || {}) };
    for (const [key, value] of Object.entries(report.modules)) {
      const floor = modules[key]?.scorePct;
      // 棘轮只升不降：已记录的下限高于本次实测时保留旧下限，不会把检出率下降洗成新基线。
      if (typeof floor === "number" && floor > value.scorePct) {
        console.warn(`[mutation] ${key}: 本次 ${value.scorePct}% 低于已记录下限 ${floor}%，下限保持不变`);
        continue;
      }
      modules[key] = { scorePct: value.scorePct, mutants: value.mutants, killed: value.killed };
    }
    fs.writeFileSync(BASELINE_FILE, `${JSON.stringify({ schemaVersion: 1, modules }, null, 2)}\n`, "utf8");
    console.log(`[mutation] 基线已写入 ${path.relative(REPO, BASELINE_FILE)}`);
    return 0;
  }

  if (!fs.existsSync(BASELINE_FILE)) {
    console.error("✗ 还没有变异基线：先跑 node scripts/bench/mutation-check.mjs --write-baseline");
    return 1;
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8"));
  const floors = baseline.modules || {};
  const drops = [];
  for (const [key, value] of Object.entries(report.modules)) {
    const floor = floors[key]?.scorePct;
    if (typeof floor !== "number") {
      drops.push(`${key}: 基线里没有它的下限，先跑 --write-baseline 记账`);
      continue;
    }
    if (value.scorePct < floor) drops.push(`${key}: 检出率 ${value.scorePct}% 低于基线下限 ${floor}%`);
  }
  if (drops.length) {
    for (const line of drops) console.error(`✗ ${line}`);
    return 1;
  }
  console.log("[mutation] 各模块检出率均不低于基线（棘轮只升不降）");
  return 0;
}

let exitCode = 0;
try {
  exitCode = main();
} catch (error) {
  console.error(`✗ 变异检查失败：${error?.stack || error}`);
  exitCode = 1;
} finally {
  for (const file of [...createdFiles]) {
    try { fs.rmSync(file, { force: true }); } catch { /* 尽最大努力 */ }
  }
}
process.exit(exitCode);
