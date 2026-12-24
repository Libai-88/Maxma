#!/usr/bin/env bun
/**
 * scripts/plugin-cli.mjs — 插件开发者本地命令（R20）。
 *
 *   bun scripts/plugin-cli.mjs new <dir> [--id <id>] [--force]
 *   bun scripts/plugin-cli.mjs check <dir> [--json]
 *   bun scripts/plugin-cli.mjs reload <id> [--port <port>] [--token <token>]
 *
 * `new` 生成的插件只引用公开 SDK（`maxma-sidecar/v1` 的类型注释），不 import 宿主内部模块；
 * `check` 复用宿主同一套清单校验、静态导入边界检查与目录权限检查；
 * `reload` 走本机 loopback 接口触发单插件热重载。必须用 bun 运行（需要直接加载宿主的 .ts 校验实现）。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `用法：
  bun scripts/plugin-cli.mjs new <dir> [--id <id>] [--force]
  bun scripts/plugin-cli.mjs check <dir> [--json]
  bun scripts/plugin-cli.mjs reload <id> [--port <port>] [--token <token>]`;

const PLUGIN_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const ENTRY_CANDIDATES = ["index.mjs", "index.ts", "sidecar/index.mjs", "sidecar/index.js", "index.js", "sidecar/index.ts"];

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq > 0) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { positional, flags };
}

function normalizePluginId(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
  const candidate = /^[a-z]/.test(cleaned) ? cleaned : `p-${cleaned}`.replace(/-{2,}/g, "-");
  return PLUGIN_ID_RE.test(candidate) ? candidate : "my-plugin";
}

function toPosix(...segments) {
  return path.join(...segments).split(path.sep).join("/");
}

/** 优先显示相对当前目录的路径；目标在工作目录外时显示绝对路径。 */
function displayPath(target) {
  const rel = path.relative(process.cwd(), target);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? toPosix(rel) : target;
}

function generatedManifest({ id, capabilityId, toolName }) {
  return {
    id,
    version: "0.1.0",
    apiVersion: 1,
    title: `示例插件 ${id}`,
    description: "由 plugin new 生成的示例插件：注册一个可直接调用的示例工具。",
    scopes: ["sidecar"],
    capabilities: [capabilityId],
    tools: [toolName],
    permissions: ["read"],
    entry: "index.mjs",
  };
}

function generatedIndexModule(manifest, { capabilityId, toolName }) {
  const manifestLiteral = JSON.stringify({ ...manifest, entry: undefined }, null, 2)
    .replace(/\n\s*"entry": undefined,?/, "");
  return `/**
 * 只依赖公开 SDK 的插件入口：不 import 宿主内部模块，所有能力都经注册表登记。
 *
 * @typedef {import("maxma-sidecar/v1").MaxmaPlugin} MaxmaPlugin
 * @typedef {import("maxma-sidecar/v1").MaxmaPluginManifest} MaxmaPluginManifest
 */

/** @type {MaxmaPluginManifest} */
const manifest = ${manifestLiteral};

/** @type {MaxmaPlugin} */
export default {
  manifest,

  registerCapabilities(registry) {
    registry.register({
      id: ${JSON.stringify(capabilityId)},
      title: manifest.title,
      description: manifest.description,
      scope: "session",
      tools: [${JSON.stringify(toolName)}],
      permissions: ["read"],
    });
  },

  registerTools(registry) {
    registry.register({
      name: ${JSON.stringify(toolName)},
      label: "示例工具",
      description: "回显调用参数，用于验证插件已注册并被宿主执行。",
      parameters: {
        type: "object",
        properties: { name: { type: "string", description: "要回显的文本" } },
        additionalProperties: false,
      },
      approval: "read",
      execute: async (toolCallId, params) => ({
        content: [{
          type: "text",
          text: JSON.stringify({ ok: true, tool: ${JSON.stringify(toolName)}, toolCallId, echo: params?.name ?? "" }),
        }],
      }),
    });
  },
};
`;
}

async function cmdNew(argv) {
  const { positional, flags } = parseArgs(argv);
  const dirArg = positional[0];
  if (!dirArg) throw new Error("new 需要目标目录：bun scripts/plugin-cli.mjs new <dir> [--id <id>] [--force]");

  const target = path.resolve(process.cwd(), dirArg);
  const id = normalizePluginId(typeof flags.id === "string" ? flags.id : path.basename(target));
  const capabilityId = `cap_${id.replace(/-/g, "_")}`.slice(0, 64);
  const toolName = `${id.replace(/-/g, "_").slice(0, 52)}_hello`;

  if (fs.existsSync(target) && fs.readdirSync(target).length > 0 && !flags.force) {
    throw new Error(`目标目录非空：${target}（确认覆盖请加 --force）`);
  }
  fs.mkdirSync(target, { recursive: true });

  const { PLUGIN_API_VERSION } = await import("../bun-sidecar/src/plugins/plugin-contract.ts");
  const manifest = generatedManifest({ id, capabilityId, toolName });
  manifest.apiVersion = PLUGIN_API_VERSION;

  const manifestFile = path.join(target, "plugin.json");
  const entryFile = path.join(target, "index.mjs");
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.writeFileSync(entryFile, generatedIndexModule(manifest, { capabilityId, toolName }), "utf8");

  console.log(`已生成插件 ${id} → ${displayPath(target)}`);
  console.log(`  ${displayPath(manifestFile)}`);
  console.log(`  ${displayPath(entryFile)}`);
  console.log(`下一步：bun scripts/plugin-cli.mjs check ${displayPath(target)}`);
  return 0;
}

