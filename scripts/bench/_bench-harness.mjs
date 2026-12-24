/**
 * scripts/bench/_bench-harness.mjs — run-bench 的基础设施（不是可独立执行的入口）。
 *
 * 承担四件事：隔离数据目录与后端子进程、本机 OpenAI 兼容模型 stub、
 * 进程树 RSS 采样、Electron 驱动控制通道。所有端口都是 `0` 临时端口。
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";

export const HOST = "127.0.0.1";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const round2 = (value) => Math.round(value * 100) / 100;

export function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))];
}

export function killTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGKILL");
  } catch { /* best effort */ }
}

export async function getFreePort(host = HOST) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, host, () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

export function gitCommit(repo) {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * @param {{ repo: string, bun: string, workerMode: string, providerId: string, modelName: string, host?: string }} options
 */
export function createHarness(options) {
  const { repo, bun, workerMode, providerId, modelName } = options;
  const host = options.host || HOST;
  const backendLog = [];
  const stub = { tokens: 24, gapMs: 4, requests: 0, port: 0, server: null };

  // ── 进程树 RSS ──
  function snapshotProcesses() {
    if (process.platform !== "win32") {
      const res = spawnSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
      if (res.status !== 0) throw new Error("无法枚举进程内存：ps 失败");
      return res.stdout.trim().split("\n").map((line) => {
        const [pid, ppid, rssKb] = line.trim().split(/\s+/).map(Number);
        return { pid, ppid, rssKb };
      }).filter((row) => Number.isFinite(row.pid) && Number.isFinite(row.rssKb));
    }
    const query = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress";
    for (const shell of [process.env.MAXMA_BENCH_PS, "pwsh", "powershell"].filter(Boolean)) {
      const res = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", query], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      if (res.status !== 0 || !res.stdout?.trim()) continue;
      const parsed = JSON.parse(res.stdout);
      return (Array.isArray(parsed) ? parsed : [parsed]).map((row) => ({
        pid: Number(row.ProcessId), ppid: Number(row.ParentProcessId), rssKb: Math.round(Number(row.WorkingSetSize || 0) / 1024),
      }));
    }
    throw new Error("无法枚举进程内存：pwsh / powershell 都不可用");
  }

  function treeRssMb(rootPid) {
    const rows = snapshotProcesses();
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const children = new Map();
    for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) || []), row.pid]);
    const seen = new Set();
    const stack = [rootPid];
    let rssKb = 0;
    let processes = 0;
    while (stack.length) {
      const pid = stack.pop();
      if (seen.has(pid)) continue;
      seen.add(pid);
      const row = byPid.get(pid);
      if (row) {
        rssKb += row.rssKb;
        processes += 1;
      }
      for (const child of children.get(pid) || []) stack.push(child);
    }
    if (processes === 0) throw new Error(`进程 ${rootPid} 已不在进程表中，无法测量 RSS`);
    return { mb: rssKb / 1024, processes };
  }

  // ── 本机 OpenAI 兼容模型 stub ──
  function startModelStub() {
    const server = http.createServer((req, res) => {
      const url = req.url || "";
      const reply = (code, payload) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.method === "GET" && url.endsWith("/models")) {
        reply(200, { object: "list", data: [{ id: modelName, object: "model" }] });
        return;
      }
      if (req.method !== "POST" || !url.includes("/chat/completions")) {
        reply(404, { error: "not found" });
        return;
      }
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", async () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch { /* 空 body 走默认分支 */ }
        stub.requests += 1;
        const created = Math.floor(Date.now() / 1000);
        const id = `chatcmpl-bench-${stub.requests}`;
        const chunk = (delta, finishReason, usage) => ({
          id, object: "chat.completion.chunk", created, model: modelName,
          choices: [{ index: 0, delta, finish_reason: finishReason }], ...(usage ? { usage } : {}),
        });
        if (body.stream !== true) {
          reply(200, {
            id, object: "chat.completion", created, model: modelName,
            choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 },
          });
          return;
        }
        const { tokens, gapMs } = stub;
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
        send(chunk({ role: "assistant", content: "" }, null));
        for (let i = 0; i < tokens; i += 1) {
          send(chunk({ content: `tok${i} ` }, null));
          if (gapMs > 0) await sleep(gapMs);
        }
        send(chunk({}, "stop", { prompt_tokens: 8, completion_tokens: tokens, total_tokens: 8 + tokens }));
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, host, () => {
        stub.server = server;
        stub.port = server.address().port;
        resolve(stub.port);
      });
    });
  }

  function closeModelStub() {
    try { stub.server?.close(); } catch { /* 已关闭 */ }
  }

  // ── 隔离数据目录与后端子进程 ──
  function seedDataDir(dataDir) {
    const apiData = path.join(dataDir, "api", "data");
    fs.mkdirSync(apiData, { recursive: true });
    const yaml = [
      "providers:",
      `  - id: ${providerId}`,
      "    provider_type: openai-completions",
      "    label: Bench Stub",
      "    api_key: bench-stub-key",
      `    base_url: http://${host}:${stub.port}/v1`,
      "    models:",
      `      - ${modelName}`,
      "    enabled: true",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(apiData, "providers.yaml"), yaml, "utf8");
  }

  function backendEnv(dataDir, port) {
    const env = {
      ...process.env,
      MAXMA_DATA_DIR: dataDir,
      MAXMA_AGENT_STORE_DB: path.join(dataDir, "agent-store.db"),
      MAXMA_DOC_INDEX_DB: path.join(dataDir, "doc-index.db"),
      MAXMA_USER_SKILLS_DIR: path.join(dataDir, "skills"),
      MAXMA_BUNDLE_DIR: repo, MAXMA_EXE_DIR: repo,
      PI_CODING_AGENT_DIR: path.join(dataDir, "pi"),
      MAXMA_BUN_PORT: String(port), MAXMA_API_PORT: String(port), MAXMA_BUN_HOST: host,
      MAXMA_SESSION_WORKER_MODE: workerMode,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_NO_ATTACH_CONSOLE;
    return env;
  }

  function spawnBackend(dataDir, port) {
    const child = spawn(bun, ["run", path.join(repo, "bun-backend", "src", "server.ts")], {
      cwd: path.join(repo, "bun-backend"), env: backendEnv(dataDir, port), stdio: ["ignore", "pipe", "pipe"],
    });
    const collect = (chunk) => {
      backendLog.push(String(chunk));
      if (backendLog.length > 400) backendLog.shift();
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    return child;
  }

  async function waitHealthy(origin, child, timeoutMs = 90_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (child && child.exitCode !== null) {
        throw new Error(`后端子进程提前退出（exit=${child.exitCode}）：${backendLog[backendLog.length - 1] || ""}`);
      }
      try {
        if ((await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(5_000) })).ok) return;
      } catch { /* 还在启动 */ }
      await sleep(150);
    }
    throw new Error(`后端在 ${timeoutMs}ms 内未就绪：${backendLog.slice(-4).join("")}`);
  }

  // ── Electron 驱动控制通道 ──
  function createChannel() {
    const queue = [];
    const pending = new Map();
    const key = crypto.randomBytes(24).toString("hex");
    let seq = 1;
    let server = null;

    function runCommand(action, extra = {}, timeoutMs = 120_000) {
      const id = seq++;
      queue.push({ seq: id, action, ...extra });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`driver ${action} 超时`));
        }, timeoutMs);
        pending.set(id, (body) => {
          clearTimeout(timer);
          if (!body.ok) reject(new Error(`driver ${action} 失败：${body.error}`));
          else resolve(body.data);
        });
      });
    }

    async function start() {
      await new Promise((resolve) => {
        server = http.createServer((req, res) => {
          const json = (code, payload) => {
            res.writeHead(code, { "content-type": "application/json" });
            res.end(JSON.stringify(payload));
          };
          if (req.headers["x-drive-key"] !== key) {
            json(403, { ok: false });
            return;
          }
          if (req.method === "GET" && req.url?.startsWith("/command")) {
            const after = Number(new URL(req.url, `http://${host}`).searchParams.get("after") || 0);
            json(200, { command: queue.find((item) => item.seq > after) || null });
            return;
          }
          if (req.method !== "POST" || req.url !== "/result") {
            json(404, { ok: false });
            return;
          }
          let raw = "";
          req.on("data", (chunk) => { raw += chunk; });
          req.on("end", () => {
            const body = JSON.parse(raw || "{}");
            const resolvePending = pending.get(body.seq);
            if (resolvePending) {
              pending.delete(body.seq);
              resolvePending(body);
            }
            json(200, { ok: true });
          });
        });
        server.listen(0, host, resolve);
      });
      return `http://${host}:${server.address().port}`;
    }

    const jsEval = (fn, arg, timeoutMs = 60_000) =>
      runCommand("eval", { code: `(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})` }, timeoutMs);

    async function waitJs(fn, arg, timeoutMs = 45_000, label = "条件") {
      const deadline = Date.now() + timeoutMs;
      let last;
      while (Date.now() < deadline) {
        try {
          last = await jsEval(fn, arg, 20_000);
          if (last) return last;
        } catch { /* 重试 */ }
        await sleep(250);
      }
      throw new Error(`等待超时：${label}（last=${JSON.stringify(last)?.slice(0, 400)}）`);
    }

    const close = () => { try { server?.close(); } catch { /* 已关闭 */ } };

    return { key, start, runCommand, jsEval, waitJs, close };
  }

  return {
    host, stub, backendLog, createChannel, treeRssMb, startModelStub, closeModelStub,
    seedDataDir, backendEnv, spawnBackend, waitHealthy,
  };
}
