import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { PLUGIN_API_VERSION, createPluginContextV1 } from "../src/plugin-sdk/v1";
import { testPlugin } from "../src/plugin-sdk/v1/testing";
import { closeAgentStoreDbs } from "../src/store/agent-store";
import type { MaxmaPlugin } from "../src/plugins/plugin-contract";

const ENV_KEYS = ["MAXMA_AGENT_STORE_DB", "MAXMA_DATA_DIR", "MAXMA_PLUGIN_SECRET_KEY", "MAXMA_GLOBAL_API_KEY"] as const;
const savedEnv = new Map<string, string | undefined>();
const dirs: string[] = [];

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

function useIsolatedStore(): void {
  for (const key of ENV_KEYS) if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-plugin-sdk-"));
  dirs.push(dir);
  closeAgentStoreDbs();
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  process.env.MAXMA_GLOBAL_API_KEY = "global-env-value";
  delete process.env.MAXMA_PLUGIN_SECRET_KEY;
}

afterEach(() => {
  closeAgentStoreDbs();
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

function samplePlugin(id = "demo_plugin"): MaxmaPlugin {
  return {
    manifest: {
      id,
      version: "1.0.0",
      apiVersion: PLUGIN_API_VERSION,
      title: `示例插件 ${id}`,
      description: "SDK 测试插件",
      scopes: ["sidecar"],
      capabilities: [`cap_${id}`],
      tools: [`${id}_echo`],
      panes: ["demo-pane"],
      objectTypes: ["demo-object"],
      dependencies: [],
    },
    registerCapabilities(registry) {
      registry.register({
        id: `cap_${id}`,
        title: "示例能力",
        description: "测试用",
        scope: "session",
        tools: [`${id}_echo`],
        objectTypes: ["demo-object"],
        permissions: ["read"],
      });
    },
    registerTools(registry) {
      registry.register({
        name: `${id}_echo`,
        label: "回显",
        description: "把入参回显为文本结果",
        parameters: { type: "object", properties: { text: { type: "string" } } },
        approval: "read",
        execute: async (toolCallId, params) => ({
          content: [{ type: "text", text: `echo:${String(params.text ?? "")}:${toolCallId}` }],
          details: { plugin: id },
        }),
      });
    },
    registerPanes(registry) {
      registry.register({ id: "demo-pane", title: "示例面板" });
    },
    registerObjects(registry) {
      registry.register({ type: "demo-object", title: "示例对象" });
    },
    registerDocs(registry) {
      registry.register({ id: `${id}.guide`, capabilityId: `cap_${id}`, title: "使用说明", markdown: "# demo" });
    },
  };
}

describe("R20 testPlugin 夹具", () => {
  test("在隔离注册器里装载插件、捕获贡献，并能执行工具拿到 MaxmaToolResult", async () => {
    const tested = await testPlugin(samplePlugin(), {
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    });
    expect(tested.manifest.id).toBe("demo_plugin");
    expect(tested.capabilities.map((item) => item.id)).toEqual(["cap_demo_plugin"]);
    expect(tested.tools.map((item) => item.descriptor.name)).toEqual(["demo_plugin_echo"]);
    expect(tested.panes.map((item) => item.id)).toEqual(["demo-pane"]);
    expect(tested.objects.map((item) => item.type)).toEqual(["demo-object"]);
    expect(tested.docs.map((item) => item.id)).toEqual(["demo_plugin.guide"]);
    expect(tested.routes).toEqual([]);
    // 外部插件工具强制 deferred。
    expect(tested.tools[0]!.deferred).toBe(true);

    const result = await tested.executeTool("demo_plugin_echo", { text: "你好" }, "call-1");
    expect(result.content).toEqual([{ type: "text", text: "echo:你好:call-1" }]);
    expect(result.details).toEqual({ plugin: "demo_plugin" });

    await expect(tested.executeTool("not_registered")).rejects.toThrow("未注册工具 not_registered");
  });

  test("非法描述符与未声明注册像生产一样失败", async () => {
    const undeclared: MaxmaPlugin = {
      manifest: { ...samplePlugin().manifest, tools: [] },
      registerTools(registry) {
        registry.register({
          name: "demo_plugin_echo", label: "x", description: "x",
          parameters: { type: "object" }, approval: "read", execute: async () => ({ content: [] }),
        });
      },
    };
    await expect(testPlugin(undeclared)).rejects.toThrow("未在 manifest.tools 声明");

    const badDescriptor: MaxmaPlugin = {
      manifest: { ...samplePlugin().manifest, tools: ["demo_plugin_echo"] },
      // 缺 description 与 execute：validatePluginToolDescriptor 必须拒绝。
      registerTools(registry) {
        registry.register({ name: "demo_plugin_echo", label: "x", parameters: { type: "object" } } as never);
      },
    };
    await expect(testPlugin(badDescriptor)).rejects.toThrow();

    const apiMismatch: MaxmaPlugin = { manifest: { ...samplePlugin().manifest, apiVersion: 99 } };
    await expect(testPlugin(apiMismatch)).rejects.toThrow("apiVersion");
  });
});

describe("R20 PluginContextV1 受限句柄", () => {
  test("密钥与状态严格按插件 id 隔离；上下文不暴露全局 env", async () => {
    useIsolatedStore();
    const silent = { info: () => {}, warn: () => {}, error: () => {} };
    const pluginA = createPluginContextV1("plugin_a", { logger: silent });
    const pluginB = createPluginContextV1("plugin_b", { logger: silent });

    await pluginA.setSecret("api_key", "sk-a");
    await pluginB.setSecret("api_key", "sk-b");
    expect(await pluginA.getSecret("api_key")).toBe("sk-a");
    expect(await pluginB.getSecret("api_key")).toBe("sk-b");
    // 读不到其他插件的密钥，也读不到宿主全局 env 里的同名值。
    expect(await pluginA.getSecret("plugin_b_only")).toBeUndefined();
    await pluginB.setSecret("plugin_b_only", "only-b");
    expect(await pluginA.getSecret("plugin_b_only")).toBeUndefined();
    expect(await pluginA.getSecret("MAXMA_GLOBAL_API_KEY")).toBeUndefined();
    expect(await pluginA.getSecret("MAXMA_PLUGIN_SECRET_KEY")).toBeUndefined();

    await pluginA.setState("cursor", { offset: 1 });
    await pluginB.setState("cursor", { offset: 2 });
    expect(await pluginA.getState<{ offset: number }>("cursor")).toEqual({ offset: 1 });
    expect(await pluginB.getState<{ offset: number }>("cursor")).toEqual({ offset: 2 });

    // 上下文只有约定的受限句柄，没有任何全局 env / 宿主对象出口。
    expect(Object.keys(pluginA).sort()).toEqual([
      "fetch", "getSecret", "getState", "logger", "pluginId", "setSecret", "setState",
    ]);
    expect(JSON.stringify(Object.keys(pluginA))).not.toContain("env");
    expect(pluginA.pluginId).toBe("plugin_a");
    expect(() => createPluginContextV1("Bad-Id")).toThrow("插件 id 不合法");
  });

  test("logger 带 [plugin:<id>] 前缀", () => {
    const calls: unknown[][] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => { calls.push(args); };
    try {
      const context = createPluginContextV1("demo_plugin");
      context.logger.info("加载完成", { tools: 1 });
    } finally {
      console.log = original;
    }
    expect(calls[0]?.[0]).toBe("[plugin:demo_plugin] 加载完成");
    expect(calls[0]?.[1]).toEqual({ tools: 1 });
  });

  test("fetch 默认拒绝私网/回环/云元数据地址，公网地址放行（可注入 fetchImpl）", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (input: string) => {
      calls.push(String(input));
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const resolver = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
    const context = createPluginContextV1("demo_plugin", {
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      fetchImpl: fakeFetch,
      resolver,
    });

    for (const blocked of [
      "http://127.0.0.1:8000/api/health",
      "http://localhost:8000/api/health",
      "http://10.1.2.3/secret",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/x",
      "http://metadata.google.internal/x",
    ]) {
      await expect(context.fetch(blocked)).rejects.toThrow();
    }
    expect(calls).toEqual([]);

    const response = await context.fetch("https://example.com/data", { headers: { accept: "application/json" } });
    expect(response.status).toBe(200);
    expect(calls).toEqual(["https://example.com/data"]);
  });

  test("fetch 每跳重定向都重新校验，跳到私网地址被拒绝", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (input: string) => {
      calls.push(String(input));
      if (String(input).includes("example.com")) {
        return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
      }
      return new Response("should-not-happen", { status: 200 });
    }) as unknown as typeof fetch;
    const resolver = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
    const context = createPluginContextV1("demo_plugin", {
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      fetchImpl: fakeFetch,
      resolver,
    });

    await expect(context.fetch("https://example.com/start")).rejects.toThrow();
    expect(calls).toEqual(["https://example.com/start"]);
  });
});
