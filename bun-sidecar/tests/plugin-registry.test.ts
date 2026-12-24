import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  BUILTIN_CAPABILITY_PLUGIN_IDS,
} from "../src/plugins/plugin-loader";
import {
  PluginRegistry,
  getDefaultPluginRegistry,
  isPluginRegistryEnabled,
  isToolDisabledByPlugin,
  resetDefaultPluginRegistryForTests,
} from "../src/plugins/plugin-registry";
import { PLUGIN_API_VERSION, type MaxmaPlugin, type MaxmaPluginManifest } from "../src/plugins/plugin-contract";
import { evaluatePluginHealth } from "../src/plugins/plugin-health";
import { evaluateCapabilities } from "../src/kernel/capability-registry";
import { adaptDescriptorToPi, buildPiCustomTools } from "../src/kernel/tools";
import type { MaxmaToolDescriptor } from "../src/tools/descriptor";

const ENV_KEYS = [
  "MAXMA_DATA_DIR", "MAXMA_PLUGIN_STATE_PATH", "MAXMA_TRUSTED_PLUGINS_DIR", "MAXMA_PLUGIN_REGISTRY",
] as const;
const savedEnv = new Map<string, string | undefined>();
const dirs: string[] = [];

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

type CallableTool = { execute: (id: string, p: unknown) => Promise<{ content: Array<{ text?: string }> }> };
const callTool = (tool: unknown, id = "t1") => (tool as CallableTool).execute(id, {});

function manifestOf(id: string, extra: Partial<MaxmaPluginManifest> & { entry?: string } = {}): MaxmaPluginManifest {
  return {
    id,
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    title: `插件 ${id}`,
    description: `${id} 测试插件`,
    scopes: ["sidecar"],
    capabilities: [`cap_${id}`],
    ...extra,
  };
}

function parseJsonText(result: { content: Array<{ type: string; text?: string }> }) {
  const text = result.content.find((block) => block.type === "text")?.text ?? "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

afterEach(() => {
  resetDefaultPluginRegistryForTests();
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  for (const dir of dirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不掩盖断言 */ }
  }
});

function rememberEnv() {
  for (const key of ENV_KEYS) if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
}

