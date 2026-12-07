/**
 * tests/extension-deps.test.ts — 依赖完整性校验（services/extension-deps.ts）。
 *
 * 这层的存在理由是一条实测出来的陷阱：
 *
 *   import { missing } from "not-bundled-lib";   // jiti 加载**不报错**
 *   export default function e(pi) {}             // 装的时候一切正常
 *
 * 只有真正读到 `missing` 才会抛 `Cannot find package`。而扩展常常在命令
 * 处理函数里才用到依赖 —— 「装的时候没问题、模型真调用时才炸」。
 *
 * 所以静态扫描是唯一能在安装时发现「依赖没随包」的手段。这里的用例锁住：
 * 扫描器认得各种 import 写法、认得宿主提供的虚拟模块、认得相对路径。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  describeDepProblems,
  findUnresolvedImports,
  readDeclaredDeps,
  scanExtensionImports,
  scanStaticImports,
  verifyDeclaredDeps,
} from "../src/services/extension-deps";

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-deps-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** 在临时目录里造一个扩展。 */
function makeExtension(files: Record<string, string>, pkg?: Record<string, unknown>): string {
  const dir = path.join(root, "ext");
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }
  if (pkg) fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg), "utf8");
  return dir;
}

describe("scanStaticImports", () => {
  test("认得具名 import", () => {
    expect(scanStaticImports(`import { a } from "pkg-a";`)).toEqual(["pkg-a"]);
  });

  test("认得默认 import 与命名空间 import", () => {
    expect(scanStaticImports(`import x from "pkg-b";`)).toEqual(["pkg-b"]);
    expect(scanStaticImports(`import * as y from "pkg-c";`)).toEqual(["pkg-c"]);
  });

  test("认得副作用 import（没有绑定）", () => {
    expect(scanStaticImports(`import "pkg-side-effect";`)).toEqual(["pkg-side-effect"]);
  });

  test("认得 export ... from", () => {
    expect(scanStaticImports(`export { z } from "pkg-d";`)).toEqual(["pkg-d"]);
    expect(scanStaticImports(`export * from "pkg-e";`)).toEqual(["pkg-e"]);
  });

  test("认得带子路径的说明符", () => {
    expect(scanStaticImports(`import { x } from "pkg-f/sub/path";`)).toEqual(["pkg-f/sub/path"]);
  });

  test("多行 import 也能扫到", () => {
    const src = `import {\n  a,\n  b,\n} from "pkg-multi";`;
    expect(scanStaticImports(src)).toEqual(["pkg-multi"]);
  });

  test("重复说明符只出现一次", () => {
    const src = `import "pkg-dup";\nimport { x } from "pkg-dup";`;
    expect(scanStaticImports(src)).toEqual(["pkg-dup"]);
  });
});

describe("findUnresolvedImports", () => {
  test("import 了不存在的包 → 报出来（这正是 jiti 不报的那个）", () => {
    const dir = makeExtension({ "index.ts": `import { missing } from "not-bundled-lib";\nexport default () => {};` });
    expect(findUnresolvedImports(dir)).toEqual(["not-bundled-lib"]);
  });

  test("node_modules 里有 → 不报", () => {
    const dir = makeExtension({
      "index.ts": `import { hello } from "tiny-dep";\nexport default () => {};`,
      "node_modules/tiny-dep/package.json": JSON.stringify({ name: "tiny-dep", version: "1.0.0" }),
    });
    expect(findUnresolvedImports(dir)).toEqual([]);
  });

  test("宿主提供的虚拟模块不算依赖", () => {
    const dir = makeExtension({
      "index.ts": `import { defineTool } from "@earendil-works/pi-coding-agent";\nimport { Type } from "typebox";\nexport default () => {};`,
    });
    expect(findUnresolvedImports(dir)).toEqual([]);
  });

  test("相对路径与 node: 内置不算依赖", () => {
    const dir = makeExtension({
      "index.ts": `import "./local";\nimport { readFileSync } from "node:fs";\nimport "../up";\nexport default () => {};`,
    });
    expect(findUnresolvedImports(dir)).toEqual([]);
  });

  test("作用域包按两级目录判断", () => {
    const withScope = makeExtension({
      "index.ts": `import x from "@scope/pkg";\nexport default () => {};`,
      "node_modules/@scope/pkg/package.json": JSON.stringify({ name: "@scope/pkg" }),
    });
    expect(findUnresolvedImports(withScope)).toEqual([]);

    fs.rmSync(path.join(withScope, "node_modules"), { recursive: true, force: true });
    expect(findUnresolvedImports(withScope)).toEqual(["@scope/pkg"]);
  });

  test("子路径 import 只按包名判断", () => {
    const dir = makeExtension({
      "index.ts": `import { a } from "some-lib/deep/path";\nexport default () => {};`,
      "node_modules/some-lib/package.json": JSON.stringify({ name: "some-lib" }),
    });
    expect(findUnresolvedImports(dir)).toEqual([]);
  });

  test("多个缺失包按字母序返回", () => {
    const dir = makeExtension({
      "index.ts": `import "zzz-lib";\nimport "aaa-lib";\nexport default () => {};`,
    });
    expect(findUnresolvedImports(dir)).toEqual(["aaa-lib", "zzz-lib"]);
  });

  test("不递归进 node_modules 里扫（那是传递依赖的事）", () => {
    const dir = makeExtension({
      "index.ts": `export default () => {};`,
      "node_modules/a/package.json": JSON.stringify({ name: "a" }),
      "node_modules/a/index.js": `require("missing-transitive");`,
    });
    expect(findUnresolvedImports(dir)).toEqual([]);
  });
});

