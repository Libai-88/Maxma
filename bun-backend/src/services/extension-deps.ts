/**
 * services/extension-deps.ts — 扩展依赖的声明校验与完整性检查。
 *
 * ## 为什么是「校验」而不是「安装」
 *
 * 扩展市场用签名控制来源。如果 Maxma 在安装时自己去拉依赖树，那棵树**不在
 * 签名范围内**——等于绕过整个市场机制。所以依赖必须由作者带进包里，
 * 我们在三个点检查它是否齐全：
 *
 *   1. **打包时**（`scripts/sign-extension-index.mjs`）：声明的依赖不在
 *      `node_modules` 里 → 拒绝打包。作者自己发现问题，不是用户。
 *   2. **安装后**（本模块 `verifyDeclaredDeps`）：静态核对依赖目录存在。
 *   3. **加载后**（路由层调 `probeExtensionsSnapshot`）：真跑一次 import，
 *      缺依赖会进 `errors[]`。这一条最关键——静态查不出动态 `require`。
 *
 * ## 天然隔离，不做提升
 *
 * 每个扩展有**自己的** `node_modules`（`<ext>/node_modules`）。这是 Node 的
 * 默认解析语义：从扩展目录向上找 `node_modules`。不做全局提升，不解析版本
 * 冲突——两个扩展要不同版本的同一个包，各带各的就行。发明一套提升算法只会
 * 制造我们无法解释的失败。
 *
 * ## 只认 `dependencies`，不认 `devDependencies`
 *
 * 扩展是运行时代码，`devDependencies` 不该进包。如果作者把运行时依赖写进
 * `devDependencies`，打包时会被当成「未声明」而漏掉——这是作者的错误，
 * 但检查会把它暴露出来（见 `verifyDeclaredDeps` 的 missing 列表）。
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface DeclaredDeps {
  /** `dependencies` 里的包名 → 版本范围。 */
  dependencies: Record<string, string>;
  /** `peerDependencies`：由宿主提供，不该要求随包分发。 */
  peers: Record<string, string>;
}

export interface DepCheckResult {
  /** 声明了但目录里找不到的包。 */
  missing: string[];
  /** 找到了但 `package.json` 读不出来的包（损坏或结构异常）。 */
  broken: string[];
  /** 实际存在的依赖包数量（含传递依赖）。 */
  present: number;
}

/** 从扩展目录读 `package.json` 的依赖声明。缺文件或坏 JSON 返回空。 */
export function readDeclaredDeps(extensionDir: string): DeclaredDeps {
  const pkgPath = path.join(extensionDir, "package.json");
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  } catch {
    return { dependencies: {}, peers: {} };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { dependencies: {}, peers: {} };
  const record = raw as Record<string, unknown>;
  const pick = (key: string): Record<string, string> => {
    const value = record[key];
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Record<string, string> = {};
    for (const [name, range] of Object.entries(value)) {
      if (typeof range === "string") out[name] = range;
    }
    return out;
  };
  return { dependencies: pick("dependencies"), peers: pick("peerDependencies") };
}

/**
 * 核对声明为 `dependencies` 的包是否真的在扩展的 `node_modules` 里。
 *
 * **只看直接依赖**：传递依赖由各自的 `package.json` 自己声明，逐个递归会把
 * 这个函数变成半个包管理器，而我们只需要回答「作者有没有漏带东西」。
 * 传递依赖缺失会在真加载时暴露（`probeExtensionsSnapshot` 的 errors）。
 */
