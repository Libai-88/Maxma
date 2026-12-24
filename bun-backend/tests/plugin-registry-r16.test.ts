import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Hono } from "hono";

import { createCapabilityPluginRoutes, createPluginsRoutes } from "../src/routes/plugins";
import { createDocumentRoutes } from "../src/routes/docs";
import { createObjectRoutes } from "../src/routes/objects";
import { createToolsRoutes } from "../src/routes/tools";
import { createCapabilityDocsRoutes } from "../src/routes/capability-docs";
import { resetCapabilityPluginServiceForTests } from "../src/services/plugin-registry";
import { closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { saveDocument } from "../../bun-sidecar/src/store/doc-store";
import { putObject } from "../../bun-sidecar/src/store/object-store";

const ENV_KEYS = [
  "MAXMA_DATA_DIR", "MAXMA_PLUGIN_STATE_PATH", "MAXMA_TRUSTED_PLUGINS_DIR",
  "MAXMA_PLUGIN_REGISTRY", "MAXMA_AGENT_STORE_DB", "MAXMA_DOC_STORE",
] as const;
const saved = new Map<string, string | undefined>();
const dirs: string[] = [];
const loopback = { server: { requestIP: () => ({ address: "127.0.0.1" }) } };

function freshApp() {
  for (const key of ENV_KEYS) if (!saved.has(key)) saved.set(key, process.env[key]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r16-plugin-route-"));
  dirs.push(dir);
  closeAgentStoreDbs();
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_PLUGIN_STATE_PATH = path.join(dir, "api", "data", "capability-plugins.json");
  process.env.MAXMA_TRUSTED_PLUGINS_DIR = path.join(dir, "plugins");
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  process.env.MAXMA_DOC_STORE = "on";
  delete process.env.MAXMA_PLUGIN_REGISTRY;
  resetCapabilityPluginServiceForTests();

  const app = new Hono();
  app.route("/", createPluginsRoutes());
  app.route("/", createCapabilityPluginRoutes({ sessionCount: () => 1 }));
  app.route("/", createToolsRoutes());
  app.route("/", createDocumentRoutes({ hasLiveSession: (id) => id === "s1" }));
  app.route("/", createObjectRoutes({ hasLiveSession: (id) => id === "s1" }));
  app.route("/", createCapabilityDocsRoutes({ permissionModeOf: () => "ask" }));
  return { app, dir };
}

afterEach(() => {
  closeAgentStoreDbs();
  resetCapabilityPluginServiceForTests();
  for (const key of ENV_KEYS) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  for (const dir of dirs.splice(0)) {
    for (let attempt = 0; ; attempt++) {
      try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt === 20) break;
        Bun.sleepSync(100);
      }
    }
  }
});

