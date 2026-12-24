import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Hono } from "hono";

import { createCapabilityDocsRoutes } from "../src/routes/capability-docs";
import { createToolsRoutes } from "../src/routes/tools";
import { createCapabilitiesRoutes } from "../src/routes/capabilities";
import { createDocumentRoutes } from "../src/routes/docs";
import { closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { saveDocument } from "../../bun-sidecar/src/store/doc-store";

const originalData = process.env.MAXMA_DATA_DIR;
const originalDb = process.env.MAXMA_AGENT_STORE_DB;
const dirs: string[] = [];

function freshApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-cap-docs-"));
  dirs.push(dir);
  closeAgentStoreDbs();
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  const app = new Hono();
  app.route("/", createCapabilityDocsRoutes({ permissionModeOf: (sid) => (sid === "s1" ? "auto" : undefined) }));
  app.route("/", createToolsRoutes());
  app.route("/", createCapabilitiesRoutes({ sessionCount: () => 1, endpoints: () => [] }));
  app.route("/", createDocumentRoutes({ hasLiveSession: (id) => id === "s1" }));
  return app;
}

afterEach(() => {
  closeAgentStoreDbs();
  if (originalData === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = originalData;
  if (originalDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB;
  else process.env.MAXMA_AGENT_STORE_DB = originalDb;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("R14 能力注册表与能力文档接口", () => {
  test("registry 列出统一 CapabilityDescriptor，浏览器未连接时标 requires_desktop", async () => {
    const app = freshApp();
    const res = await app.request("/api/capabilities/registry?query=browser&scope=session");
    expect(res.status).toBe(200);
    const body = await res.json() as { count: number; capabilities: Array<Record<string, unknown>> };
    expect(body.count).toBeGreaterThanOrEqual(1);
    const browser = body.capabilities.find((c) => c.id === "browser")!;
    expect(browser.availability).toBe("requires_desktop");
    expect(browser.permissionMode).toBe("ask");
    expect(browser.permissions).toContain("browser");
    const browserTools = (browser.toolStates as Array<{ name: string; availability: string }>).filter((t) => t.name.startsWith("browser_"));
    expect(browserTools.length).toBeGreaterThan(0);
    expect(browserTools.every((t) => t.availability === "requires_desktop")).toBe(true);
  });

  test("capability-docs 返回真实技能 markdown 与拒绝路径穿越/未知 id", async () => {
    const app = freshApp();
    const ok = await app.request("/api/capability-docs/deck");
    expect(ok.status).toBe(200);
    const body = await ok.json() as { capability: { docsPath?: string }; markdown: string };
    expect(body.capability.docsPath).toBeDefined();
    expect(body.markdown).toContain("maxma-runtime");
    expect(body.markdown).toContain("materialId");

    const runtimeDoc = await app.request("/api/capability-docs/maxma-runtime");
    // maxma-runtime 是技能名而非 capability id，按工具归属解析；runtime 能力本身可读协议全文
    expect([200, 404]).toContain(runtimeDoc.status);
    const runtimeCap = await app.request("/api/capability-docs/runtime");
    expect(runtimeCap.status).toBe(200);
    const runtimeBody = await runtimeCap.json() as { markdown: string };
    expect(runtimeBody.markdown).toContain("failureKind");
    expect(runtimeBody.markdown).toContain("retryable");

    expect((await app.request("/api/capability-docs/not-exist")).status).toBe(404);
    const traversal = await app.request("/api/capability-docs/..%2F..%2Fconfig%2Fpersonas%2FMAXMA.md");
    expect([400, 404]).toContain(traversal.status);
  });

  test("capabilities 聚合与 /api/tools 共享统一工具来源，并附 capability_descriptors", async () => {
    const app = freshApp();
    const tools = (await (await app.request("/api/tools")).json()) as Array<{ name: string; deferred?: boolean }>;
    const cap = await (await app.request("/api/capabilities")).json() as {
      tools: Array<{ name: string }>;
      capability_descriptors: Array<{ id: string; availability: string }>;
      tool_availability: Record<string, { status: string }>;
    };
    expect(tools.some((t) => t.name === "capability_list" && t.deferred === true)).toBe(true);
    expect(cap.tools.map((t) => t.name).sort()).toEqual(tools.map((t) => t.name).sort());
    expect(cap.capability_descriptors.find((d) => d.id === "browser")?.availability).toBe("requires_desktop");
    expect(cap.tool_availability.browser_navigate?.status).toBe("unavailable");
  });

  test("GET /api/docs 返回轻量文档摘要且保留会话校验", async () => {
    const app = freshApp();
    saveDocument({ sessionId: "s1", kind: "deck", payload: { title: "R14 测试稿", slides: [{ id: "a" }], runbook: { stage: "plan", plan: [{ title: "1" }] } }, baseRevision: null });
    const loopback = { server: { requestIP: () => ({ address: "127.0.0.1" }) } };
    const res = await app.fetch(new Request("http://127.0.0.1/api/docs?session_id=s1"), loopback);
    expect(res.status).toBe(200);
    const body = await res.json() as { documents: Array<Record<string, unknown>> };
    expect(body.documents).toEqual([expect.objectContaining({ kind: "deck", revision: 0, title: "R14 测试稿", stage: "plan" })]);
    expect(body.documents[0]!.payload).toBeUndefined();
    expect((await app.fetch(new Request("http://127.0.0.1/api/docs"), loopback)).status).toBe(400);
    expect((await app.fetch(new Request("http://127.0.0.1/api/docs?session_id=s-other"), loopback)).status).toBe(404);
  });
});
