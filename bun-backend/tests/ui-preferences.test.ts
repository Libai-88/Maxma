import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { resetDbInitForTest } from "../src/db/core";
import { authHeaderFor } from "./_helpers/auth";

let dataDir = "";
let previousDataDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-ui-preferences-"));
  previousDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
});

afterEach(() => {
  if (previousDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = previousDataDir;
  resetDbInitForTest();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function makeApp() {
  const { createApp } = await import("../src/server");
  return createApp();
}

function authHeader(): Record<string, string> {
  return authHeaderFor(dataDir);
}

describe("界面偏好", () => {
  test("默认使用 Kanna 界面", async () => {
    const app = await makeApp();
    const response = await app.request("/api/ui-preferences", { headers: authHeader() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ preferences: { frontend: "kanna" } });
  });

  test("切换经典界面会持久化并跨应用实例读回", async () => {
    const app = await makeApp();
    const response = await app.request("/api/ui-preferences", {
      method: "PUT",
      headers: { ...authHeader(), "content-type": "application/json" },
      body: JSON.stringify({ frontend: "classic" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      preferences: { frontend: "classic" },
    });

    const stored = JSON.parse(
      fs.readFileSync(path.join(dataDir, "api", "data", "ui_preferences.json"), "utf8"),
    ) as { frontend?: string };
    expect(stored.frontend).toBe("classic");

    const restarted = await makeApp();
    const readBack = await restarted.request("/api/ui-preferences", { headers: authHeader() });
    expect(await readBack.json()).toEqual({ preferences: { frontend: "classic" } });
  });

  test("拒绝未知界面值", async () => {
    const app = await makeApp();
    const response = await app.request("/api/ui-preferences", {
      method: "PUT",
      headers: { ...authHeader(), "content-type": "application/json" },
      body: JSON.stringify({ frontend: "unknown" }),
    });
    expect(response.status).toBe(400);
  });

  test("偏好文件损坏时拒绝覆盖", async () => {
    const file = path.join(dataDir, "api", "data", "ui_preferences.json");
    fs.writeFileSync(file, "{broken", "utf8");
    const app = await makeApp();
    const response = await app.request("/api/ui-preferences", {
      method: "PUT",
      headers: { ...authHeader(), "content-type": "application/json" },
      body: JSON.stringify({ frontend: "classic" }),
    });
    expect(response.status).toBe(503);
    expect(fs.readFileSync(file, "utf8")).toBe("{broken");
  });
});
