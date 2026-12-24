import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { addMaterial, closeAgentStoreDbs, listMaterials } from "../src/store/agent-store";
import { browserReadTool } from "../src/tools/browser";
import { cancelSessionMaterialJobs } from "../src/tools/session-material-jobs";
import { saveDocument } from "../src/store/doc-store";
import { createAgentRun, getAgentRun } from "../src/store/run-store";
import { acknowledgeMaterialResearch, clearMaterialResearch, pendingMaterialResearch } from "../src/tools/material-research-ledger";
import { deleteSessionObjects, getObject, listObjectLinks, putObject } from "../src/store/object-store";
import { documentReceipt, materialReceipt, researchReceipt } from "../src/tools/tool-receipt";
import { memoryReceipt } from "../src/tools/memory-receipt";
import { materialAddTool, materialListTool } from "../src/tools/material";
import { materialResearchTool } from "../src/tools/material-research";
import { registerRememberMemoryTool } from "../src/tools/remember-memory";
import { mergeMemoriesTool } from "../src/tools/merge-memory";
import { loadExperienceMemoriesOnce } from "../src/tools/experience-memories";
import { memoryFilePath } from "../src/tools/memory";
import { listObjects } from "../src/store/object-store";

const originalDb = process.env.MAXMA_AGENT_STORE_DB;
const originalMode = process.env.MAXMA_OBJECT_GRAPH;
let directory: string;
const originalDataDir = process.env.MAXMA_DATA_DIR;
const originalProjectRoot = process.env.MAXMA_PROJECT_ROOT;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-receipts-"));
  closeAgentStoreDbs();
  process.env.MAXMA_AGENT_STORE_DB = path.join(directory, "agent-store.db");
  process.env.MAXMA_OBJECT_GRAPH = "shadow";
  process.env.MAXMA_DATA_DIR = directory;
  process.env.MAXMA_PROJECT_ROOT = directory;
});

afterEach(() => {
  closeAgentStoreDbs();
  if (originalDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = originalDb;
  if (originalMode === undefined) delete process.env.MAXMA_OBJECT_GRAPH;
  else process.env.MAXMA_OBJECT_GRAPH = originalMode;
  if (originalDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = originalDataDir;
  if (originalProjectRoot === undefined) delete process.env.MAXMA_PROJECT_ROOT;
  else process.env.MAXMA_PROJECT_ROOT = originalProjectRoot;
  fs.rmSync(directory, { recursive: true, force: true });
});

test("document receipts use stored session IDs and extract research material references", () => {
  putObject({ id: "deck:s1", sessionId: "s1", kind: "deck", title: "Saved deck", revision: 7 });
  const receipt = documentReceipt("s1", "deck", {
    deckId: "internal-document-id", title: "Returned deck", revision: 7,
    runbook: { researchMaterialIds: ["mat_a", "mat_a", "mat_b"] },
    slides: [{ body: "private body", image: { materialId: "mat_c" } }],
  });
  expect(receipt).toMatchObject({ objectIds: ["deck:s1"], materialIds: ["mat_a", "mat_b", "mat_c"],
    objectSummaries: [{ id: "deck:s1", kind: "deck", title: "Saved deck", revision: 7 }] });
  expect(JSON.stringify(receipt)).not.toContain("private body");
  expect(documentReceipt("s2", "canvas", { name: "Poster", revision: 3 })).toMatchObject({
    objectSummaries: [{ id: "canvas:s2", title: "Poster", revision: 3 }],
  });
});

test("material list receipts project rows without rewriting indexed objects or owning runId", async () => {
  const tool = materialAddTool({ sessionId: "s1" });
  const result = await tool.execute("call-add", { text: "receipt fixture", title: "Material" });
  const details = result.details as { materialIds: string[] };
  const id = details.materialIds[0]!;
  putObject({ id, sessionId: "s1", kind: "material", title: "Indexed title", revision: 4 });
  const listed = await materialListTool({ sessionId: "s1" }).execute("call-list", {});
  expect(listed.details).toMatchObject({ materialIds: [id], objectSummaries: [{ id, title: "Material", revision: 0 }] });
  expect(listed.details).not.toHaveProperty("runId");
  expect(getObject(id)?.title).toBe("Indexed title");
});

test("browser screenshot returns a sourced material reference and cannot persist after session cancellation", async () => {
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=";
  const source = "https://example.com/screenshot";
  let hold = false;
  let arrived!: () => void;
  let respond!: () => void;
  const responseHeld = new Promise<void>((resolve) => { respond = resolve; });
  const requestArrived = new Promise<void>((resolve) => { arrived = resolve; });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    expect(await request.json()).toMatchObject({ action: "screenshot" });
    if (hold) { arrived(); await responseHeld; }
    return Response.json({ ok: true, result: { data, url: source, title: "Screenshot fixture", mime: "image/png" } });
  } });
  const configDir = path.join(directory, "api", "data");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "browser-agent.json"), JSON.stringify({ port: server.port, secret: randomUUID() }));
  try {
    const options = { action: "screenshot", saveMaterial: true };
    const capture = await browserReadTool({ sessionId: "s1" }).execute("capture", options);
    expect(capture.content).toHaveLength(1);
    const output = (capture.content[0] as { text: string }).text;
    const { materialId } = JSON.parse(output);
    expect(output).not.toContain(data);
    expect(capture.details).toMatchObject({ materialIds: [materialId] });
    expect(listMaterials("s1")).toMatchObject([{ id: materialId, kind: "image", title: "Screenshot fixture", source }]);
    const preview = await browserReadTool({ sessionId: "s1" }).execute("preview", { action: "screenshot" });
    expect(preview.content[1]).toMatchObject({ type: "image", data });
    hold = true;
    const late = browserReadTool({ sessionId: "removed" }).execute("late", options);
    await requestArrived;
    cancelSessionMaterialJobs("removed");
    respond();
    expect((await late).content[0]).toMatchObject({ text: "会话已删除，截图未写入材料库" });
    expect(listMaterials("removed")).toEqual([]);
  } finally {
    respond();
    await server.stop(true);
  }
});

