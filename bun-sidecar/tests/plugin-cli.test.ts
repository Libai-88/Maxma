import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { PluginRegistry, resetDefaultPluginRegistryForTests } from "../src/plugins/plugin-registry";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const CLI = path.join(REPO_ROOT, "scripts", "plugin-cli.mjs");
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

function runCli(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** 需要同进程内起桩服务时必须异步跑子进程，否则会把事件循环钉死、服务无法响应。 */
async function runCliAsync(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn({
    cmd: [process.execPath, CLI, ...args],
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const status = await proc.exited;
  return { status, stdout, stderr };
}

afterEach(() => {
  resetDefaultPluginRegistryForTests();
  if (SAVED_STRICT === undefined) delete process.env.MAXMA_PLUGIN_SDK_STRICT;
  else process.env.MAXMA_PLUGIN_SDK_STRICT = SAVED_STRICT;
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("R20 plugin-cli 端到端", () => {
  test("new 生成插件 → check 通过 → 注入越界导入后 check 退出 1 并指出文件 → 修回后严格模式可加载", async () => {
    const root = tmpDir("maxma-cli-e2e-");
    const pluginDir = path.join(root, "gen_plugin");

    const created = runCli(["new", pluginDir]);
    expect(created.status).toBe(0);
    expect(created.stdout).toContain("gen_plugin");
    expect(fs.existsSync(path.join(pluginDir, "plugin.json"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "index.mjs"))).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8")) as { id: string; apiVersion: number; entry: string };
    expect(manifest.id).toBe("gen_plugin");
    expect(manifest.apiVersion).toBe(1);
    expect(manifest.entry).toBe("index.mjs");

    const clean = runCli(["check", pluginDir, "--json"]);
    expect(clean.status).toBe(0);
    const cleanBody = JSON.parse(clean.stdout) as { ok: boolean; pluginId: string; issues: unknown[] };
    expect(cleanBody).toEqual({ ok: true, pluginId: "gen_plugin", issues: [] });

    // 注入越界导入（指向宿主仓库内部模块的绝对路径 + 相对逃逸各一条）。
    const entryFile = path.join(pluginDir, "index.mjs");
    const goodSource = fs.readFileSync(entryFile, "utf8");
    const hostModule = path.join(REPO_ROOT, "bun-backend", "src", "server.ts");
    fs.writeFileSync(entryFile, `import { x } from "${hostModule.split(path.sep).join("/")}";\n${goodSource}`, "utf8");

    const broken = runCli(["check", pluginDir, "--json"]);
    expect(broken.status).toBe(1);
    const brokenBody = JSON.parse(broken.stdout) as { ok: boolean; issues: Array<{ code: string; file?: string; message: string }> };
    expect(brokenBody.ok).toBe(false);
    expect(brokenBody.issues.some((issue) => issue.code === "PLUGIN_IMPORT_FORBIDDEN" && issue.file === "index.mjs")).toBe(true);

    const brokenText = runCli(["check", pluginDir]);
    expect(brokenText.status).toBe(1);
    expect(brokenText.stdout).toContain("PLUGIN_IMPORT_FORBIDDEN");
    expect(brokenText.stdout).toContain("index.mjs");

    // 修正后严格模式（on）下真的能被 loader 加载并注册工具。
    fs.writeFileSync(entryFile, goodSource, "utf8");
    expect(runCli(["check", pluginDir, "--json"]).status).toBe(0);

    process.env.MAXMA_PLUGIN_SDK_STRICT = "on";
    const registry = new PluginRegistry({ storePath: null, trustedDir: root });
    registry.loadBuiltins();
    const loaded = await registry.loadTrusted(true);
    expect(loaded.failed).toEqual([]);
    expect(loaded.loadedIds).toEqual(["gen_plugin"]);
    expect(registry.get("gen_plugin")?.status).toBe("loaded");
    expect(registry.get("gen_plugin")?.diagnostics).toBeUndefined();
    const tool = registry.activePluginToolRegistrations().find((item) => item.descriptor.name === "gen_plugin_hello");
    expect(tool).toBeDefined();
    expect(tool!.deferred).toBe(true);
    const result = await tool!.descriptor.execute("call-1", { name: "世界" });
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify({ ok: true, tool: "gen_plugin_hello", toolCallId: "call-1", echo: "世界" }) }]);
  });

  test("new 不覆盖非空目录（除非 --force）；check 对 manifest apiVersion 不兼容给出 PLUGIN_API_INCOMPATIBLE", () => {
    const root = tmpDir("maxma-cli-manifest-");
    const pluginDir = path.join(root, "api_old_plugin");
    expect(runCli(["new", pluginDir]).status).toBe(0);
    const second = runCli(["new", pluginDir]);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain("非空");
    expect(runCli(["new", pluginDir, "--force"]).status).toBe(0);

    const manifestFile = path.join(pluginDir, "plugin.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, apiVersion: 99 }), "utf8");
    const checked = runCli(["check", pluginDir, "--json"]);
    expect(checked.status).toBe(1);
    const body = JSON.parse(checked.stdout) as { ok: boolean; issues: Array<{ code: string }> };
    expect(body.issues.map((issue) => issue.code)).toContain("PLUGIN_API_INCOMPATIBLE");
  });

  test("reload 走 loopback 接口：成功退出 0 并打印 diff，失败退出 1", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const url = new URL(request.url);
        if (
          request.method === "POST"
          && url.pathname === "/api/plugin-registry/gen_plugin/reload"
          && request.headers.get("x-maxma-token") === "test-token"
        ) {
          return Response.json({
            ok: true,
            plugin: { id: "gen_plugin", status: "loaded" },
            diff: { tools: { added: ["gen_plugin_hello"], removed: [] }, panes: { added: [], removed: [] }, capabilities: { added: [], removed: [] } },
          });
        }
        return Response.json({ detail: "能力插件不存在", error: { code: "PLUGIN_NOT_FOUND", message: "能力插件不存在" } }, { status: 404 });
      },
    });
    try {
      const ok = await runCliAsync(["reload", "gen_plugin", "--port", String(server.port), "--token", "test-token"]);
      expect(ok.status).toBe(0);
      const body = JSON.parse(ok.stdout) as { ok: boolean; diff: { tools: { added: string[] } } };
      expect(body.ok).toBe(true);
      expect(body.diff.tools.added).toEqual(["gen_plugin_hello"]);

      const missing = await runCliAsync(["reload", "ghost_plugin", "--port", String(server.port), "--token", "test-token"]);
      expect(missing.status).toBe(1);
      expect(JSON.parse(missing.stdout).error.code).toBe("PLUGIN_NOT_FOUND");
    } finally {
      server.stop(true);
    }
  });
});
