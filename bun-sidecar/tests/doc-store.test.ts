import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { addMaterial, closeAgentStoreDbs, deleteSessionDeckSnapshots, loadSessionDeck, saveDeckSnapshot } from "../src/store/agent-store";
import { deleteObject, getObject, listObjectLinks, readThroughObjects } from "../src/store/object-store";
import { deleteSessionDocuments, loadDocument, saveDocument } from "../src/store/doc-store";

let originalDb: string | undefined;
let originalFlag: string | undefined;
let originalGraph: string | undefined;
beforeEach(() => {
  originalDb = process.env.MAXMA_AGENT_STORE_DB;
  originalFlag = process.env.MAXMA_DOC_STORE;
  originalGraph = process.env.MAXMA_OBJECT_GRAPH;
  delete process.env.MAXMA_OBJECT_GRAPH;
});
const dirs: string[] = [];

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-doc-store-"));
  dirs.push(dir);
  closeAgentStoreDbs();
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  delete process.env.MAXMA_DOC_STORE;
}

afterEach(() => {
  closeAgentStoreDbs();
  if (originalDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = originalDb;
  if (originalFlag === undefined) delete process.env.MAXMA_DOC_STORE;
  else process.env.MAXMA_DOC_STORE = originalFlag;
  if (originalGraph === undefined) delete process.env.MAXMA_OBJECT_GRAPH;
  else process.env.MAXMA_OBJECT_GRAPH = originalGraph;
  dirs.splice(0);
});

test("document references backfill scoped material indexes and remove old refs", () => {
  freshStore();
  process.env.MAXMA_OBJECT_GRAPH = "off";
  const material = addMaterial({ sessionId: "s", kind: "text", title: "Source", content: "secret" });
  const foreign = addMaterial({ sessionId: "other", kind: "text", title: "Foreign", content: "secret" });
  process.env.MAXMA_OBJECT_GRAPH = "shadow";
  expect(saveDocument({ id: "doc", sessionId: "s", kind: "deck", revision: 3, payload: {
    title: "Deck", slides: [{ id: "slide-a", elements: [{ materialId: material.id }] }, { id: "slide-b", materialIds: [material.id, foreign.id] }],
    runbook: { research: [{ question: "Q", finding: "F", source: "https://source.test", materialIds: [material.id] }], researchMaterialIds: [material.id] },
  } }).saved).toBe(true);
  expect(getObject(material.id)).toMatchObject({ id: material.id, sessionId: "s", type: "material" });
  const links = listObjectLinks("doc", "s");
  expect(links.filter((link) => link.relation === "uses_material")).toHaveLength(1);
  expect(getObject("doc:runbook")?.type).toBe("task");
  expect(getObject("doc:research:0")).toMatchObject({ type: "research", sessionId: "s", sourceRef: { value: expect.any(String) } });
  expect(listObjectLinks("doc:research:0", "s").some((link) => link.relation === "derived_from" && link.toId === material.id)).toBe(true);
  expect(links.some((link) => link.toId === foreign.id)).toBe(false);
  saveDocument({ id: "doc", sessionId: "s", kind: "deck", revision: 4, payload: { slides: [] } });
  expect(listObjectLinks("doc", "s").filter((link) => link.relation === "uses_material")).toHaveLength(0);
  expect(saveDeckSnapshot("s", { id: "doc", revision: 2, title: "Old", slides: [] }).saved).toBe(true);
  expect(getObject("doc")?.revision).toBe(4);
});

test("legacy read-through returns materials and canvas/deck sources without writes or resurrection", () => {
  freshStore();
  process.env.MAXMA_OBJECT_GRAPH = "off";
  const material = addMaterial({ sessionId: "legacy", kind: "text", title: "Old source", content: "body" });
  saveDeckSnapshot("legacy", { id: "old", revision: 1, title: "Legacy", slides: [] });
  saveDocument({ id: "canvas-old", sessionId: "legacy", kind: "canvas", payload: { name: "Canvas", elements: [] }, revision: 2 });
  process.env.MAXMA_OBJECT_GRAPH = "shadow";
  const objects = readThroughObjects("legacy", { limit: 50 });
  expect(objects.map((item) => item.id)).toContain("old");
  expect(objects.map((item) => item.id)).toContain("canvas-old");
  expect(objects.map((item) => item.id)).toContain(material.id);
  expect(getObject("old")).toBeNull();
  expect(readThroughObjects("other")).toEqual([]);
  process.env.MAXMA_OBJECT_GRAPH = "off";
  expect(readThroughObjects("legacy")).toEqual([]);
});

test("deleteSessionDeckSnapshots removes one session and its pointer only", () => {
  freshStore();
  saveDeckSnapshot("one", { id: "deck-one", revision: 1, slides: [] });
  saveDeckSnapshot("two", { id: "deck-two", revision: 1, slides: [] });
  expect(deleteSessionDeckSnapshots("one")).toBe(1);
  expect(loadSessionDeck("one")).toBeNull();
  expect(loadSessionDeck("two")?.id).toBe("deck-two");
});

describe("统一文档存储", () => {
  test("按 session + kind 隔离并执行 revision 冲突检查", () => {
    freshStore();
    const first = saveDocument({ sessionId: "s1", kind: "canvas", payload: { updatedAt: 1, elements: [] } });
    expect(first.saved).toBe(true);
    expect(first.document?.revision).toBe(0);
    const second = saveDocument({ sessionId: "s1", kind: "canvas", payload: { updatedAt: 2, elements: [{ id: "a" }] }, baseRevision: 0, revision: 1 });
    expect(second.saved).toBe(true);
    expect(loadDocument("s1", "canvas")?.revision).toBe(1);
    expect(loadDocument("s1", "deck")).toBeNull();
    const conflict = saveDocument({ sessionId: "s1", kind: "canvas", payload: { updatedAt: 3, elements: [] }, baseRevision: 0, revision: 2 });
    expect(conflict).toMatchObject({ saved: false, reason: "conflict", currentRevision: 1 });
    const stale = saveDocument({ sessionId: "s1", kind: "canvas", payload: { updatedAt: 4, elements: [] }, revision: 0 });
    expect(stale).toMatchObject({ saved: false, reason: "stale_revision", currentRevision: 1 });
  });

  test("会话清理删除 deck 和 canvas 文档", () => {
    freshStore();
    saveDocument({ sessionId: "s2", kind: "deck", payload: { title: "x", slides: [] } });
    saveDocument({ sessionId: "s2", kind: "canvas", payload: { elements: [] } });
    expect(deleteSessionDocuments("s2")).toBe(2);
    expect(loadDocument("s2", "deck")).toBeNull();
    expect(loadDocument("s2", "canvas")).toBeNull();
  });

  test("开关关闭时不读写文档", () => {
    freshStore();
    process.env.MAXMA_DOC_STORE = "off";
    expect(saveDocument({ sessionId: "s3", kind: "deck", payload: { title: "x" } })).toMatchObject({ saved: false, reason: "disabled" });
    expect(loadDocument("s3", "deck")).toBeNull();
  });
});
