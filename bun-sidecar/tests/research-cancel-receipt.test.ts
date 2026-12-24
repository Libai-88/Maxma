import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rpcCancel } from "../src/kernel/bridge/session-lifecycle";
import type { RpcContext } from "../src/kernel/bridge/shared";
import { adaptDescriptorToPi } from "../src/kernel/tools";
import { addMaterial, closeAgentStoreDbs, listMaterials } from "../src/store/agent-store";
import { getObject } from "../src/store/object-store";
import { cancelSessionActiveRuns, createAgentRun, getAgentRun, toolRunId } from "../src/store/run-store";
import { deckCommandBroker } from "../src/tools/deck-broker";
import type { MaxmaToolDescriptor, MaxmaToolResult } from "../src/tools/descriptor";
import { materialResearchTool } from "../src/tools/material-research";
import type { ResearchResult } from "../src/tools/research-record";
import { startSessionMaterialJob } from "../src/tools/session-material-jobs";
import { documentReceipt, researchReceipt } from "../src/tools/tool-receipt";

const envKeys = ["MAXMA_DATA_DIR", "MAXMA_AGENT_STORE_DB", "MAXMA_DOC_STORE", "MAXMA_DOC_SOURCE", "MAXMA_OBJECT_GRAPH", "MAXMA_CAPABILITY_REGISTRY"];
let originalEnv: Map<string, string | undefined>;
let directory: string;

beforeEach(() => {
  closeAgentStoreDbs();
  originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];
  directory = mkdtempSync(join(tmpdir(), "maxma-cancel-receipts-"));
  process.env.MAXMA_DATA_DIR = directory;
  process.env.MAXMA_AGENT_STORE_DB = join(directory, "agent-store.db");
  process.env.MAXMA_OBJECT_GRAPH = "on";
});

afterEach(() => {
  closeAgentStoreDbs();
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function jsonBody(result: MaxmaToolResult): Record<string, unknown> {
  const block = result.content[0];
  if (block?.type !== "text") throw new Error("Expected a JSON text result");
  return JSON.parse(block.text);
}

test("pi passes the exact third-argument AbortSignal to the descriptor", async () => {
  const execute = mock<MaxmaToolDescriptor["execute"]>(async () => ({ content: [{ type: "text", text: "ok" }] }));
  const tool = adaptDescriptorToPi({ name: "test_signal_passthrough", label: "Signal", description: "Signal fixture",
    parameters: { type: "object" }, approval: "read", execute });
  const { signal } = new AbortController();
  const params = { value: 7 };
  await tool.execute("signal-call", params, signal, undefined, undefined as never);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0]?.slice(0, 2)).toEqual(["signal-call", params]);
  expect(execute.mock.calls[0]?.[2]).toBe(signal);
});

test("cancelSessionActiveRuns cancels only active runs in the specified session", () => {
  const active = ["queued", "running", "waiting_network", "waiting_user", "committing"] as const;
  for (const state of active) createAgentRun({ id: state, sessionId: "target", state });
  const succeeded = createAgentRun({ id: "succeeded", sessionId: "target", state: "succeeded" });
  const other = createAgentRun({ id: "other-run", sessionId: "other", state: "running" });
  expect(cancelSessionActiveRuns("target")).toBe(active.length);
  for (const id of active) expect(getAgentRun(id)).toMatchObject({ state: "cancelled", finishedAt: expect.any(Number) });
  expect(getAgentRun(succeeded.id)).toEqual(succeeded);
  expect(getAgentRun(other.id)).toEqual(other);
  expect(cancelSessionActiveRuns("target")).toBe(0);
});

test("rpcCancel aborts the engine and material jobs, cancels runs and settles pending deck requests", async () => {
  const sessionId = "rpc-cancel-target";
  const run = createAgentRun({ sessionId, state: "running" });
  const clearQueue = mock(() => {});
  const abort = mock(async () => {});
  const rejectApprovals = mock((_reason: string) => {});
  const rejectExtensionUi = mock(() => {});
  const io = { send: mock<RpcContext["io"]["send"]>(() => {}), sendError: mock(() => {}), sendEvent: mock(() => {}) };
  const record = { session: { clearQueue, abort }, promptGeneration: 0, currentGuard: null,
    approvalGate: { rejectAll: rejectApprovals }, extensionUi: { rejectAll: rejectExtensionUi } } as unknown as RpcContext["record"];
  const ctx: RpcContext = { io, record, sessionId, method: "cancel", params: {}, id: 42,
    deps: { io, sessions: new Map([[sessionId, record]]), pendingPlans: new Map() } };
  const job = startSessionMaterialJob(sessionId);
  let requestId: unknown;
  const pending = deckCommandBroker.request(sessionId, "read", {}, (_sid, event) => { requestId = event.payload.request_id; }, 1_000);
  try {
    await rpcCancel(ctx);
    expect(record.promptGeneration).toBe(1);
    expect(clearQueue).toHaveBeenCalledTimes(1);
    expect(rejectApprovals).toHaveBeenCalledWith("cancelled");
    expect(rejectExtensionUi).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(io.send).toHaveBeenCalledWith(42, { ok: true });
    expect(getAgentRun(run.id)?.state).toBe("cancelled");
    expect(job.signal.aborted).toBe(true);
    expect(await pending).toMatchObject({ ok: false, error: expect.stringContaining("取消") });
    expect(typeof requestId).toBe("string");
    expect(deckCommandBroker.resolve(sessionId, { request_id: requestId, result: {} })).toBe(false);
  } finally {
    job.release();
    deckCommandBroker.cancelSession(sessionId);
  }
});

