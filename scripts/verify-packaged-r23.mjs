#!/usr/bin/env bun
/**
 * 打包 ZIP 直跑 MaxmaHere.exe 的 R23/R19/R21 联合实测（局域网 IP 真非 loopback 来源）。
 * 运行：cd web && ../bun-sidecar/bun.exe run ../scripts/verify-packaged-r23.mjs --app-dir <全新解压目录>
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import {
  RemoteRuntimeTransport,
  RUNTIME_TRANSPORT_METHODS,
  RuntimeTransportError,
} from "../web/src/lib/runtimeTransport.ts";

const APP_DIR = path.resolve(process.argv[process.argv.indexOf("--app-dir") + 1] || "");
const EXE = path.join(APP_DIR, "MaxmaHere.exe");
if (!APP_DIR || !fs.existsSync(EXE)) throw new Error(`--app-dir 必须包含 MaxmaHere.exe：${APP_DIR}`);
const dataDir = path.join(APP_DIR, "data");
const apiDir = path.join(dataDir, "api", "data");
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-pkg-r23-ws-"));
fs.writeFileSync(path.join(workspaceDir, "README.md"), "packaged r23 lan workspace\n", "utf8");

function detectLanIpv4() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const item of list || []) {
      if (item.family === "IPv4" && !item.internal && !item.address.startsWith("169.254.")) return item.address;
    }
  }
  throw new Error("未找到非回环局域网 IPv4 地址");
}
const LAN_IP = detectLanIpv4();
const BUN = path.join(APP_DIR, "resources", "maxma", "bun.exe");
const PROVIDER_ID = "stub-r23";
const MODEL_NAME = "stub-r23-model";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const report = { ok: false, lanIp: LAN_IP, checks: {}, samples: {}, results };
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail });
  report.checks[name] = Boolean(ok);
  console.log(`${ok ? "✓" : "✗"} ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 500)}` : ""}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

const apiPort = await freePort();
const cdpPort = await freePort();
const LOOP = `http://127.0.0.1:${apiPort}`;
const LAN = `http://${LAN_IP}:${apiPort}`;
let localToken = "";

async function req(base, route, { method = "GET", token, host, body } = {}) {
  const headers = {};
  if (token) headers["x-maxma-token"] = token;
  if (host) headers.host = host;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}${route}`, {
    method, headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

async function waitFor(label, fn, timeoutMs = 90_000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; last = v; } catch (e) { last = String(e?.message || e); }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}（last=${JSON.stringify(last)?.slice(0, 300)}）`);
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

function killTree(proc) {
  if (proc?.pid) {
    try { spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", timeout: 15_000 }); } catch { /* ignore */ }
  }
}

