/**
 * scripts/reap-test-tmp.mjs — 回收测试留下的临时目录。
 *
 * ## 为什么需要它
 *
 * 后端/sidecar 测试在系统临时目录里建 `maxma-*` 目录，`afterEach` 里删。
 * 但 Bun 在 Windows 上打开过的 SQLite 文件**同进程内**删不掉：`close()`
 * 之后 `rm` 仍是 EBUSY、`rename` 仍是 EPERM（Bun 1.3.14 实测，与 readonly
 * 与否无关）。于是每个测试只能退化成「交给系统清理」的空 catch，而系统
 * 临时目录并不会自动清——实测累积到 6800+ 个目录 / 23GB。
 *
 * 到测试**进程退出之后**，句柄随进程释放，同一句 `rmSync` 就成功。
 * `bun test` 的退出路径不触发 `process.on("exit")`，所以清理只能由调用它的
 * 父进程做——就是本脚本。
 *
 * ## 只删本机测试产物
 *
 * 只匹配 `maxma-` 前缀的**目录**，并在删除前确认它确实像测试产物
 * （含 `api/data`、`config/` 或 `stickers/` 这类测试会写的东西）。
 * 不匹配文件（`maxma-srv.log` 之类），不碰改名前缀的东西。
 *
 * 用法：`node scripts/reap-test-tmp.mjs [--dry-run]`
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const PREFIX = "maxma-";
/** 测试产物里必然出现的子路径，用来避免误删同名的用户目录。 */
const MARKERS = ["api/data", "config", "stickers", "logs", "pack"];

const dryRun = process.argv.includes("--dry-run");
const root = os.tmpdir();

let candidates = [];
try {
  candidates = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(PREFIX))
    .map((entry) => path.join(root, entry.name));
} catch {
  process.exit(0);
}

const looksLikeTestOutput = (dir) => {
  for (const marker of MARKERS) {
    if (fs.existsSync(path.join(dir, marker))) return true;
  }
  // `makeTempDataDir` 先建一个固定的父目录，每次 run 在它下面开 `run-xxxx`。
  // 子目录被正常清掉后，父目录会空掉；它同样是测试产物，一并回收。
  try {
    const names = fs.readdirSync(dir);
    if (names.length === 0) return true;
    if (names.every((name) => name.startsWith("run-"))) return true;
  } catch {
    /* 读不到就不删 */
  }
  return false;
};

let removed = 0;
let kept = 0;
for (const dir of candidates) {
  if (!looksLikeTestOutput(dir)) {
    kept++;
    continue;
  }
  if (dryRun) {
    console.log(`[reap] would remove ${dir}`);
    removed++;
    continue;
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    removed++;
  } catch {
    // 仍被别的进程持有（例如测试还在跑），下次再收。
    kept++;
  }
}

const verb = dryRun ? "would remove" : "removed";
console.log(`[reap] ${verb} ${removed} dir(s) under ${root}` + (kept ? `, kept ${kept} (busy or not test output)` : ""));