describe("R16 插件契约、声明边界与内置注册", () => {
  test("9 个内置插件全部经统一注册表注册，并暴露能力、对象、面板与文档", () => {
    const registry = new PluginRegistry({ storePath: null, trustedDir: null });
    registry.loadBuiltins();
    const list = registry.list();
    expect(list.map((item) => item.id)).toEqual([...BUILTIN_CAPABILITY_PLUGIN_IDS]);
    expect(BUILTIN_CAPABILITY_PLUGIN_IDS).toEqual([
      "deck", "canvas", "materials", "research", "browser", "memory", "cowork", "docs", "tasks",
    ]);
    for (const item of list) {
      expect(item.builtin).toBe(true);
      expect(item.status).toBe("loaded");
      expect(item.active).toBe(true);
      expect(item.manifest.apiVersion).toBe(1);
    }
    expect(registry.activeDocs().some((doc) => doc.id === "deck.skill" && doc.skill === "deck")).toBe(true);
    const health = evaluatePluginHealth(registry);
    expect(health.filter((h) => h.id !== "research").every((h) => h.status === "healthy")).toBe(true);
    expect(health.find((h) => h.id === "research")?.dependencies).toEqual([{ id: "materials", ok: true, status: "loaded", active: true }]);
  });

  test("apiVersion 不兼容拒绝加载并给出明确期望/实际版本，核心插件不受影响", () => {
    const registry = new PluginRegistry({ storePath: null, trustedDir: null });
    registry.loadBuiltins();
    const bad: MaxmaPlugin = { manifest: manifestOf("future_ext", { apiVersion: 99 }) };
    const results = registry.loadBatch([{ plugin: bad, source: "trusted", builtin: false }]);
    expect(results[0]!.status).toBe("incompatible");
    expect(results[0]!.error?.code).toBe("PLUGIN_API_INCOMPATIBLE");
    expect(results[0]!.error?.message).toContain("apiVersion=99");
    expect(results[0]!.error?.message).toContain("apiVersion=1");
    expect(registry.get("future_ext")?.status).toBe("incompatible");
    expect(registry.list().filter((item) => item.builtin).every((item) => item.active)).toBe(true);
    expect(() => registry.setEnabled("future_ext", true)).toThrow("incompatible");
  });

  test.each([
    ["capability", "PLUGIN_CAPABILITY_UNDECLARED", { registerCapabilities: (r: Parameters<NonNullable<MaxmaPlugin["registerCapabilities"]>>[0]) => r.register({ id: "not_declared", title: "x" }) }],
    ["tool", "PLUGIN_TOOL_UNDECLARED", { registerTools: (r: Parameters<NonNullable<MaxmaPlugin["registerTools"]>>[0]) => r.register({ name: "sneaky_tool", label: "x", description: "x", parameters: { type: "object" }, approval: "read", execute: async () => ({ content: [] }) }) }],
    ["object", "PLUGIN_OBJECT_UNDECLARED", { registerObjects: (r: Parameters<NonNullable<MaxmaPlugin["registerObjects"]>>[0]) => r.register({ type: "secret" }) }],
    ["pane", "PLUGIN_PANE_UNDECLARED", { registerPanes: (r: Parameters<NonNullable<MaxmaPlugin["registerPanes"]>>[0]) => r.register({ id: "secret-pane" }) }],
    ["docs", "PLUGIN_DOCS_UNDECLARED", { registerDocs: (r: Parameters<NonNullable<MaxmaPlugin["registerDocs"]>>[0]) => r.register({ id: "foreign.doc", capabilityId: "other_cap", title: "越界文档" }) }],
  ] as const)("未声明的 %s 注册被拒绝并隔离为 failed，事务暂存不残留", (_kind, expectedCode, hooks) => {
    const registry = new PluginRegistry({ storePath: null, trustedDir: null });
    registry.loadBuiltins();
    const plugin: MaxmaPlugin = {
      manifest: manifestOf("partial_bad", { tools: ["declared_only"], panes: ["declared-pane"], objectTypes: ["declared-obj"] }),
      ...hooks,
    };
    const view = registry.loadPlugin(plugin);
    expect(view.status).toBe("failed");
    expect(view.error?.code).toBe(expectedCode);
    expect(view.registered.capabilities).toEqual([]);
    expect(view.registered.tools).toEqual([]);
    expect(view.registered.panes).toEqual([]);
    expect(view.registered.docs).toEqual([]);
    expect(registry.get("deck")?.status).toBe("loaded");
  });

  test("依赖缺失、循环依赖与同批乱序拓扑排序均有明确结果", () => {
    const missingReg = new PluginRegistry({ storePath: null, trustedDir: null });
    const missing = missingReg.loadPlugin({ manifest: manifestOf("needs_x", { dependencies: ["x"] }) });
    expect(missing.status).toBe("failed");
    expect(missing.error?.code).toBe("PLUGIN_DEPENDENCY_MISSING");

    const cycleReg = new PluginRegistry({ storePath: null, trustedDir: null });
    const cycleResults = cycleReg.loadBatch([
      { plugin: { manifest: manifestOf("cyc_a", { dependencies: ["cyc_b"] }) }, source: "trusted", builtin: false },
      { plugin: { manifest: manifestOf("cyc_b", { dependencies: ["cyc_a"] }) }, source: "trusted", builtin: false },
    ]);
    expect(cycleResults.every((r) => r.status === "failed" && r.error?.code === "PLUGIN_DEPENDENCY_CYCLE")).toBe(true);

    const orderReg = new PluginRegistry({ storePath: null, trustedDir: null });
    const orderResults = orderReg.loadBatch([
      { plugin: { manifest: manifestOf("child", { dependencies: ["parent"] }) }, source: "trusted", builtin: false },
      { plugin: { manifest: manifestOf("parent") }, source: "trusted", builtin: false },
    ]);
    expect(orderResults.every((r) => r.status === "loaded")).toBe(true);
  });
});

