/**
 * scripts/reap-test-tmp.mjs — 回收测试留下的临时目录（兜底）。
 *
 * ## 为什么还需要它
 *
 * 根因已在库访问层修掉：Bun 在 Windows 上，`db.prepare()` 执行过的语句会让
 * 文件句柄活到进程结束（`close()` 也不放），而 `db.query()` 的语句会在 close
 * 时释放。表情包索引那套代码已全部改用 `query()`，相关测试的 `afterEach`
 * 现在能自己删干净（实测 sticker 测试残留归零、后端全量从 73s 降到 53s）。
 *
 * 但仍有兜底价值：
 * - 历史上已累积的残留（实测 6800+ 个目录 / 23GB）需要一次回收；
 * - 个别测试用 `makeTempDataDir` 建「固定父目录 + run-xxxx 子目录」，子目录删掉后
 *   父目录会空着留下；
 * - 将来若有人新增了 prepare 式访问，这里能兜住不炸盘。
 *
 * 到测试**进程退出之后**，所有句柄都已随进程消失，`rmSync` 必定成功。
 * `bun test` 的退出路径不触发 `process.on("exit")`，所以只能由父进程做——
 * 就是本脚本（由 verify-all-gates.sh 在测试之后调用）。
 *
 * ## 只删本机测试产物
 *
 * 只匹配 `maxma-` 前缀的**目录**，并在删除前确认它确实像测试产物
 * （含 `api/data`、`config/`、`stickers/`、`logs/`、`pack`，或是空的/只剩 `run-*`
 * 的容器目录）。不匹配文件（`maxma-srv.log` 之类），不碰改名前缀的东西。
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
