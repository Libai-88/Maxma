import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { MAXMA_CUSTOM_TOOLS } from "../src/kernel/pi-contract";
import { MAXMA_DEFERRED_TOOLS, adaptDescriptorToPi, buildPiCustomTools } from "../src/kernel/tools";
import {
  CAPABILITY_PANES,
  CUSTOM_TOOL_SPECS,
  DEFERRED_TOOL_NAMES,
  evaluateCapabilities,
} from "../src/kernel/capability-registry";
import { capabilityGetTool, capabilityListTool } from "../src/tools/capability-tools";
import { objectSearchTool, runStatusTool } from "../src/tools/object-search";
import { closeAgentStoreDbs, addMaterial } from "../src/store/agent-store";
import { saveDocument } from "../src/store/doc-store";
import { createAgentRun, toolRunId } from "../src/store/run-store";
import { adaptDescriptorToPi as adapt } from "../src/kernel/tools";
import type { MaxmaToolDescriptor } from "../src/tools/descriptor";

let dir = "";
const saved = { db: process.env.MAXMA_AGENT_STORE_DB, data: process.env.MAXMA_DATA_DIR };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-cap-tools-"));
  closeAgentStoreDbs();
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  process.env.MAXMA_DATA_DIR = dir;
});

afterEach(() => {
  closeAgentStoreDbs();
  if (saved.db === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = saved.db;
  if (saved.data === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = saved.data;
  fs.rmSync(dir, { recursive: true, force: true });
});

const parseBody = (result: { content: unknown[] }) => JSON.parse(String((result.content[0] as { text: string }).text));
const ctx = () => ({ sessionId: "s-a", cwd: dir, sendEvent() {} });

test("注册表是 deferred、审批与工具契约常量的单源，且与真实 descriptor 对齐", () => {
  expect(new Set([...MAXMA_DEFERRED_TOOLS])).toEqual(new Set(DEFERRED_TOOL_NAMES));
  expect(new Set(MAXMA_CUSTOM_TOOLS)).toEqual(new Set(CUSTOM_TOOL_SPECS.map((s) => s.name)));
  for (const name of ["capability_list", "capability_get", "object_search", "run_status"]) {
    expect(MAXMA_DEFERRED_TOOLS.has(name)).toBe(true);
    expect(MAXMA_CUSTOM_TOOLS).toContain(name);
  }
  const built = buildPiCustomTools(dir, [], ctx());
  for (const spec of CUSTOM_TOOL_SPECS) {
    if (spec.requiresDesktop) continue; // 无桌面桥时 browser 工具不注册
    const tool = built.find((t) => t.name === spec.name) as (typeof built)[number] & { annotations?: { readOnlyHint?: boolean } } | undefined;
    expect(tool, `工具未注册：${spec.name}`).toBeDefined();
    expect(spec.deferred).toBe(MAXMA_DEFERRED_TOOLS.has(spec.name));
    if (tool?.annotations) expect(tool.annotations.readOnlyHint).toBe(spec.approval === "read");
  }
});

test("capability_list / capability_get 报告浏览器 requires_desktop、权限与审批要求", async () => {
  const list = capabilityListTool({ sessionId: "s-a", getPermissionMode: () => "ask" });
  const all = parseBody(await list.execute("l1", {}));
  expect(all.ok).toBe(true);
  expect(all.count).toBeGreaterThan(10);
  const browser = all.capabilities.find((c: { id: string }) => c.id === "browser");
  expect(browser.availability).toBe("requires_desktop");
  expect(browser.permissions).toContain("browser");
  expect(browser.availabilityReason).toBeTruthy();

  const scoped = parseBody(await list.execute("l2", { scope: "session", query: "browser" }));
  expect(scoped.capabilities.every((c: { scope: string }) => c.scope === "session")).toBe(true);

  const get = capabilityGetTool({ sessionId: "s-a", getPermissionMode: () => "ask" });
  const detail = parseBody(await get.execute("g1", { capabilityId: "browser" }));
  expect(detail.availability).toBe("requires_desktop");
  expect(detail.docsPath.endsWith(path.join("maxma-runtime", "SKILL.md"))).toBe(true);
  expect(fs.existsSync(detail.docsPath)).toBe(true);

  const toolDetail = parseBody(await get.execute("g2", { capabilityId: "browser_navigate" }));
  expect(toolDetail.requestedTool.availability).toBe("requires_desktop");
  expect(toolDetail.requestedTool.registered).toBe(false);

  const writeDetail = parseBody(await get.execute("g3", { capabilityId: "deck_apply" }));
  expect(writeDetail.requestedTool.requiresApproval).toBe(true);
  const autoWrite = parseBody(await capabilityGetTool({ sessionId: "s-a", getPermissionMode: () => "auto" }).execute("g4", { capabilityId: "deck_apply" }));
  expect(autoWrite.requestedTool.requiresApproval).toBe(false);
  expect(autoWrite.approvalNote).toContain("确认");

  const missing = parseBody(await get.execute("g5", { capabilityId: "not-a-capability" }));
  expect(missing).toMatchObject({ ok: false, failureKind: "invalid_input", code: "CAPABILITY_NOT_FOUND" });
});

test("object_search 与 run_status 限定当前会话、可搜材料和文档 revision、拒绝跨会话", async () => {
  const mA = addMaterial({ sessionId: "s-a", kind: "text", title: "北极星项目口径", source: "用户提供", content: "北极星核心指标是季度留存 63.5%" });
  addMaterial({ sessionId: "s-b", kind: "text", title: "机密B材料", source: "用户提供", content: "B会话秘密数字 9911" });
  saveDocument({ sessionId: "s-a", kind: "deck", payload: { title: "北极星汇报", slides: [{ id: "p1" }], runbook: { stage: "research", research: [{ materialIds: [mA.id] }], plan: [] } }, baseRevision: null });
  createAgentRun({ runId: "run-a", sessionId: "s-a", kind: "task", state: "succeeded", title: "s-a 任务" });
  createAgentRun({ runId: "run-b", sessionId: "s-b", kind: "task", state: "succeeded", title: "s-b 机密任务" });

  const search = objectSearchTool({ sessionId: "s-a" });
  const found = parseBody(await search.execute("o1", { query: "63.5%" }));
  expect(found.ok).toBe(true);
  expect(found.results.some((r: { id: string }) => r.id === mA.id)).toBe(true);
  expect(JSON.stringify(found)).not.toContain("9911");

  const cross = parseBody(await search.execute("o2", { query: "机密", sessionId: "s-b" }));
  expect(cross).toMatchObject({ ok: false, code: "SESSION_MISMATCH", failureKind: "invalid_input" });

  const docHits = parseBody(await search.execute("o3", { query: "北极星", types: ["deck"] }));
  expect(docHits.results.some((r: { revision?: number }) => r.revision === 0)).toBe(true);

  const status = runStatusTool({ sessionId: "s-a" });
  const one = parseBody(await status.execute("r1", { runId: "run-a" }));
  expect(one.run).toMatchObject({ runId: "run-a", state: "succeeded" });
  const crossRun = parseBody(await status.execute("r2", { runId: "run-b" }));
  expect(crossRun).toMatchObject({ ok: false, code: "RUN_NOT_FOUND" });
  const overview = parseBody(await status.execute("r3", {}));
  expect(overview.runs.every((r: { title: string }) => !r.title.includes("机密"))).toBe(true);
  expect(overview.documents).toEqual([expect.objectContaining({ kind: "deck", revision: 0, stage: "research" })]);
  expect(toolRunId("s-a", "call-x")).toBeTruthy();
});

test("adaptDescriptorToPi 把抛出的异常归一化为 ok:false 结构化失败并带 runId details", async () => {
  const throwing: MaxmaToolDescriptor = {
    name: "material_get", label: "读取材料", description: "test", parameters: { type: "object", properties: {} }, approval: "read",
    async execute() { throw new Error("材料不存在或不属于当前会话：mat_missing"); },
  };
  const tool = adaptDescriptorToPi(throwing);
  const out = await tool.execute("call-throw-1", {}, undefined as never, undefined as never, undefined as never) as {
    content: Array<{ type: string; text?: string }>;
    details?: { ok?: boolean; failureKind?: string; runId?: string };
  };
  const body = JSON.parse(out.content[0]!.text!) as { ok: boolean; failureKind: string; retryable: boolean; hint?: string };
  expect(body).toMatchObject({ ok: false, failureKind: "invalid_input", retryable: false });
  expect(body.hint).toBeTruthy();
  expect(out.details).toMatchObject({ ok: false, failureKind: "invalid_input", runId: "call-throw-1" });
});

test("统一失败分类经 adaptDescriptorToPi + projectToolResult 输出四类 failureKind", async () => {
  const fake = (name: string, payload: unknown): MaxmaToolDescriptor => ({
    name, label: name, description: "test", parameters: { type: "object", properties: {} }, approval: "write",
    async execute() {
      return typeof payload === "string"
        ? { content: [{ type: "text", text: payload }], details: { ok: false } }
        : { content: [{ type: "text", text: JSON.stringify(payload) }] };
    },
  });
  const cases: Array<[unknown, string]> = [
    [{ ok: false, error: "当前权限模式只读：拒绝执行写操作" }, "needs_confirmation"],
    [{ ok: false, error: "图片下载失败：HTTP 503，稍后重试" }, "retryable"],
    ["desktop_required：内置浏览器只在 Maxma 桌面端可用", "unavailable"],
    ["path 不能为空。", "invalid_input"],
    [{ ok: false, code: "DOCUMENT_CONFLICT", error: "revision 冲突" }, "retryable"],
  ];
  for (let i = 0; i < cases.length; i++) {
    const t = adapt(fake(`fake_${i}`, cases[i]![0])) as unknown as { execute: (id: string, p: unknown) => Promise<{ content: Array<{ text: string }>; details?: Record<string, unknown> }> };
    const out = await t.execute(`c${i}`, {});
    const body = JSON.parse(out.content[0]!.text);
    expect(body.ok).toBe(false);
    expect(body.failureKind).toBe(cases[i]![1]);
    expect(body.hint).toBeTruthy();
    expect(out.details?.ok).toBe(false);
    expect(out.details?.failureKind).toBe(cases[i]![1]);
  }
  expect(CAPABILITY_PANES.length).toBe(10);
  expect(evaluateCapabilities({ browserAvailable: true, desktopAvailable: true }).find((c) => c.descriptor.id === "browser")?.descriptor.availability).toBe("available");
});
