/**
 * dsh-meme L1–L3 混合检索（Maxma 移植）单测：纯内存、零网络。
 */
import { describe, expect, test } from "bun:test";

import { denoiseRowsKeywords } from "../../bun-shared/dsh-meme/denoise";
import { searchRows } from "../../bun-shared/dsh-meme/memes";
import {
  ExposureTracker,
  rankRowsLexical,
  sampleWithDiversity,
} from "../../bun-shared/dsh-meme/search-hybrid";
import { expandSynonyms, synonymMapSize } from "../../bun-shared/dsh-meme/synonyms";

function row(id: string, packId: string, tag: string, caption: string, keywords: string) {
  return { path: `memes/${tag}/${id}.webp`, packId, tag, caption, keywords, file_name: `${id}.webp` };
}

describe("L1 关键词去噪 + 同义词桥接 + L3 防重复", () => {
  test("L1 剔除包内高频模板词，但保留 caption/独有特征词", () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      row(`r${i}`, "pack_a", "daily", `表情 ${i}`, "表情包 通用 模板 摸鱼 猫猫 划水"),
    );
    rows[11] = row("r11", "pack_a", "daily", "打工人崩溃加班", "表情包 通用 模板 加班 崩溃");
    const res = denoiseRowsKeywords(rows);
    // 前 12 行都带「通用/模板/表情包」，属于包内高频噪音，应从 keywords 视角剔除
    expect(res.packDropByPack["pack_a"]).toContain("通用");
    expect(res.packDropByPack["pack_a"]).toContain("模板");
    // 去噪后的检索仍能按独有特征词找到特定行
    const hits = searchRows(rows, "加班崩溃", 5);
    expect(hits.memes.some((m) => m.file_name === "r11.webp")).toBe(true);
  });

  test("口语黑话桥接：蚌埠住了/啊这/摆烂/爱你 都能映射到画面语境而非单一情绪桶", () => {
    expect(expandSynonyms("蚌埠住了")).toContain("笑死");
    expect(expandSynonyms("啊这")).toContain("无语");
    expect(expandSynonyms("摆烂")).toContain("躺平");
    expect(expandSynonyms("爱你")).toContain("比心");
    expect(synonymMapSize()).toBeGreaterThan(200);

    const rows = [
      row("a", "p1", "daily", "猫猫笑到捶地", "笑死 大笑 哈哈"),
      row("b", "p1", "confused", "狗狗一脸问号翻白眼", "无语 翻白眼 问号"),
      row("c", "p1", "sad", "哭泣流泪", "伤心 难过"),
    ];
    // 旧系统「蚌埠住了」不在标签表 → 完全无命中；现在池内应包含桥接的笑死候选且不含无关伤心图
    const bang = searchRows(rows, "蚌埠住了", 5);
    expect(bang.memes.length).toBeGreaterThan(0);
    expect(bang.memes.some((m) => m.path === "memes/daily/a.webp")).toBe(true);
    expect(bang.memes.every((m) => m.path !== "memes/sad/c.webp")).toBe(true);

    const aw = searchRows(rows, "啊这", 5);
    expect(aw.memes.some((m) => m.path === "memes/confused/b.webp")).toBe(true);
  });

  test("质量门信息完整：直接命中计数与分 token 得分可区分纯软回退噪音", () => {
    const rows = [
      row("a", "p1", "happy", "猫咪开心转圈", "开心 高兴 猫咪"),
      row("b", "p1", "daily", "一只无关的狗", "狗狗 吃饭"),
    ];
    const r = rankRowsLexical(rows, "开心 猫咪", 5);
    expect(r.hits[0]?.row.path).toBe("memes/happy/a.webp");
    expect(r.hits[0]?.directHits).toBeGreaterThan(0);
  });

  test("L3 曝光降权：刚发过的图得分低于同分未发图", () => {
    const tracker = new ExposureTracker({ windowSize: 32, recentDecay: 0.1, coldBoost: 1.2 });
    const sent = row("sent", "p1", "happy", "开心比心", "开心");
    const fresh = row("fresh", "p1", "happy", "开心比心", "开心");
    tracker.recordSent(sent);
    tracker.recordSent(sent);
    expect(tracker.getCount(sent)).toBe(2);
    const r = rankRowsLexical([sent, fresh], "开心", 5, { exposureTracker: tracker });
    expect(r.hits.length).toBe(2);
    expect(r.hits[0]?.row.path).toBe(fresh.path);
    expect(r.hits[0]!.score).toBeGreaterThan(r.hits[1]!.score);
  });

  test("跨图库多样性采样：maxPerPack 限制单库刷屏且不重复", () => {
    const pool = [
      ...Array.from({ length: 20 }, (_, i) => row(`a${i}`, "big_pack", "happy", "开心", "开心")),
      ...Array.from({ length: 5 }, (_, i) => row(`b${i}`, "small_pack", "happy", "开心", "开心")),
    ];
    const ranked = rankRowsLexical(pool, "开心", 30, { synonyms: false });
    const picked = sampleWithDiversity(ranked.pool, 6, { maxPerPack: 2, diversify: true, deterministic: true });
    expect(picked.length).toBe(6);
    const counts = new Map<string, number>();
    const paths = new Set<string>();
    for (const p of picked) {
      counts.set(p.packId, (counts.get(p.packId) || 0) + 1);
      paths.add(p.path);
    }
    // 未开跨库多样性时前 6 名全被 big_pack 占满；开启后 small_pack 至少拿到 2 个名额
    expect(counts.get("small_pack") || 0).toBeGreaterThanOrEqual(2);
    expect(paths.size).toBe(6);
  });
});
