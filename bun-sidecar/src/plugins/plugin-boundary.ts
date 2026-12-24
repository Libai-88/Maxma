/**
 * 插件静态导入边界检查（R20）。
 *
 * 外部插件只允许依赖三类东西：运行时内置模块、公开 SDK 子路径（`maxma-sidecar/v1*`）、
 * 以及插件自己目录内的文件与清单里声明过的依赖。其余一律判 `PLUGIN_IMPORT_FORBIDDEN`：
 *   - 相对路径跳出插件目录（含读取兄弟插件私有文件）；
 *   - 指向宿主仓库源码的绝对路径；
 *   - `maxma-sidecar/src/...` 这类深路径内部模块；
 *   - 清单未声明的第三方包、`http(s):`/`data:` 等 URL 导入。
 *
 * 检查是纯静态的：先按等长方式抹掉注释（保留换行，行号与原文一致），再抽取
 * import/export/require 的说明符，落在字符串字面量内的文本不参与判定。
 * 边界依赖字符串字面量解析而非完整 AST，目的是零依赖、能在加载与 `plugin new/check`
 * 里同源复用。
 */

import * as fs from "node:fs";
import { builtinModules } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import type { MaxmaPluginManifest } from "./plugin-contract";

export type PluginSdkStrictMode = "off" | "shadow" | "on";

/**
 * 边界严格度三态：`MAXMA_PLUGIN_SDK_STRICT`（默认 `shadow`）。
 *   off    应急回滚：完全按旧方式加载，不做边界/权限检查。
 *   shadow 默认：照常加载，问题记入插件诊断（不阻断）。
 *   on     硬校验：有越界导入或目录权限违规即拒绝加载该插件。
 */
export function pluginSdkStrictMode(): PluginSdkStrictMode {
  const raw = (process.env.MAXMA_PLUGIN_SDK_STRICT ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "0" || raw === "false") return "off";
  if (raw === "on" || raw === "1" || raw === "true") return "on";
  return "shadow";
}

export interface PluginCheckIssue {
  code: "PLUGIN_IMPORT_FORBIDDEN" | "PLUGIN_DIR_WRITABLE" | "PLUGIN_MANIFEST_INVALID" | "PLUGIN_API_INCOMPATIBLE";
  message: string;
  file?: string;
}

export interface PluginImportBoundaryOptions {
  /** 插件入口（相对插件目录）；目录内文件本来都会被扫描，这里用于保证入口一定被覆盖。 */
  entry?: string;
  /** 插件清单：其 `dependencies` 是允许的裸包名白名单。 */
  manifest?: Partial<MaxmaPluginManifest> | null;
  allowedDependencies?: string[];
  /** 公开 SDK 包名，默认 `maxma-sidecar`。 */
  sdkPackage?: string;
}

const SDK_SUBPATHS = new Set(["/v1", "/v1/runtime", "/v1/testing"]);
const SOURCE_EXT_RE = /\.(ts|mjs|cjs|js)$/;
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

const BUILTIN_NAMES = new Set<string>([...builtinModules, "bun"]);

