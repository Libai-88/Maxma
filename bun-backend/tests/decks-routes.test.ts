/**
 * tests/decks-routes.test.ts — 工作台演示文稿导出/导入路由契约。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Hono } from "hono";
import { unzipSync } from "fflate";
import sharp from "sharp";

import { addMaterial, closeAgentStoreDbs } from "../../bun-sidecar/src/store/agent-store";
import { resetDbInitForTest } from "../src/db/core";
import { authHeaderFor } from "./_helpers/auth";

let dataDir = "";
let workspaceDir = "";
let prevDataDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-deck-data-"));
  workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-deck-root-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
});

afterEach(() => {
  closeAgentStoreDbs();
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  resetDbInitForTest();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(workspaceDir, { recursive: true, force: true });
});

async function makeApp(): Promise<Hono> {
  const { createApp } = await import("../src/server");
  return createApp();
}

async function call(app: Hono, urlPath: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("x-maxma-token", authHeaderFor(dataDir)["x-maxma-token"] ?? "");
  return app.fetch(
    new Request(`http://localhost${urlPath}`, { ...init, headers }),
    { server: { requestIP: () => ({ address: "127.0.0.1" }) } },
  );
}

function deckPayload(title = "季度复盘") {
  return {
    version: 1,
    id: "deck_route_1",
    title,
    aspect: "16:9",
    themeId: "midnight",
    revision: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    slides: [
      {
        id: "slide_1",
        layout: "cover",
        background: "#0F172A",
        notes: "",
        elements: [
          {
            id: "el_title",
            type: "text",
            name: "title",
            role: "title",
            x: 88, y: 200, width: 1100, height: 200,
            rotation: 0, opacity: 1,
            text: title,
            fontSize: 56, fontWeight: 700, fontFamily: "sans",
            color: "#F8FAFC", align: "left", valign: "top",
            lineHeight: 1.15, letterSpacing: 0,
          },
        ],
      },
    ],
  };
}

async function addRoot(app: Hono): Promise<{ id: string }> {
  const response = await call(app, "/api/workspace/roots", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: workspaceDir }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { root: { id: string } };
  return body.root;
}

describe("演示文稿导出/导入路由", () => {
  test("导出将同会话材料图片写入授权工作区的真实 PPTX", async () => {
    const app = await makeApp();
    const root = await addRoot(app);
    const sessionId = "export-session";
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
    const material = addMaterial({ sessionId, kind: "image", title: "Reference", content: `data:image/png;base64,${png.toString("base64")}` });
    const deck = deckPayload();
    const slide = deck.slides[0]!;
    const image = { id: "reference", type: "image", x: 100, y: 400, width: 160, height: 160, fit: "contain",
      materialId: material.id, assetId: "asset-reference", src: `material://${material.id}` };
    const payload = { ...deck, slides: [{ ...slide, elements: [...slide.elements, image] }] };
    const request = JSON.stringify({ deck: payload, root_id: root.id, session_id: sessionId });
    expect(request).not.toContain("base64");
    const response = await call(app, "/api/decks/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: request,
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { ok: boolean; path: string; bytes: number; slides: number };
    expect(body.ok).toBe(true);
    expect(body.slides).toBe(1);
    expect(body.path.startsWith(workspaceDir)).toBe(true);
    expect(body.path.endsWith(".pptx")).toBe(true);
    const bytes = fs.readFileSync(body.path);
    expect(bytes.subarray(0, 2).toString("utf8")).toBe("PK");
    expect(body.bytes).toBe(bytes.length);
    const media = Object.entries(unzipSync(bytes)).filter(([name]) => /^ppt\/media\/.+\.png$/.test(name));
    expect(media).toHaveLength(1);
    expect(Buffer.from(media[0]![1]).equals(png)).toBe(true);
    const replacement = await call(app, "/api/decks/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deck: deckPayload("更新后的复盘"), root_id: root.id, path: path.relative(workspaceDir, body.path) }),
    });
    expect(replacement.status).toBe(200);
    const receipt = await replacement.json() as { backupPath: string; verified: boolean };
    expect(receipt.verified).toBe(true);
    expect(fs.readFileSync(receipt.backupPath)).toEqual(bytes);
    expect(fs.readFileSync(body.path)).not.toEqual(bytes);
  });

  test("拒绝路径穿越到工作区外", async () => {
    const app = await makeApp();
    const root = await addRoot(app);
    const escapeTarget = path.join(workspaceDir, "..", "escape.pptx");
    const response = await call(app, "/api/decks/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deck: deckPayload(), root_id: root.id, path: "../escape.pptx" }),
    });
    expect(response.status).toBe(500);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("DECK_EXPORT_FAILED");
    expect(fs.existsSync(escapeTarget)).toBe(false);
  });

  test("非法演示数据返回 400", async () => {
    const app = await makeApp();
    const response = await call(app, "/api/decks/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deck: { version: 1, title: "", slides: [] } }),
    });
    expect(response.status).toBe(400);
  });

  test("导入 PPTX 返回可编辑文档与统计", async () => {
    const app = await makeApp();
    const { exportDeckToPptx } = await import("../../bun-sidecar/src/tools/deck-pptx");
    const bytes = await exportDeckToPptx(deckPayload("导入验证") as never);
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }), "导入验证.pptx");
    const response = await call(app, "/api/decks/import?name=import-check.pptx", {
      method: "POST",
      body: form,
    });
    expect(response.status).toBe(200);
    const body = await response.json() as {
      ok: boolean;
      deck: { title: string; slides: unknown[] };
      stats: { slides: number; elements: number };
    };
    expect(body.ok).toBe(true);
    expect(body.stats.slides).toBe(1);
    expect(body.stats.elements).toBeGreaterThan(0);
    expect(body.deck.slides).toHaveLength(1);
  });

  test("非 PPTX 字节返回 400 而不是 500", async () => {
    const app = await makeApp();
    const form = new FormData();
    form.append("file", new Blob([new TextEncoder().encode("not a zip")]), "bad.pptx");
    const response = await call(app, "/api/decks/import", { method: "POST", body: form });
    expect(response.status).toBe(400);
  });

  test("没有工作区根时导出落到应用数据目录", async () => {
    const app = await makeApp();
    const response = await call(app, "/api/decks/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deck: deckPayload("无工作区") }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { path: string };
    expect(body.path.startsWith(path.join(dataDir, "api", "data", "deck-exports"))).toBe(true);
    expect(fs.existsSync(body.path)).toBe(true);
  });
});
