/**
 * scripts/verify-ws-outage.mjs — 真实界面断线 / 重连验收。
 *
 * ## 为什么需要它
 *
 * `_ws-outage-harness.mjs` 早就能模拟「后端活着、只有 WS 不通」，但一直靠人手开浏览器、
 * 手动点断线、肉眼看待重连。P8 因此只能把「浏览器真实网络切换」列为 NEXT。
 *
 * 这个脚本把整条链路接起来：
 *   8280 假模型（_ws-outage-harness 自带）
 *   8272 WS 代理（可拒绝新 WS / 踢掉现有 WS）
 *   8271 真实后端（本脚本起，临时数据目录）
 *   真实 Electron 界面（桌面依赖自带，不另装浏览器）
 *
 * ## 两个场景
 *
 *   single      单窗口：流式中途踢断 → 断线提示 + 中断轮次落库 → 恢复代理 → 自动重连 →
 *               第二轮完整回复。验证的是用户最常见的「聊到一半网断了」。
 *   two-window  双窗口同会话：只踢最老的一条 WS → A 提示并重连，B 不受影响。
 *               验证的是「某个窗口断线、其它窗口不被误伤」。
 *
 * ## 用法
 *
 *   bun scripts/verify-ws-outage.mjs
 *   WS_OUTAGE_SHOT_DIR=artifacts/validation/<日期>/ws-outage bun scripts/verify-ws-outage.mjs
 *
 * 退出码 0 = 两个场景都通过。端口固定为 8271/8272/8280（与 harness 文档一致），
 * 跑之前确认没有被旧进程占用；脚本失败时会打印后端/代理/驱动的尾部日志。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn } from "node:child_process";
import { requireBun } from "./_bun-bin.mjs";

const REPO = path.resolve(import.meta.dir, "..");
const BACKEND_PORT = Number(process.env.WS_OUTAGE_BACKEND_PORT ?? 8271);
const PROXY_PORT = Number(process.env.WS_OUTAGE_PROXY_PORT ?? 8272);
const STUB_PORT = Number(process.env.WS_OUTAGE_STUB_PORT ?? 8280);
const BASE = `http://127.0.0.1:${BACKEND_PORT}`;
const PROXY = `http://127.0.0.1:${PROXY_PORT}`;
const REPLY = "这是本地假模型逐字输出的内容用于验证流式中断";
const SHOT_DIR = process.env.WS_OUTAGE_SHOT_DIR ?? "";
const DRIVER_TIMEOUT_MS = Number(process.env.WS_OUTAGE_DRIVER_TIMEOUT_MS ?? 180_000);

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
  return waitFor(async () => {
    const r = await fetch(BASE + "/api/health");
    return r.ok;
  }, timeoutMs, "后端健康检查");
}

async function createSession(headers) {
  const res = await fetch(BASE + "/api/sessions", { method: "POST", headers });
  const body = await res.json().catch(() => ({}));
  if (!body.session_id) throw new Error(`建会话失败 HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body.session_id;
}

function runDriver(scenario, sessionId) {
  return new Promise((resolve) => {
    const driverPath = path.join(REPO, "scripts", "_ui-ws-outage-driver.cjs");
    const electronPath = path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe");
    if (!fs.existsSync(driverPath)) return resolve({ ok: false, error: `缺少驱动：${driverPath}` });
    if (!fs.existsSync(electronPath)) return resolve({ ok: false, error: `缺少 Electron：${electronPath}` });

    const env = {
      ...process.env,
      DRIVE_PROXY_BASE: PROXY,
      DRIVE_REPLY: REPLY,
      DRIVE_SESSION_ID: sessionId,
      DRIVE_PROVIDER: "local-ws-stub",
      DRIVE_MODEL: "stub-stream",
      DRIVE_SCENARIO: scenario,
      DRIVE_SHOT_DIR: SHOT_DIR,
    };
    // 必须真正删掉，不能设成空字符串；否则 Electron 退化成纯 Node。
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_NO_ATTACH_CONSOLE;

    const child = spawn(electronPath, [driverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => { out += String(c); });
    child.stderr.on("data", (c) => { out += String(c); });

    const timer = setTimeout(() => {
      killTree(child);
      resolve({ scenario, ok: false, error: `驱动超时（${DRIVER_TIMEOUT_MS}ms）`, raw: tail(out) });
    }, DRIVER_TIMEOUT_MS);

    child.on("exit", (code) => {
      clearTimeout(timer);
      const match = out.match(/DRIVE_RESULT (\{.*\})/);
      if (!match) {
        return resolve({ scenario, ok: false, error: `驱动没有返回结果（exit=${code}）`, raw: tail(out) });
      }
      try {
        const parsed = JSON.parse(match[1]);
        parsed.exitCode = code;
        resolve(parsed);
      } catch (err) {
        resolve({ scenario, ok: false, error: `DRIVE_RESULT 解析失败：${err}`, raw: tail(out) });
      }
    });
  });
}

let backend = null;
let harness = null;
let dataDir = "";
let harnessDir = "";
let backendOut = "";
let harnessOut = "";

try {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-wsout-"));
  harnessDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-wsout-h-"));

  // 1) 先起代理 + 假模型；控制面就绪后再起后端。
  harness = spawn(requireBun({ root: REPO, what: "断线重连验证" }), [
    "run", path.join(REPO, "scripts", "_ws-outage-harness.mjs"),
  ], {
    cwd: REPO,
    env: {
      ...process.env,
      MAXMA_WS_HARNESS_DIR: harnessDir,
      MAXMA_WS_STUB_PORT: String(STUB_PORT),
      MAXMA_WS_PROXY_PORT: String(PROXY_PORT),
      MAXMA_WS_STUB_CHUNK_MS: "350",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  harness.stdout.on("data", (c) => { harnessOut += String(c); });
  harness.stderr.on("data", (c) => { harnessOut += String(c); });

  await waitFor(async () => {
    const r = await fetch(PROXY + "/__ctl");
    return r.ok;
  }, 30_000, "WS 代理控制面");
  console.log(`代理就绪：${PROXY} -> ${BASE}`);

  // 2) 真实后端：临时数据目录，端口与 harness 的 UP 对齐。
  backend = spawn(requireBun({ root: REPO, what: "断线重连验证" }), [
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
  console.log(`数据目录：${dataDir}`);

  const token = (await (await fetch(BASE + "/api/auth/token")).json()).token;
  const headers = { "x-maxma-token": token, "content-type": "application/json" };

  // 3) 注册假渠道 + 完成引导，否则界面停在欢迎页。
  await fetch(BASE + "/api/providers/local-ws-stub", { method: "DELETE", headers }).catch(() => {});
  const provider = await fetch(BASE + "/api/providers", {
    method: "POST",
    headers,
    body: JSON.stringify({
      id: "local-ws-stub",
      label: "断线验证渠道",
      base_url: `http://127.0.0.1:${STUB_PORT}/v1`,
      provider_type: "openai-completions",
      api_key: "stub-key",
      models: ["stub-stream"],
      enabled: true,
    }),
  });
  if (!provider.ok) throw new Error(`注册假渠道失败 HTTP ${provider.status}`);

  const ob = await fetch(BASE + "/api/onboarding/state", {
    method: "PUT",
    headers,
    body: JSON.stringify({
      completed: true,
      preferences: { displayName: "验证用", language: "zh-CN", workspace: "personal" },
    }),
  });
  if (!ob.ok) throw new Error(`标记引导完成失败 HTTP ${ob.status}`);

  // 4) 单窗口场景。
  const singleSid = await createSession(headers);
  console.log(`\n[1/2] 单窗口断线重连，会话 ${singleSid}`);
  const single = await runDriver("single", singleSid);
  console.log(JSON.stringify(single, null, 2));
  if (!single.ok) {
    fail(`单窗口场景未通过：${single.error ?? "断言失败"}`);
    if (single.pageText) console.error("页面片段：\n" + tail(single.pageText, 1200));
    if (single.raw) console.error("驱动输出：\n" + single.raw);
  } else {
    console.log("✅ 单窗口：断线提示 → 中断落库 → 自动重连 → 第二轮完整回复");
  }

  // 5) 双窗口场景（同一会话，两个真实 BrowserWindow）。
  const twoSid = await createSession(headers);
  console.log(`\n[2/2] 双窗口只踢最老连接，会话 ${twoSid}`);
  const two = await runDriver("two-window", twoSid);
  console.log(JSON.stringify(two, null, 2));
  if (!two.ok) {
    fail(`双窗口场景未通过：${two.error ?? "断言失败"}`);
    if (two.pageTextA) console.error("A 页面片段：\n" + tail(two.pageTextA, 900));
    if (two.pageTextB) console.error("B 页面片段：\n" + tail(two.pageTextB, 900));
    if (two.raw) console.error("驱动输出：\n" + two.raw);
  } else {
    console.log("✅ 双窗口：只踢最老连接，A 重连，B 不受影响");
  }

  // 6) 控制台错误：断线/握手失败时浏览器会打 WebSocket error，这是预期噪声；
  //    真正要拦的是渲染进程崩溃、未捕获异常这类。
  for (const [label, r] of [["single", single], ["two-window", two]]) {
    const unexpected = (r.consoleErrors ?? []).filter((line) =>
      !/WebSocket|ws:\/\//i.test(line) && !/ERR_CONNECTION|Failed to fetch/i.test(line),
    );
    if (unexpected.length) {
      fail(`${label} 出现非预期 console 错误：\n${unexpected.slice(0, 6).join("\n")}`);
    }
  }
} catch (err) {
  fail(String(err?.message ?? err));
  if (backendOut) console.error("后端日志尾部：\n" + tail(backendOut));
  if (harnessOut) console.error("代理日志尾部：\n" + tail(harnessOut));
} finally {
  killTree(backend);
  killTree(harness);
  await Bun.sleep(600);
  try { if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows 句柄 */ }
  try { if (harnessDir) fs.rmSync(harnessDir, { recursive: true, force: true }); } catch { /* Windows 句柄 */ }
}

if (failures.length) {
  console.error(`\n❌ 断线重连验证未通过（${failures.length} 项）`);
  process.exit(1);
}
console.log("\n✅ 断线重连验证通过");
