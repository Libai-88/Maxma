/**
 * scripts/verify-theme-first-paint.mjs — 六套主题首帧与最终态验收。
 *
 * 从 `web/src/lib/theme.ts` 的 THEME_FAMILY_IDS 取家族清单，生成 10 个
 * `<family>-light` / `<family>-dark` 主题 id。每个主题都：
 *   1. 在页面脚本之前注入观察器，记录 theme-boot.js 首次贴上 data-theme 的瞬间
 *   2. 断言首帧 data-theme / data-boot-tone / dark class 都正确
 *   3. 等外观页真正渲染，截图落盘
 *   4. 断言 DOMContentLoaded 与最终态仍是同一主题
 *
 * 用法：
 *   bun scripts/verify-theme-first-paint.mjs
 *   THEME_SHOT_DIR=artifacts/validation/<日期>/themes bun scripts/verify-theme-first-paint.mjs
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn } from "node:child_process";
import { requireBun } from "./_bun-bin.mjs";

const REPO = path.resolve(import.meta.dir, "..");
const BACKEND_PORT = Number(process.env.THEME_BACKEND_PORT ?? 8293);
const BASE = `http://127.0.0.1:${BACKEND_PORT}`;
const SHOT_DIR = process.env.THEME_SHOT_DIR ?? "";
const DRIVER_TIMEOUT_MS = Number(process.env.THEME_DRIVER_TIMEOUT_MS ?? 300_000);

const failures = [];
function fail(msg) {
  failures.push(msg);
  console.error("  ✗ " + msg);
}
function tail(text, n = 2500) {
  return text.length > n ? "…" + text.slice(-n) : text;
}
function killTree(proc) {
  if (!proc?.pid) return;
  try {
    if (process.platform === "win32") {
      Bun.spawnSync(["taskkill", "/PID", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
    } else {
      proc.kill("SIGKILL");
    }
  } catch { /* 尽力而为 */ }
}
async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch { /* 未就绪 */ }
    await Bun.sleep(300);
  }
  throw new Error(`等待超时：${label}（${timeoutMs}ms）`);
}
async function waitHealth(timeoutMs = 60_000) {
  return waitFor(async () => (await fetch(BASE + "/api/health")).ok, timeoutMs, "后端健康检查");
}

function readThemeIds() {
  const source = fs.readFileSync(path.join(REPO, "web", "src", "lib", "theme.ts"), "utf8");
  const block = source.match(/THEME_FAMILY_IDS\s*=\s*\[([\s\S]*?)\]\s*as const/);
  if (!block) throw new Error("theme.ts 里找不到 THEME_FAMILY_IDS");
  const families = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  if (families.length < 2) throw new Error(`THEME_FAMILY_IDS 解析异常：${families.length} 个`);
  return families.flatMap((family) => [`${family}-light`, `${family}-dark`]);
}

let backend = null;
let dataDir = "";
let backendOut = "";

try {
  const themes = readThemeIds();
  if (!SHOT_DIR) throw new Error("缺少 THEME_SHOT_DIR，拒绝跑一次没有截图的验收");

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-theme-"));
  backend = spawn(requireBun({ root: REPO, what: "主题首帧验证" }), [
    "run", path.join(REPO, "bun-backend", "src", "server.ts"),
  ], {
    cwd: path.join(REPO, "bun-backend"),
    env: {
      ...process.env,
      MAXMA_DATA_DIR: dataDir,
      MAXMA_BUNDLE_DIR: REPO,
      MAXMA_EXE_DIR: REPO,
      PI_CODING_AGENT_DIR: path.join(dataDir, "pi"),
      MAXMA_BUN_PORT: String(BACKEND_PORT),
      MAXMA_API_PORT: String(BACKEND_PORT),
      MAXMA_BUN_HOST: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  backend.stdout.on("data", (c) => { backendOut += String(c); });
  backend.stderr.on("data", (c) => { backendOut += String(c); });
  await waitHealth();
  console.log(`后端就绪：${BASE}`);

  const token = (await (await fetch(BASE + "/api/auth/token")).json()).token;
  const headers = { "x-maxma-token": token, "content-type": "application/json" };
  const ob = await fetch(BASE + "/api/onboarding/state", {
    method: "PUT",
    headers,
    body: JSON.stringify({
      completed: true,
      preferences: { displayName: "验证用", language: "zh-CN", workspace: "personal" },
    }),
  });
  if (!ob.ok) throw new Error(`标记引导完成失败 HTTP ${ob.status}`);

  const driverPath = path.join(REPO, "scripts", "_ui-theme-driver.cjs");
  const electronPath = path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe");
  const env = {
    ...process.env,
    DRIVE_BASE: BASE,
    DRIVE_THEMES: JSON.stringify(themes),
    DRIVE_SHOT_DIR: SHOT_DIR,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;

  const driver = spawn(electronPath, [driverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  driver.stdout.on("data", (c) => { out += String(c); });
  driver.stderr.on("data", (c) => { out += String(c); });

  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { killTree(driver); resolve(-1); }, DRIVER_TIMEOUT_MS);
    driver.on("exit", (c) => { clearTimeout(timer); resolve(c ?? -1); });
  });

  const match = out.match(/DRIVE_RESULT (\{.*\})/);
  if (!match) {
    fail(`驱动没有返回结果（exit=${code}）`);
    console.error("驱动输出片段：\n" + tail(out));
  } else {
    const result = JSON.parse(match[1]);
    console.log("主题首帧结果：\n" + JSON.stringify(result, null, 2));
    if (!result.ok) {
      fail(`主题首帧未通过：${result.error ?? "存在失败主题"}`);
      if (result.pageText) console.error("页面片段：\n" + tail(result.pageText, 1000));
    } else {
      console.log(`✅ ${themes.length / 2} 套主题首帧与最终态全部通过`);
    }
    if (result.consoleErrorSample?.length) {
      fail("出现非预期 console 错误：\n" + result.consoleErrorSample.join("\n"));
    }
  }
  if (code !== 0 && !failures.length) fail(`驱动退出码非 0：${code}`);
} catch (err) {
  fail(String(err?.message ?? err));
  if (backendOut) console.error("后端日志尾部：\n" + tail(backendOut));
} finally {
  killTree(backend);
  await Bun.sleep(600);
  try { if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows 句柄 */ }
}

if (failures.length) {
  console.error(`\n❌ 主题首帧验证未通过（${failures.length} 项）`);
  process.exit(1);
}
console.log("\n✅ 主题首帧验证通过");
