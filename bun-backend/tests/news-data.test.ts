import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

// 这份 YAML 是用户可见「更新动态」的唯一数据源，且**整份文件是一个 YAML 文档**：
// 任何一条的引号没闭合，Bun.YAML.parse 会整体抛错，loadNews() 捕获后返回 []，
// 表现是「更新动态空白」，而 health/auth 全部正常 —— 2026-12-25 的 Build Verify
// 就是以 `news count too low: expected >= 45, got 0` 红在这里（新增条目结尾误写成 `")`）。
// 所以这里直接对仓库内的真实文件做结构断言，而不是只测 fixture。
const repoRoot = path.resolve(import.meta.dir, "..", "..");
const newsFile = path.join(repoRoot, "api", "data", "news.yaml");

describe("api/data/news.yaml 真实数据完整性", () => {
  test("整份文件可解析，且每条字段齐全（单条坏引用会让全部条目消失）", () => {
    const parsed = Bun.YAML.parse(fs.readFileSync(newsFile, "utf8")) as { news?: unknown };
    expect(Array.isArray(parsed.news)).toBe(true);
    const items = parsed.news as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThanOrEqual(45);

    for (const item of items) {
      expect(typeof item.id).toBe("string");
      expect(typeof item.title).toBe("string");
      expect(typeof item.description).toBe("string");
      expect(typeof item.type).toBe("string");
      expect(String(item.date)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // 历史条目允许 version 为空串（早期条目未带版本号），但只要有值就必须是 vX.Y.Z
      expect(String(item.version)).toMatch(/^(v\d+\.\d+\.\d+)?$/);
      expect(Array.isArray(item.tags)).toBe(true);
    }
  });

  test("id 不重复", () => {
    const parsed = Bun.YAML.parse(fs.readFileSync(newsFile, "utf8")) as { news: Array<{ id: string }> };
    const ids = parsed.news.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
