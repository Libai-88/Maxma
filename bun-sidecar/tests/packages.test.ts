/**
 * R6：pi packages 全局管理面回归。
 *
 * 用临时 cwd/agentDir 和本地包目录，真实走 `DefaultPackageManager` 的
 * installAndPersist → listConfiguredPackages → removeAndPersist。不联网、
 * 不碰真实 ~/.pi 与仓库数据。
 */

import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { handlePiPackagesRpc } from "../src/kernel/bridge/packages";

let root = "";

afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  root = "";
});

function tempFixture() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-packages-"));
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const pkg = path.join(root, "demo-pi-pack");
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({
    name: "demo-pi-pack",
    version: "0.0.1",
    pi: { extensions: ["index.js"] },
  }), "utf8");
  fs.writeFileSync(path.join(pkg, "index.js"), "export default function () {}\n", "utf8");
  return { cwd, agentDir, pkg };
}

function call(method: string, params: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const io = {
      send: (_id: number | null, result: unknown) => resolve(result),
      sendError: (_id: number | null, message: string) => reject(new Error(message)),
      sendEvent: () => {},
    };
    void handlePiPackagesRpc({ io, sessions: new Map(), pendingPlans: new Map() }, method, params, 0);
  });
}

describe("R6 pi packages", () => {
  test("install local package persists, lists and removes it", async () => {
    const { cwd, agentDir, pkg } = tempFixture();

    const installed = await call("packages_install", {
      cwd,
      agent_dir: agentDir,
      source: pkg,
      local: false,
    });
    expect(installed.ok).toBe(true);
    const entry = installed.packages.find((item: any) => item.scope === "user");
    expect(entry).toBeTruthy();
    expect(entry.installedPath).toContain("demo-pi-pack");

    const settings = JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8"));
    expect(settings.packages).toContain(entry.source);

    const removed = await call("packages_remove", {
      cwd,
      agent_dir: agentDir,
      source: entry.source,
      local: false,
    });
    expect(removed.ok).toBe(true);
    expect(removed.removed).toBe(true);

    const after = await call("packages_list", { cwd, agent_dir: agentDir });
    expect(after.packages.some((item: any) => item.source === entry.source)).toBe(false);
  });

  test("project scope install is rejected before project trust", async () => {
    const { cwd, agentDir, pkg } = tempFixture();

    await expect(call("packages_install", {
      cwd,
      agent_dir: agentDir,
      source: pkg,
      local: true,
    })).rejects.toThrow(/project|trust|信任/i);
  });

  test("object filters persist, round-trip, and reset to string form", async () => {
    const { cwd, agentDir, pkg } = tempFixture();
    const installed = await call("packages_install", {
      cwd,
      agent_dir: agentDir,
      source: pkg,
      local: false,
    });
    const source = installed.packages.find((item: any) => item.scope === "user").source;

    const filtered = await call("packages_set_filters", {
      cwd,
      agent_dir: agentDir,
      source,
      scope: "user",
      filters: {
        extensions: ["index.js", "!legacy.ts"],
        skills: [],
        prompts: ["prompts/*.md"],
      },
    });
    const entry = filtered.packages.find((item: any) => item.scope === "user");
    expect(entry.filtered).toBe(true);
    expect(entry.filters.extensions).toEqual(["index.js", "!legacy.ts"]);
    expect(entry.filters.skills).toEqual([]);
    expect(entry.filters.prompts).toEqual(["prompts/*.md"]);

    const settings = JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8"));
    expect(settings.packages[0]).toMatchObject({
      source,
      extensions: ["index.js", "!legacy.ts"],
      skills: [],
      prompts: ["prompts/*.md"],
    });

    const reset = await call("packages_set_filters", {
      cwd,
      agent_dir: agentDir,
      source,
      scope: "user",
      filters: null,
    });
    const resetEntry = reset.packages.find((item: any) => item.scope === "user");
    expect(resetEntry.filtered).toBe(false);
    expect(resetEntry.filters).toBeUndefined();
    const resetSettings = JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8"));
    expect(resetSettings.packages).toContain(source);
  });
});