async function cmdCheck(argv) {
  const { positional, flags } = parseArgs(argv);
  const dirArg = positional[0];
  if (!dirArg) throw new Error("check 需要插件目录：bun scripts/plugin-cli.mjs check <dir> [--json]");
  const dir = path.resolve(process.cwd(), dirArg);

  const contract = await import("../bun-sidecar/src/plugins/plugin-contract.ts");
  const { checkPluginImportBoundary } = await import("../bun-sidecar/src/plugins/plugin-boundary.ts");
  const { checkPluginDirectoryPermissions } = await import("../bun-sidecar/src/plugins/plugin-security.ts");

  const issues = [];
  let pluginId = null;
  let manifest = null;

  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    issues.push({ code: "PLUGIN_MANIFEST_INVALID", message: `插件目录不存在：${dir}` });
  } else {
    const manifestFile = path.join(dir, "plugin.json");
    let rawManifest = null;
    if (!fs.existsSync(manifestFile)) {
      issues.push({ code: "PLUGIN_MANIFEST_INVALID", message: "插件目录缺少 plugin.json", file: "plugin.json" });
    } else {
      try {
        rawManifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
      } catch (error) {
        issues.push({
          code: "PLUGIN_MANIFEST_INVALID",
          message: `plugin.json 解析失败：${error instanceof Error ? error.message : String(error)}`,
          file: "plugin.json",
        });
      }
    }

    if (rawManifest) {
      try {
        manifest = contract.validatePluginManifest(rawManifest);
        pluginId = manifest.id;
      } catch (error) {
        const code = error instanceof contract.PluginLoadError && error.code === "PLUGIN_API_INCOMPATIBLE"
          ? "PLUGIN_API_INCOMPATIBLE"
          : "PLUGIN_MANIFEST_INVALID";
        issues.push({ code, message: error instanceof Error ? error.message : String(error), file: "plugin.json" });
      }
    }

    if (manifest) {
      const realDir = fs.realpathSync.native(dir);
      const dirName = path.basename(realDir);
      if (manifest.id !== dirName) {
        issues.push({
          code: "PLUGIN_MANIFEST_INVALID",
          message: `目录名 ${dirName} 与 manifest.id ${manifest.id} 不一致，宿主会以 PLUGIN_ID_MISMATCH 拒绝加载`,
          file: "plugin.json",
        });
      }

      const entryField = typeof rawManifest.entry === "string" ? rawManifest.entry : undefined;
      let entryRel = entryField ?? ENTRY_CANDIDATES.find((candidate) => fs.existsSync(path.join(realDir, candidate)));
      if (entryField && /^(https?|wss?|data|file):/i.test(entryField)) {
        issues.push({ code: "PLUGIN_MANIFEST_INVALID", message: `entry 不允许使用远程 URL：${entryField}`, file: "plugin.json" });
        entryRel = undefined;
      } else if (!entryRel) {
        issues.push({
          code: "PLUGIN_MANIFEST_INVALID",
          message: `插件目录缺少入口文件（${ENTRY_CANDIDATES.join(" / ")}）`,
          file: "plugin.json",
        });
      }

      if (entryRel) {
        const entryPath = path.resolve(realDir, entryRel);
        const rel = path.relative(realDir, entryPath);
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          issues.push({ code: "PLUGIN_MANIFEST_INVALID", message: `entry 跳出插件目录：${entryRel}`, file: "plugin.json" });
        } else if (!fs.existsSync(entryPath)) {
          issues.push({ code: "PLUGIN_MANIFEST_INVALID", message: `entry 指向的文件不存在：${entryRel}`, file: "plugin.json" });
        } else {
          issues.push(...checkPluginImportBoundary(realDir, { entry: entryRel, manifest }));
        }
      }
      issues.push(...checkPluginDirectoryPermissions(realDir).issues);
    }
  }

  const ok = issues.length === 0;
  if (flags.json) {
    console.log(JSON.stringify({ ok, pluginId, issues }, null, 2));
  } else if (ok) {
    console.log(`✓ 插件 ${pluginId} 检查通过`);
  } else {
    for (const issue of issues) {
      console.log(`✗ ${issue.code}${issue.file ? ` ${issue.file}` : ""} — ${issue.message}`);
    }
  }
  return ok ? 0 : 1;
}

async function cmdReload(argv) {
  const { positional, flags } = parseArgs(argv);
  const id = positional[0];
  if (!id) throw new Error("reload 需要插件 id：bun scripts/plugin-cli.mjs reload <id> [--port <port>] [--token <token>]");

  const port = Number(typeof flags.port === "string" ? flags.port : (process.env.MAXMA_BUN_PORT ?? 8000));
  const base = `http://127.0.0.1:${port}`;
  let token = typeof flags.token === "string" ? flags.token : process.env.MAXMA_API_TOKEN;
  if (!token) {
    const tokenResponse = await fetch(`${base}/api/auth/token`);
    if (!tokenResponse.ok) {
      console.error(`无法从本机后端获取 token：HTTP ${tokenResponse.status}（可用 --token 显式指定）`);
      return 1;
    }
    token = (await tokenResponse.json()).token;
  }

  const response = await fetch(`${base}/api/plugin-registry/${encodeURIComponent(id)}/reload`, {
    method: "POST",
    headers: { "X-Maxma-Token": String(token ?? "") },
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  console.log(JSON.stringify(body, null, 2));
  return response.ok && body?.ok !== false ? 0 : 1;
}

async function main() {
  if (typeof Bun === "undefined") {
    console.error("scripts/plugin-cli.mjs 需要用 bun 运行：bun scripts/plugin-cli.mjs <new|check|reload> ...");
    return 1;
  }
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(USAGE);
    return command ? 0 : 1;
  }
  if (command === "new") return cmdNew(rest);
  if (command === "check") return cmdCheck(rest);
  if (command === "reload") return cmdReload(rest);
  console.error(`未知命令：${command}\n${USAGE}`);
  return 1;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