describe("verifyDeclaredDeps", () => {
  test("声明的依赖都在 → 无问题", () => {
    const dir = makeExtension(
      { "index.ts": "export default () => {};", "node_modules/tiny-dep/package.json": "{}" },
      { name: "e", version: "1.0.0", dependencies: { "tiny-dep": "^1.0.0" } },
    );
    const result = verifyDeclaredDeps(dir);
    expect(result.missing).toEqual([]);
    expect(result.broken).toEqual([]);
    expect(describeDepProblems(result)).toEqual([]);
  });

  test("声明了但没带 → missing", () => {
    const dir = makeExtension({ "index.ts": "export default () => {};" }, {
      name: "e",
      dependencies: { "absent-lib": "^1.0.0" },
    });
    const result = verifyDeclaredDeps(dir);
    expect(result.missing).toEqual(["absent-lib"]);
    expect(describeDepProblems(result)[0]).toContain("absent-lib");
  });

  test("目录在但没有 package.json → broken", () => {
    const dir = makeExtension(
      { "index.ts": "x", "node_modules/half-baked/README.md": "no manifest" },
      { name: "e", dependencies: { "half-baked": "^1.0.0" } },
    );
    const result = verifyDeclaredDeps(dir);
    expect(result.broken).toEqual(["half-baked"]);
    expect(describeDepProblems(result)[0]).toContain("损坏");
  });

  test("只认 dependencies，devDependencies 不要求随包", () => {
    const dir = makeExtension({ "index.ts": "x" }, {
      name: "e",
      dependencies: {},
      devDependencies: { "test-only": "^1.0.0" },
    });
    expect(verifyDeclaredDeps(dir).missing).toEqual([]);
  });

  test("没有 package.json 时不报错（空声明）", () => {
    const dir = makeExtension({ "index.ts": "x" });
    expect(readDeclaredDeps(dir)).toEqual({ dependencies: {}, peers: {} });
    expect(verifyDeclaredDeps(dir).missing).toEqual([]);
  });

  test("坏的 package.json 按空声明处理，不抛异常", () => {
    const dir = makeExtension({ "index.ts": "x", "package.json": "{ not json" });
    expect(() => readDeclaredDeps(dir)).not.toThrow();
    expect(readDeclaredDeps(dir).dependencies).toEqual({});
  });

  test("peerDependencies 不算必须随包", () => {
    const dir = makeExtension({ "index.ts": "x" }, {
      name: "e",
      peerDependencies: { "host-provided": "^1.0.0" },
    });
    expect(verifyDeclaredDeps(dir).missing).toEqual([]);
  });
});

/**
 * 动态 import 扫描。
 *
 * 背景：静态 import 能被现有正则抓到，但 `import("x")` / `require("x")` /
 * 模板字符串这些形态原先全部漏掉——一个扩展只要用动态 import 就能绕过
 * 「依赖没随包」的校验。
 *
 * 三类必须分开处理：
 *   字面量参数      → 当作依赖校验（能判定）
 *   含 ${} 的模板   → **无法判定**，如实报告为盲区
 *   非字面量参数    → 同上
 */