test("pre-aborted research returns a cancelled receipt without fetching", async () => {
  const fetchImpl = Object.assign(mock(async () => { throw new Error("Unexpected fetch"); }), { preconnect: mock(() => {}) });
  const result = await materialResearchTool({ sessionId: "pre-aborted", fetchImpl })
    .execute("call", { task: "Research" }, AbortSignal.abort());
  const receipt = { researchId: "research:pre-aborted:call", runId: "chat:pre-aborted:call", materialIds: [], sourceRefs: [] };
  expect(jsonBody(result)).toMatchObject({ ...receipt, ok: false, status: "cancelled", code: "RESEARCH_CANCELLED", cancelled: true });
  expect(result.details).toEqual(receipt);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(getAgentRun(receipt.runId)?.state).toBe("cancelled");
});

test("research abort during an injected fetch preserves matched materials and their source refs", async () => {
  const sessionId = "research-abort";
  const source = "https://example.test/local-evidence";
  const known = addMaterial({ sessionId, kind: "text", title: "known evidence", content: "Existing evidence", source });
  const controller = new AbortController();
  const fetchImpl = Object.assign(mock(async (...[, init]: Parameters<typeof fetch>) => {
    controller.abort();
    init?.signal?.throwIfAborted();
    throw new Error("Expected the fetch signal to abort");
  }), { preconnect: mock(() => {}) });
  const runId = toolRunId(sessionId, "call");
  const researchId = `research:${sessionId}:call`;
  createAgentRun({ sessionId, runId, kind: "research", state: "running" });
  const result = await materialResearchTool({ sessionId, fetchImpl }).execute("call", {
    task: "Check evidence", needs: ["known evidence", "unfilled gap"],
  }, controller.signal);
  const receipt = { researchId, runId, materialIds: [known.id], sourceRefs: [{ kind: "url", value: source, title: known.title, trust: "unverified" }] };
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(jsonBody(result)).toMatchObject({ ...receipt, ok: false, status: "cancelled", code: "RESEARCH_CANCELLED",
    cancelled: true, matchedMaterialIds: [known.id], addedMaterialIds: [], gaps: ["unfilled gap"] });
  expect(result.details).toEqual(receipt);
  expect(getAgentRun(runId)).toMatchObject({ state: "cancelled", materialIds: [known.id], receipt: { runId, researchId, status: "cancelled" } });
  expect(listMaterials(sessionId).map(({ id }) => id)).toEqual([known.id]);
});

const researchId = "research:receipt:call";
const runId = "chat:receipt:call";
const material = { id: "mat-1", title: "Evidence", kind: "text" };
const source = { kind: "url", value: "https://example.test/evidence", trust: "unverified" } as const;
const result: ResearchResult = { researchId, runId, status: "reused", materialIds: [material.id], matchedMaterialIds: [material.id],
  addedMaterialIds: [], gaps: [], findings: ["First", "Second"].map((question) => ({ kind: "fact", question, finding: "Evidence",
    source, materialIds: [material.id], researchId, runId })) };

test("researchReceipt returns deduplicated source refs at the top level", () => {
  const receipt = researchReceipt(researchId, "receipt", "Research", [material], [], runId, result);
  expect(receipt).toMatchObject({ researchId, runId, materialIds: [material.id], sourceRefs: [source], objectIds: [researchId, material.id] });
  expect(getObject(researchId)?.metadata.sourceRefs).toEqual([source]);
});

test("researchReceipt preserves supplied source refs at the top level", () => {
  const sourceRefs = [{ ...source, value: "https://example.test/supplied" }];
  expect(researchReceipt(researchId, "receipt", "Research", [material], [], runId, { ...result, sourceRefs }))
    .toMatchObject({ sourceRefs });
});

test("graph off preserves document and research receipt compatibility without indexing", () => {
  process.env.MAXMA_OBJECT_GRAPH = "off";
  expect(documentReceipt("receipt", "deck", { title: "Deck", revision: 2 }, "call")).toEqual({});
  expect(documentReceipt("receipt", "canvas", { name: "Canvas" })).toEqual({});
  expect(researchReceipt(researchId, "receipt", "Research", [material], [], runId, result)).toEqual({ researchId, runId, materialIds: [material.id] });
  expect(getObject(researchId)).toBeNull();
});
