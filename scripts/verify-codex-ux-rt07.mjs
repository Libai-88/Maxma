/**
 * scripts/verify-codex-ux-rt07.mjs — RT-07 Diff/检查点 UX 真实端到端验收（假 OpenAI SSE 零额度 + Electron 真实界面）。
 * 验收判据全部由父进程在文件系统与后端 REST 独立复核：磁盘文件内容真实回滚、后端会话消息真实撤回。
 *
 * 用法：bun scripts/verify-codex-ux-rt07.mjs
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { requireBun } from "./_bun-bin.mjs";

const REPO = path.resolve(import.meta.dir, "..");
const REPLY1 = "RT07_REPLY_FIRST_8842";
const REPLY2 = "RT07_REPLY_SECOND_9921";
const MSG_ONE = "第一轮验证问题 MSG_ONE_A";
const MSG_TWO = "第二轮验证问题 MSG_TWO_B";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function killTree(pid) {
  if (!pid) return;
  try { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
}

function runGit(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
  return r.stdout;
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-e2e-data-"));
const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-e2e-repo-"));
let backend = null;
let stub = null;
let driver = null;
let stubTurnSeq = 0;

const failures = [];

try {
  // 1. 准备 git 仓库：提交原文件 → 改成模拟模型改坏的内容；外加一个未跟踪文件
  runGit(repoDir, ["init", "-q"]);
  runGit(repoDir, ["config", "user.email", "rt07@e2e.local"]);
  runGit(repoDir, ["config", "user.name", "rt07"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(repoDir, "notes.txt"), "original-line\nsecond-base\n");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-qm", "base"]);
  fs.writeFileSync(path.join(repoDir, "notes.txt"), "modified-by-agent\nsecond-base\n");
  fs.writeFileSync(path.join(repoDir, "untracked.txt"), "keep-untracked\n");

  // 2. 假 OpenAI SSE 服务（按用户消息文本稳定回包，不受标题生成等后台请求干扰）
  stub = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname.endsWith("/models")) return Response.json({ object: "list", data: [{ id: "ui-stub-model", object: "model" }] });
      if (u.pathname.endsWith("/chat/completions")) {
        const body = await req.json().catch(() => ({}));
        if (body.stream !== true) {
          return Response.json({ id: "c0", object: "chat.completion", model: "ui-stub-model", choices: [{ index: 0, message: { role: "assistant", content: "TITLE_OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } });
        }
        stubTurnSeq += 1;
        const reply = stubTurnSeq === 1 ? REPLY1 : REPLY2;
        if (body.stream === false) {
          return Response.json({ id: "c1", object: "chat.completion", model: "ui-stub-model", choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } });
        }
        const payloads = [
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "ui-stub-model", choices: [{ index: 0, delta: { content: reply } }] })}\n\n`,
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "ui-stub-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })}\n\n`,
          "data: [DONE]\n\n",
        ];
        return new Response(new Blob(payloads).stream(), { headers: { "content-type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const stubPort = stub.port;
  const backendPort = await freePort();
  const base = `http://127.0.0.1:${backendPort}`;

  backend = spawn(requireBun({ root: REPO, what: "RT-07 E2E" }), ["run", path.join(REPO, "bun-backend", "src", "server.ts")], {
    cwd: path.join(REPO, "bun-backend"),
    env: {
      ...process.env,
      MAXMA_DATA_DIR: dataDir,
      MAXMA_BUNDLE_DIR: REPO,
      MAXMA_EXE_DIR: REPO,
      PI_CODING_AGENT_DIR: path.join(dataDir, "pi"),
      MAXMA_BUN_PORT: String(backendPort),
      MAXMA_API_PORT: String(backendPort),
      MAXMA_BUN_HOST: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let backendLog = "";
  backend.stdout.on("data", (c) => { backendLog += String(c); });
  backend.stderr.on("data", (c) => { backendLog += String(c); });

  let ready = false;
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(base + "/api/health")).ok) { ready = true; break; } } catch { /* retry */ }
    await sleep(400);
  }
  if (!ready) throw new Error("后端未就绪：\n" + backendLog.slice(-2000));

  const token = (await (await fetch(base + "/api/auth/token")).json()).token;
  const H = { "x-maxma-token": token, "content-type": "application/json" };
  const post = (p, body) => fetch(base + p, { method: "POST", headers: H, body: body === undefined ? undefined : JSON.stringify(body) });

  const prov = await post("/api/providers", {
    id: "local-ui-stub", label: "本地界面验证渠道", base_url: `http://127.0.0.1:${stubPort}/v1`,
    provider_type: "openai-completions", api_key: "sk-dummy-local", models: ["ui-stub-model"], enabled: true,
  });
  if (!prov.ok) throw new Error("注册假渠道失败 HTTP " + prov.status);

  const ob = await fetch(base + "/api/onboarding/state", {
    method: "PUT", headers: H,
    body: JSON.stringify({ completed: true, preferences: { displayName: "验证", language: "zh-CN", workspace: "personal" } }),
  });
  if (!ob.ok) throw new Error("标记引导完成失败 HTTP " + ob.status);

  const rootRes = await post("/api/workspace/roots", { path: repoDir, label: "RT07验证仓库" });
  if (!rootRes.ok) throw new Error("注册工作区根失败 HTTP " + rootRes.status + " " + (await rootRes.text()));

  const sessRes = await post("/api/sessions");
  const sessBody = await sessRes.json();
  const sid = sessBody.session_id;
  if (!sid) throw new Error("创建会话失败：" + JSON.stringify(sessBody));

  const electronExe = path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe");
  const driverEnv = {
    ...process.env,
    DRIVE_BASE: base,
    DRIVE_TOKEN: token,
    DRIVE_SESSION_ID: sid,
    DRIVE_PROVIDER: "local-ui-stub",
    DRIVE_MODEL: "ui-stub-model",
    DRIVE_REPLY1: REPLY1,
    DRIVE_REPLY2: REPLY2,
    DRIVE_MSG_ONE: MSG_ONE,
    DRIVE_MSG_TWO: MSG_TWO,
  };
  delete driverEnv.ELECTRON_RUN_AS_NODE;
  delete driverEnv.ELECTRON_NO_ATTACH_CONSOLE;

  driver = spawn(electronExe, [path.join(REPO, "scripts", "_ui-rt07-driver.cjs")], { env: driverEnv, stdio: ["ignore", "pipe", "pipe"] });
  let driverOut = "";
  driver.stdout.on("data", (c) => { driverOut += String(c); });
  driver.stderr.on("data", (c) => { driverOut += String(c); });
  const driverCode = await new Promise((resolve) => {
    const timer = setTimeout(() => { killTree(driver.pid); resolve(-1); }, 150_000);
    driver.on("exit", (code) => { clearTimeout(timer); resolve(code ?? -1); });
  });
  const m = driverOut.match(/DRIVE_RESULT (\{.*\})/);
  const drive = m ? JSON.parse(m[1]) : null;
  console.log("[RT-07 E2E] 界面驱动结果：", JSON.stringify(drive, null, 2));
  if (!drive) failures.push("未拿到界面驱动结果：" + driverOut.slice(-1500));

  // 父进程独立复核（不依赖界面自述）
  const diskContent = fs.readFileSync(path.join(repoDir, "notes.txt"), "utf8");
  const untrackedStillThere = fs.existsSync(path.join(repoDir, "untracked.txt"));
  const gitStatus = await (await fetch(`${base}/api/git/status?root_id=${encodeURIComponent(JSON.parse(await (await fetch(`${base}/api/workspace/roots`, { headers: H })).text()).roots[0].id)}`, { headers: H })).json();
  const gitDiff = await (await fetch(`${base}/api/git/diff?root_id=${encodeURIComponent(gitStatus.repoRoot ? JSON.parse(await (await fetch(`${base}/api/workspace/roots`, { headers: H })).text()).roots[0].id : "")}&path=notes.txt`, { headers: H })).json().catch(() => ({ patch: null }));
  const msgAfter = await (await fetch(`${base}/api/sessions/${sid}/messages?limit=50`, { headers: H })).json();

  console.log("[RT-07 E2E] 父进程独立复核：", JSON.stringify({
    diskContent, untrackedStillThere, statusFiles: gitStatus.files?.map((f) => f.path), diffPatch: gitDiff.patch,
    backendMessagesCount: Array.isArray(msgAfter.messages) ? msgAfter.messages.length : -1, driverExit: driverCode,
  }, null, 2));

  if (diskContent !== "original-line\nsecond-base\n") failures.push(`磁盘 notes.txt 未真实回滚：${JSON.stringify(diskContent)}`);
  if (!untrackedStillThere) failures.push("未跟踪文件 untracked.txt 被误删");
  if (!Array.isArray(gitStatus.files) || gitStatus.files.some((f) => f.path === "notes.txt")) failures.push("git status 中 notes.txt 未恢复干净");
  if (Array.isArray(msgAfter.messages) && msgAfter.messages.some((x) => x.role === "human" || x.role === "user")) failures.push("后端会话分支仍存在 user/human 消息，undo 未生效");
  if (!drive || !drive.ok) failures.push("界面 E2E 驱动未通过：" + (drive?.error || "未知"));

  if (failures.length) {
    console.error("RT-07 UX E2E FAIL:", failures);
    process.exitCode = 1;
  } else {
    console.log("RT-07 UX E2E PASS：消息检查点回退（服务端分支+界面双刷新）与整文件工作区回退（磁盘+diff+界面三刷新）均真实通过，未跟踪文件完好。");
    process.exitCode = 0;
  }
} catch (e) {
  console.error("RT-07 E2E 异常：", e);
  process.exitCode = 1;
} finally {
  if (driver) killTree(driver.pid);
  if (backend) killTree(backend.pid);
  try { stub?.stop(true); } catch { /* ignore */ }
  await sleep(500);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(repoDir, { recursive: true, force: true }); } catch { /* ignore */ }
  setTimeout(() => process.exit(process.exitCode || 0), 2000).unref();
}
