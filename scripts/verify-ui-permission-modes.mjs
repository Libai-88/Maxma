/**
 * scripts/verify-ui-permission-modes.mjs — 四档权限的真实界面矩阵。
 *
 * 覆盖 `read_only` / `ask` / `operate` / `auto` 四档，每档验证：
 *   选择器四档可见 → 点选 aria-checked → REST GET 一致 → 第二窗口广播 →
 *   刷新保持 → 写工具/执行工具的真实审批行为。
 *
 * 假模型按用户提示里的 WRITE_PROBE_<mode>_<n> / BASH_PROBE_<mode>_<n>
 * 回一个工具调用；工具结果再回成 `[probe:<id>] 工具结果：…`，供界面断言。
 * 写探针用 remember_memory（落在临时 MAXMA_DATA_DIR），不碰真实工作区。
 *
 * 用法：
 *   bun scripts/verify-ui-permission-modes.mjs
 *   PERMISSION_SHOT_DIR=artifacts/validation/<日期>/permission bun scripts/verify-ui-permission-modes.mjs
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn } from "node:child_process";
import { requireBun } from "./_bun-bin.mjs";

const REPO = path.resolve(import.meta.dir, "..");
const BACKEND_PORT = Number(process.env.PERMISSION_BACKEND_PORT ?? 8291);
const STUB_PORT = Number(process.env.PERMISSION_STUB_PORT ?? 8292);
const BASE = `http://127.0.0.1:${BACKEND_PORT}`;
const SHOT_DIR = process.env.PERMISSION_SHOT_DIR ?? "";
const MODE_LABELS = {
  read_only: "只读（拒绝写入与执行）",
  ask: "逐次确认（写入与执行）",
  operate: "执行前确认（写入放行）",
  auto: "自动执行（策略内免确认）",
};
const DRIVER_TIMEOUT_MS = Number(process.env.PERMISSION_DRIVER_TIMEOUT_MS ?? 300_000);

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

// ── 假模型：按探针提示回工具调用，工具结果再回最终文本 ─────────
const stub = Bun.serve({
  port: STUB_PORT,
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/models")) {
      return Response.json({ object: "list", data: [{ id: "perm-stub-model", object: "model" }] });
    }
    if (!url.pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });

    const body = await req.json().catch(() => ({}));
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const lastUserIndex = messages.map((m) => m?.role).lastIndexOf("user");
    const lastUser = messages[lastUserIndex];
    const lastUserText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
    const probeMatch = lastUserText.match(/(WRITE|BASH)_PROBE_([a-z0-9_]+)/i);
    const probeKind = probeMatch ? probeMatch[1].toUpperCase() : null;
    const probeId = probeMatch ? `${probeKind.toLowerCase()}_${probeMatch[2]}` : null;
    const toolMsgs = messages.slice(lastUserIndex + 1).filter((m) => m?.role === "tool");
    const hasToolResult = toolMsgs.length > 0;
    const lastTool = toolMsgs[toolMsgs.length - 1];
    const toolText = typeof lastTool?.content === "string"
      ? lastTool.content
      : JSON.stringify(lastTool?.content ?? "");

    const chunk = (payload) => `data: ${JSON.stringify(payload)}\n\n`;
    const baseChunk = {
      id: "perm-stub",
      object: "chat.completion.chunk",
      created: 1,
      model: "perm-stub-model",
    };

    if (probeKind && !hasToolResult) {
      const toolName = probeKind === "WRITE" ? "remember_memory" : "bash";
      const args = probeKind === "WRITE"
        ? { content: `permission-probe-${probeId}`, category: "权限验证" }
        : { command: `echo permission-probe-${probeId}` };
      const payloads = [
        chunk({
          ...baseChunk,
          choices: [{
            index: 0,
            delta: {
              role: "assistant",
              content: null,
              tool_calls: [{
                index: 0,
                id: `call_${probeId}`,
                type: "function",
                function: { name: toolName, arguments: "" },
              }],
            },
          }],
        }),
        chunk({
          ...baseChunk,
          choices: [{
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] },
          }],
        }),
        chunk({ ...baseChunk, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
        "data: [DONE]\n\n",
      ];
      return new Response(new Blob(payloads).stream(), { headers: { "content-type": "text/event-stream" } });
    }

    const text = probeKind && hasToolResult
      ? `[probe:${probeId}] 工具结果：${toolText.slice(0, 1500)}`
      : "普通回复";
    const payloads = [
      chunk({ ...baseChunk, choices: [{ index: 0, delta: { role: "assistant", content: "" } }] }),
      chunk({ ...baseChunk, choices: [{ index: 0, delta: { content: text } }] }),
      chunk({ ...baseChunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
      "data: [DONE]\n\n",
    ];
    return new Response(new Blob(payloads).stream(), { headers: { "content-type": "text/event-stream" } });
  },
});
console.log(`假模型就绪：http://127.0.0.1:${STUB_PORT}`);

let backend = null;
let dataDir = "";
let backendOut = "";

try {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-permmode-"));
  backend = spawn(requireBun({ root: REPO, what: "权限矩阵验证" }), [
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

  await fetch(BASE + "/api/providers/local-perm-stub", { method: "DELETE", headers }).catch(() => {});
  const provider = await fetch(BASE + "/api/providers", {
    method: "POST",
    headers,
    body: JSON.stringify({
      id: "local-perm-stub",
      label: "权限矩阵验证渠道",
      base_url: `http://127.0.0.1:${STUB_PORT}/v1`,
      provider_type: "openai-completions",
      api_key: "stub-key",
      models: ["perm-stub-model"],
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

  const sessRes = await fetch(BASE + "/api/sessions", { method: "POST", headers });
  const sess = await sessRes.json().catch(() => ({}));
  if (!sess.session_id) throw new Error(`建会话失败 HTTP ${sessRes.status}`);
  console.log(`会话：${sess.session_id}`);

  const driverPath = path.join(REPO, "scripts", "_ui-permission-driver.cjs");
  const electronPath = path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe");
  const env = {
    ...process.env,
    DRIVE_BASE: BASE,
    DRIVE_TOKEN: token,
    DRIVE_SESSION_ID: sess.session_id,
    DRIVE_PROVIDER: "local-perm-stub",
    DRIVE_MODEL: "perm-stub-model",
    DRIVE_MODE_LABELS: JSON.stringify(MODE_LABELS),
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
    console.log("权限矩阵结果：\n" + JSON.stringify(result, null, 2));
    if (!result.ok) {
      fail(`权限矩阵未通过：${result.error ?? "存在失败档位"}`);
      if (result.pageTextA) console.error("A 页面片段：\n" + tail(result.pageTextA, 1200));
    } else {
      console.log("✅ 四档权限矩阵全部通过");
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
  try { stub.stop(); } catch {}
  killTree(backend);
  await Bun.sleep(600);
  try { if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows 句柄 */ }
}

if (failures.length) {
  console.error(`\n❌ 权限矩阵验证未通过（${failures.length} 项）`);
  process.exit(1);
}
console.log("\n✅ 权限矩阵验证通过");
