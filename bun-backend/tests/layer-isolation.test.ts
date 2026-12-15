/**
 * tests/layer-isolation.test.ts — 三层（web / backend / sidecar）解耦的回归锁。
 *
 * ## 为什么需要
 *
 * "前后端完全解耦"这句话在源码里可以悄悄失效而不被任何现有测试发现：
 * 一个 `import type { X } from '../../../bun-sidecar/...'` 能让 `tsc` 全绿、
 * 测试全过，却把前端编译单元钉死在 kernel 的源码形状上——kernel 一改名，
 * 前端跟着炸，而这条边界的本意是"前端只认 Maxma REST/WS 契约"。
 *
 * 现有守卫只覆盖了一半：`engine-boundary.test.ts` 断言 `web/src` 不 import
 * `@earendil-works/*`（不认引擎），但没有断言**不 import `bun-backend` / `bun-sidecar`
 * 源码**。这里把三条边界一次锁死，并顺带锁住"引擎必须外置"（一键换引擎的前提）。
 *
 * ## 判据
 *
 * 1. `web/src`、`web/tests` 不许 import `bun-backend` / `bun-sidecar` / `bun-shared` 源码。
 *    前端跨层只走 HTTP（`/api`）与 WS，源码级 import 一律算耦合。
 * 2. `bun-sidecar` 不许 import `bun-backend` 源码（引擎适配层不许反向依赖 HTTP 层）。
 * 3. 前端配置必须保持同源相对路径（`getApiBase()` 返回 `/api`），不许写死 host：
 *    写死 host 会让"后端换端口/换机器"变成前端改动，那就不是解耦。
 * 4. 引擎根包必须在 `build-server.mjs` 的 external 根清单里（`ENGINE_ROOTS`），
 *    且 `server.js` 里引擎是 `import` 而不是内联——内联了，升级 pi 就得重打产物。
 */

import { describe, expect, test } from "bun:test";

import * as fs from "node:fs";
import * as path from "node:path";

const REPO = path.resolve(import.meta.dir, "../..");

/** 递归收集 .ts/.tsx（跳过 node_modules / dist / .git）。 */
function tsFiles(dirRel: string): string[] {
  const abs = path.join(REPO, dirRel);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (["node_modules", "dist", ".git"].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
    }
  };
  walk(abs);
  return out;
}

/**
 * 真实 import 语句里指向某前缀的（含 `import type` 与动态 `import()`）。
 * 只看 import 语句，避免被注释里"与 bun-sidecar/... 对账"这类说明骗到。
 */
function filesImporting(prefixes: string[], dirRels: string[]): string[] {
  const hits: string[] = [];
  for (const dir of dirRels) {
    for (const file of tsFiles(dir)) {
      const src = fs.readFileSync(file, "utf8");
      for (const prefix of prefixes) {
        // from "…prefix…" / import("…prefix…") / require("…prefix…")
        const re = new RegExp(`(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*)["'][^"']*${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
        if (re.test(src)) {
          hits.push(path.relative(REPO, file).replace(/\\/g, "/"));
          break;
        }
      }
    }
  }
  return hits;
}

describe("三层解耦：web / backend / sidecar", () => {
  test("前端不许 import 后端或引擎适配层源码（跨层只走 REST/WS）", () => {
    const hits = filesImporting(["bun-backend/", "bun-sidecar/", "bun-shared/"], [
      "web/src",
      "web/tests",
    ]);
    expect(
      hits,
      "前端出现对后端源码的 import——这会把它钉死在后端内部形状上，" +
        "应改为走 /api 或 WS 契约：\n  " + hits.join("\n  "),
    ).toEqual([]);
  });

  test("引擎适配层不许反向 import 后端源码", () => {
    const hits = filesImporting(["bun-backend/"], ["bun-sidecar/src"]);
    expect(
      hits,
      "bun-sidecar 反向依赖了 bun-backend，分层被打破：\n  " + hits.join("\n  "),
    ).toEqual([]);
  });

  test("前端 API/WS 基址必须是同源相对路径，不许写死 host", () => {
    const env = fs.readFileSync(path.join(REPO, "web/src/utils/env.ts"), "utf8");
    // getApiBase 必须返回 '/api'，不许出现 http:// 或 :port 的硬编码。
    // 先剥掉 CR，避免 Windows 换行让 [^;]+ 的边界断言错位。
    const flat = env.replace(/\r/g, "");
    const apiBase = flat.match(/export function getApiBase\(\): string \{([\s\S]*?)\n\}/);
    expect(apiBase, "找不到 getApiBase 的定义").toBeTruthy();
    const body = apiBase![1] ?? "";
    expect(body, `getApiBase 返回了 ${body.trim()}，应为 '/api' 同源相对路径`).toContain("'/api'");
    expect(body, "getApiBase 不许写死 host/端口").not.toMatch(/https?:|localhost|:\d{2,}/);
    // WS 基址必须从 location 派生
    const wsBase = flat.match(/export function getWsBase\(\): string \{([\s\S]*?)\n\}/);
    expect(wsBase, "找不到 getWsBase 的定义").toBeTruthy();
    expect(wsBase![1], "getWsBase 必须从 window.location 派生").toContain("window.location.host");
  });
});

describe("引擎外置（一键换引擎的前提）", () => {
  test("build-server.mjs 把引擎根包列入 external 根清单", () => {
    const build = fs.readFileSync(path.join(REPO, "bun-backend/build-server.mjs"), "utf8");
    expect(build, "缺少 ENGINE_ROOTS —— 引擎会被内联进 server.js").toContain("ENGINE_ROOTS");
    const rootsBlock = build.match(/const ENGINE_ROOTS = \[([\s\S]*?)\];/);
    expect(rootsBlock, "找不到 ENGINE_ROOTS 的定义").toBeTruthy();
    expect(rootsBlock![1], "ENGINE_ROOTS 里没有 pi-coding-agent").toContain(
      "@earendil-works/pi-coding-agent",
    );
    // 闭包求值必须真的用上它
    expect(build).toMatch(/dependencyClosure\(\s*\[\.\.\.PLUGIN_ROOTS,\s*\.\.\.ENGINE_ROOTS\]/);
  });

  test("有换引擎脚本，且它只替换外置引擎目录", () => {
    const swapPath = path.join(REPO, "scripts/swap-engine.mjs");
    expect(fs.existsSync(swapPath), "缺少 scripts/swap-engine.mjs").toBe(true);
    const swap = fs.readFileSync(swapPath, "utf8");
    expect(swap).toContain("@earendil-works");
    expect(swap).toContain('const destScope = path.join(target, "node_modules", ENGINE_SCOPE)');
    expect(swap).not.toMatch(/writeFileSync|Bun\.write/);
    // 必须带失败回滚
    expect(swap).toContain("restore");
  });
});