export function verifyDeclaredDeps(extensionDir: string): DepCheckResult {
  const { dependencies } = readDeclaredDeps(extensionDir);
  const nodeModules = path.join(extensionDir, "node_modules");
  const missing: string[] = [];
  const broken: string[] = [];
  let present = 0;

  for (const name of Object.keys(dependencies)) {
    // 作用域包（`@scope/name`）在 node_modules 下是两级目录。
    const pkgDir = path.join(nodeModules, ...name.split("/"));
    if (!fs.existsSync(pkgDir)) {
      missing.push(name);
      continue;
    }
    // 目录在还不够：没有 package.json 或读不出来，说明包是坏的。
    const manifest = path.join(pkgDir, "package.json");
    try {
      const parsed = JSON.parse(fs.readFileSync(manifest, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object") broken.push(name);
      else present++;
    } catch {
      broken.push(name);
    }
  }

  // 顺带数一下实际有多少包（含传递依赖），给界面一个规模感。
  try {
    for (const entry of fs.readdirSync(nodeModules, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith("@")) {
        for (const scoped of fs.readdirSync(path.join(nodeModules, entry.name), { withFileTypes: true })) {
          if (scoped.isDirectory()) present++;
        }
      } else if (entry.name !== ".bin") {
        present++;
      }
    }
  } catch {
    /* 没有 node_modules 目录：present 保持直接依赖的计数 */
  }

  return { missing, broken, present };
}

/** 人读的错误摘要；空数组表示齐全。 */
export function describeDepProblems(result: DepCheckResult): string[] {
  const problems: string[] = [];
  if (result.missing.length > 0) {
    problems.push(`缺少依赖：${result.missing.join("、")}（作者需要在扩展目录里一并带上 node_modules）`);
  }
  if (result.broken.length > 0) {
    problems.push(`依赖包损坏（缺少或无法解析 package.json）：${result.broken.join("、")}`);
  }
  return problems;
}

// ─────────────────────────────────────────────────────────────
// 静态 import 扫描
// ─────────────────────────────────────────────────────────────

/**
 * 从源码里提取静态 `import` / `export ... from` 的模块说明符。
 *
 * ## 为什么必须有这一层
 *
 * 实测：jiti 对**未使用**的缺失 import 完全不报错——
 *
 *   import { missing } from "not-bundled-lib";   // 不报错
 *   export default function e(pi) {}             // 加载成功
 *
 * 只有真正读到 `missing`（`typeof missing`、调用它）才会抛
 * `Cannot find package`。而扩展常常在某个命令处理函数里才用到依赖，
 * 于是「装的时候没问题、模型真调用时才炸」——用户看到的是随机失败。
 *
 * 所以静态扫描是唯一能在**安装时**发现「依赖没随包」的手段。
 * 它不是完美的（动态 `import()` 与 `require` 扫不到），但覆盖了绝大多数写法，
 * 且宁可为「声明了但没带」报错，也不让它在运行时才爆。
 */
export function scanStaticImports(source: string): string[] {
  const specs = new Set<string>();

  // 1) 静态 import / export ... from
  const patterns = [
    /(?:^|[\s;])import\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g,
    /(?:^|[\s;])export\s+[^'"]*?\sfrom\s+['"]([^'"]+)['"]/g,
  ];
  for (const re of patterns) {
    for (const match of source.matchAll(re)) {
      const spec = match[1];
      if (spec) specs.add(spec);
    }
  }

  // 2) 动态 import("x") / require("x") —— 字面量参数才算静态可判定。
  //    反引号也收，但只收不含 ${} 的（纯字面量模板）。
  const dynamicRe = /\b(?:import|require)\s*\(\s*(['"`])([^'"`$]*)\1\s*\)/g;
  for (const match of source.matchAll(dynamicRe)) {
    const spec = match[2];
    if (spec) specs.add(spec);
  }

  return [...specs];
}

/** 动态 import 里**无法静态判定**的用法（供报告，不是依赖错误）。 */
export interface UnresolvableDynamicImport {
  /** 源码片段：`import(\`pkg-${x}\`)` 或 `require(computed)`。 */
  expression: string;
  /** `template` = 模板里含变量；`non-literal` = 参数根本不是字面量。 */
  kind: "template" | "non-literal";
}

/**
 * 找出无法静态判定的动态 import。
 *
 * 为什么要单独列出来而不是忽略：`import(\`@scope/${name}\`)` 这种写法在
 * 打包时无法知道要带哪个包，装完也校验不了。**静默跳过等于给了一个假保证**——
 * 用户以为校验过了，其实这一处从没被检查过。所以把它如实报给界面。
 *
 * 注意这些**不是错误**：合法的扩展完全可以用运行时变量决定加载什么。
 * 它们只是「校验的已知盲区」，让人知道边界在哪。
 */
export function findUnresolvableDynamicImports(source: string): UnresolvableDynamicImport[] {
  const found: UnresolvableDynamicImport[] = [];

  // 模板字符串里含 ${} 的
  const templateRe = /\b(?:import|require)\s*\(\s*`([^`]*\$\{[^`]*)`\s*\)/g;
  for (const match of source.matchAll(templateRe)) {
    found.push({ expression: `import(\`${match[1]}\`)`, kind: "template" });
  }

  // 参数不是字符串/模板字面量（变量、表达式、拼接）
  const nonLiteralRe = /\b(?:import|require)\s*\(\s*(?!['"`])([^)]*)\)/g;
  for (const match of source.matchAll(nonLiteralRe)) {
    const arg = match[1]!.trim();
    // 排除已经被上面模板分支收走的（反引号开头的不在这里出现，但保险）
    if (!arg || arg.startsWith("`")) continue;
    found.push({ expression: `import(${arg})`, kind: "non-literal" });
  }

  return found;
}

/** 是否是相对/绝对路径（这类由文件系统解析，不是包依赖）。 */
function isPathSpecifier(spec: string): boolean {
  return spec.startsWith(".") || spec.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(spec);
}

/**
 * 宿主的虚拟模块：pi 用 `virtualModules` 把它们映射到内置实现
 * （见 pi 的 `core/extensions/virtual-modules.js`）。扩展 import 这些不算
 * 「依赖」，因为它们由 pi 自己提供。
 */
const HOST_PROVIDED = new Set([
  "typebox",
  "typebox/compile",
  "typebox/value",
  "@sinclair/typebox",
  "@sinclair/typebox/compile",
  "@sinclair/typebox/value",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-tui",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-ai/compat",
  "@earendil-works/pi-ai/models",
  "@earendil-works/pi-ai/oauth",
  "@earendil-works/pi-ai/providers/all",
  "@earendil-works/pi-coding-agent",
  "@mariozechner/pi-agent-core",
  "@mariozechner/pi-tui",
  "@mariozechner/pi-ai",
  "@mariozechner/pi-ai/compat",
  "@mariozechner/pi-ai/models",
  "@mariozechner/pi-ai/oauth",
  "@mariozechner/pi-ai/providers/all",
  "@mariozechner/pi-coding-agent",
]);

/** 从说明符取包名（`@scope/pkg/sub` → `@scope/pkg`，`pkg/sub` → `pkg`）。 */
function packageNameOf(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/**
 * 扫描扩展目录下所有源码文件，找出「import 了但既不是宿主提供、也不在
 * `node_modules` 里」的包。
 *
 * 只看一层（`index.ts` + 同目录其它 `.ts`），不递归进 `node_modules`——
 * 传递依赖的缺失由它自己的 `package.json` 负责，我们只回答
 * 「作者有没有把顶层依赖带全」。
 */
export function findUnresolvedImports(extensionDir: string): string[] {
  return scanExtensionImports(extensionDir).unresolved;
}

/** 一次扫描的完整结果：缺失的包 + 无法判定的动态用法。 */
export interface ImportScanResult {
  /** import 了但既非宿主提供、也不在 node_modules 里的包。 */
  unresolved: string[];
  /** 无法静态判定的动态 import（不是错误，是校验盲区）。 */
  unresolvable: UnresolvableDynamicImport[];
}

/**
 * 扫描扩展目录，同时给出「缺失的包」与「无法判定的动态用法」。
 *
 * 两者必须一起返回：只报缺失会让人以为「没报就说明依赖都齐了」，
 * 而动态用法那部分其实从没被检查过。
 */
export function scanExtensionImports(extensionDir: string): ImportScanResult {
  const nodeModules = path.join(extensionDir, "node_modules");
  const unresolved = new Set<string>();
  const unresolvable: UnresolvableDynamicImport[] = [];

  let files: string[] = [];
  const skippedDirs = new Set(["node_modules", ".git", "dist", "build", ".cache"]);
  const collect = (dir: string): string[] => {
    const collected: string[] = [];
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return collected;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skippedDirs.has(entry.name)) collected.push(...collect(full));
      } else if (entry.isFile() && /\.(ts|js|mts|mjs|cjs|tsx|jsx)$/.test(entry.name)) {
        collected.push(full);
      }
    }
    return collected;
  };
  files = collect(extensionDir);

  for (const file of files) {
    let source: string;
    try {
      source = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const spec of scanStaticImports(source)) {
      if (isPathSpecifier(spec) || spec.startsWith("node:")) continue;
      if (HOST_PROVIDED.has(spec)) continue;
      const pkg = packageNameOf(spec);
      if (HOST_PROVIDED.has(pkg)) continue;
      if (!fs.existsSync(path.join(nodeModules, ...pkg.split("/")))) unresolved.add(pkg);
    }
    for (const item of findUnresolvableDynamicImports(source)) {
      // 同一写法在多处出现只报一次。
      if (!unresolvable.some((x) => x.expression === item.expression)) unresolvable.push(item);
    }
  }

  return { unresolved: [...unresolved].sort(), unresolvable };
}