let appProc = null;
let appLog = "";
async function launch(extraEnv = {}) {
  const env = { ...process.env, MAXMA_API_PORT: String(apiPort), MAXMA_NO_MAGPIE: "1", MAXMA_PLUGIN_REGISTRY: "on" };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const key of ["MAXMA_BUN_HOST", "MAXMA_REMOTE_ACCESS", "MAXMA_ALLOWED_PUBLIC_HOSTS", "MAXMA_SESSION_WORKER_MODE"]) delete env[key];
  Object.assign(env, extraEnv);
  appLog = "";
  appProc = spawn(EXE, [`--remote-debugging-port=${cdpPort}`, "--no-sandbox"], { cwd: APP_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  appProc.stdout.on("data", (c) => { appLog = (appLog + String(c)).slice(-40_000); });
  appProc.stderr.on("data", (c) => { appLog = (appLog + String(c)).slice(-40_000); });
  await waitFor("loopback /api/health 200", async () => (await fetch(`${LOOP}/api/health`)).ok, 120_000, 500);
  localToken = (await (await fetch(`${LOOP}/api/auth/token`)).json()).token;
}

async function stopApp() {
  const p = appProc;
  appProc = null;
  if (p) {
    killTree(p);
    for (let i = 0; i < 40 && pidAlive(p.pid); i++) await sleep(100);
  }
}

const stubState = { requests: 0, lastUserText: "" };
const stubServer = http.createServer((reqIn, res) => {
  const url = reqIn.url || "";
  const replyJson = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (reqIn.method === "GET" && url.endsWith("/models")) return replyJson(200, { object: "list", data: [{ id: MODEL_NAME, object: "model" }] });
  if (reqIn.method !== "POST" || !url.includes("/chat/completions")) return replyJson(404, { error: "not found" });
  let raw = "";
  reqIn.on("data", (c) => { raw += c; });
  reqIn.on("end", async () => {
    stubState.requests += 1;
    let body = {};
    try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    stubState.lastUserText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
    const answer = stubState.lastUserText.includes("LAN_REMOTE_PROBE")
      ? "R23_REMOTE_REPLY_OK_8817"
      : "stub-ok";
    const id = `chatcmpl-r23-${stubState.requests}`;
    const created = Math.floor(Date.now() / 1000);
    const chunk = (delta, finish_reason, usage) => ({ id, object: "chat.completion.chunk", created, model: MODEL_NAME, choices: [{ index: 0, delta, ...(finish_reason !== undefined ? { finish_reason } : {}) }], ...(usage ? { usage } : {}) });
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(`data: ${JSON.stringify(chunk({ role: "assistant", content: "" }, null))}\n\n`);
    for (const part of answer.match(/.{1,6}/g) || [answer]) {
      res.write(`data: ${JSON.stringify(chunk({ content: part }, null))}\n\n`);
      await sleep(5);
    }
    res.write(`data: ${JSON.stringify(chunk({}, "stop", { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 }))}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
await new Promise((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
const stubPort = stubServer.address().port;

try {
  // 预置隔离数据目录与本地 stub 渠道（不访问外网模型）
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  fs.mkdirSync(apiDir, { recursive: true });
  fs.writeFileSync(path.join(apiDir, "providers.yaml"), Bun.YAML.stringify({
    providers: [{
      id: PROVIDER_ID, provider_type: "openai-completions", label: "R23 Stub", api_key: "stub-r23-key",
      base_url: `http://127.0.0.1:${stubPort}/v1`, models: [MODEL_NAME], enabled: true,
    }],
  }), "utf8");
  // 预置本地受信任外部插件用于 R20 打包内单插件热重载验收
  const extRoot = path.join(dataDir, "plugins", "pkg_r23_ext");
  fs.mkdirSync(path.join(extRoot, "sidecar"), { recursive: true });
  const extManifest = { id: "pkg_r23_ext", version: "1.0.0", apiVersion: 1, title: "R23包内扩展", description: "hot reload", scopes: ["sidecar"], capabilities: ["pkg_r23_cap"], tools: ["pkg_r23_echo"] };
  fs.writeFileSync(path.join(extRoot, "plugin.json"), JSON.stringify(extManifest), "utf8");
  fs.writeFileSync(path.join(extRoot, "sidecar", "index.mjs"), `export default { manifest: ${JSON.stringify(extManifest)}, registerTools(r) { r.register({ name: "pkg_r23_echo", label: "echo", description: "echo", parameters: { type: "object", properties: {} }, approval: "read", execute: async () => ({ content: [{ type: "text", text: "v1-ok" }] }) }); } };`, "utf8");

  // ── Launch 1：默认绑定（不设 MAXMA_BUN_HOST / MAXMA_REMOTE_ACCESS）只监听 loopback ──
  await launch({ MAXMA_SESSION_WORKER_MODE: "process" });
  let lanRefused = false;
  try { await fetch(`${LAN}/api/health`, { signal: AbortSignal.timeout(3000) }); } catch { lanRefused = true; }
  check("packaged_default_binds_loopback_only", lanRefused, { lan: LAN, refused: lanRefused });
  await stopApp();

  // ── Launch 2：显式 0.0.0.0 监听但 MAXMA_REMOTE_ACCESS=off → LAN 一律 403 LOOPBACK_ONLY ──
  await launch({ MAXMA_BUN_HOST: "0.0.0.0", MAXMA_REMOTE_ACCESS: "off", MAXMA_SESSION_WORKER_MODE: "process" });
  const sOff = await req(LOOP, "/api/sessions", { method: "POST", token: localToken, body: { cwd: workspaceDir } });
  const sidOff = sOff.body.session_id;
  const lanOffLocal = await req(LAN, `/api/runtime/${sidOff}/commands`, { method: "POST", token: localToken, body: { kind: "session_state" }, host: "localhost" });
  const lanOffHealth = await fetch(`${LAN}/api/health`).then((r) => r.status).catch(() => 0);
  check("packaged_remote_off_lan_403_even_with_valid_token",
    lanOffLocal.status === 403 && lanOffLocal.body?.error?.code === "LOOPBACK_ONLY" && lanOffHealth === 403,
    { commandStatus: lanOffLocal.status, code: lanOffLocal.body?.error?.code, healthStatus: lanOffHealth });
  await stopApp();

  // ── Launch 3：0.0.0.0 + MAXMA_REMOTE_ACCESS=on + 配对 → 设备令牌远程链路 + process Worker ──
  await launch({
    MAXMA_BUN_HOST: "0.0.0.0",
    MAXMA_REMOTE_ACCESS: "on",
    MAXMA_ALLOWED_PUBLIC_HOSTS: `maxma.example,${LAN_IP}`,
    MAXMA_SESSION_WORKER_MODE: "process",
  });
  const wsDir = path.join(workspaceDir);
  const sRes = await req(LOOP, "/api/sessions", { method: "POST", token: localToken, body: { cwd: wsDir } });
  const sid = sRes.body.session_id;
  await req(LOOP, `/api/sessions/${sid}/permission-mode`, { method: "PUT", token: localToken, body: { permission_mode: "auto" } });
  report.samples.sessionId = sid;

  // LAN 来源非回环校验：先伪造 Host 测试 Host 白名单，再配对
  const pc = await req(LOOP, "/api/remote/pairing-code", { method: "POST", token: localToken, body: { scopes: ["runtime:read", "runtime:write"], label: "lan-pkg-device" } });
  const pairingCode = pc.body.pairingCode;
  const exchange = await req(LAN, "/api/remote/pair", { method: "POST", host: "maxma.example", body: { code: pairingCode, label: "lan-pkg-device" } });
  const deviceToken = exchange.body.deviceToken;
  check("packaged_pair_exchange_over_lan_ip", exchange.status === 200 && /^maxma_rt_[0-9a-f]{64}$/.test(deviceToken || ""), { status: exchange.status });
  report.samples.deviceId = exchange.body.device?.id;

  const forgedHosts = [];
  for (const badHost of ["unknown.attacker.example", "localhost"]) {
    const r = await req(LAN, `/api/runtime/${sid}/state`, { token: deviceToken, host: badHost });
    forgedHosts.push({ host: badHost, status: r.status, code: r.body?.error?.code });
  }
  check("packaged_lan_forged_host_rejected", forgedHosts.every((h) => h.status === 403 && h.code === "HOST_NOT_ALLOWED"), forgedHosts);

  const localTokViaLan = await req(LAN, `/api/runtime/${sid}/state`, { token: localToken, host: "maxma.example" });
  check("packaged_local_token_not_accepted_from_lan", localTokViaLan.status === 401, { status: localTokViaLan.status });

  // RemoteRuntimeTransport（真实 fetch + 真实 WebSocket 子协议 token）
  const wsEvents = [];
  const transport = new RemoteRuntimeTransport({
    baseUrl: `${LAN}/api`,
    token: deviceToken,
  });
  const unsub = transport.onEvent(sid, (ev) => wsEvents.push({ seq: ev.seq, type: ev.type, epoch: ev.eventEpoch }));
  await sleep(300);
  const st1 = await transport.send(RUNTIME_TRANSPORT_METHODS.sessionState, { sessionId: sid });
  check("packaged_remote_session_state_via_transport", Boolean(st1?.ok), { ok: st1?.ok });

  // presence：loopback 上报 → 远程 session_state 读到 objectId/selectedIds
  await req(LOOP, `/api/runtime/${sid}/presence`, {
    method: "PUT", token: localToken,
    body: { pane: "deck", objectId: "deck:lan-r23-obj", selectedIds: ["slide-a", "slide-b"], selectionText: "远程选中片段" },
  });
  const stPresence = await transport.send(RUNTIME_TRANSPORT_METHODS.sessionState, { sessionId: sid });
  const presence = stPresence?.state?.presence ?? stPresence?.presence;
  check("packaged_presence_visible_in_remote_session_state",
    presence?.objectId === "deck:lan-r23-obj" && Array.isArray(presence?.selectedIds) && presence.selectedIds.includes("slide-a"),
    { presence });

  const promptReceipt = await transport.send(RUNTIME_TRANSPORT_METHODS.prompt, {
    sessionId: sid, message: "LAN_REMOTE_PROBE 请直接确认收到",
    options: { provider_id: PROVIDER_ID, model_name: MODEL_NAME },
  });
  report.samples.promptRunId = promptReceipt?.runId ?? promptReceipt?.receipt?.runId ?? null;
  const finalText = await waitFor("远程 prompt 模型回复落盘", async () => {
    const r = await req(LOOP, `/api/sessions/${sid}/last-assistant-text`, { token: localToken });
    const txt = r.body?.text || r.body?.content || "";
    return txt.includes("R23_REMOTE_REPLY_OK_8817") ? txt : null;
  }, 60_000);
  await sleep(600);
  const seqs = wsEvents.map((e) => e.seq);
  const nonDecreasing = seqs.every((s, i) => i === 0 || s >= seqs[i - 1]);
  check("packaged_remote_prompt_and_ws_events_over_lan",
    promptReceipt?.ok === true && finalText.includes("R23_REMOTE_REPLY_OK_8817") && wsEvents.length > 0 && nonDecreasing,
    { promptOk: promptReceipt?.ok, runId: report.samples.promptRunId, wsCount: wsEvents.length, nonDecreasing });

  // process 模式真实 Worker pid 来自独立子进程
  const workersRes = await req(LOOP, "/api/supervisor/workers", { token: localToken });
  const workerInfo = (workersRes.body.workers || []).find((w) => w.sessionId === sid);
  check("packaged_process_worker_real_pid", Boolean(workerInfo?.pid && workerInfo.pid !== appProc.pid && pidAlive(workerInfo.pid)), { workers: (workersRes.body.workers || []).map((w) => ({ sessionId: w.sessionId, pid: w.pid, status: w.status })) });
  report.samples.workerPid = workerInfo?.pid;

  // 远程越权：删会话 / 换本机 token / shell 全拒绝
  const otherRes = await req(LOOP, "/api/sessions", { method: "POST", token: localToken, body: { cwd: wsDir } });
  const otherSid = otherRes.body.session_id;
  const delRemote = await req(LAN, `/api/sessions/${otherSid}`, { method: "DELETE", token: deviceToken, host: "maxma.example" });
  const shellRemote = await req(LAN, `/api/sessions/${otherSid}/shell`, { method: "POST", token: deviceToken, host: "maxma.example", body: { command: "whoami" } });
  check("packaged_remote_negative_sensitive_endpoints",
    delRemote.status === 403 && shellRemote.status === 403 && (await req(LOOP, `/api/sessions/${otherSid}/messages`, { token: localToken })).status === 200,
    { delStatus: delRemote.status, shellStatus: shellRemote.status });

  // 本机 DELETE 会话联动终止对应 Worker 子进程
  const sDelRes = await req(LOOP, "/api/sessions", { method: "POST", token: localToken, body: { cwd: wsDir } });
  const sidDel = sDelRes.body.session_id;
  await req(LOOP, `/api/runtime/${sidDel}/commands`, { method: "POST", token: localToken, body: { kind: "session_state" } });
  const wBeforeDel = await waitFor("sidDel worker spawned", async () => {
    const r = await req(LOOP, "/api/supervisor/workers", { token: localToken });
    return (r.body.workers || []).find((w) => w.sessionId === sidDel)?.pid || null;
  }, 30_000);
  await req(LOOP, `/api/sessions/${sidDel}`, { method: "DELETE", token: localToken });
  await waitFor("sidDel worker exited", () => !pidAlive(wBeforeDel) || null, 15_000, 200);
  check("packaged_session_delete_kills_worker_pid", !pidAlive(wBeforeDel), { workerPid: wBeforeDel, aliveAfter: pidAlive(wBeforeDel) });

  // 吊销后立即失效（下一请求即 401 REMOTE_TOKEN_REVOKED）
  unsub();
  await transport.close();
  const devId = exchange.body.device.id;
  await req(LOOP, `/api/remote/devices/${devId}`, { method: "DELETE", token: localToken });
  const afterRevoke = new RemoteRuntimeTransport({ baseUrl: `${LAN}/api`, token: deviceToken, autoReconnect: false });
  const revokeErr = await afterRevoke.send(RUNTIME_TRANSPORT_METHODS.sessionState, { sessionId: sid }).catch((e) => e);
  await afterRevoke.close();
  check("packaged_revoke_immediate_error_code_passthrough",
    revokeErr instanceof RuntimeTransportError && (revokeErr.code === "REMOTE_TOKEN_REVOKED" || revokeErr.details?.error?.code === "REMOTE_TOKEN_REVOKED"),
    { code: revokeErr?.code });


  const reloadRes = await req(LOOP, "/api/plugin-registry/pkg_r23_ext/reload", { method: "POST", token: localToken, body: {} });
  const reloadBody = reloadRes.body || {};
  check("packaged_external_plugin_hot_reload",
    reloadRes.status === 200 && reloadRes.body?.ok !== false,
    { status: reloadRes.status, body: reloadBody });

  const auditFile = path.join(apiDir, "audit_log.jsonl");
  const auditText = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, "utf8") : "";
  const auditTargets = [...new Set(auditText.split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l).target; } catch { return null; } }).filter(Boolean))];
  check("packaged_audit_recorded_without_plaintext_secret",
    ["remote_pair_succeeded", "remote_device_revoked"].every((t) => auditTargets.includes(t)) && !auditText.includes(deviceToken) && !auditText.includes(pairingCode),
    { targets: auditTargets.filter((t) => t.startsWith("remote_")) });

  await stopApp();
  await sleep(1000);
  check("packaged_no_orphan_worker_after_app_exit", !workerInfo?.pid || !pidAlive(workerInfo.pid), { workerPid: workerInfo?.pid, alive: pidAlive(workerInfo?.pid) });

  report.ok = results.every((r) => r.ok);
} catch (err) {
  check("script_completed_without_exception", false, String(err?.stack || err));
  console.error(appLog.slice(-4000));
} finally {
  killTree(appProc);
  stubServer.close();
  report.ok = results.every((r) => r.ok) && results.length >= 15;
  const outFile = path.join("D:\\Maxma\\MaxmaHere\\artifacts", "packaged-r23-report.json");
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2), "utf8");
  console.log(`报告已写入 ${outFile}，总体 ok=${report.ok}`);
  process.exit(report.ok ? 0 : 1);
}
