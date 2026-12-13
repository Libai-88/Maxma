/**
 * R6：/api/packages 路由回归（真实 sidecar DefaultPackageManager，本地包，不联网）。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { authHeaderFor } from "./_helpers/auth";
import { resetDbInitForTest } from "../src/db/core";

let root = "";
let dataDir = "";
let prevDataDir: string | undefined;
let prevProjectRoot: string | undefined;
let prevAgentDir: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-packages-route-"));
  dataDir = path.join(root, "data");
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
  fs.mkdirSync(path.join(root, "project"), { recursive: true });
  fs.mkdirSync(path.join(root, "agent"), { recursive: true });
  fs.mkdirSync(path.join(root, "demo-pack"), { recursive: true });
  fs.writeFileSync(path.join(root, "demo-pack", "package.json"), JSON.stringify({
    name: "demo-pack",
    version: "0.0.1",
    pi: { extensions: ["index.js"] },
  }), "utf8");
  fs.writeFileSync(path.join(root, "demo-pack", "index.js"), "export default function () {}\n", "utf8");

  prevDataDir = process.env.MAXMA_DATA_DIR;
  prevProjectRoot = process.env.MAXMA_PROJECT_ROOT;
  prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_PROJECT_ROOT = path.join(root, "project");
  process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
});

afterEach(() => {
  resetDbInitForTest();
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  if (prevProjectRoot === undefined) delete process.env.MAXMA_PROJECT_ROOT;
  else process.env.MAXMA_PROJECT_ROOT = prevProjectRoot;
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function makeApp() {
  const { createApp } = await import("../src/server");
  return createApp();
}

describe("R6 /api/packages", () => {
  test("list works without an active session; install/list/remove local package", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeaderFor(dataDir) };

    const initial = await app.request("/api/packages", { headers: h });
    expect(initial.status).toBe(200);
    const initialBody = (await initial.json()) as { packages: unknown[]; trust: { trusted: boolean } };
    expect(Array.isArray(initialBody.packages)).toBe(true);
    expect(initialBody.trust.trusted).toBe(false);

    const source = path.join(root, "demo-pack");
    const installed = await app.request("/api/packages/install", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ source, local: false }),
    });
    expect(installed.status).toBe(200);
    const installedBody = (await installed.json()) as {
      packages: Array<{ source: string; scope: string; installedPath?: string }>;
    };
    const entry = installedBody.packages.find((item) => item.scope === "user");
    expect(entry?.installedPath).toContain("demo-pack");

    const list = await app.request("/api/packages", { headers: h });
    const listBody = (await list.json()) as { packages: Array<{ source: string }> };
    expect(listBody.packages.some((item) => item.source === entry!.source)).toBe(true);

    const removed = await app.request("/api/packages/remove", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ source: entry!.source, local: false }),
    });
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as { removed: boolean }).removed).toBe(true);
  });

  test("project scope install gets 403 before project trust", async () => {
    const app = await makeApp();
    const h = { "content-type": "application/json", ...authHeaderFor(dataDir) };

    const res = await app.request("/api/packages/install", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ source: path.join(root, "demo-pack"), local: true }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toMatch(/project|trust|信任/i);
  });
});
