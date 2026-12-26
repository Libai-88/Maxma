/**
 * 表情 AI 开关与极省 Token 模式测试：
 * - promptEnabled=false → 三个表情工具完全不注册、专属提示词 0 注入、runSendMeme 拒绝执行；
 * - promptEnabled=true → send_meme 常驻但 schema ≤280 字符，meme_list/meme_manage 仅 deferred，
 *   专属表情提示词增量 ≤80 字符且含 [表情: 开心]。
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { buildPiCustomTools } from "../src/kernel/tools";
import { buildPersonaSystemPrompt } from "../src/kernel/persona-prompt";
import { runSendMeme } from "../src/tools/stickers";

const STICKER_TOOLS = new Set(["send_meme", "meme_list", "meme_manage"]);
let cleanupDirs: string[] = [];
let prevData: string | undefined;

afterEach(() => {
  if (prevData === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevData;
  prevData = undefined;
  for (const d of cleanupDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  cleanupDirs = [];
});

function setup(promptEnabled: boolean): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-st-toggle-"));
  cleanupDirs.push(dir);
  if (prevData === undefined) prevData = process.env.MAXMA_DATA_DIR;
  process.env.MAXMA_DATA_DIR = dir;
  fs.mkdirSync(path.join(dir, "stickers"), { recursive: true });
  fs.writeFileSync(path.join(dir, "stickers", "settings.json"), JSON.stringify({ promptEnabled, onlineMode: "local" }), "utf8");
  return dir;
}

describe("表情 AI 开关", () => {
  test("promptEnabled=false：0 表情工具注册 + 0 专属提示词 + 工具直接拒绝执行", async () => {
    const dir = setup(false);
    const session = { sessionId: "t-off", sendEvent() {} };
    const tools = buildPiCustomTools(undefined, [], session);
    expect(tools.some((t) => STICKER_TOOLS.has(t.name))).toBe(false);

    const promptOff = buildPersonaSystemPrompt({ dataDir: dir, bundleDir: dir });
    expect(promptOff).not.toContain("## 表情");
    expect(promptOff).not.toContain("meme_list");
    expect(promptOff).not.toContain("meme_manage");

    const res = await runSendMeme({ query: "猫" });
    expect(res.details?.ok).toBe(false);
    expect(res.details?.disabled).toBe(true);
  });

  test("promptEnabled=true：极省提示词与常驻工具 schema，管理类工具仅 deferred", () => {
    const onDir = setup(true);
    const session = { sessionId: "t-on", sendEvent() {} };
    const tools = buildPiCustomTools(undefined, [], session);
    const send = tools.find((t) => t.name === "send_meme")!;
    expect(send).toBeDefined();
    const sendChars = JSON.stringify({ name: send.name, description: send.description, parameters: send.parameters }).length;
    expect(sendChars).toBeLessThanOrEqual(280);
    expect((send as { exposure?: string }).exposure).not.toBe("deferred");
    for (const name of ["meme_list", "meme_manage"]) {
      const t = tools.find((x) => x.name === name) as { exposure?: string } | undefined;
      expect(t?.exposure).toBe("deferred");
    }
    const promptOn = buildPersonaSystemPrompt({ dataDir: onDir, bundleDir: onDir });
    expect(promptOn).toContain("[表情: 开心]");

    fs.writeFileSync(path.join(onDir, "stickers", "settings.json"), JSON.stringify({ promptEnabled: false }), "utf8");
    const promptOff = buildPersonaSystemPrompt({ dataDir: onDir, bundleDir: onDir });
    const delta = promptOn.length - promptOff.length;
    expect(delta).toBeGreaterThan(20);
    expect(delta).toBeLessThanOrEqual(80);
  });
});
