/**
 * 人设列表缓存：按 mtime + 大小失效，改文件后下一次列表立刻反映，未变时复用解析结果。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { listPersonas, resetPersonaMetaCache, setActivePersona } from "../src/routes/persona";

let dataDir = "";
const previousDataDir = process.env.MAXMA_DATA_DIR;
const previousBundleDir = process.env.MAXMA_BUNDLE_DIR;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-persona-cache-"));
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = dataDir;
  fs.mkdirSync(path.join(dataDir, "config", "personas"), { recursive: true });
  resetPersonaMetaCache();
});

afterEach(() => {
  if (previousDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = previousDataDir;
  if (previousBundleDir === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = previousBundleDir;
  resetPersonaMetaCache();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("人设列表缓存", () => {
  test("重复调用返回一致结果", () => {
    fs.writeFileSync(path.join(dataDir, "config", "personas", "SOUL.md"), "# 饱饱\n\n温暖体贴\n", "utf8");
    const first = listPersonas();
    const second = listPersonas();
    expect(second).toEqual(first);
    expect(first[0]?.name).toBe("饱饱");
    expect(first[0]?.description).toBe("温暖体贴");
  });

  test("文件改动后缓存失效", () => {
    const file = path.join(dataDir, "config", "personas", "SOUL.md");
    fs.writeFileSync(file, "# 饱饱\n\n温暖体贴\n", "utf8");
    expect(listPersonas()[0]?.name).toBe("饱饱");

    fs.writeFileSync(file, "# 小满\n\n更安静一些的描述\n", "utf8");
    expect(listPersonas()[0]?.name).toBe("小满");
    expect(listPersonas()[0]?.description).toBe("更安静一些的描述");
  });

  test("活跃标记每次实时计算", () => {
    fs.writeFileSync(path.join(dataDir, "config", "personas", "SOUL.md"), "# 饱饱\n\n默认\n", "utf8");
    fs.writeFileSync(path.join(dataDir, "config", "personas", "SOUL.work.md"), "# 工作\n\n正式\n", "utf8");
    expect(listPersonas().find((p) => p.file === "SOUL.work.md")?.active).toBe(false);
    setActivePersona("SOUL.work.md");
    expect(listPersonas().find((p) => p.file === "SOUL.work.md")?.active).toBe(true);
  });
});
