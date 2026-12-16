/**
 * routes/ui-preferences.ts — Web 界面偏好（与引擎设置隔离）。
 *
 * 桌面便携版每次启动可能使用不同本地端口，localStorage 会随 origin 丢失。
 * 界面壳层选择需要落到用户数据目录，才能跨重启稳定回退经典或 Kanna 界面。
 */

import { Hono } from "hono";
import * as fs from "node:fs";
import * as path from "node:path";

import { getApiDataDir } from "../app-paths";

export type UiFrontend = "kanna" | "classic";

export interface UiPreferences {
  frontend: UiFrontend;
}

const DEFAULT_PREFERENCES: UiPreferences = { frontend: "kanna" };

function preferencesPath(): string {
  return path.join(getApiDataDir(), "ui_preferences.json");
}

function normalizeFrontend(value: unknown): UiFrontend | null {
  return value === "kanna" || value === "classic" ? value : null;
}

function readPreferences(strict = false): UiPreferences {
  const file = preferencesPath();
  if (!fs.existsSync(file)) return { ...DEFAULT_PREFERENCES };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("根节点不是对象");
    }
    const frontend = normalizeFrontend((parsed as Record<string, unknown>).frontend);
    return { frontend: frontend ?? DEFAULT_PREFERENCES.frontend };
  } catch (error) {
    console.warn(`[ui-preferences] 读取失败，暂用默认界面: ${String(error)}`);
    if (strict) throw error;
    return { ...DEFAULT_PREFERENCES };
  }
}

function writePreferences(next: UiPreferences): void {
  const file = preferencesPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function createUiPreferencesRoutes(): Hono {
  const app = new Hono();

  app.get("/api/ui-preferences", (c) => {
    const preferences = readPreferences();
    return c.json({ preferences });
  });

  app.put("/api/ui-preferences", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const frontend = normalizeFrontend(body?.frontend);
    if (!frontend) {
      return c.json({ detail: "frontend 必须是 kanna 或 classic" }, 400);
    }

    let current: UiPreferences;
    try {
      current = readPreferences(true);
    } catch {
      return c.json({ detail: "界面偏好文件已损坏，为保护现有配置已拒绝写入" }, 503);
    }

    const next: UiPreferences = { ...current, frontend };
    writePreferences(next);
    return c.json({ ok: true, preferences: next });
  });

  return app;
}
