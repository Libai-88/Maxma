import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { closeSharedConnections, withConnection } from "../src/db/core";
import { createPrincipalAuthMiddleware, resolveWsUpgradePrincipal, principalAllowsWsMessage } from "../src/middleware/auth-principal";
import { createRuntimeRoutes } from "../src/routes/runtime";
import { createRemoteAuthRoutes } from "../src/routes/remote-auth";
import { getApiDataDir } from "../src/app-paths";
import {
  exchangePairingCode,
  listRemoteDevices,
  resetPairRateLimitsForTests,
  verifyDeviceToken,
} from "../src/services/remote-auth";
import type { RuntimeCommandEntry } from "../src/services/runtime-entry";
import type { SessionRuntimeRegistry } from "../src/services/session-runtime";

const SID = "0123456789abcdef0123456789abcdef";
const LOCAL_TOKEN = "local-master-token-0123456789abcdef";

let dir: string;
let saved: Record<string, string | undefined>;
let app: Hono;
let forbiddenHandlersHit: number;

function fetchFrom(path: string, opts: { method?: string; token?: string; host?: string; peer?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers["x-maxma-token"] = opts.token;
  if (opts.host) headers.host = opts.host;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const peer = opts.peer ?? "127.0.0.1";
  return app.fetch(
    new Request(`http://${opts.host ?? "127.0.0.1"}${path}`, {
      method: opts.method ?? "GET",
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
    { server: { requestIP: () => ({ address: peer }) } },
  );
}

async function issueDevice(scopes: Array<"runtime:read" | "runtime:write"> = ["runtime:read", "runtime:write"], label = "test-device") {
  const res = await fetchFrom("/api/remote/pairing-code", {
    method: "POST", token: LOCAL_TOKEN, body: { scopes, label },
  });
  expect(res.status).toBe(200);
  const { pairingCode } = await res.json() as { pairingCode: string };
  const exchange = exchangePairingCode({ code: pairingCode, ip: "10.0.0.8", label });
  expect(exchange.ok).toBe(true);
  return { pairingCode, deviceToken: exchange.ok ? exchange.deviceToken : "", device: exchange.ok ? exchange.device : undefined! };
}

beforeEach(() => {
  closeSharedConnections();
  dir = mkdtempSync(join(tmpdir(), "maxma-r23-"));
  saved = {
    MAXMA_DATA_DIR: process.env.MAXMA_DATA_DIR,
    MAXMA_REMOTE_ACCESS: process.env.MAXMA_REMOTE_ACCESS,
    MAXMA_ALLOWED_PUBLIC_HOSTS: process.env.MAXMA_ALLOWED_PUBLIC_HOSTS,
    MAXMA_RUNTIME_V2: process.env.MAXMA_RUNTIME_V2,
  };
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_REMOTE_ACCESS = "on";
  process.env.MAXMA_ALLOWED_PUBLIC_HOSTS = "maxma.example,maxma.example:8443";
  process.env.MAXMA_RUNTIME_V2 = "on";
  resetPairRateLimitsForTests();
  forbiddenHandlersHit = 0;

  const { Hono } = require("hono") as typeof import("hono");
  app = new Hono();
  app.use("*", createPrincipalAuthMiddleware(() => LOCAL_TOKEN));
  app.route("/", createRemoteAuthRoutes());
  const stubEntry = {
    execute: async (input: { kind: string; sessionId: string }) => ({
      ok: true, sessionId: input.sessionId, kind: input.kind, commandId: `cmd_${input.kind}`, data: { state: "idle" },
    }),
  } as unknown as RuntimeCommandEntry;
  app.route("/", createRuntimeRoutes({
    sessions: new Map(),
    registry: { getSnapshot: () => undefined, getEvents: () => undefined } as unknown as SessionRuntimeRegistry,
    ensureLiveSession: async () => ({ ok: true }),
    entry: stubEntry,
  }));
  app.delete("/api/sessions/:id", (c) => { forbiddenHandlersHit++; return c.json({ deleted: true }); });
  app.get("/api/files/read", (c) => { forbiddenHandlersHit++; return c.json({ content: "secret" }); });
  app.post("/api/sessions/:id/shell", (c) => { forbiddenHandlersHit++; return c.json({ stdout: "ok" }); });
  app.get("/api/providers", (c) => { forbiddenHandlersHit++; return c.json({ providers: [] }); });
  app.get("/api/auth/token", (c) => c.json({ token: LOCAL_TOKEN }));
});

afterEach(() => {
  closeSharedConnections();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("配对码→兑换→哈希落盘（SQL 与库文件字节均无明文）→单次使用→过期→吊销立即失效", async () => {
  const { pairingCode, deviceToken, device } = await issueDevice();
  expect(deviceToken).toMatch(/^maxma_rt_[0-9a-f]{64}$/);
  expect(device.scopes).toEqual(["runtime:read", "runtime:write"]);
  expect(listRemoteDevices().map((d) => JSON.stringify(d)).join("|")).not.toContain(deviceToken);

  const rowsJson = withConnection((db) => JSON.stringify({
    devices: db.query("SELECT * FROM remote_devices").all(),
    codes: db.query("SELECT * FROM remote_pairing_codes").all(),
  }));
  expect(rowsJson).not.toContain(deviceToken);
  expect(rowsJson).not.toContain(pairingCode);
  const dbPath = join(getApiDataDir(), "maxma.db");
  const rawBytes = readFileSync(dbPath);
  expect(rawBytes.includes(Buffer.from(deviceToken, "utf8"))).toBe(false);
  expect(rawBytes.includes(Buffer.from(pairingCode, "utf8"))).toBe(false);

  // 配对码单次使用：第二次兑换拒绝
  const reuse = await fetchFrom("/api/remote/pair", { method: "POST", body: { code: pairingCode } });
  expect(reuse.status).toBe(401);

  // 有效设备令牌可访问 runtime 入口
  const ok = await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: "maxma.example", peer: "203.0.113.10" });
  expect(ok.status).toBe(200);

  // 过期拒绝
  withConnection((db) => db.run("UPDATE remote_devices SET expires_at=? WHERE id=?", [Date.now() - 1_000, device.id]));
  expect(verifyDeviceToken(deviceToken).ok).toBe(false);
  const expiredRes = await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: "maxma.example", peer: "203.0.113.10" });
  expect(expiredRes.status).toBe(401);
  expect((await expiredRes.json() as { error: { code: string } }).error.code).toBe("REMOTE_TOKEN_EXPIRED");

  // 恢复有效期后吊销：下一请求立即 401 revoked
  withConnection((db) => db.run("UPDATE remote_devices SET expires_at=? WHERE id=?", [Date.now() + 60_000, device.id]));
  const beforeRevoke = await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: "maxma.example", peer: "203.0.113.10" });
  expect(beforeRevoke.status).toBe(200);
  const revoke = await fetchFrom(`/api/remote/devices/${device.id}`, { method: "DELETE", token: LOCAL_TOKEN });
  expect(revoke.status).toBe(200);
  const afterRevoke = await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: "maxma.example", peer: "203.0.113.10" });
  expect(afterRevoke.status).toBe(401);
  expect((await afterRevoke.json() as { error: { code: string } }).error.code).toBe("REMOTE_TOKEN_REVOKED");
});