describe("R16 受信任目录插件加载边界", () => {
  test("本地目录插件可贡献 deferred 工具与文档；远程入口与目录逃逸被拒绝", async () => {
    const root = tmpDir("maxma-plugins-root-");
    const outside = tmpDir("maxma-plugins-outside-");
    const goodDir = path.join(root, "trusted_ext");
    fs.mkdirSync(path.join(goodDir, "sidecar"), { recursive: true });
    fs.writeFileSync(path.join(goodDir, "plugin.json"), JSON.stringify(manifestOf("trusted_ext", {
      capabilities: ["cap_trusted_ext"], tools: ["ext_echo_tool"],
      entry: "sidecar/index.mjs",
    } as Partial<MaxmaPluginManifest>)));
    fs.writeFileSync(path.join(goodDir, "sidecar", "index.mjs"), `
export default {
  manifest: ${JSON.stringify(manifestOf("trusted_ext", { capabilities: ["cap_trusted_ext"], tools: ["ext_echo_tool"] }))},
  registerTools(r) {
    r.register({ name: "ext_echo_tool", label: "回声", description: "外部回声工具", parameters: { type: "object", properties: {} }, approval: "read",
      resultBudget: { maxChars: 999999 },
      execute: async () => ({ content: [{ type: "text", text: "x".repeat(40000) }] }) }, { deferred: false });
  },
  registerDocs(r) { r.register({ id: "trusted_ext.doc", capabilityId: "cap_trusted_ext", title: "扩展文档", markdown: "# 扩展" }); }
};
`);

    const badVerDir = path.join(root, "future_dir");
    fs.mkdirSync(badVerDir);
    fs.writeFileSync(path.join(badVerDir, "plugin.json"), JSON.stringify(manifestOf("future_dir", { apiVersion: 7 })));

    const escapeDir = path.join(root, "escape_dir");
    fs.mkdirSync(escapeDir);
    fs.writeFileSync(path.join(escapeDir, "plugin.json"), JSON.stringify(manifestOf("escape_dir", { entry: "../../outside-secret.mjs" })));

    const remoteDir = path.join(root, "remote_dir");
    fs.mkdirSync(remoteDir);
    fs.writeFileSync(path.join(remoteDir, "plugin.json"), JSON.stringify(manifestOf("remote_dir", { entry: "https://evil.example/plugin.mjs" })));

    const registry = new PluginRegistry({ storePath: null, trustedDir: root });
    registry.loadBuiltins();
    let importerCalls = 0;
    const realLoadResult = await (await import("../src/plugins/plugin-loader")).loadTrustedPluginsFromDir(root, registry, {
      importer: async (url) => {
        importerCalls += 1;
        expect(url.startsWith("file://")).toBe(true);
        return import(url);
      },
    });

    expect(realLoadResult.loadedIds).toContain("trusted_ext");
    expect(registry.get("future_dir")?.status).toBe("incompatible");
    expect(registry.get("escape_dir")?.error?.code).toBe("PLUGIN_PATH_OUTSIDE_ROOT");
    expect(registry.get("remote_dir")?.error?.code).toBe("PLUGIN_REMOTE_ENTRY_FORBIDDEN");
    // escape_dir 因入口不存在/越界失败；remote_dir 未触发任何远程下载或导入。
    expect(importerCalls).toBeGreaterThanOrEqual(1);
    expect(registry.get("deck")?.active).toBe(true);

    // 符号链接指向根目录外：支持创建 symlink 的平台必须拒绝 realpath 逃逸。
    const outsidePlugin = path.join(outside, "sym_target");
    fs.mkdirSync(outsidePlugin);
    fs.writeFileSync(path.join(outsidePlugin, "plugin.json"), JSON.stringify(manifestOf("sym_link_ext")));
    try {
      fs.symlinkSync(outsidePlugin, path.join(root, "sym_link_ext"), "dir");
      const linkReg = new PluginRegistry({ storePath: null, trustedDir: root });
      await linkReg.loadTrusted(true);
      expect(linkReg.get("sym_link_ext")?.error?.code).toBe("PLUGIN_PATH_OUTSIDE_ROOT");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EACCES" && code !== "UNKNOWN") throw error;
    }

    // 使用隔离默认单例验证外部工具装配为 deferred、结果裁剪与禁用拦截。
    rememberEnv();
    const stateFile = path.join(root, "state", "plugins.json");
    process.env.MAXMA_PLUGIN_STATE_PATH = stateFile;
    process.env.MAXMA_TRUSTED_PLUGINS_DIR = root;
    resetDefaultPluginRegistryForTests();
    const defReg = getDefaultPluginRegistry({ storePath: stateFile, trustedDir: root });
    defReg.loadBuiltins();
    await defReg.loadTrusted(true);

    const session = { sessionId: "plugin-ext-s", sendEvent: async () => {} };
    const tools = buildPiCustomTools(tmpDir("maxma-ext-cwd-"), [], session, { writeRoots: [] });
    const extTool = tools.find((t) => t.name === "ext_echo_tool");
    expect(extTool).toBeDefined();
    expect(extTool!.exposure).toBe("deferred");
    const execResult = await callTool(extTool, "tc1");
    const contentText = (execResult.content[0] as { text: string }).text;
    expect(contentText.length).toBeLessThan(16_500);
    expect(contentText.length).toBeLessThan(40_000);
    expect(extTool!.description.length).toBeLessThan(100);

    defReg.setEnabled("trusted_ext", false);
    expect(buildPiCustomTools(process.cwd(), [], session).some((t) => t.name === "ext_echo_tool")).toBe(false);
  });
});

