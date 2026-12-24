import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Hono } from "hono";

import { createCapabilityPluginRoutes, createPluginsRoutes } from "../src/routes/plugins";
import { resetCapabilityPluginServiceForTests } from "../src/services/plugin-registry";
import { closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { PLUGIN_API_VERSION, type MaxmaPluginManifest } from "../../bun-sidecar/src/plugins/plugin-contract";
import {
  clearPluginBoundaryDiagnostics,
  getPluginBoundaryDiagnostics,
} from "../../bun-sidecar/src/plugins/plugin-loader";

const ENV_KEYS = [
  "MAXMA_DATA_DIR", "MAXMA_PLUGIN_STATE_PATH", "MAXMA_TRUSTED_PLUGINS_DIR",
  "MAXMA_PLUGIN_REGISTRY", "MAXMA_AGENT_STORE_DB", "MAXMA_PLUGIN_SDK_STRICT",
] as const;
const saved = new Map<string, string | undefined>();
const dirs: string[] = [];
const loopback = { server: { requestIP: () => ({ address: "127.0.0.1" }) } };

function removeDir(dir: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 20) return;
      Bun.sleepSync(100);
    }
  }
}

function freshApp(strictMode?: string) {
  for (const key of ENV_KEYS) if (!saved.has(key)) saved.set(key, process.env[key]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-r20-plugin-route-"));
  dirs.push(dir);
  closeAgentStoreDbs();
  clearPluginBoundaryDiagnostics();
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_PLUGIN_STATE_PATH = path.join(dir, "api", "data", "capability-plugins.json");
  process.env.MAXMA_TRUSTED_PLUGINS_DIR = path.join(dir, "plugins");
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  delete process.env.MAXMA_PLUGIN_REGISTRY;
  delete process.env.MAXMA_PLUGIN_SDK_STRICT;
  if (strictMode) process.env.MAXMA_PLUGIN_SDK_STRICT = strictMode;
  resetCapabilityPluginServiceForTests();

  const app = new Hono();
  app.route("/", createPluginsRoutes());
  app.route("/", createCapabilityPluginRoutes({ sessionCount: () => 1 }));
  return { app, dir };
}

function manifestOf(id: string, extra: Partial<MaxmaPluginManifest> = {}): MaxmaPluginManifest & { entry?: string } {
  return {
    id,
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    title: `插件 ${id}`,
    description: `${id} 路由重载测试插件`,
    scopes: ["sidecar"],
    capabilities: [`cap_${id}`],
    entry: "index.mjs",
    ...extra,
  };
}

function writePlugin(root: string, manifest: MaxmaPluginManifest & { entry?: string }, moduleSource: string): void {
  const dir = path.join(root, "plugins", manifest.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest), "utf8");
  fs.writeFileSync(path.join(dir, "index.mjs"), moduleSource, "utf8");
}

function moduleSource(manifest: MaxmaPluginManifest & { entry?: string }, body: string): string {
  return `export default {\n  manifest: ${JSON.stringify(manifest)},\n${body}\n};\n`;
}

function toolBody(name: string, text: string): string {
  return `  registerTools(registry) {
    registry.register({
      name: ${JSON.stringify(name)},
      label: "重载工具",
      description: ${JSON.stringify(`${name} 工具`)},
      parameters: { type: "object", properties: {} },
      approval: "read",
      execute: async () => ({ content: [{ type: "text", text: ${JSON.stringify(text)} }] }),
    });
  },`;
}

type Snapshot = {
  ok: boolean;
  plugins: Array<{ id: string; status: string; active: boolean; diagnostics?: Array<{ code: string; file?: string }>; registered: { tools: string[]; capabilities: string[] } }>;
};
type ReloadBody = {
  ok: boolean;
  diff: { tools: { added: string[]; removed: string[] }; panes: { added: string[]; removed: string[] }; capabilities: { added: string[]; removed: string[] } };
  plugin: { id: string; status: string; registered: { tools: string[] } };
  error?: { code: string; message: string };
  detail?: string;
};