test("单 IP 每分钟 >5 次错误配对码触发 429 限流", async () => {
  for (let i = 1; i <= 5; i++) {
    const res = await fetchFrom("/api/remote/pair", {
      method: "POST", peer: "198.51.100.20", host: "maxma.example", body: { code: `bad-${i}-deadbeef`.repeat(3) },
    });
    expect(res.status).toBe(401);
  }
  const sixth = await fetchFrom("/api/remote/pair", {
    method: "POST", peer: "198.51.100.20", host: "maxma.example", body: { code: "another-wrong-code-12345678" },
  });
  expect(sixth.status).toBe(429);
  expect((await sixth.json() as { error: { code: string } }).error.code).toBe("PAIR_RATE_LIMITED");
});

test("scope 负向：runtime:read 只能 session_state；完整远程 token 不能删会话/读文件/shell/读配置/换本机 token", async () => {
  const readOnly = await issueDevice(["runtime:read"]);
  const stateRes = await fetchFrom(`/api/runtime/${SID}/commands`, {
    method: "POST", token: readOnly.deviceToken, body: { kind: "session_state" },
  });
  expect(stateRes.status).toBe(200);
  expect((await fetchFrom(`/api/runtime/${SID}/state`, { token: readOnly.deviceToken })).status).toBe(200);

  for (const kind of ["prompt", "cancel"]) {
    const denied = await fetchFrom(`/api/runtime/${SID}/commands`, {
      method: "POST", token: readOnly.deviceToken, body: { kind, message: "hi" },
    });
    expect(denied.status).toBe(403);
    expect((await denied.json() as { error: { code: string } }).error.code).toBe("SCOPE_FORBIDDEN");
  }

  const full = await issueDevice(["runtime:read", "runtime:write"]);
  const attempts: Array<[string, string]> = [
    ["DELETE", `/api/sessions/${SID}`],
    ["GET", "/api/files/read?path=C:/secret"],
    ["POST", `/api/sessions/${SID}/shell`],
    ["GET", "/api/providers"],
  ];
  for (const [method, path] of attempts) {
    const res = await fetchFrom(path, { method, token: full.deviceToken });
    expect(res.status).toBe(403);
    expect((await res.json() as { error: { code: string } }).error.code).toBe("REMOTE_SCOPE_FORBIDDEN");
  }
  const exchangeLocal = await fetchFrom("/api/auth/token", { token: full.deviceToken });
  expect(exchangeLocal.status).toBe(403);
  expect((await exchangeLocal.json() as { error: { code: string } }).error.code).toBe("REMOTE_TOKEN_FORBIDDEN");
  expect(forbiddenHandlersHit).toBe(0);

  // 管理端点也不允许设备令牌调用
  expect((await fetchFrom("/api/remote/devices", { token: full.deviceToken })).status).toBe(403);
});