test("research links reused and produced materials idempotently within the session", () => {
  const rows = [{ id: "reused", title: "Existing", kind: "text" }, { id: "new", title: "New", kind: "text" }];
  for (const row of rows) putObject({ ...row, kind: "material", sessionId: "s1" });
  for (let attempt = 0; attempt < 2; attempt++) researchReceipt("research:s1:call", "s1", "Topic", rows, ["new"]);
  expect(getObject("research:s1:call")?.sessionId).toBe("s1");
  const links = listObjectLinks("research:s1:call", "s1");
  expect(links).toHaveLength(4);
  expect(links.map((link) => link.kind).sort()).toEqual(["derived_from", "produced_by", "uses_material", "uses_material"]);
});

test("sufficient research produces a stable receipt without network and preserves runbook sync", async () => {
  const added = await materialAddTool({ sessionId: "s1" }).execute("add", { text: "receipt-topic evidence", title: "receipt-topic" });
  const materialId = (added.details as { materialIds: string[] }).materialIds[0]!;
  const tool = materialResearchTool({ sessionId: "s1", fetchImpl: (() => { throw new Error("Network forbidden"); }) as typeof fetch });
  const result = await tool.execute("research-call", { task: "receipt-topic" });
  expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
    status: "reused", runId: "chat:s1:research-call", researchId: "research:s1:research-call",
    matchedMaterialIds: [materialId], addedMaterialIds: [], researchRecord: { queued: true },
    findings: [{ source: { kind: "material", trust: "user", value: materialId } }],
  });
  expect(result.details).toMatchObject({ researchId: "research:s1:research-call", runId: "chat:s1:research-call", materialIds: [materialId], objectIds: ["research:s1:research-call", materialId] });
});

test("research policy cannot silently satisfy gaps from excluded or unverified material", async () => {
  addMaterial({ sessionId: "s1", kind: "text", title: "topic", source: "https://example.com/unchecked", content: "topic evidence" });
  let fetches = 0;
  const tool = materialResearchTool({ sessionId: "s1", fetchImpl: (() => { fetches++; throw new Error("unexpected network"); }) as typeof fetch });
  const result = await tool.execute("restricted", { task: "topic", includeImages: true, imageQuery: "topic", imageCount: 1,
    sourcePolicy: { allowWeb: false, requireVerifiedSource: true } });
  expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
    status: "partial", gaps: ["topic", "图片参考：topic"], materialIds: [], researched: false,
  });
  expect(fetches).toBe(0);
  const failed = await tool.execute("invalid", {});
  expect(JSON.parse((failed.content[0] as { text: string }).text)).toMatchObject({
    ok: false, status: "failed", researchId: "research:s1:invalid", runId: "chat:s1:invalid",
  });
  expect(getAgentRun("chat:s1:invalid")?.state).toBe("failed");
});

