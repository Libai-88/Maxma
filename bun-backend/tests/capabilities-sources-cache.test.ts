/**
 * 能力清单缓存：5s TTL 内复用同一结果，reset 后重新扫描。
 * 真机问题是每次打开能力页都对约 10 个路径做 existsSync + statSync 两次系统调用。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { getConfigSources, resetConfigSourcesCache } from "../src/routes/capabilities";

let dataDir = "";
let otherDir = "";
const previousDataDir = process.env.MAXMA_DATA_DIR;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-caps-"));
  otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-caps-other-"));
  process.env.MAXMA_DATA_DIR = dataDir;
  resetConfigSourcesCache();
});

afterEach(() => {
  if (previousDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = previousDataDir;
  resetConfigSourcesCache();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(otherDir, { recursive: true, force: true });
});

function sourceExists(result: Record<string, unknown>, name: string): boolean {
  const sources = (result.sources as Array<{ name: string; exists: boolean }>) ?? [];
  return sources.find((item) => item.name === name)?.exists ?? false;
}

describe("能力清单缓存", () => {
  test("TTL 内返回同一对象，不重复扫描", () => {
    const first = getConfigSources();
    const second = getConfigSources();
    expect(second).toBe(first);
  });

  test("新建配置文件不会绕过缓存，reset 后立即生效", () => {
    const first = getConfigSources();
    expect(sourceExists(first, "Maxma 设置覆盖")).toBe(false);

    fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "api", "data", "settings_overrides.json"), "{}", "utf8");

    expect(getConfigSources()).toBe(first);
    resetConfigSourcesCache();
    const refreshed = getConfigSources();
    expect(refreshed).not.toBe(first);
    expect(sourceExists(refreshed, "Maxma 设置覆盖")).toBe(true);
  });

  test("数据根变化会换签名重新扫描", () => {
    const first = getConfigSources();
    process.env.MAXMA_DATA_DIR = otherDir;
    const second = getConfigSources();
    expect(second).not.toBe(first);
  });
});