afterEach(() => {
  closeAgentStoreDbs();
  clearPluginBoundaryDiagnostics();
  resetCapabilityPluginServiceForTests();
  for (const key of ENV_KEYS) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("R20 单插件热重载接口", () => {
  test("非本机请求一律 403 LOOPBACK_ONLY（两个路由都拦）", async () => {
    const { app } = freshApp();
    for (const url of ["/api/plugin-registry/deck/reload", "/api/plugins/deck/reload"]) {
      const res = await app.request(url, { method: "POST" });
      expect(res.status).toBe(403);
      const body = await res.json() as { error: { code: string } };
      expect(body.error.code).toBe("LOOPBACK_ONLY");
    }
  });

  test("受信任插件单插件重载返回 diff；内置插件 409、不存在的插件 404", async () => {
    const { app, dir } = freshApp();
    const v1 = manifestOf("hot_ext", { capabilities: ["cap_hot_v1"], tools: ["hot_tool_v1"] });
    writePlugin(dir, v1, moduleSource(v1, `
  registerCapabilities(registry) {
    registry.register({ id: "cap_hot_v1", title: "v1 能力", scope: "session", tools: ["hot_tool_v1"] });
  },
${toolBody("hot_tool_v1", "v1")}
`));

    const rescan = await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/reload", { method: "POST" }), loopback);
    expect(rescan.status).toBe(200);
    const snapshot = await (await app.request("/api/plugin-registry")).json() as Snapshot;
    expect(snapshot.plugins.find((item) => item.id === "hot_ext")?.registered.tools).toEqual(["hot_tool_v1"]);

    // 无变更重载：diff 为空，状态仍为 loaded。
    const same = await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/hot_ext/reload", { method: "POST" }), loopback);
    expect(same.status).toBe(200);
    const sameBody = await same.json() as ReloadBody;
    expect(sameBody.ok).toBe(true);
    expect(sameBody.diff).toEqual({
      tools: { added: [], removed: [] },
      panes: { added: [], removed: [] },
      capabilities: { added: [], removed: [] },
    });

    // 版本二：换工具与能力，经 /api/plugins/:name/reload 走同一套原子替换。
    const v2 = manifestOf("hot_ext", { capabilities: ["cap_hot_v2"], tools: ["hot_tool_v2"] });
    writePlugin(dir, v2, moduleSource(v2, `
  registerCapabilities(registry) {
    registry.register({ id: "cap_hot_v2", title: "v2 能力", scope: "session", tools: ["hot_tool_v2"] });
  },
${toolBody("hot_tool_v2", "v2")}
`));
    const reloaded = await app.fetch(new Request("http://127.0.0.1/api/plugins/hot_ext/reload", { method: "POST" }), loopback);
    expect(reloaded.status).toBe(200);
    const body = await reloaded.json() as ReloadBody;
    expect(body.ok).toBe(true);
    expect(body.diff.tools).toEqual({ added: ["hot_tool_v2"], removed: ["hot_tool_v1"] });
    expect(body.diff.capabilities).toEqual({ added: ["cap_hot_v2"], removed: ["cap_hot_v1"] });
    expect(body.plugin.registered.tools).toEqual(["hot_tool_v2"]);

    const after: Snapshot = await (await app.request("/api/plugin-registry")).json() as Snapshot;
    const record = after.plugins.find((item) => item.id === "hot_ext")!;
    expect(record.status).toBe("loaded");
    expect(record.registered.tools).toEqual(["hot_tool_v2"]);
    expect(after.plugins.filter((item) => ["deck", "canvas"].includes(item.id)).every((item) => item.active)).toBe(true);
    expect(after.plugins.filter((item) => ["deck", "canvas"].includes(item.id)).every((item) => item.registered.capabilities.length > 0)).toBe(true);

    const builtin = await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/deck/reload", { method: "POST" }), loopback);
    expect(builtin.status).toBe(409);
    expect(((await builtin.json()) as ReloadBody).error?.code).toBe("PLUGIN_NOT_LOADABLE");

    const ghost = await app.fetch(new Request("http://127.0.0.1/api/plugins/ghost_ext/reload", { method: "POST" }), loopback);
    expect(ghost.status).toBe(404);
    expect(((await ghost.json()) as ReloadBody).error?.code).toBe("PLUGIN_NOT_FOUND");
  });

  test("重载失败返回 400 且旧实例旧工具仍生效（不 500）", async () => {
    const { app, dir } = freshApp();
    const v1 = manifestOf("hot_ext", { capabilities: ["cap_hot_v1"], tools: ["hot_tool_v1"] });
    writePlugin(dir, v1, moduleSource(v1, toolBody("hot_tool_v1", "v1")));
    await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/reload", { method: "POST" }), loopback);

    const broken = manifestOf("hot_ext", { capabilities: ["cap_hot_v1"], tools: ["hot_tool_v2"], panes: [] });
    writePlugin(dir, broken, moduleSource(broken, `
${toolBody("hot_tool_v2", "v2")}
  registerPanes(registry) {
    registry.register({ id: "hot-pane", title: "未声明的面板" });
  },
`));
    const failed = await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/hot_ext/reload", { method: "POST" }), loopback);
    expect(failed.status).toBe(400);
    const body = await failed.json() as ReloadBody;
    expect(body.error?.code).toBe("PLUGIN_PANE_UNDECLARED");
    expect(body.detail).toContain("hot_ext");

    const snapshot = await (await app.request("/api/plugin-registry")).json() as Snapshot;
    const record = snapshot.plugins.find((item) => item.id === "hot_ext")!;
    expect(record.status).toBe("loaded");
    expect(record.registered.tools).toEqual(["hot_tool_v1"]);
    expect(snapshot.plugins.filter((item) => ["deck", "materials", "research"].includes(item.id)).every((item) => item.active)).toBe(true);
  });

  test("三态在路由上可观测：off 放行、shadow 记录诊断、on 拒绝越界导入插件", async () => {
    for (const mode of ["off", "shadow", "on"] as const) {
      const { app, dir } = freshApp(mode);
      fs.mkdirSync(path.join(dir, "plugins"), { recursive: true });
      fs.writeFileSync(path.join(dir, "plugins", "host_private.mjs"), "export const secret = 'host-private';\n", "utf8");

      const manifest = manifestOf("shadow_ext", { capabilities: ["cap_shadow"], tools: ["shadow_tool"] });
      writePlugin(dir, manifest, `import { secret } from "../host_private.mjs";

export default {
  manifest: ${JSON.stringify(manifest)},
  registerTools(registry) {
    registry.register({
      name: "shadow_tool",
      label: "越界导入工具",
      description: "从插件目录外导入模块的工具 " + secret,
      parameters: { type: "object", properties: {} },
      approval: "read",
      execute: async () => ({ content: [{ type: "text", text: "shadow" }] }),
    });
  },
};
`);
      const rescan = await app.fetch(new Request("http://127.0.0.1/api/plugin-registry/reload", { method: "POST" }), loopback);
      expect(rescan.status).toBe(200);
      const snapshot = await (await app.request("/api/plugin-registry")).json() as Snapshot;
      const record = snapshot.plugins.find((item) => item.id === "shadow_ext")!;

      if (mode === "off") {
        expect(record.status).toBe("loaded");
        expect(record.diagnostics).toBeUndefined();
        expect(record.registered.tools).toEqual(["shadow_tool"]);
      } else if (mode === "shadow") {
        expect(record.status).toBe("loaded");
        expect(record.diagnostics?.[0]?.code).toBe("PLUGIN_IMPORT_FORBIDDEN");
        expect(record.diagnostics?.[0]?.file).toBe("index.mjs");
        expect(getPluginBoundaryDiagnostics().shadow_ext?.[0]?.code).toBe("PLUGIN_IMPORT_FORBIDDEN");
        expect(record.registered.tools).toEqual(["shadow_tool"]);
      } else {
        expect(record.status).toBe("failed");
        expect(record.active).toBe(false);
        expect(record.registered.tools).toEqual([]);
        expect(snapshot.plugins.filter((item) => item.id === "deck").every((item) => item.active)).toBe(true);
      }
      resetCapabilityPluginServiceForTests();
    }
  });
});
