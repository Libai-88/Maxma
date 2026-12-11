/** 提示词缓存回归：人设文件变了必须立刻生效，不能被 mtime 缓存挡住。 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { buildPersonaSystemPrompt } from "../src/kernel/persona-prompt";

let dataDir = "";

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-persona-cache-"));
  fs.mkdirSync(path.join(dataDir, "config", "personas"), { recursive: true });
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("系统提示词缓存失效", () => {
  test("SOUL.md 内容变更（mtime 推进）后下一次构建读到新版", () => {
    const soul = path.join(dataDir, "config", "personas", "SOUL.md");
    fs.writeFileSync(soul, "人设版本 A");
    expect(buildPersonaSystemPrompt({ dataDir })).toContain("人设版本 A");

    fs.writeFileSync(soul, "人设版本 B");
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(soul, future, future);
    expect(buildPersonaSystemPrompt({ dataDir })).toContain("人设版本 B");
  });
});
