#!/usr/bin/env bun
/**
 * R21 shadow 对账门禁：双会话/双窗口异步并发写（deck + canvas + 材料）与 readThrough 对账，
 * 验证 `getObjectGraphShadowStats()` checks > 0 且 mismatches === 0。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addMaterial, closeAgentStoreDbs } from "../bun-sidecar/src/store/agent-store.ts";
import { loadDocument, saveDocument } from "../bun-sidecar/src/store/doc-store.ts";
import {
  ensureObjectStoreSchema,
  getObjectGraphShadowStats,
  readThroughObject,
  readThroughObjects,
} from "../bun-sidecar/src/store/object-store.ts";
import { closeSharedConnections } from "../bun-backend/src/db/core.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r21-shadow-"));
closeAgentStoreDbs();
const saved = {
  MAXMA_DATA_DIR: process.env.MAXMA_DATA_DIR,
  MAXMA_AGENT_STORE_DB: process.env.MAXMA_AGENT_STORE_DB,
  MAXMA_OBJECT_GRAPH: process.env.MAXMA_OBJECT_GRAPH,
  MAXMA_DOC_STORE: process.env.MAXMA_DOC_STORE,
};
process.env.MAXMA_DATA_DIR = dir;
process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "store.db");
process.env.MAXMA_OBJECT_GRAPH = "shadow";
process.env.MAXMA_DOC_STORE = "on";
ensureObjectStoreSchema();

const sidA = "a".repeat(32);
const sidB = "b".repeat(32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function writeRetry(sessionId, kind, makePayload) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const cur = loadDocument(sessionId, kind);
    const res = saveDocument({
      sessionId, kind,
      payload: makePayload(attempt),
      baseRevision: cur ? cur.revision : null,
    });
    if (res.saved) return res;
    await sleep(Math.random() * 4 + 1);
  }
  throw new Error(`并发写重试超限：${sessionId} ${kind}`);
}

const tasks = [];
for (let i = 1; i <= 140; i++) {
  tasks.push((async (n) => {
    await sleep(Math.random() * 5);
    await writeRetry(sidA, "deck", (a) => ({
      id: `deck:${sidA}`, title: `并发演示 ${n}-${a}`,
      slides: [{ id: "s1", title: `第 ${n} 页`, elements: [] }],
    }));
    // 写后让出事件循环：另一窗口可能紧接着写下一 revision，shadow 对比须仍一致
    await sleep(Math.random() * 4);
    const obj = readThroughObject(sidA, `deck:${sidA}`);
    if (!obj || obj.id !== `deck:${sidA}`) throw new Error(`readThroughObject 返回异常：${JSON.stringify(obj)}`);

    if (n % 2 === 0) {
      await writeRetry(sidA, "canvas", () => ({
        id: `canvas:${sidA}`, elements: [{ id: "e1", type: "rect", x: n, y: 0, width: 10, height: 10 }],
      }));
    }
    if (n % 3 === 0) {
      await writeRetry(sidB, "deck", () => ({
        id: `deck:${sidB}`, title: `B窗口 ${n}`, slides: [{ id: "b1", title: `B ${n}` }],
      }));
      readThroughObject(sidB, `deck:${sidB}`);
    }
    if (n % 14 === 0) {
      addMaterial({ sessionId: sidA, kind: "text", title: `材料 ${n}`, content: `正文 ${n}`, source: `https://example.test/${n}` });
      await sleep(1);
      readThroughObjects(sidA);
      readThroughObjects(sidB);
    }
  })(i));
}
await Promise.all(tasks);
for (let k = 0; k < 60; k++) {
  readThroughObject(sidA, `deck:${sidA}`);
  readThroughObject(sidB, `deck:${sidB}`);
  readThroughObject(sidA, `canvas:${sidA}`);
  readThroughObjects(sidA);
  readThroughObjects(sidB);
}
const stats = getObjectGraphShadowStats();
const ok = stats.checks > 200 && stats.mismatches === 0;
const out = { ok, mode: process.env.MAXMA_OBJECT_GRAPH, stats };
fs.writeFileSync("D:/Maxma/MaxmaHere/artifacts/r21-shadow-report.json", JSON.stringify(out, null, 2), "utf8");
console.log("R21_SHADOW_RESULT", JSON.stringify(out));

closeAgentStoreDbs();
closeSharedConnections();
for (const [k, v] of Object.entries(saved)) {
  if (v === undefined) delete process.env[k]; else process.env[k] = v;
}
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
process.exit(ok ? 0 : 1);