test("research fills only gaps with sourced text and images, then reuses both without network", async () => {
  const known = addMaterial({ sessionId: "s1", kind: "text", title: "already covered", content: "existing evidence" });
  const page = "https://93.184.216.34/report";
  const image = "https://upload.wikimedia.org/wikipedia/commons/fixture.png";
  const source = "https://commons.wikimedia.org/wiki/File:Fixture.png";
  const requests: string[] = [];
  const fetchImpl = (async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.hostname === "www.bing.com" ? url.searchParams.get("q")! : url.origin + url.pathname);
    if (url.hostname === "www.bing.com") return new Response(`<li class="b_algo"><h2><a href="${page}">Field report</a></h2></li>`);
    if (url.href === page) return new Response("<title>Field report</title><article>Independent evidence, captured from the page.</article>", { headers: { "content-type": "text/html" } });
    if (url.hostname === "commons.wikimedia.org") return Response.json({ query: { pages: [{
      title: "File:Watershed visual", imageinfo: [{ url: image, descriptionurl: source, mime: "image/png", extmetadata: { LicenseShortName: { value: "CC BY 4.0" } } }],
    }] } });
    expect(url.href).toBe(image);
    expect(init?.redirect).toBe("error");
    return new Response(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=", "base64"), { headers: { "content-type": "image/png" } });
  }) as typeof fetch;
  const input = { task: "Field report", needs: ["already covered", "missing survey"], includeImages: true, imageQuery: "Watershed visual", imageCount: 1 };
  const tool = materialResearchTool({ sessionId: "s1", fetchImpl });
  const first = await tool.execute("network", input);
  const output = (first.content[0] as { text: string }).text;
  const result = JSON.parse(output);
  expect(result).toMatchObject({ status: "researched", gaps: [], matchedMaterialIds: [known.id] });
  expect(result.addedMaterialIds).toHaveLength(2);
  expect(output).not.toContain("base64");
  expect(requests).toEqual(["missing survey", page, "https://commons.wikimedia.org/w/api.php", image]);
  expect(listMaterials("s1")).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "text", source: page }),
    expect.objectContaining({ kind: "image", source, summary: expect.stringContaining("CC BY 4.0") }),
  ]));
  expect(getObject(result.researchId)?.metadata.sourceRefs).toEqual(expect.arrayContaining([
    expect.objectContaining({ value: page, trust: "verified" }), expect.objectContaining({ value: source, trust: "verified" }),
  ]));
  const second = await tool.execute("reuse", input);
  expect(JSON.parse((second.content[0] as { text: string }).text)).toMatchObject({ status: "reused", addedMaterialIds: [], gaps: [] });
  expect(requests).toHaveLength(4);
});

test("research stops reading oversized chunked images without adding a material", async () => {
  addMaterial({ sessionId: "s1", kind: "text", title: "survey", content: "survey evidence" });
  let chunks = 0;
  let cancelled = false;
  const fetchImpl = (async (input) => {
    if (String(input).startsWith("https://commons.wikimedia.org/")) return Response.json({ query: { pages: [{
      title: "File:Oversized", imageinfo: [{ url: "https://upload.wikimedia.org/wikipedia/commons/large.png", mime: "image/png" }],
    }] } });
    return new Response(new ReadableStream({
      pull(controller) { chunks++; controller.enqueue(Buffer.alloc(3 * 1024 * 1024)); },
      cancel() { cancelled = true; },
    }), { headers: { "content-type": "image/png" } });
  }) as typeof fetch;
  const result = await materialResearchTool({ sessionId: "s1", fetchImpl }).execute("oversized", { task: "survey", includeImages: true });
  expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
    status: "partial", gaps: ["图片参考：survey"], addedMaterialIds: [], errors: [expect.stringContaining("图片超过 5MB")],
  });
  expect(chunks).toBeLessThanOrEqual(3);
  expect(cancelled).toBe(true);
  expect(listMaterials("s1")).toHaveLength(1);
});

test("a full research result preserves every returned material ID under the model budget", async () => {
  const ids = Array.from({ length: 10 }, (_, n) => addMaterial({ sessionId: "s1", kind: "text", title: `fixture ${n} ` + "t".repeat(140),
    source: `https://example.com/${n}/${"s".repeat(460)}`, summary: "u".repeat(380), content: "fixture " + "v".repeat(755) }).id);
  const image = addMaterial({ sessionId: "s1", kind: "image", title: "fixture image only", content: "data:image/png;base64,AA==" });
  const result = await materialResearchTool({ sessionId: "s1" }).execute("budget", { task: "Fixture audit", needs: ["fixture", "missing"],
    includeImages: true, imageQuery: "fixture", sourcePolicy: { allowWeb: false } });
  const output = (result.content[0] as { text: string }).text;
  expect(output.length).toBeLessThanOrEqual(8_000);
  expect(output).not.toContain("base64");
  const parsed = JSON.parse(output);
  expect(parsed).toMatchObject({ status: "partial", gaps: ["missing"], truncated: true });
  expect(parsed.materialIds).toContain(image.id);
  expect(parsed.materialIds).toHaveLength(9);
  expect(parsed.materialIds.filter((id: string) => ids.includes(id))).toHaveLength(8);
  expect(result.details).toMatchObject({ materialIds: parsed.materialIds });
  expect(getObject(parsed.researchId)?.metadata.findings).toHaveLength(9);
  const visualOnly = await materialResearchTool({ sessionId: "s1" }).execute("visual-only", { task: "only an image",
    needs: ["fixture image only"], sourcePolicy: { allowWeb: false } });
  expect(JSON.parse((visualOnly.content[0] as { text: string }).text)).toMatchObject({ status: "partial", gaps: ["fixture image only"], materialIds: [] });
});

