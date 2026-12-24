import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { PLUGIN_API_VERSION, type MaxmaPluginManifest } from "../src/plugins/plugin-contract";
import {
  clearPluginBoundaryDiagnostics,
  getPluginBoundaryDiagnostics,
} from "../src/plugins/plugin-loader";
import { PluginRegistry, resetDefaultPluginRegistryForTests } from "../src/plugins/plugin-registry";

const SAVED_STRICT = process.env.MAXMA_PLUGIN_SDK_STRICT;
const dirs: string[] = [];

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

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

function manifestOf(id: string, extra: Partial<MaxmaPluginManifest> & { entry?: string } = {}): MaxmaPluginManifest & { entry?: string } {
  return {
    id,
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    title: `插件 ${id}`,
    description: `${id} 测试插件`,
    scopes: ["sidecar"],
    capabilities: [`cap_${id}`],
    entry: "index.mjs",
    ...extra,
  };
}

function writePlugin(root: string, manifest: MaxmaPluginManifest & { entry?: string }, moduleSource: string): string {
  const dir = path.join(root, manifest.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest), "utf8");
  fs.writeFileSync(path.join(dir, "index.mjs"), moduleSource, "utf8");
  return dir;
}

function echoTool(name: string, text: string, description = `${name} 工具`): string {
  return `  registerTools(registry) {
    registry.register({
      name: ${JSON.stringify(name)},
      label: "热重载工具",
      description: ${JSON.stringify(description)},
      parameters: { type: "object", properties: {} },
      approval: "read",
      execute: async () => ({ content: [{ type: "text", text: ${JSON.stringify(text)} }] }),
    });
  },`;
}

function moduleSource(manifest: MaxmaPluginManifest & { entry?: string }, body: string): string {
  return `export default {\n  manifest: ${JSON.stringify(manifest)},\n${body}\n};\n`;
}

function newRegistry(root: string): PluginRegistry {
  const registry = new PluginRegistry({ storePath: null, trustedDir: root });
  registry.loadBuiltins();
  return registry;
}

