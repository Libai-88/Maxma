import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildPiCustomTools } from "../src/kernel/tools";

function names(root: string | undefined): string[] {
  const prev = process.env.MAXMA_DATA_DIR;
  if (root === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = root;
  try {
    return buildPiCustomTools(undefined, []).map((t) => t.name);
  } finally {
    if (prev === undefined) delete process.env.MAXMA_DATA_DIR;
    else process.env.MAXMA_DATA_DIR = prev;
  }
}

describe("browser 工具的条件装配", () => {
  test("没有 browser-agent.json → 不注册浏览器工具", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-gate-"));
    try {
      const list = names(root);
      expect(list).toContain("send_meme");
      expect(list.filter((n) => n.startsWith("browser_"))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("端口/密钥合法且 pid 活着 → 注册三个浏览器工具", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-gate-"));
    const dir = path.join(root, "api", "data");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "browser-agent.json"),
      JSON.stringify({ port: 47821, secret: "s".repeat(32), pid: process.pid }),
    );
    try {
      const list = names(root);
      expect(list).toContain("browser_act");
      expect(list).toContain("browser_read");
      expect(list).toContain("browser_navigate");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("pid 已死 → 视为不可用（残留文件不算桌面端在线）", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-gate-"));
    const dir = path.join(root, "api", "data");
    fs.mkdirSync(dir, { recursive: true });
    // 一个几乎不可能存在的 pid
    fs.writeFileSync(
      path.join(dir, "browser-agent.json"),
      JSON.stringify({ port: 47821, secret: "s".repeat(32), pid: 999999 }),
    );
    try {
      expect(names(root).filter((n) => n.startsWith("browser_"))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
