import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createDocumentRoutes } from "../src/routes/docs";
import { closeAgentStoreDbs, loadSessionDeck, saveDeckSnapshot } from "../../bun-sidecar/src/store/agent-store";
import { runDeckHeadless } from "../../bun-sidecar/src/deck/headless";
import { loadDocument } from "../../bun-sidecar/src/store/doc-store";

const originalDb = process.env.MAXMA_AGENT_STORE_DB;
const dirs: string[] = [];
const loopback = { server: { requestIP: () => ({ address: "127.0.0.1" }) } };

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-doc-route-"));
  dirs.push(dir);
  closeAgentStoreDbs();
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
}

afterEach(async () => {
  closeAgentStoreDbs();
  if (originalDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = originalDb;
  for (const dir of dirs.splice(0)) {
    for (let attempt = 0; ; attempt++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt === 19) throw error;
        await Bun.sleep(100);
      }
    }
  }
});

describe("统一文档路由", () => {
  test("loopback + session + kind 校验，GET/PUT 和 409 冲突", async () => {
    fresh();
    const app = createDocumentRoutes({ hasLiveSession: (id) => id === "s1" });
    const put = await app.fetch(new Request("http://127.0.0.1/api/docs/canvas?session_id=s1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "custom-canvas-id", payload: { updatedAt: 1, elements: [] } }),
    }), loopback);
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({
      document: { id: "custom-canvas-id" },
      receipt: { objectId: "custom-canvas-id", objectIds: ["custom-canvas-id"], artifactManifest: { objectId: "custom-canvas-id" } },
    });
    const get = await app.fetch(new Request("http://127.0.0.1/api/docs/canvas?session_id=s1"), loopback);
    expect(get.status).toBe(200);
    const documentBody = await get.json() as { document?: { revision?: unknown } };
    expect(documentBody.document?.revision).toBe(0);
    const conflict = await app.fetch(new Request("http://127.0.0.1/api/docs/canvas?session_id=s1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, revision: 2, payload: { updatedAt: 2, elements: [{ id: "x" }] } }),
    }), loopback);
    expect(conflict.status).toBe(409);
    expect(loadDocument("s1", "canvas")?.revision).toBe(0);
    expect((await app.fetch(new Request("http://127.0.0.1/api/docs/video?session_id=s1"), loopback)).status).toBe(400);
    expect((await app.fetch(new Request("http://127.0.0.1/api/docs/canvas?session_id=missing"), loopback)).status).toBe(404);
  });

  test("Deck headless recovers a legacy snapshot and Docs protects newer revisions", async () => {
    fresh();
    const sessionId = "legacy-deck";
    const url = `http://127.0.0.1/api/docs/deck?session_id=${sessionId}`;
    const options = { hasLiveSession: (id: string) => id === sessionId };
    const first = createDocumentRoutes(options);
    const second = createDocumentRoutes(options);
    const deck = { id: "legacy", title: "Legacy deck", revision: 4, slides: [] };
    expect(saveDeckSnapshot(sessionId, deck).saved).toBe(true);
    expect(loadDocument(sessionId, "deck")).toBeNull();
    const read = await second.fetch(new Request(url), loopback);
    expect(await read.json()).toMatchObject({ document: { revision: 4, payload: { title: "Legacy deck" } } });
    expect(loadDocument(sessionId, "deck")?.revision).toBe(4);
    expect((await runDeckHeadless({ sessionId, sendEvent() {} }, "read", {})).ok).toBe(true);

    const write = (app: typeof first, title: string) => app.fetch(new Request(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 4, revision: 5, payload: { ...deck, title, revision: 5 } }),
    }), loopback);
    const saved = await write(first, "Current deck");
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ receipt: { objectType: "deck", revision: 5 } });
    const conflict = await write(second, "Stale deck");
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: { code: "DOCUMENT_CONFLICT", currentRevision: 5 } });
    const current = await second.fetch(new Request(url), loopback);
    expect(await current.json()).toMatchObject({ document: { revision: 5, payload: { title: "Current deck" } } });
    expect(loadSessionDeck(sessionId)?.deck.title).toBe("Legacy deck");
  });

  test("concurrent first writes at revision 0 broadcast only the winning Deck", async () => {
    fresh();
    const sessionId = "first-deck";
    const events: unknown[] = [];
    const app = createDocumentRoutes({ hasLiveSession: (id) => id === sessionId, onDocumentSaved: (_, kind, event) => { if (kind === "deck") events.push(event); } });
    const url = `http://127.0.0.1/api/docs/deck?session_id=${sessionId}`;
    const save = (title: string) => app.fetch(new Request(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: null, revision: 0, payload: { id: "new", title, slides: [] } }),
    }), loopback);
    const results = await Promise.all([save("First"), save("Second")]);
    expect(results.map((item) => item.status).sort()).toEqual([200, 409]);
    const current = loadDocument(sessionId, "deck");
    expect(current?.revision).toBe(0);
    const { receipt } = (await results.find((item) => item.status === 200)!.json()) as { receipt: { runId: string } };
    expect(receipt.runId).toEqual(expect.any(String));
    expect(events).toEqual([{ request_id: receipt.runId, runId: receipt.runId, objectId: current?.id, revision: 0, deck: current?.payload }]);
    expect(await results.find((item) => item.status === 409)!.json()).toMatchObject({ error: { currentRevision: 0 } });
  });

  test("PUT 显式 revision 时 docs 行 revision 与演示 payload.revision 保持一致", async () => {
    fresh();
    const app = createDocumentRoutes({ hasLiveSession: () => true });
    const put = (baseRevision: number | null, rev: number, title: string) => app.fetch(new Request("http://127.0.0.1/api/docs/deck?session_id=s1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision, revision: rev, payload: { id: "d1", title, revision: rev, slides: [{ id: "a" }] } }),
    }), loopback);
    const r1 = await put(null, 1, "v1");
    expect(r1.status).toBe(200);
    expect((await r1.json())).toMatchObject({ document: { revision: 1 }, receipt: { ok: true, revision: 1 } });
    const r2 = await put(1, 3, "v2");
    expect(r2.status).toBe(200);
    expect((await r2.json())).toMatchObject({ document: { revision: 3, payload: { revision: 3 } } });
    const stale = await put(3, 2, "stale");
    expect(stale.status).toBe(409);
  });

  test("非回环请求被拒绝", async () => {
    fresh();
    const app = createDocumentRoutes({ hasLiveSession: () => true });
    const response = await app.fetch(new Request("http://127.0.0.1/api/docs/canvas?session_id=s1"), {
      server: { requestIP: () => ({ address: "203.0.113.10" }) },
    });
    expect(response.status).toBe(403);
  });
});