describe("R16 后端能力插件路由与对象/文档联动", () => {
  test("9 个内置插件经注册表接口可见；DSH /api/plugins 保持原契约；进程健康与健康接口可读", async () => {
    const { app } = freshApp();
    const res = await app.request("/api/plugin-registry");
    expect(res.status).toBe(200);
    const body = await res.json() as { plugins: Array<{ id: string; active: boolean; builtin: boolean }>; registryEnabled: boolean };
    expect(body.registryEnabled).toBe(true);
    expect(body.plugins.filter((p) => p.builtin).map((p) => p.id)).toEqual([
      "deck", "canvas", "materials", "research", "browser", "memory", "cowork", "docs", "tasks",
    ]);
    expect(body.plugins.filter((p) => p.builtin).every((p) => p.active)).toBe(true);

    const dsh = await (await app.request("/api/plugins")).json() as unknown;
    expect(Array.isArray(dsh)).toBe(true);

    const health = await (await app.request("/api/plugin-registry/health")).json() as { plugins: Array<{ id: string; status: string }> };
    expect(health.plugins.find((p) => p.id === "deck")?.status).toBe("healthy");
    expect(health.plugins.find((p) => p.id === "research")?.status).toBe("healthy");

    const proc = await (await app.request("/api/process-health")).json() as { processes: Array<{ name: string; status: string }> };
    expect(proc.processes.map((p) => p.name)).toEqual(["backend", "sidecar", "browser", "worker"]);
    const restartDenied = await app.fetch(new Request("http://127.0.0.1/api/process-health/restart", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "backend" }),
    }), loopback);
    expect(restartDenied.status).toBe(409);
  });

  test("禁用 deck/canvas 后文档显示不可用且保留内容、PUT 403、对象标不可用；重新启用后恢复", async () => {
    const { app } = freshApp();
    const savedDeck = saveDocument({
      sessionId: "s1", kind: "deck",
      payload: { id: "d1", title: "受保护的演示", slides: [{ id: "sl1", title: "第一页" }] },
      baseRevision: null,
    });
    expect(savedDeck.saved).toBe(true);
    saveDocument({
      sessionId: "s1", kind: "canvas",
      payload: { id: "c1", elements: [{ id: "e1", type: "rect" }] },
      baseRevision: null,
    });

    const toggleDeck = await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/deck/toggle", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
    }), loopback);
    expect(toggleDeck.status).toBe(200);
    expect(((await toggleDeck.json()) as { restart_required: boolean }).restart_required).toBe(false);

    const getDeck = await app.fetch(new Request("http://127.0.0.1/api/docs/deck?session_id=s1"), loopback);
    expect(getDeck.status).toBe(200);
    const deckBody = await getDeck.json() as { pluginDisabled?: boolean; document: Record<string, unknown> };
    expect(deckBody.pluginDisabled).toBe(true);
    expect(deckBody.document.availability).toBe("disabled");
    expect((deckBody.document.payload as { title: string }).title).toBe("受保护的演示");

    const putDeck = await app.fetch(new Request("http://127.0.0.1/api/docs/deck?session_id=s1", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ payload: { title: "不应写入" }, baseRevision: savedDeck.document!.revision }),
    }), loopback);
    expect(putDeck.status).toBe(403);
    expect(((await putDeck.json()) as { error: { code: string } }).error.code).toBe("PLUGIN_DISABLED");

    // 未禁用的 canvas 文档读写完全正常。
    const getCanvas = await app.fetch(new Request("http://127.0.0.1/api/docs/canvas?session_id=s1"), loopback);
    expect(getCanvas.status).toBe(200);
    expect(((await getCanvas.json()) as { pluginDisabled?: boolean }).pluginDisabled).toBeUndefined();

    // 对象标记：对象记录本身保留（不损坏、不删除）。
    putObject({ sessionId: "s1", id: "obj-deck-1", type: "deck", kind: "deck", title: "演示对象", summary: "" });
    const objList = await app.fetch(new Request("http://127.0.0.1/api/objects?session_id=s1&limit=50"), loopback);
    const objBody = await objList.json() as { objects: Array<{ id: string; pluginDisabled?: boolean; availability?: string }> };
    const marked = objBody.objects.find((o) => o.id === "obj-deck-1")!;
    expect(marked).toBeDefined();
    expect(marked.pluginDisabled).toBe(true);
    expect(marked.availability).toBe("unavailable");

    // 模拟后端进程重启：新路由实例 hasLiveSession 全为 false、无 pi JSONL 的内存会话，
    // 但 SQLite docs 仍在，演示与画布文档仍可访问且插件禁用状态依然生效。
    const restartedApp = new Hono();
    restartedApp.route("/", createDocumentRoutes({ hasLiveSession: () => false }));
    restartedApp.route("/", createObjectRoutes({ hasLiveSession: () => false }));
    const coldGet = await restartedApp.fetch(new Request("http://127.0.0.1/api/docs/deck?session_id=s1"), loopback);
    expect(coldGet.status).toBe(200);
    expect(((await coldGet.json()) as { pluginDisabled?: boolean }).pluginDisabled).toBe(true);
    const coldObj = await restartedApp.fetch(new Request("http://127.0.0.1/api/objects?session_id=s1"), loopback);
    expect(coldObj.status).toBe(200);
    const unknownGet = await restartedApp.fetch(new Request("http://127.0.0.1/api/docs/deck?session_id=s-never-existed"), loopback);
    expect(unknownGet.status).toBe(404);

    // 重新启用后写入恢复。
    await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/deck/toggle", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }),
    }), loopback);
    const putAgain = await app.fetch(new Request("http://127.0.0.1/api/docs/deck?session_id=s1", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ payload: { id: "d1", title: "恢复后的演示", slides: [] }, baseRevision: savedDeck.document!.revision }),
    }), loopback);
    expect(putAgain.status).toBe(200);
  });

  test("禁用 docs 后工具列表与能力注册表同步裁剪；插件文档可通过能力文档接口读取", async () => {
    const { app } = freshApp();
    // 默认启用时插件扩展能力 cowork/docs 出现在统一能力注册表且可读技能文档。
    const capRes = await app.request("/api/capabilities/registry?query=cowork");
    const capBody = await capRes.json() as { capabilities: Array<{ id: string; availability: string }> };
    expect(capBody.capabilities.some((c) => c.id === "cowork" && c.availability === "available")).toBe(true);
    const docRes = await app.request("/api/capability-docs/docs");
    expect(docRes.status).toBe(200);
    expect(((await docRes.json()) as { docsRef: string }).docsRef).toBe("skill:document-starter");

    await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/docs/toggle", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
    }), loopback);
    const tools = await (await app.request("/api/tools")).json() as Array<{ name: string }>;
    expect(tools.some((t) => t.name === "doc_search")).toBe(false);
    expect(tools.some((t) => t.name === "doc_read")).toBe(false);

    const reg = await (await app.request("/api/capabilities/registry")).json() as { capabilities: Array<{ id: string; availability: string }> };
    expect(reg.capabilities.find((c) => c.id === "docs")?.availability).toBe("disabled");
  });

  test("依赖冲突 409、非本机写入 403、受信任目录 apiVersion 不兼容重扫可见且核心正常", async () => {
    const { app, dir } = freshApp();
    const nonLoopback = await app.request("/api/plugin-registry/deck/toggle", {
      method: "PUT", body: JSON.stringify({ enabled: false }),
    });
    expect(nonLoopback.status).toBe(403);

    const conflict = await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/materials/toggle", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
    }), loopback);
    expect(conflict.status).toBe(409);
    const conflictBody = await conflict.json() as { error: { code: string; dependents: string[] } };
    expect(conflictBody.error.code).toBe("PLUGIN_DEPENDENCY_IN_USE");
    expect(conflictBody.error.dependents).toContain("research");

    const futureDir = path.join(dir, "plugins", "future_ext");
    fs.mkdirSync(futureDir, { recursive: true });
    fs.writeFileSync(path.join(futureDir, "plugin.json"), JSON.stringify({
      id: "future_ext", version: "2.0.0", apiVersion: 42, title: "未来插件", description: "x",
      scopes: ["sidecar"], capabilities: ["future_cap"],
    }));
    const reload = await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/reload", { method: "POST" }), loopback);
    expect(reload.status).toBe(200);
    const body = await reload.json() as { plugins: Array<{ id: string; status: string; error?: { code: string; message: string }; active: boolean }> };
    const failedPlugin = body.plugins.find((p) => p.id === "future_ext")!;
    expect(failedPlugin.status).toBe("incompatible");
    expect(failedPlugin.error?.code).toBe("PLUGIN_API_INCOMPATIBLE");
    expect(failedPlugin.active).toBe(false);
    expect(body.plugins.filter((p) => ["deck", "canvas", "materials", "research"].includes(p.id)).every((p) => p.active)).toBe(true);
  });
});