describe("动态 import 扫描", () => {
  test("import(\"x\") 被当作依赖", () => {
    expect(scanStaticImports(`const m = await import("dyn-a");`)).toEqual(["dyn-a"]);
  });

  test("require(\"x\") 被当作依赖", () => {
    expect(scanStaticImports(`const m = require("dyn-b");`)).toEqual(["dyn-b"]);
  });

  test("纯字面量模板 import(`x`) 被当作依赖", () => {
    expect(scanStaticImports("const m = await import(`dyn-c`);")).toEqual(["dyn-c"]);
  });

  test("动态 import 的缺失包会被 findUnresolvedImports 抓到", () => {
    const dir = makeExtension({
      "index.ts": `export default async function e() { await import("dyn-missing"); }`,
    });
    expect(findUnresolvedImports(dir)).toEqual(["dyn-missing"]);
  });

  test("动态 require 的缺失包也会被抓到", () => {
    const dir = makeExtension({
      "index.ts": `export default function e() { return require("req-missing"); }`,
    });
    expect(findUnresolvedImports(dir)).toEqual(["req-missing"]);
  });

  test("动态 import 的包在 node_modules 里 → 不报", () => {
    const dir = makeExtension({
      "index.ts": `export default async function e() { await import("dyn-ok"); }`,
      "node_modules/dyn-ok/package.json": JSON.stringify({ name: "dyn-ok" }),
    });
    expect(findUnresolvedImports(dir)).toEqual([]);
  });

  test("含 ${} 的模板 import 报为盲区，不当成包名", () => {
    const dir = makeExtension({
      "index.ts": "export default async function e(n) { await import(`pkg-${n}`); }",
    });
    // 不能把 "pkg-${n}" 当依赖（那不是真实包名）
    expect(findUnresolvedImports(dir)).toEqual([]);
    const scan = scanExtensionImports(dir);
    expect(scan.unresolvable).toHaveLength(1);
    expect(scan.unresolvable[0]!.kind).toBe("template");
    expect(scan.unresolvable[0]!.expression).toContain("pkg-");
  });

  test("非字面量 import(variable) 报为盲区", () => {
    const dir = makeExtension({
      "index.ts": `export default async function e(name) { await import(name); }`,
    });
    const scan = scanExtensionImports(dir);
    expect(scan.unresolvable).toHaveLength(1);
    expect(scan.unresolvable[0]!.kind).toBe("non-literal");
    expect(scan.unresolvable[0]!.expression).toBe("import(name)");
  });

  test("require(expr) 也报为盲区", () => {
    const dir = makeExtension({
      "index.ts": `export default function e() { return require(getPath()); }`,
    });
    const scan = scanExtensionImports(dir);
    expect(scan.unresolvable).toHaveLength(1);
    expect(scan.unresolvable[0]!.kind).toBe("non-literal");
  });

  test("同一个盲区写法在多处出现只报一次", () => {
    const dir = makeExtension({
      "index.ts": `export default async function e(n) { await import(n); await import(n); }`,
    });
    const scan = scanExtensionImports(dir);
    expect(scan.unresolvable.filter((x) => x.expression === "import(n)")).toHaveLength(1);
  });

  test("模板里含 ${} 不会被算成缺失依赖（避免误报）", () => {
    const dir = makeExtension({
      "index.ts": "export default async function e(x) { await import(`@scope/${x}`); }",
    });
    // 关键：不产生 "unresolved"，否则安装会被误判失败
    expect(scanExtensionImports(dir).unresolved).toEqual([]);
  });

  test("动态 import 相对路径不算依赖", () => {
    const dir = makeExtension({
      "index.ts": `export default async function e() { await import("./local.js"); }`,
    });
    expect(scanExtensionImports(dir).unresolved).toEqual([]);
  });

  test("动态 import node: 内置不算依赖", () => {
    const dir = makeExtension({
      "index.ts": `export default async function e() { await import("node:fs"); }`,
    });
    expect(scanExtensionImports(dir).unresolved).toEqual([]);
  });

  test("动态 import 宿主虚拟模块不算依赖", () => {
    const dir = makeExtension({
      "index.ts": `export default async function e() { await import("@earendil-works/pi-coding-agent"); }`,
    });
    expect(scanExtensionImports(dir).unresolved).toEqual([]);
  });
});