test("Host 准入与 MAXMA_REMOTE_ACCESS 开关：默认 off 非 loopback 一律 403，off 时有效设备令牌也拒绝", async () => {
  const { deviceToken } = await issueDevice();
  const good = await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: "maxma.example", peer: "203.0.113.10" });
  expect(good.status).toBe(200);
  const hostWithPort = await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: "maxma.example:8443", peer: "203.0.113.10" });
  expect(hostWithPort.status).toBe(200);

  for (const badHost of ["unknown.attacker.example", "localhost", "localhost:8000", "127.0.0.1"]) {
    const res = await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: badHost, peer: "203.0.113.10" });
    expect(res.status).toBe(403);
    expect((await res.json() as { error: { code: string } }).error.code).toBe("HOST_NOT_ALLOWED");
  }

  process.env.MAXMA_REMOTE_ACCESS = "off";
  const offRes = await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: "maxma.example", peer: "203.0.113.10" });
  expect(offRes.status).toBe(403);
  expect((await offRes.json() as { error: { code: string } }).error.code).toBe("LOOPBACK_ONLY");
  // off 下非 loopback 连 /api/auth/token 与白名单公开路径也不能绕过
  expect((await fetchFrom("/api/auth/token", { peer: "203.0.113.10" })).status).toBe(403);
  process.env.MAXMA_REMOTE_ACCESS = "on";
  expect((await fetchFrom("/api/auth/token", { peer: "203.0.113.10", host: "maxma.example", token: deviceToken })).status).toBe(403);

  delete process.env.MAXMA_REMOTE_ACCESS;
  const defaultOff = await fetchFrom(`/api/runtime/${SID}/state`, { token: LOCAL_TOKEN, host: "maxma.example", peer: "203.0.113.10" });
  expect(defaultOff.status).toBe(403);

  // loopback 本机行为不受影响
  expect((await fetchFrom(`/api/runtime/${SID}/state`, { token: LOCAL_TOKEN })).status).toBe(200);
  expect((await fetchFrom("/api/auth/token")).status).toBe(200);
});

test("WS 升级主体解析与消息 scope：子协议/Bearer 设备令牌可握手，只读连接禁写消息", async () => {
  const { deviceToken, device } = await issueDevice(["runtime:read"]);
  const req = new Request("http://maxma.example/ws/chat/" + SID, {
    headers: { host: "maxma.example", "sec-websocket-protocol": deviceToken },
  });
  const decision = resolveWsUpgradePrincipal(req, [deviceToken], "203.0.113.10", LOCAL_TOKEN);
  expect(decision.ok).toBe(true);
  if (decision.ok) {
    expect(decision.principal).toEqual({ kind: "remote", deviceId: device.id, scopes: ["runtime:read"] });
    expect(principalAllowsWsMessage(decision.principal, "ping")).toBe(true);
    expect(principalAllowsWsMessage(decision.principal, "chat")).toBe(false);
    expect(principalAllowsWsMessage(decision.principal, "deck_agent_result")).toBe(false);
  }
  const bad = resolveWsUpgradePrincipal(new Request("http://evil.example/ws/chat/" + SID), [deviceToken], "203.0.113.10", LOCAL_TOKEN);
  expect(bad).toMatchObject({ ok: false, status: 403, code: "HOST_NOT_ALLOWED" });
});

test("审计：鉴权失败、scope 越权、配对成功与吊销均落 audit_log.jsonl 且不含明文 token/配对码", async () => {
  const { deviceToken, pairingCode, device } = await issueDevice();
  await fetchFrom("/api/runtime/" + SID + "/commands", { method: "POST", token: deviceToken, body: { kind: "bogus" } });
  await fetchFrom("/api/providers", { token: deviceToken });
  await fetchFrom("/api/remote/devices/" + device.id, { method: "DELETE", token: LOCAL_TOKEN });
  await fetchFrom(`/api/runtime/${SID}/state`, { token: deviceToken, host: "maxma.example", peer: "203.0.113.10" });

  const file = join(getApiDataDir(), "audit_log.jsonl");
  expect(existsSync(file)).toBe(true);
  const raw = readFileSync(file, "utf8");
  const targets = raw.split(/\r?\n/).filter(Boolean).map((line) => (JSON.parse(line) as { target?: string }).target);
  for (const expected of ["remote_pair_succeeded", "remote_scope_denied", "remote_device_revoked", "remote_auth_failed"]) {
    expect(targets).toContain(expected);
  }
  expect(raw).not.toContain(deviceToken);
  expect(raw).not.toContain(pairingCode);
});
