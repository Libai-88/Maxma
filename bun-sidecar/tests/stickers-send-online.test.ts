/**
 * send_meme 跨库统一排序、候选账本与在线兜底单测（零外网请求）。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ensurePackAt, openIndexWriter } from "../../bun-shared/dsh-meme/memes";
import { lookupRecentCandidates } from "../../bun-shared/dsh-meme/candidate-ledger";
import type { ensureOnlineMatches } from "../../bun-shared/dsh-meme/online";
import { runSendMeme } from "../src/tools/stickers";

let root = "";
let prevData: string | undefined;
let prevBundle: string | undefined;

function writePng(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));
}

function addRow(packDir: string, rel: string, tag: string, caption: string, keywords: string): void {
  writePng(path.join(packDir, ...rel.split("/")));
  const writer = openIndexWriter(packDir);
  try {
    writer
      .prepare("INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(rel, tag, path.basename(rel), caption, keywords, Date.now(), null);
  } finally {
    writer.close();
  }
}

function setOnlineMode(mode: "local" | "hybrid" | "online"): void {
  fs.writeFileSync(
    path.join(root, "stickers", "settings.json"),
    JSON.stringify({
      enabledPacks: ["maxma_builtin", "dsh-meme-user", "pack_extra"],
      sendMode: "auto",
      onlineMode: mode,
    }),
  );
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-send-online-"));
  prevData = process.env.MAXMA_DATA_DIR;
  prevBundle = process.env.MAXMA_BUNDLE_DIR;
  process.env.MAXMA_DATA_DIR = root;
  process.env.MAXMA_BUNDLE_DIR = root;

  const builtin = path.join(root, "config", "stickers");
  ensurePackAt(builtin, { id: "maxma_builtin", name: "内置" });
  addRow(builtin, "开心/a.webp", "happy", "猫猫开心", "猫 开心 高兴");

  const user = path.join(root, "stickers", "packs", "dsh-meme-user");
  ensurePackAt(user, { id: "dsh-meme-user", name: "我的收藏" });
  addRow(user, "memes/daily/u.png", "daily", "日常喝水", "喝水");

  // 第三个图库放独有语境词，验证不被排前面的库吃满 limit
  const extra = path.join(root, "stickers", "packs", "pack_extra");
  ensurePackAt(extra, { id: "pack_extra", name: "额外图库" });
  addRow(extra, "memes/daily/precise.png", "daily", "精准猫猫摸鱼", "摸鱼 划水 精准猫猫摸鱼");

  fs.mkdirSync(path.join(root, "stickers"), { recursive: true });
  setOnlineMode("local");
});

afterEach(() => {
  if (prevData === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevData;
  if (prevBundle === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = prevBundle;
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* Windows SQLite 句柄延迟释放 */
  }
});

describe("send_meme 跨库排序、候选账本与在线补盲", () => {
  test("跨库扁平排序能命中第三库独有语境，并把候选写入账本供后端消歧", async () => {
    const res = await runSendMeme({ query: "精准猫猫摸鱼", limit: 8 });
    expect(res.details?.ok).toBe(true);
    expect(res.details?.mode).toBe("keyword");
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    expect(text).toContain("精准猫猫摸鱼");

    const ledger = lookupRecentCandidates(path.join(root, "stickers"), "精准猫猫摸鱼");
    expect(ledger.some((l) => l.packId === "pack_extra" && l.path === "memes/daily/precise.png")).toBe(true);
  });

  test("本地无好图且为 hybrid 模式时调用在线兜底，返回 mode=online 且写账本", async () => {
    setOnlineMode("hybrid");
    let calledQuery = "";
    const fakeEnsure: typeof ensureOnlineMatches = async (q) => {
      calledQuery = q;
      return {
        ok: true,
        items: [{
          packId: "maxma_online_cache",
          path: "memes/daily/abc.png",
          tag: "daily",
          caption: "在线摸鱼梗",
          keywords: "摸鱼",
          file_name: "abc.png",
        }],
      };
    };
    const res = await runSendMeme({ query: "本地绝无可能命中的词xyz123" }, { ensureOnline: fakeEnsure });
    expect(calledQuery).toBe("本地绝无可能命中的词xyz123");
    expect(res.details?.ok).toBe(true);
    expect(res.details?.mode).toBe("online");
    expect(res.details?.source).toBe("online");
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    expect(text).toContain("[表情: 在线摸鱼梗]");
    const ledger = lookupRecentCandidates(path.join(root, "stickers"), "在线摸鱼梗");
    expect(ledger.some((l) => l.packId === "maxma_online_cache" && l.path === "memes/daily/abc.png")).toBe(true);
  });

  test("纯离线模式本地未命中时绝不调用在线兜底，且不乱塞无关图", async () => {
    setOnlineMode("local");
    let onlineCalls = 0;
    const spyEnsure: typeof ensureOnlineMatches = async () => {
      onlineCalls++;
      throw new Error("offline mode must not call online");
    };
    const res = await runSendMeme({ query: "本地绝无可能命中的词xyz123" }, { ensureOnline: spyEnsure });
    expect(res.details?.ok).toBe(false);
    expect(onlineCalls).toBe(0);
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    expect(text).toContain("没有找到");
  });
});
