import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Hono } from "hono";

import { resetDbInitForTest } from "../src/db/core";
import { cleanupSessionData } from "../src/services/session-cleanup";
import { authHeaderFor } from "./_helpers/auth";
import { sessionDir } from "../../bun-sidecar/src/kernel/session-catalog";
import { addMaterial, closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";

const sid = "0123456789abcdef0123456789abcdef";
const alias = "01234567-89AB-CDEF-0123-456789ABCDEF";
const other = "fedcba9876543210fedcba9876543210";
const envKeys = ["MAXMA_DATA_DIR", "MAXMA_AGENT_STORE_DB", "MAXMA_OBJECT_GRAPH", "MAXMA_DOC_STORE", "PI_CODING_AGENT_DIR"] as const;
let oldEnv: Array<string | undefined>;
let dataDir: string;

beforeEach(() => {
  oldEnv = envKeys.map((key) => process.env[key]);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-research-route-"));
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_AGENT_STORE_DB = path.join(dataDir, "agent-store.db");
  process.env.MAXMA_OBJECT_GRAPH = "on";
  process.env.MAXMA_DOC_STORE = "on";
  process.env.PI_CODING_AGENT_DIR = path.join(dataDir, "pi");
});

afterEach(async () => {
  cleanupSessionData(sid);
  cleanupSessionData(other);
  closeAgentStoreDbs();
  resetDbInitForTest();
  envKeys.forEach((key, index) => {
    const value = oldEnv[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 19) throw error;
      await Bun.sleep(100);
    }
  }
});

function persistSession(id: string): string {
  const dir = sessionDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `2026-11-12T10-00-00-000Z_${id}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-11-12T10:00:00.000Z", cwd: dataDir }) + "\n");
  return file;
}

function call(app: Hono, url: string, init: RequestInit = {}, address = "127.0.0.1") {
  const headers = new Headers({ ...authHeaderFor(dataDir), "content-type": "application/json" });
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  return app.fetch(new Request(`http://localhost${url}`, { ...init, headers }), { server: { requestIP: () => ({ address }) } });
}

test("research POST reuses materials, and its durable record is loopback-only and session-scoped", async () => {
  persistSession(sid);
  persistSession(other);
  const { createApp } = await import("../src/server");
  const app = createApp();
  const material = addMaterial({ sessionId: sid, kind: "text", title: "Orchard yield", summary: "2026 yield summary", content: `${"Evidence. ".repeat(1000)}Internal raw material body` });
  const response = await call(app, `/api/research?session_id=${alias}`, {
    method: "POST",
    body: JSON.stringify({ task: "Orchard yield", sourcePolicy: { allowWeb: false } }),
  });
  expect(response.status).toBe(200);
  const post = await response.json() as { researchId: string; runId: string };
  expect(post).toMatchObject({ ok: true, status: "reused", researched: false, matchedMaterialIds: [material.id], addedMaterialIds: [], receipt: { materialIds: [material.id] } });

  closeAgentStoreDbs();
  const url = `/api/research/${post.researchId}`;
  const read = await call(app, `${url}?session_id=${alias}`);
  expect(read.status).toBe(200);
  expect(read.headers.get("cache-control")).toBe("no-store");
  const text = await read.text();
  expect(text).not.toContain("Internal raw material body");
  expect(post.runId).toStartWith(`chat:${sid}:`);
  const source = { kind: "material", value: material.id };
  expect(JSON.parse(text)).toMatchObject({ session_id: sid, research: {
    researchId: post.researchId, runId: post.runId, status: "reused", materialIds: [material.id], newMaterialIds: [],
    findings: [expect.objectContaining({ runId: post.runId, materialIds: [material.id], source: expect.objectContaining(source) })],
    sourceRefs: [expect.objectContaining(source)],
  } });
  expect((await call(app, `${url}?session_id=${sid}`, { headers: { "x-maxma-token": "invalid" } })).status).toBe(401);
  expect((await call(app, `${url}?session_id=${sid}`, {}, "192.0.2.10")).status).toBe(403);
  expect((await call(app, url)).status).toBe(400);
  expect((await call(app, `${url}?session_id=${other}`)).status).toBe(404);
  expect((await call(app, `/api/research/${material.id}?session_id=${sid}`)).status).toBe(404);
});

test("network research finishing after session DELETE does not recreate records", async () => {
  persistSession(sid);
  const { createApp } = await import("../src/server");
  const app = createApp();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const request = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => {
    started.resolve();
    await release.promise;
    return new Response("", { status: 503 });
  }, { preconnect: fetch.preconnect }));
  const post = Promise.resolve(call(app, `/api/research?session_id=${sid}`, {
    method: "POST", body: JSON.stringify({ task: "Weather data", sourcePolicy: { allowWeb: true } }),
  }));
  try {
    expect(await Promise.race([started.promise.then(() => "started"), post.then((res) => res.status)])).toBe("started");
    expect((await call(app, `/api/sessions/${sid}`, { method: "DELETE" })).status).toBe(200);
    release.resolve();
    expect((await post).status).toBe(404);
    expect(cleanupSessionData(sid)).toMatchObject({ materials: 0, objects: 0, runs: 0, errors: [] });
  } finally {
    release.resolve();
    try { await post; } finally { request.mockRestore(); }
  }
});