test("source variants deduplicate within a session and kind, retaining meaningful query parameters", () => {
  const add = (source: string, sessionId = "s1", kind: "text" | "image" = "text") => addMaterial({ sessionId, kind, source, title: "resource", content: "data" });
  const material = add("http://www.example.com/page/?q=1&utm_source=x#item");
  expect(add("https://example.com/page?q=1&fbclid=y").id).toBe(material.id);
  expect(add("https://example.com/page?q=2").id).not.toBe(material.id);
  expect(add("https://example.com/page?q=1", "s2").id).not.toBe(material.id);
  expect(add("https://example.com/page?q=1", "s1", "image").id).not.toBe(material.id);
  expect(listMaterials("s1")).toHaveLength(3);
});

test("research recovers after closing SQLite and preserves the formal record through both panel writes", async () => {
  for (const suffix of ["one", "two"]) addMaterial({ sessionId: "restart", kind: "text", title: `topic ${suffix}`, content: `topic evidence ${suffix}` });
  const researchId = "research:restart:call";
  const runId = "chat:restart:call";
  createAgentRun({ runId, sessionId: "restart", state: "running" });
  await materialResearchTool({ sessionId: "restart" }).execute("call", { task: "topic" });
  expect(getAgentRun(runId)).toMatchObject({ state: "succeeded", receipt: { researchId } });
  clearMaterialResearch("restart");
  closeAgentStoreDbs();
  for (const kind of ["deck", "canvas"] as const) {
    const pending = pendingMaterialResearch("restart", kind)!;
    expect(pending.findings).toHaveLength(2);
    expect(saveDocument({ kind, sessionId: "restart", revision: 1, payload: { runbook: { research: pending.findings } } }).saved).toBe(true);
    acknowledgeMaterialResearch("restart", kind, pending);
    expect(pendingMaterialResearch("restart", kind)).toBeNull();
    const links = listObjectLinks(`${kind}:restart`, "restart");
    expect(links).toContainEqual(expect.objectContaining({ toId: researchId, runId }));
    expect(links.filter((link) => link.kind === "uses_material")).toHaveLength(2);
  }
  expect(saveDocument({ sessionId: "restart", kind: "deck", revision: 2, payload: { runbook: { research: [] } } }).saved).toBe(true);
  expect(listObjectLinks("deck:restart", "restart").some((link) => link.toId === researchId)).toBe(false);
  expect(listObjectLinks("canvas:restart", "restart")).toContainEqual(expect.objectContaining({ toId: researchId, runId }));
  expect(getObject(researchId)).toMatchObject({ status: "reused", metadata: { runId, syncedSurfaces: ["deck", "canvas"] } });
  expect(getObject(researchId)?.metadata.findings).toHaveLength(2);
});

test("memory references are session-owned and replacement removes prior index rows", () => {
  const old = memoryReceipt({ sessionId: "s1" }, { id: "old", scope: "persona", description: "Prior preference", category: "版式偏好" });
  const oldId = old.objectIds![0]!;
  const receipt = memoryReceipt({ sessionId: "s1" }, { id: "new", scope: "persona", description: "Merged preference", category: "版式偏好" }, ["old"]);
  expect(getObject(oldId)).toBeNull();
  expect(getObject(receipt.objectIds![0]!)?.sessionId).toBe("s1");
  deleteSessionObjects("s1");
  expect(getObject(receipt.objectIds![0]!)).toBeNull();
});

test("graph off suppresses object receipts and graph writes", () => {
  process.env.MAXMA_OBJECT_GRAPH = "off";
  expect(documentReceipt("s1", "deck", { title: "Deck" })).toEqual({});
  expect(materialReceipt([{ id: "m1", kind: "text", title: "Material" }])).toEqual({ materialIds: ["m1"] });
  expect(memoryReceipt({ sessionId: "s1" }, { id: "m", description: "Memory", category: "Other" })).toEqual({});
  researchReceipt("r1", "s1", "Research", [], []);
  expect(getObject("r1")).toBeNull();
});