const SPECIFIER_PATTERNS: RegExp[] = [
  /\bfrom\s*(['"])([^'"]+)\1/g,
  /\bimport\s*(['"])([^'"]+)\1/g,
  /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g,
  /\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g,
];

interface StrippedSource {
  text: string;
  /** 字符串/模板字面量区间（闭区间外的半开区间），命中区间内的正则结果不算导入。 */
  literals: Array<[number, number]>;
}

/** 抹掉注释（等长替换、保留换行），并记录字符串字面量区间。 */
export function stripSourceComments(source: string): StrippedSource {
  const chars = source.split("");
  const literals: Array<[number, number]> = [];
  const length = source.length;
  let i = 0;
  while (i < length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < length && source[i] !== "\n") {
        chars[i] = " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] !== "\n") chars[i] = " ";
        i += 1;
      }
      if (i < length) {
        chars[i] = " ";
        chars[i + 1] = " ";
        i += 2;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < length) {
        const current = source[i]!;
        if (current === "\\") {
          i += 2;
          continue;
        }
        if (current === quote) {
          i += 1;
          break;
        }
        // 模板插值：回到普通扫描，避免把插值内的注释当成字符串内容。
        if (quote === "`" && current === "$" && source[i + 1] === "{") break;
        i += 1;
      }
      literals.push([start, i]);
      continue;
    }
    i += 1;
  }
  return { text: chars.join(""), literals };
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

function insideLiteral(ranges: Array<[number, number]>, index: number): boolean {
  return ranges.some(([start, end]) => index > start && index < end);
}

interface SpecifierHit {
  specifier: string;
  index: number;
  line: number;
}

function extractSpecifiers(source: StrippedSource): SpecifierHit[] {
  const hits: SpecifierHit[] = [];
  const seen = new Set<string>();
  for (const pattern of SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source.text)) !== null) {
      const specifier = match[2]!;
      const quoteIndex = match.index + match[0].lastIndexOf(match[1]! + specifier);
      if (insideLiteral(source.literals, quoteIndex)) continue;
      const dedupeKey = `${match.index}:${specifier}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      hits.push({ specifier, index: match.index, line: lineAt(source.text, match.index) });
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

function isInsideDir(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function packageBaseName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? specifier);
}

type Verdict = { ok: true } | { ok: false; reason: string };

function classifySpecifier(
  specifier: string,
  fileDir: string,
  pluginDir: string,
  allowedBare: ReadonlySet<string>,
  sdkPackage: string,
): Verdict {
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(specifier);
  // Windows 盘符（`D:/repo/...`）长得像 URL scheme，必须先按路径处理。
  const isWindowsDrivePath = /^[A-Za-z]:[\\/]/.test(specifier);
  if (scheme && !isWindowsDrivePath) {
    const protocol = scheme[1]!.toLowerCase();
    if (protocol === "node" || protocol === "bun") return { ok: true };
    if (protocol === "file") {
      let target: string;
      try {
        target = fileURLToPath(specifier);
      } catch {
        return { ok: false, reason: "file: URL 无法解析" };
      }
      return isInsideDir(path.resolve(target), pluginDir)
        ? { ok: true }
        : { ok: false, reason: "file: URL 指向插件目录之外" };
    }
    return { ok: false, reason: `禁止从 ${protocol}: URL 导入模块` };
  }

  const isRelative = specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..";
  if (isRelative || path.isAbsolute(specifier) || /^[A-Za-z]:[\\/]/.test(specifier)) {
    const target = isRelative ? path.resolve(fileDir, specifier) : path.resolve(specifier);
    if (!isInsideDir(target, pluginDir)) {
      return { ok: false, reason: "相对/绝对路径跳出插件目录" };
    }
    // 存在的目标再按 realpath 复核一次，拦住符号链接逃逸。
    try {
      if (fs.existsSync(target) && !isInsideDir(fs.realpathSync.native(target), pluginDir)) {
        return { ok: false, reason: "目标符号链接指向插件目录之外" };
      }
    } catch {
      /* 解析失败按路径判定结果放行 */
    }
    return { ok: true };
  }

  if (specifier === sdkPackage || specifier.startsWith(`${sdkPackage}/`)) {
    const subpath = specifier.slice(sdkPackage.length);
    if (SDK_SUBPATHS.has(subpath)) return { ok: true };
    return { ok: false, reason: `只允许公开 SDK 子路径（${sdkPackage}/v1、${sdkPackage}/v1/runtime、${sdkPackage}/v1/testing）` };
  }

  if (specifier.startsWith("#")) {
    return { ok: false, reason: "不允许使用包内部 subpath import（#…）" };
  }

  if (BUILTIN_NAMES.has(specifier)) return { ok: true };

  const base = packageBaseName(specifier);
  if (allowedBare.has(base)) return { ok: true };
  return { ok: false, reason: `第三方包 ${base} 未在插件清单 dependencies / 允许依赖白名单中声明` };
}

function collectSourceFiles(pluginDir: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.isFile() && SOURCE_EXT_RE.test(entry.name)) files.push(full);
    }
  };
  walk(pluginDir);
  return files;
}

/**
 * 扫描插件目录内的源代码，返回所有越界/未授权导入。
 * `file` 字段是相对插件目录的 posix 路径（如 `index.mjs`、`sidecar/index.ts`）。
 */
export function checkPluginImportBoundary(
  pluginDir: string,
  options: PluginImportBoundaryOptions = {},
): PluginCheckIssue[] {
  const issues: PluginCheckIssue[] = [];
  let pluginRoot: string;
  try {
    pluginRoot = fs.realpathSync.native(pluginDir);
    if (!fs.statSync(pluginRoot).isDirectory()) return issues;
  } catch {
    return issues;
  }

  const sdkPackage = options.sdkPackage ?? "maxma-sidecar";
  const allowedBare = new Set<string>([
    ...(options.manifest?.dependencies ?? []),
    ...(options.allowedDependencies ?? []),
  ]);

  const files = collectSourceFiles(pluginRoot);
  if (options.entry) {
    const entryPath = path.resolve(pluginRoot, options.entry);
    if (isInsideDir(entryPath, pluginRoot) && fs.existsSync(entryPath) && !files.includes(entryPath)) {
      files.push(entryPath);
    }
  }

  for (const file of files) {
    let source: string;
    try {
      const stat = fs.statSync(file);
      if (stat.size > MAX_SOURCE_BYTES) continue;
      source = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const relFile = path.relative(pluginRoot, file).split(path.sep).join("/");
    const stripped = stripSourceComments(source);
    for (const hit of extractSpecifiers(stripped)) {
      const verdict = classifySpecifier(hit.specifier, path.dirname(file), pluginRoot, allowedBare, sdkPackage);
      if (verdict.ok) continue;
      issues.push({
        code: "PLUGIN_IMPORT_FORBIDDEN",
        file: relFile,
        message: `第 ${hit.line} 行导入了禁止的说明符 "${hit.specifier}"：${verdict.reason}`,
      });
    }
  }
  return issues;
}