afterEach(() => {
  resetDefaultPluginRegistryForTests();
  clearPluginBoundaryDiagnostics();
  if (SAVED_STRICT === undefined) delete process.env.MAXMA_PLUGIN_SDK_STRICT;
  else process.env.MAXMA_PLUGIN_SDK_STRICT = SAVED_STRICT;
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("R20 单插件热重载原子性", () => {
  test("新版本注册失败或导入失败时旧实例、旧工具与旧状态全部保留", async () => {
    const root = tmpDir("maxma-hot-reload-");
    const v1Manifest = manifestOf("hot_ext", { capabilities: ["cap_hot_v1"], tools: ["hot_tool_v1"] });
    writePlugin(root, v1Manifest, moduleSource(v1Manifest, `
  registerCapabilities(registry) {
    registry.register({ id: "cap_hot_v1", title: "v1 能力", scope: "session", tools: ["hot_tool_v1"] });
  },
${echoTool("hot_tool_v1", "v1")}
`));

    const registry = newRegistry(root);
    const loaded = await registry.loadTrusted(true);
    expect(loaded.loadedIds).toContain("hot_ext");
    expect(registry.get("hot_ext")?.status).toBe("loaded");
    expect(registry.get("hot_ext")?.registered.tools).toEqual(["hot_tool_v1"]);

    // 版本二：工具声明合法，但 registerPanes 注册了清单没声明的面板 → 声明校验失败。
    const brokenManifest = manifestOf("hot_ext", { capabilities: ["cap_hot_v1"], tools: ["hot_tool_v2"], panes: [] });
    writePlugin(root, brokenManifest, moduleSource(brokenManifest, `
${echoTool("hot_tool_v2", "v2")}
  registerPanes(registry) {
    registry.register({ id: "hot-pane", title: "未声明的面板" });
  },
`));
    await expect(registry.reloadTrustedPlugin("hot_ext")).rejects.toMatchObject({ code: "PLUGIN_PANE_UNDECLARED" });

    const afterBrokenHook = registry.get("hot_ext")!;
    expect(afterBrokenHook.status).toBe("loaded");
    expect(afterBrokenHook.error).toBeUndefined();
    expect(afterBrokenHook.registered.tools).toEqual(["hot_tool_v1"]);
    expect(afterBrokenHook.registered.panes).toEqual([]);
    const toolsAfterBrokenHook = registry.activePluginToolRegistrations().map((item) => item.descriptor.name);
    expect(toolsAfterBrokenHook).toContain("hot_tool_v1");
    expect(toolsAfterBrokenHook).not.toContain("hot_tool_v2");
    const oldDescriptor = registry.activePluginToolRegistrations().find((item) => item.descriptor.name === "hot_tool_v1")!.descriptor;
    expect(await oldDescriptor.execute("call-old", {})).toEqual({ content: [{ type: "text", text: "v1" }] });

    // 版本二（导入即抛错）：入口模块求值失败同样不能污染注册表。
    writePlugin(root, brokenManifest, `throw new Error("入口模块求值失败");\n`);
    await expect(registry.reloadTrustedPlugin("hot_ext")).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
    expect(registry.get("hot_ext")?.status).toBe("loaded");
    expect(registry.get("hot_ext")?.registered.tools).toEqual(["hot_tool_v1"]);
    expect(registry.activePluginToolRegistrations().some((item) => item.descriptor.name === "hot_tool_v2")).toBe(false);
  });

  test("新版本注册成功时原子替换贡献并返回 diff，无重复注册、其他插件不受影响", async () => {
    const root = tmpDir("maxma-hot-reload-ok-");
    const v1Manifest = manifestOf("hot_ext", { capabilities: ["cap_hot_v1"], tools: ["hot_tool_v1"] });
    writePlugin(root, v1Manifest, moduleSource(v1Manifest, `
  registerCapabilities(registry) {
    registry.register({ id: "cap_hot_v1", title: "v1 能力", scope: "session", tools: ["hot_tool_v1"] });
  },
${echoTool("hot_tool_v1", "v1")}
`));

    const registry = newRegistry(root);
    await registry.loadTrusted(true);
    const deckBefore = registry.get("deck");
    expect(deckBefore?.active).toBe(true);

    const v2Manifest = manifestOf("hot_ext", {
      capabilities: ["cap_hot_v2"], tools: ["hot_tool_v2"], panes: ["hot-pane"], dependencies: [],
    });
    writePlugin(root, v2Manifest, moduleSource(v2Manifest, `
  registerCapabilities(registry) {
    registry.register({ id: "cap_hot_v2", title: "v2 能力", scope: "session", tools: ["hot_tool_v2"] });
  },
${echoTool("hot_tool_v2", "v2")}
  registerPanes(registry) {
    registry.register({ id: "hot-pane", title: "v2 面板" });
  },
`));

    const reloaded = await registry.reloadTrustedPlugin("hot_ext");
    expect(reloaded.diff).toEqual({
      tools: { added: ["hot_tool_v2"], removed: ["hot_tool_v1"] },
      panes: { added: ["hot-pane"], removed: [] },
      capabilities: { added: ["cap_hot_v2"], removed: ["cap_hot_v1"] },
    });
    expect(reloaded.plugin.status).toBe("loaded");
    expect(reloaded.plugin.registered.tools).toEqual(["hot_tool_v2"]);
    expect(reloaded.plugin.registered.panes).toEqual(["hot-pane"]);
    expect(reloaded.plugin.registered.capabilities).toEqual(["cap_hot_v2"]);

    const activeTools = registry.activePluginToolRegistrations().map((item) => item.descriptor.name);
    expect(activeTools.filter((name) => name === "hot_tool_v2")).toHaveLength(1);
    expect(activeTools).not.toContain("hot_tool_v1");
    const newDescriptor = registry.activePluginToolRegistrations().find((item) => item.descriptor.name === "hot_tool_v2")!.descriptor;
    expect(await newDescriptor.execute("call-new", {})).toEqual({ content: [{ type: "text", text: "v2" }] });

    // 内置插件与其他受信任插件完全不受影响。
    expect(registry.get("deck")?.status).toBe("loaded");
    expect(registry.get("deck")?.active).toBe(true);
    expect(registry.get("deck")?.manifest.tools).toContain("deck_read");
    expect(registry.get("deck")?.registered.capabilities).toContain("deck");
    expect(registry.activeDocs().some((doc) => doc.id === "deck.skill")).toBe(true);
  });

  test("内置插件不可热重载/卸载；被依赖的插件不可卸载", async () => {
    const root = tmpDir("maxma-hot-reload-unload-");
    const parentManifest = manifestOf("dep_parent", { capabilities: ["cap_dep_parent"] });
    writePlugin(root, parentManifest, moduleSource(parentManifest, ""));
    const childManifest = manifestOf("dep_child", { capabilities: ["cap_dep_child"], dependencies: ["dep_parent"] });
    writePlugin(root, childManifest, moduleSource(childManifest, ""));

    const registry = newRegistry(root);
    const loaded = await registry.loadTrusted(true);
    expect(loaded.loadedIds).toEqual(expect.arrayContaining(["dep_parent", "dep_child"]));

    await expect(registry.reloadTrustedPlugin("deck")).rejects.toMatchObject({ code: "PLUGIN_NOT_LOADABLE" });
    await expect(registry.reloadTrustedPlugin("ghost_ext")).rejects.toMatchObject({ code: "PLUGIN_NOT_FOUND" });
    expect(() => registry.unloadPlugin("deck")).toThrow("不支持卸载");
    expect(() => registry.unloadPlugin("dep_parent")).toThrow("仍被启用中的插件依赖");

    expect(registry.unloadPlugin("dep_child").id).toBe("dep_child");
    expect(registry.get("dep_child")).toBeUndefined();
    expect(registry.unloadPlugin("dep_parent").id).toBe("dep_parent");
    expect(registry.get("dep_parent")).toBeUndefined();
    expect(registry.get("deck")?.active).toBe(true);
  });
});

describe("R20 MAXMA_PLUGIN_SDK_STRICT 三态", () => {
  function prepareStrictFixture() {
    const root = tmpDir("maxma-strict-");
    // 插件目录外的真实模块：off/shadow 下 import 必须真的能成功，才算「旧插件仍可加载」。
    fs.writeFileSync(path.join(root, "host_private.mjs"), "export const secret = 'host-private';\n", "utf8");

    const shadowManifest = manifestOf("shadow_ext", { capabilities: ["cap_shadow"], tools: ["shadow_tool"] });
    writePlugin(root, shadowManifest, `import { secret } from "../host_private.mjs";

export default {
  manifest: ${JSON.stringify(shadowManifest)},
  registerTools(registry) {
    registry.register({
      name: "shadow_tool",
      label: "越界导入工具",
      description: "从兄弟目录越界导入模块的工具 " + secret,
      parameters: { type: "object", properties: {} },
      approval: "read",
      execute: async () => ({ content: [{ type: "text", text: "shadow:" + secret }] }),
    });
  },
};
`);

    const cleanManifest = manifestOf("clean_ext", { capabilities: ["cap_clean"], tools: ["clean_tool"] });
    writePlugin(root, cleanManifest, moduleSource(cleanManifest, echoTool("clean_tool", "clean")));
    return root;
  }

  test("off：不做边界检查，越界导入的插件照常加载", async () => {
    process.env.MAXMA_PLUGIN_SDK_STRICT = "off";
    const root = prepareStrictFixture();
    const registry = newRegistry(root);
    const result = await registry.loadTrusted(true);
    expect(result.loadedIds).toEqual(expect.arrayContaining(["shadow_ext", "clean_ext"]));
    expect(registry.get("shadow_ext")?.status).toBe("loaded");
    expect(registry.get("shadow_ext")?.diagnostics).toBeUndefined();
    expect(registry.activePluginToolRegistrations().map((item) => item.descriptor.name)).toContain("shadow_tool");
  });

  test("shadow：照常加载但记录 PLUGIN_IMPORT_FORBIDDEN 诊断（含文件名）", async () => {
    process.env.MAXMA_PLUGIN_SDK_STRICT = "shadow";
    const root = prepareStrictFixture();
    const registry = newRegistry(root);
    const result = await registry.loadTrusted(true);
    expect(result.loadedIds).toEqual(expect.arrayContaining(["shadow_ext", "clean_ext"]));

    const view = registry.get("shadow_ext")!;
    expect(view.status).toBe("loaded");
    expect(view.diagnostics?.[0]).toMatchObject({ code: "PLUGIN_IMPORT_FORBIDDEN", file: "index.mjs" });
    expect(getPluginBoundaryDiagnostics().shadow_ext?.[0]?.code).toBe("PLUGIN_IMPORT_FORBIDDEN");
    expect(registry.get("clean_ext")?.diagnostics).toBeUndefined();
    expect(registry.activePluginToolRegistrations().map((item) => item.descriptor.name)).toContain("shadow_tool");
  });

  test("on：越界导入的插件被拒绝并给出明确原因，其他插件与核心不受影响", async () => {
    process.env.MAXMA_PLUGIN_SDK_STRICT = "on";
    const root = prepareStrictFixture();
    const registry = newRegistry(root);
    const result = await registry.loadTrusted(true);

    expect(result.loadedIds).toContain("clean_ext");
    expect(result.loadedIds).not.toContain("shadow_ext");
    expect(result.failed.some((item) => item.id === "shadow_ext" && item.code === "PLUGIN_IMPORT_FORBIDDEN")).toBe(true);

    const refused = registry.get("shadow_ext")!;
    expect(refused.status).toBe("failed");
    expect(refused.error?.code).toBe("PLUGIN_IMPORT_FORBIDDEN");
    expect(refused.error?.message).toContain("../host_private.mjs");
    expect(refused.active).toBe(false);
    expect(refused.diagnostics?.[0]?.file).toBe("index.mjs");

    const activeTools = registry.activePluginToolRegistrations().map((item) => item.descriptor.name);
    expect(activeTools).not.toContain("shadow_tool");
    expect(activeTools).toContain("clean_tool");
    expect(registry.get("clean_ext")?.status).toBe("loaded");
    expect(registry.get("deck")?.active).toBe(true);
    expect(registry.get("canvas")?.active).toBe(true);
  });
});