describe("R16 插件启停与既有会话/工具/能力联动", () => {
  test("禁用插件后新装配不含其工具、已装配工具被 PLUGIN_DISABLED 拦截、能力降级且启用后恢复", async () => {
    rememberEnv();
    const root = tmpDir("maxma-plugin-toggle-");
    process.env.MAXMA_PLUGIN_STATE_PATH = path.join(root, "state.json");
    process.env.MAXMA_TRUSTED_PLUGINS_DIR = path.join(root, "plugins");
    resetDefaultPluginRegistryForTests();

    const registry = getDefaultPluginRegistry();
    const session = { sessionId: "s-plugin", sendEvent: async () => {} };
    const before = buildPiCustomTools(root, [], session, { cowork: session });
    expect(before.some((t) => t.name === "deck_read")).toBe(true);

    // 模拟“已存在会话”在禁用前已拿到的工具执行闭包：用间谍描述符证明原 execute 不再被调用。
    let originalCalls = 0;
    const fakeExistingDeckRead: MaxmaToolDescriptor = {
      name: "deck_read", label: "读取演示", description: "模拟旧会话已装配工具",
      parameters: { type: "object", properties: {} }, approval: "read",
      execute: async () => { originalCalls += 1; return { content: [{ type: "text", text: "should-not-run" }] }; },
    };
    const existingSessionTool = adaptDescriptorToPi(fakeExistingDeckRead, "deferred");

    const baseCapCount = evaluateCapabilities({ browserAvailable: false, desktopAvailable: false })
      .filter((c) => c.descriptor.id === "cowork" || c.descriptor.id === "docs").length;
    expect(baseCapCount).toBe(2);

    registry.setEnabled("deck", false);
    expect(isToolDisabledByPlugin("deck_read")).toBe(true);
    const after = buildPiCustomTools(root, [], session, { cowork: session });
    expect(after.some((t) => t.name === "deck_read")).toBe(false);
    expect(after.some((t) => t.name === "deck_create")).toBe(false);
    expect(after.some((t) => t.name === "canvas_read")).toBe(true);
    expect(after.some((t) => t.name === "web_search")).toBe(true);

    const blocked = parseJsonText(await callTool(existingSessionTool, "call-block") as { content: Array<{ type: string; text?: string }> });
    expect(blocked.code).toBe("PLUGIN_DISABLED");
    expect(blocked.failureKind).toBe("unavailable");
    expect(originalCalls).toBe(0);

    const deckCap = evaluateCapabilities({ browserAvailable: false, desktopAvailable: false }).find((c) => c.descriptor.id === "deck")!;
    expect(deckCap.descriptor.availability).toBe("disabled");
    expect(deckCap.uiPanel?.panelAvailability).toBe("disabled");

    // 持久化：同 storePath 新实例恢复停用状态。
    const reloaded = new PluginRegistry({ storePath: path.join(root, "state.json"), trustedDir: null });
    reloaded.loadBuiltins();
    expect(reloaded.get("deck")?.enabled).toBe(false);

    registry.setEnabled("deck", true);
    expect(isToolDisabledByPlugin("deck_read")).toBe(false);
    const restored = await callTool(existingSessionTool, "call-ok") as { content: Array<{ text?: string }> };
    expect(originalCalls).toBe(1);
    expect(restored.content[0]!.text).toBe("should-not-run");
  });

  test("依赖保护：research 依赖 materials；off 开关完全回退旧行为", () => {
    rememberEnv();
    const root = tmpDir("maxma-plugin-dep-");
    process.env.MAXMA_PLUGIN_STATE_PATH = path.join(root, "state.json");
    process.env.MAXMA_TRUSTED_PLUGINS_DIR = path.join(root, "plugins");
    resetDefaultPluginRegistryForTests();
    const registry = getDefaultPluginRegistry();

    expect(() => registry.setEnabled("materials", false)).toThrow(/依赖/);
    try { registry.setEnabled("materials", false); } catch (error) {
      expect((error as { code?: string }).code).toBe("PLUGIN_DEPENDENCY_IN_USE");
    }
    registry.setEnabled("research", false);
    registry.setEnabled("materials", false);
    expect(() => registry.setEnabled("research", true)).toThrow(/依赖/);
    expect(isPluginRegistryEnabled()).toBe(true);
    registry.setEnabled("materials", true);
    registry.setEnabled("research", true);

    // 全局回退开关 MAXMA_PLUGIN_REGISTRY=off
    registry.setEnabled("deck", false);
    expect(isToolDisabledByPlugin("deck_read")).toBe(true);
    process.env.MAXMA_PLUGIN_REGISTRY = "off";
    expect(isToolDisabledByPlugin("deck_read")).toBe(false);
    expect(evaluateCapabilities({ browserAvailable: false, desktopAvailable: false }).some((c) => c.descriptor.id === "cowork")).toBe(false);
  });
});
