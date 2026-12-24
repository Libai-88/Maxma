import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createDiagnosticsRoutes } from "../src/routes/diagnostics";
import { createPrincipalAuthMiddleware } from "../src/middleware/auth-principal";

const TOKEN = "rt-perf-test-token-123456";
let tmpDir = "";
let perfFile = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-rt-perf-route-"));
  perfFile = path.join(tmpDir, "realtime-perf.jsonl");
  process.env.MAXMA_REALTIME_PERF_FILE = perfFile;
  process.env.MAXMA_RUNTIME_DIAGNOSTICS = "on";
  const rows = [];
  for (let i = 0; i < 60; i++) {
    rows.push({ at: 1000 + i, kind: "llm", ttftMs: 300 + i, cachedTokens: i === 59 ? null : 120, promptTokens: 500, toolSearchCount: i === 59 ? 0 : 1 });
    rows.push({ at: 2000 + i, kind: "voice", asrMs: 200 + i, vadPauseMs: 560, localExecMs: 45, firstTtsChunkMs: 310 });
  }
  fs.writeFileSync(perfFile, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8");
});

afterEach(() => {
  delete process.env.MAXMA_REALTIME_PERF_FILE;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function buildApp() {
  const app = new Hono();
  app.use("*", createPrincipalAuthMiddleware(() => TOKEN));
  app.route("/", createDiagnosticsRoutes());
  return app;
}

describe("GET /api/diagnostics/realtime-perf", () => {
  test("未带 token 或错误 token 返回 401，带正确 token 返回最近 50 条聚合", async () => {
    const app = buildApp();
    expect((await app.request("/api/diagnostics/realtime-perf")).status).toBe(401);
    expect((await app.request("/api/diagnostics/realtime-perf", { headers: { "x-maxma-token": "bad" } })).status).toBe(401);

    const res = await app.request("/api/diagnostics/realtime-perf", { headers: { "x-maxma-token": TOKEN } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { ok: boolean; items: unknown[]; latestLlm: Record<string, unknown>; latestVoice: Record<string, unknown> };
    expect(body.ok).toBe(true);
    expect(body.items).toHaveLength(50);
    expect(body.latestLlm).toMatchObject({ kind: "llm", cachedTokens: null, toolSearchCount: 0 });
    expect(body.latestVoice).toMatchObject({ kind: "voice", asrMs: 259, localExecMs: 45 });
  });

  test("日志文件不存在时返回空列表而非报错", async () => {
    fs.rmSync(perfFile, { force: true });
    const res = await buildApp().request("/api/diagnostics/realtime-perf", { headers: { "x-maxma-token": TOKEN } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, count: 0, items: [], latestVoice: null, latestLlm: null });
  });
});
