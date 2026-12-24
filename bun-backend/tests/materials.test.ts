/**
 * tests/materials.test.ts — material pane route lifecycle.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Hono } from "hono";

import { resetDbInitForTest } from "../src/db/core";
import { addMaterial, closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { authHeaderFor } from "./_helpers/auth";
import { createMaterialRoutes } from "../src/routes/materials";

let dataDir = "";
let prevDataDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-material-data-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
});

afterEach(() => {
  closeAgentStoreDbs();
  resetDbInitForTest();
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function makeApp(): Promise<Hono> {
  const { createApp } = await import("../src/server");
  return createApp();
}

async function call(app: Hono, url: string, init: RequestInit = {}, remote = "127.0.0.1"): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("x-maxma-token")) headers.set("x-maxma-token", authHeaderFor(dataDir)["x-maxma-token"] ?? "");
  return app.fetch(new Request(`http://localhost${url}`, { ...init, headers }), {
    server: { requestIP: () => ({ address: remote }) },
  });
}

function add(sessionId: string, kind: "image" | "text", title: string, content: string, source = "") {
  return addMaterial({ sessionId, kind, title, summary: `${title} summary`, source, content });
}

async function createRealSession(app: Hono): Promise<string> {
  const response = await call(app, "/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cwd: null }),
  });
  expect(response.status).toBe(200);
  return (await response.json() as { session_id: string }).session_id;
}

function injectedMaterialApp(sessionIds: Set<string>): Hono {
  return createMaterialRoutes({ hasLiveSession: (sessionId) => sessionIds.has(sessionId) });
}

async function routeCall(app: Hono, url: string, init: RequestInit = {}): Promise<Response> {
  return await app.fetch(new Request(`http://localhost${url}`, init), {
    server: { requestIP: () => ({ address: "127.0.0.1" }) },
  });
}

describe("materials routes", () => {
  test("auth, loopback and session guards are enforced", async () => {
    const app = await makeApp();
    const noAuth = await call(app, "/api/materials?session_id=s1", { headers: { "x-maxma-token": "invalid" } });
    expect(noAuth.status).toBe(401);

    const remote = await call(app, "/api/materials?session_id=s1", {}, "192.0.2.10");
    expect(remote.status).toBe(403);
    expect(((await remote.json()) as { error: { code: string } }).error.code).toBe("LOOPBACK_ONLY");

    const missingSession = await call(app, "/api/materials");
    expect(missingSession.status).toBe(400);
    expect(((await missingSession.json()) as { error: { code: string } }).error.code).toBe("SESSION_REQUIRED");
  });

  test("creates text and inline image materials and returns index metadata only", async () => {
    const app = await makeApp();
    const sessionId = await createRealSession(app);
    const textContent = "A Canvas snapshot summary";
    const textResponse = await call(app, `/api/materials?session_id=${sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "text", title: "Canvas notes", source: "canvas", content: textContent, session_id: "body-session-ignored" }),
    });
    expect(textResponse.status).toBe(201);
    const createdText = await textResponse.json() as { material: Record<string, unknown> };
    expect(createdText.material).toMatchObject({ sessionId, kind: "text", title: "Canvas notes", source: "canvas", bytes: Buffer.byteLength(textContent) });
    expect(createdText.material.sessionId).not.toBe("body-session-ignored");
    expect(createdText.material.content).toBeUndefined();

    const imageContent = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
    const imageResponse = await call(app, `/api/materials?session_id=${sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "image", title: "Canvas image", content: imageContent }),
    });
    expect(imageResponse.status).toBe(201);
    const createdImage = await imageResponse.json() as { material: { id: string; content?: string } };
    expect(createdImage.material.content).toBeUndefined();

    const readBack = await call(app, `/api/materials/${createdImage.material.id}?session_id=${sessionId}`);
    expect((await readBack.json() as { material: { content: string } }).material.content).toBe(imageContent);
    expect((await call(app, `/api/materials/${createdText.material.id}?session_id=other-session`)).status).toBe(404);
  });

  test("rejects malformed and oversized creation requests", async () => {
    const app = await makeApp();
    const sessionId = await createRealSession(app);
    const post = (body: string) => call(app, `/api/materials?session_id=${sessionId}`, {
      method: "POST", headers: { "content-type": "application/json" }, body,
    });
    expect((await post("not-json")).status).toBe(400);
    expect((await post(JSON.stringify({ kind: "image", title: "bad", content: "https://example.com/image.png" }))).status).toBe(400);
    expect((await post(JSON.stringify({ kind: "image", title: "bad", content: "data:image/svg+xml;base64,QUJD" }))).status).toBe(400);
    expect((await post(JSON.stringify({ kind: "image", title: "bad", content: "data:image/png;base64,QUJD" }))).status).toBe(400);
    expect((await post(JSON.stringify({ kind: "image", title: "bad", content: "data:image/png;base64," }))).status).toBe(400);
    expect((await post(JSON.stringify({ kind: "text", title: "huge", content: "x".repeat(200_001) }))).status).toBe(400);
  });

  test("rejects nonexistent and deleted sessions", async () => {
    const app = await makeApp();
    const body = JSON.stringify({ kind: "text", title: "orphan", content: "body" });
    const missing = await call(app, "/api/materials?session_id=00000000000000000000000000000001", {
      method: "POST", headers: { "content-type": "application/json" }, body,
    });
    expect(missing.status).toBe(404);
    expect((await missing.json() as { error: { code: string } }).error.code).toBe("SESSION_NOT_FOUND");

    const sessionId = await createRealSession(app);
    const deleted = await call(app, `/api/sessions/${sessionId}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    const afterDelete = await call(app, `/api/materials?session_id=${sessionId}`, {
      method: "POST", headers: { "content-type": "application/json" }, body,
    });
    expect(afterDelete.status).toBe(404);
    expect((await afterDelete.json() as { error: { code: string } }).error.code).toBe("SESSION_NOT_FOUND");
  });

  test("accepts a large valid inline raster without regex backtracking", async () => {
    const app = await makeApp();
    const sessionId = await createRealSession(app);
    const routeApp = injectedMaterialApp(new Set([sessionId]));
    const encoded = `iVBORw0KGgoAAAANSUhEUg${"A".repeat(1_048_560)}==`;
    const response = await routeCall(routeApp, `/api/materials?session_id=${sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "image", title: "large canvas", content: `data:image/png;base64,${encoded}` }),
    });
    expect(response.status).toBe(201);
    expect((await response.json() as { material: { bytes: number } }).material.bytes).toBeGreaterThan(1_000_000);
  });

  test("creation keeps authentication and loopback gates", async () => {
    const app = await makeApp();
    const request = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "text", title: "T", content: "body" }) };
    expect((await call(app, "/api/materials?session_id=guard-session", { ...request, headers: { ...request.headers, "x-maxma-token": "invalid" } })).status).toBe(401);
    expect((await call(app, "/api/materials?session_id=guard-session", request, "192.0.2.10")).status).toBe(403);
  });

  test("paginates with an encoded cursor and rejects malformed cursors", async () => {
    const app = await makeApp();
    const first = add("page-session", "text", "First", "first page");
    const second = add("page-session", "text", "Second", "second page");

    const firstPageResponse = await call(app, "/api/materials?session_id=page-session&limit=1");
    expect(firstPageResponse.status).toBe(200);
    const firstPage = await firstPageResponse.json() as { materials: Array<{ id: string }>; nextCursor: string | null };
    expect(firstPage.materials).toHaveLength(1);
    expect(firstPage.nextCursor).toBeTruthy();

    const nextUrl = new URLSearchParams({ session_id: "page-session", limit: "1", before: firstPage.nextCursor! });
    const secondPageResponse = await call(app, `/api/materials?${nextUrl.toString()}`);
    expect(secondPageResponse.status).toBe(200);
    const secondPage = await secondPageResponse.json() as { materials: Array<{ id: string }>; nextCursor: string | null };
    expect(secondPage.materials).toHaveLength(1);
    expect(secondPage.materials[0]?.id).not.toBe(firstPage.materials[0]?.id);
    expect(new Set([firstPage.materials[0]?.id, secondPage.materials[0]?.id])).toEqual(new Set([first.id, second.id]));
    expect(secondPage.nextCursor).toBeNull();

    const malformed = await call(app, "/api/materials?session_id=page-session&before=bad-cursor");
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: { code: string } }).error.code).toBe("BAD_CURSOR");
  });

  test("lists isolated index metadata and previews full image and text content", async () => {
    const app = await makeApp();
    const imageFile = path.join(dataDir, "original.png");
    fs.writeFileSync(imageFile, "original image bytes");
    const image = add("session-a", "image", "Diagram", "data:image/png;base64,QUJD", imageFile);
    const text = add("session-a", "text", "Notes", "full text material");
    add("session-b", "text", "Other session", "private to another session");

    const listing = await call(app, "/api/materials?session_id=session-a");
    expect(listing.status).toBe(200);
    const items = (await listing.json() as { materials: Array<Record<string, unknown>> }).materials;
    expect(new Set(items.map((item) => item.id))).toEqual(new Set([text.id, image.id]));
    const textIndex = items.find((item) => item.id === text.id);
    expect(textIndex).toMatchObject({ sessionId: "session-a", kind: "text", title: "Notes", summary: "Notes summary", bytes: Buffer.byteLength("full text material") });
    expect(textIndex?.content).toBeUndefined();

    const images = (await (await call(app, "/api/materials?session_id=session-a&kind=image")).json() as { materials: Array<{ id: string }> }).materials;
    expect(images.map((item) => item.id)).toEqual([image.id]);
    const texts = (await (await call(app, "/api/materials?session_id=session-a&kind=text")).json() as { materials: Array<{ id: string }> }).materials;
    expect(texts.map((item) => item.id)).toEqual([text.id]);

    const preview = await call(app, `/api/materials/${image.id}?session_id=session-a`);
    expect((await preview.json() as { material: { content: string; source: string } }).material).toMatchObject({ content: "data:image/png;base64,QUJD", source: imageFile });
    const textPreview = await call(app, `/api/materials/${text.id}?session_id=session-a`);
    expect((await textPreview.json() as { material: { content: string } }).material.content).toBe("full text material");
    expect((await call(app, `/api/materials/${image.id}?session_id=session-b`)).status).toBe(404);
    const crossSessionDelete = await call(app, `/api/materials/${image.id}?session_id=session-b`, { method: "DELETE" });
    expect(crossSessionDelete.status).toBe(404);
    expect((await call(app, `/api/materials/${image.id}?session_id=session-a`)).status).toBe(200);

    const deleted = await call(app, `/api/materials/${image.id}?session_id=session-a`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true, deleted: true });
    expect(fs.readFileSync(imageFile, "utf8")).toBe("original image bytes");
    expect((await call(app, `/api/materials/${image.id}?session_id=session-a`)).status).toBe(404);
    expect((await call(app, `/api/materials/${image.id}?session_id=session-a`, { method: "DELETE" })).status).toBe(404);
  });
});
