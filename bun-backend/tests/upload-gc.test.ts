/**
 * POST /api/uploads/gc：只回收超过 TTL 的上传，保留新文件。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createUploadRoutes } from "../src/routes/upload";

let dataDir = "";
let prevDataDir: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-upload-gc-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dataDir;
});

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("uploads gc", () => {
  test("回收 30 天前的文件与 meta，保留新文件", async () => {
    const uploads = path.join(dataDir, "uploads");
    fs.mkdirSync(uploads, { recursive: true });
    const oldId = "oldfile1";
    const newId = "newfile1";
    fs.writeFileSync(path.join(uploads, `${oldId}_old.txt`), "old");
    fs.writeFileSync(path.join(uploads, `${oldId}.meta`), `original_name=old.txt\nsize=3\nuploaded_at=${Date.now() / 1000 - 40 * 86400}\n`);
    fs.writeFileSync(path.join(uploads, `${newId}_new.txt`), "new");
    fs.writeFileSync(path.join(uploads, `${newId}.meta`), `original_name=new.txt\nsize=3\nuploaded_at=${Date.now() / 1000}\n`);

    const app = createUploadRoutes();
    const res = await app.request("/api/uploads/gc?days=30", { method: "POST" });
    expect(res.status).toBe(200);
    const body = await res.json() as { deleted_count: number; days: number };
    expect(body.deleted_count).toBe(1);
    expect(body.days).toBe(30);
    expect(fs.existsSync(path.join(uploads, `${oldId}_old.txt`))).toBe(false);
    expect(fs.existsSync(path.join(uploads, `${oldId}.meta`))).toBe(false);
    expect(fs.existsSync(path.join(uploads, `${newId}_new.txt`))).toBe(true);
    expect(fs.existsSync(path.join(uploads, `${newId}.meta`))).toBe(true);
  });
});
