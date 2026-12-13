import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { importSessionContent } from "../src/kernel/session-import";

let root = "";
let prevAgentDir: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-import-test-"));
  fs.mkdirSync(path.join(root, "project"), { recursive: true });
  prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
});

afterEach(() => {
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  fs.rmSync(root, { recursive: true, force: true });
});

function sampleJsonl(cwd: string): string {
  return [
    JSON.stringify({ type: "session", version: 3, id: "source-id", timestamp: "2026-12-13T00:00:00.000Z", cwd }),
    JSON.stringify({
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-12-13T00:00:01.000Z",
      message: { role: "user", content: "导入的历史" },
    }),
  ].join("\n");
}

describe("session import", () => {
  test("完整 JSONL 导入为新会话，保留 entry 并清掉临时 parentSession", () => {
    const cwd = path.join(root, "project");
    const result = importSessionContent(sampleJsonl(cwd), { cwd, name: "导入测试" });
    expect(result.session_id).not.toBe("source-id");
    expect(result.entry_count).toBe(1);
    expect(fs.existsSync(result.session_file)).toBe(true);
    const lines = fs.readFileSync(result.session_file, "utf8").trim().split("\n");
    const header = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(header.parentSession).toBeUndefined();
    expect(header.cwd).toBe(cwd);
    expect(fs.readFileSync(result.session_file, "utf8")).toContain("导入测试");
  });

  test("裸 entries 自动补 header", () => {
    const cwd = path.join(root, "project");
    const entriesOnly = JSON.stringify({
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-12-13T00:00:01.000Z",
      message: { role: "user", content: "只有 entry" },
    });
    const result = importSessionContent(entriesOnly, { cwd });
    expect(result.entry_count).toBe(1);
    expect(result.session_id).not.toBe("source-id");
  });

  test("空内容和非法 JSONL 明确报错", () => {
    const cwd = path.join(root, "project");
    expect(() => importSessionContent("   ", { cwd })).toThrow("导入内容为空");
    expect(() => importSessionContent("{not json}", { cwd })).toThrow("不是合法的 pi 会话 JSONL");
  });
});
