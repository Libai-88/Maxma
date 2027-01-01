/**
 * AI 开关不影响手动表情。默认上下文保持安静，已有会话仍可按新设置发送。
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
  test("promptEnabled=false：无管理工具，发送工具不进入默认上下文且拒绝执行", async () => {
    const dir = setup(false);
    const session = { sessionId: "t-off", sendEvent() {} };
    const tools = buildPiCustomTools(undefined, [], session);
    const stickerTools = tools.filter((tool) => STICKER_TOOLS.has(tool.name));
    expect(stickerTools.map((tool) => tool.name)).toEqual(["send_meme"]);
    expect(stickerTools[0]?.defaultActive).toBe(false);

    const promptOff = buildPersonaSystemPrompt({ dataDir: dir, bundleDir: dir });
    expect(promptOff).not.toContain("## 表情");
    expect(promptOff).not.toContain("meme_list");
    expect(promptOff).not.toContain("meme_manage");

    const res = await runSendMeme({ query: "猫" });
    expect(res.details?.ok).toBe(false);
    expect(res.details?.disabled).toBe(true);
  });

  test("promptEnabled=true：所有贴纸工具默认低打扰，开启和关闭共用常驻提示词", () => {
    const onDir = setup(true);
    const session = { sessionId: "t-on", sendEvent() {} };
    const tools = buildPiCustomTools(undefined, [], session);
    const send = tools.find((t) => t.name === "send_meme")!;
    expect(send).toBeDefined();
    const sendChars = JSON.stringify({ name: send.name, description: send.description, parameters: send.parameters }).length;
    expect(sendChars).toBeLessThanOrEqual(280);
    expect(send.defaultActive).toBe(false);
    for (const name of ["meme_list", "meme_manage"]) {
      const t = tools.find((x) => x.name === name) as { exposure?: string } | undefined;
      expect(t?.exposure).toBe("deferred");
    }
    const promptOn = buildPersonaSystemPrompt({ dataDir: onDir, bundleDir: onDir });
    expect(promptOn).not.toContain("[表情:");

    fs.writeFileSync(path.join(onDir, "stickers", "settings.json"), JSON.stringify({ promptEnabled: false }), "utf8");
    const promptOff = buildPersonaSystemPrompt({ dataDir: onDir, bundleDir: onDir });
    expect(promptOn).toBe(promptOff);
  });
});
