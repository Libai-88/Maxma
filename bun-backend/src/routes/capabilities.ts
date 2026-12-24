/**
 * routes/capabilities.ts — 能力全景聚合（api/routes/capabilities.py 的 Bun
 * 直译，阶段二 2.5c）。
 *
 * GET /api/capabilities：settings/tools/mcp_servers/providers/env/system/
 * memory/config_sources + Phase4 manifest（features/sidecar/endpoints/version）。
 * GET /api/skills/discovered：kernel 无对应 RPC → []（同 Python sidecar 不可用分支）。
 *
 * 架构适配：
 *   - settings：Python 经 sidecar RPC 且要求 client_running；Bun kernel
 *     in-process 直读全局 SettingsManager。
 *   - sidecar：kernel in-process 恒运行；version 读 bun-sidecar/package.json。
 *   - automation / browser_tools：pi 既无调度器也无浏览器运行时，且不存在第二条
 *     实现路线 → 2026-11-12 复核后整体删除（能力项、路由、面板、DB 表一并清掉）。
 *   - sub_agents：pi **支持**，走 SDK 的进程内会话（kernel/subagent.ts），
 *     能力清单发 mechanism="pi-sdk-in-process"。
 *   - endpoints：Python 枚举 FastAPI routes；Bun 由 server.ts 注入挂载清单。
 */

import { Hono } from "hono";
import * as fs from "node:fs";
import * as crypto from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";

import { bundleDir, dataDir, getApiDataDir, getUserSkillsDir } from "../app-paths";
import { appVersion } from "../app-version";
import { getSettingValue } from "../settings-global";
import { agentDirDiagnostics, engineIdentity } from "../../../bun-sidecar/src/kernel/engine-info";
import { CORE_SETTING_PATHS } from "./settings";
import { currentToolList } from "./tools";
import { loadRaw as loadMcpRaw } from "./mcp";
import { redactSensitive } from "./mcp-validation";
import { loadProviders } from "./providers";
import { getPanel } from "./settings-panels";
import { memoryStats } from "./memory";
import { shellStatus } from "../../../bun-sidecar/src/kernel/shell-availability";
import { evaluateCapabilities } from "../../../bun-sidecar/src/kernel/capability-registry";
import { isBrowserAgentAvailable } from "../../../bun-sidecar/src/tools/browser";
import { discoverMaxmaSkills } from "../../../bun-sidecar/src/kernel/skills";
import { isProjectTrusted, projectTrustStorePath, setProjectTrusted } from "../../../bun-sidecar/src/kernel/project-trust";
import {
  MARKET_PUBLIC_KEY_B64,
  PackageIntegrityError,
  readZipEntries,
  writeZipEntries,
} from "../services/package-integrity";

export interface CapabilitiesDeps {
  /** 活跃 kernel 会话数（system.session_count）。 */
  sessionCount: () => number;
  /** 已挂载的 /api 路由路径清单（endpoints 字段，server.ts 注入）。 */
  endpoints: () => string[];
  /** 从活跃会话工具表读取的真实 MCP 工具（/api/mcp/discovered 同源）。 */
  mcpTools?: () => Array<Record<string, unknown>>;
}

/** 工具按类别分组。 */
function categorizeTools(tools: Array<Record<string, unknown>>): Record<string, Array<Record<string, unknown>>> {
  const categories: Record<string, Array<Record<string, unknown>>> = {};
  for (const t of tools) {
    const cat = String(t.category ?? "other");
    (categories[cat] ??= []).push(t);
  }
  return categories;
}

export type ToolAvailabilityStatus = "available" | "fallback" | "unavailable";

export interface ToolAvailabilityEntry {
  status: ToolAvailabilityStatus;
  /** status=fallback 时替代它的工具名。 */
  fallback?: string;
  reason?: string;
}

/**
 * 工具可用性（2026-12，CAP-TOOLS-AVAIL-001）。
 *
 * `tools` 是**全局注册表**，不是某个会话的白名单：无 bash 的机器上它仍会列出
 * `bash`，但会话实际把 bash 换成了 powershell（`substituteShellTool` /
 * `planFallbackTools`）。能力页此前把两件事混成一件，用户看到 bash 打勾会以为
 * 命令行能用。这里不改 `tools`（避免破坏既有客户端），只加一张纯附加的可用性表：
 *   available   = 当前环境直接可用
 *   fallback    = 原名不可用，但会话会换成 fallback 指定的工具
 *   unavailable = 原名不可用，也没有替代品
 */
export function toolAvailability(
  tools: Array<Record<string, unknown>>,
  shell: { fallbackActive: boolean },
  powershellAvailable: boolean,
): Record<string, ToolAvailabilityEntry> {
  const out: Record<string, ToolAvailabilityEntry> = {};
  for (const tool of tools) {
    const name = String(tool.name ?? "");
    if (!name) continue;
    if (name === "bash" && shell.fallbackActive) {
      out[name] = powershellAvailable
        ? { status: "fallback", fallback: "powershell", reason: "本机没有 bash，会话工具会替换为 powershell" }
        : { status: "unavailable", reason: "本机没有 bash，也没有可用的 powershell" };
      continue;
    }
    if (name.startsWith("browser_") && !isBrowserAgentAvailable()) {
      out[name] = { status: "unavailable", reason: "内置浏览器需要桌面端浏览器桥，当前环境未连接（可使用 web_search / web_fetch）" };
      continue;
    }
    out[name] = { status: "available" };
  }
  return out;
}

function hasPowerShell(): boolean {
  try {
    return Boolean(Bun.which("powershell") || Bun.which("pwsh"));
  } catch {
    return false;
  }
}

/** 「引擎版本」——经 kernel 取已安装 pi 根面导出的 VERSION。 */
function engineVersion(): string | null {
  try {
    return engineIdentity().version || null;
  } catch {
    return null;
  }
}

/**
 * 配置来源清单 —— **只列真的有读取方的位置**。
 *
 * 这张表原来是从 Python 后端 `_analyze_config_sources` 直译的 OMP 时代清单，
 * 12 行里有 8 行在 Maxma + pi 的真实运行链路上**没有任何读取方**：
 *
 *   `.omprc` / `.omprc.json`  —— OMP 自己的配置文件名，pi 与 Maxma 都不读
 *   `.claude` / `~/.claude`    —— pi 只把 `CLAUDE.md` 当**上下文文件**读，不读这个目录
 *   `.cursor` / `~/.cursor`    —— 同上，纯编辑器目录，与本产品无关
 *   `.github`                  —— CI 目录，运行期零读取
 *   `.mcp.json`                —— MCP 客户端通用名；Maxma 读的是
 *                                 `api/data/mcp_servers.yaml`，pi 读 `~/.pi/agent/mcp.json`
 *                                 / `.pi/mcp.json`（见 pi docs/configuration.md）
 *
 * 能力页把「存在」和「生效」画等号，用户看到 `~/.claude` 打勾会以为 Maxma 在用
 * 它——这是本仓最忌讳的「界面撒谎」。所以只留真实读取方，并按**真实优先级**排：
 * 应用层（Maxma 自己的文件）优先，其次是引擎层（pi 的 agent 目录与项目 `.pi`），
 * 最后是引擎的上下文文件发现规则。
 *
 * 判据可复核：每一条都能在代码里指到读取点，见各条 `reader` 字段。
 */
/** 单次 stat 判类型：不存在或非目标类型都返回 false。 */
function statKind(p: string, kind: "file" | "dir"): boolean {
  try {
    const stat = fs.statSync(p);
    return kind === "file" ? stat.isFile() : stat.isDirectory();
  } catch {
    return false;
  }
}

/** 能力清单全是静态路径 + 存在性，按 5s TTL 缓存；签名含数据根与配置目录。 */
const CONFIG_SOURCES_TTL_MS = 5_000;
let configSourcesCache: { at: number; signature: string; result: Record<string, unknown> } | null = null;

/** 清空能力清单缓存（测试用）。 */
export function resetConfigSourcesCache(): void {
  configSourcesCache = null;
}

function configSourcesSignature(): string {
  return [
    process.env.MAXMA_DATA_DIR ?? "",
    process.env.MAXMA_PROJECT_ROOT ?? "",
    process.env.PI_CODING_AGENT_DIR ?? "",
    os.homedir(),
  ].join("|");
}

/** 取能力清单（5s TTL）；签名变化或超时才重算。 */
export function getConfigSources(): Record<string, unknown> {
  const now = Date.now();
  const signature = configSourcesSignature();
  if (
    configSourcesCache &&
    now - configSourcesCache.at < CONFIG_SOURCES_TTL_MS &&
    configSourcesCache.signature === signature
  ) {
    return configSourcesCache.result;
  }
  const result = analyzeConfigSources();
  configSourcesCache = { at: now, signature, result };
  return result;
}

function analyzeConfigSources(): Record<string, unknown> {
  // ⚠️ 不能用 `process.cwd()`：后端通常从 `bun-backend/` 启动，而**会话的工作目录**
  // 是 `maxmaProjectRoot()`（`bridge-pi.ts` 的 `params.cwd ?? maxmaProjectRoot()`）。
  // 用 cwd 会让「人设与规则」「项目上下文文件」查错目录，页面显示「不存在」——
  // 一个把真实存在的东西报成缺失的谎。
  const sessionCwd = path.resolve(
    process.env.MAXMA_DATA_DIR ?? process.env.MAXMA_PROJECT_ROOT ?? bundleDir(),
  );
  const maxmaRoot = sessionCwd;
  const agentDir = process.env.PI_CODING_AGENT_DIR
    ? path.resolve(process.env.PI_CODING_AGENT_DIR)
    : path.join(os.homedir(), ".pi", "agent");

  // 合并成一次 statSync：existsSync + statSync 是两次系统调用，能力页每次请求都要查约 10 个路径。
  const existsFile = (p: string) => statKind(p, "file");
  const existsDir = (p: string) => statKind(p, "dir");

  const sources = [
    // ── 应用层：Maxma 自己读写 ──
    { name: "Maxma 环境变量", path: "MAXMA_* / PI_CODING_AGENT_DIR", priority: 1, exists: true, scope: "global", description: "数据根、打包目录、引擎配置目录", reader: "app-paths.ts" },
    { name: "Maxma 设置覆盖", path: path.join(getApiDataDir(), "settings_overrides.json"), priority: 2, exists: existsFile(path.join(getApiDataDir(), "settings_overrides.json")), scope: "app", description: "设置页显式改动的持久化（建会话时下发引擎）", reader: "settings-global.ts" },
    { name: "Maxma 面板配置", path: path.join(getApiDataDir(), "panel_configs.json"), priority: 3, exists: existsFile(path.join(getApiDataDir(), "panel_configs.json")), scope: "app", description: "TTS / 子 Agent 面板开关", reader: "routes/settings-panels.ts" },
    { name: "Maxma 模型渠道", path: path.join(getApiDataDir(), "providers.yaml"), priority: 4, exists: existsFile(path.join(getApiDataDir(), "providers.yaml")), scope: "app", description: "用户配置的模型提供商与凭据", reader: "routes/providers.ts" },
    { name: "Maxma MCP 清单", path: path.join(getApiDataDir(), "mcp_servers.yaml"), priority: 5, exists: existsFile(path.join(getApiDataDir(), "mcp_servers.yaml")), scope: "app", description: "MCP 服务器定义（与 pi 原生 mcp.json 合并，同名覆盖）", reader: "kernel/mcp.ts loadMergedMcpConfig" },
    { name: "Maxma 人设与规则", path: path.join(maxmaRoot, "config", "personas"), priority: 6, exists: existsDir(path.join(maxmaRoot, "config", "personas")), scope: "app", description: "SOUL / USER / AGENTS / MAXMA 提示词组件", reader: "kernel/persona-prompt.ts" },

    // ── 引擎层：pi 自己读写（Maxma 只注入路径）──
    { name: "引擎配置目录", path: agentDir, priority: 7, exists: existsDir(agentDir), scope: "engine", description: "pi 的 settings/auth/models/mcp/sessions（PI_CODING_AGENT_DIR）", reader: "pi getAgentDir()" },
    { name: "项目 .pi 目录", path: path.join(sessionCwd, ".pi"), priority: 8, exists: existsDir(path.join(sessionCwd, ".pi")), scope: "project", description: "pi 的项目级设置与资源（受项目信任控制）", reader: "pi DefaultResourceLoader + kernel/project-trust.ts" },
    { name: "项目上下文文件", path: path.join(sessionCwd, "AGENTS.md"), priority: 9, exists: existsFile(path.join(sessionCwd, "AGENTS.md")) || existsFile(path.join(sessionCwd, "CLAUDE.md")), scope: "project", description: "AGENTS.md / CLAUDE.md：pi 按目录层级自动注入（免信任）", reader: "pi resource-loader contextFiles" },
    { name: "技能目录", path: path.join(os.homedir(), ".agents", "skills"), priority: 10, exists: existsDir(path.join(os.homedir(), ".agents", "skills")), scope: "user", description: "用户级与项目级技能（.agents/skills + 随包 .maxma/skills）", reader: "kernel/skills.ts" },
  ];

  /**
   * 覆盖关系 —— 只报**代码里真的会互相覆盖**的那几对。
   *
   * 旧实现按「同 scope 有多个来源」推断覆盖（OMP 的优先级模型），但这份清单里
   * 应用层各文件职责互不重叠（设置/面板/渠道/MCP/人设各管各的），同 scope 同时
   * 存在只是正常状态，报成「冲突」等于制造噪音。
   *
   * 真实存在的覆盖只有两条，都能在代码里指到：
   *   1. MCP：`kernel/mcp.ts` 先读 pi 的原生 `mcp.json`，再叠加 Maxma YAML；
   *      同名服务器由 YAML 覆盖，其余原生条目保留（W2 已从“整体替换”改为“合并”）。
   *   2. 系统提示词：Maxma 以 `appendSystemPrompt` 追加人设，而 pi 仍会按目录层级
   *      注入 `AGENTS.md` / `CLAUDE.md`——两者都进系统提示，谁也不是"覆盖"谁。
   */
  const conflicts: Array<Record<string, unknown>> = [];
  const activeSources = sources.filter((s) => s.exists);

  const mcpYaml = path.join(getApiDataDir(), "mcp_servers.yaml");
  const piMcpFiles = [
    path.join(agentDir, "mcp.json"),
    path.join(sessionCwd, ".pi", "mcp.json"),
  ].filter(existsFile);
  if (existsFile(mcpYaml) && piMcpFiles.length > 0) {
    conflicts.push({
      scope: "mcp",
      sources: ["Maxma MCP 清单", ...piMcpFiles.map((p) => path.basename(path.dirname(p)) + "/mcp.json")],
      severity: "warning",
      note: "pi 原生 mcp.json 与 Maxma YAML 会合并；同名服务器以 Maxma 清单为准，其余原生条目保留。",
    });
  }

  const contextFiles = ["AGENTS.md", "CLAUDE.md", "AGENTS.override.md"]
    .map((n) => path.join(sessionCwd, n))
    .filter(existsFile);
  if (contextFiles.length > 0) {
    conflicts.push({
      scope: "system_prompt",
      sources: ["Maxma 人设 (appendSystemPrompt)", ...contextFiles.map((p) => path.basename(p))],
      severity: "info",
      note: "两段内容都会进系统提示词，是叠加而非覆盖；项目上下文文件免项目信任即加载。",
    });
  }

  const defaultProjectTrustRaw = String(getSettingValue("defaultProjectTrust") ?? "ask");
  const defaultProjectTrust = defaultProjectTrustRaw === "always" || defaultProjectTrustRaw === "never"
    ? defaultProjectTrustRaw
    : "ask";
  const storedTrusted = isProjectTrusted(agentDir, sessionCwd);
  const projectTrusted = defaultProjectTrust === "always"
    ? true
    : defaultProjectTrust === "never"
      ? false
      : storedTrusted;

  return {
    sources,
    active_count: activeSources.length,
    total_count: sources.length,
    conflicts,
    resolution_order: sources.map((s) => s.name),
    project_trust: {
      cwd: sessionCwd,
      trusted: projectTrusted,
      stored: storedTrusted,
      default_project_trust: defaultProjectTrust,
      source: defaultProjectTrust === "always"
        ? "default:always"
        : defaultProjectTrust === "never"
          ? "default:never"
          : storedTrusted ? "project-store" : "default:ask",
      store_path: projectTrustStorePath(agentDir),
    },
  };
}

/** Phase4 能力发现清单（_build_manifest 直译 + automation 下线决策）。 */
function buildManifest(deps: CapabilitiesDeps, gathered: Record<string, unknown>): Record<string, unknown> {
  const panels = {
    tts: getPanel("tts"),
    sub_agents: getPanel("sub_agents"),
  };
  const ttsCfg = panels.tts;
  const subagentCfg = panels.sub_agents;

  const features: Record<string, unknown> = {};

  features.mcp = {
    enabled: true,
    oauth: true,
    registry: true,
    transports: ["stdio", "streamable_http"],
    servers: ((gathered.mcp_servers as unknown[]) ?? []).length,
  };

  // 记忆只有一条真实链路：remember_memory / search_memories 工具 + 记忆页
  // 直接读写 memory.yaml。旧的 `hindsight`（增强管线）与 `episodic`（情景库）
  // 从来没有任何读者，字段一并删除——能力清单不许声明不存在的子系统。
  features.memory = { enabled: true };

  const ttsEnabled = Boolean(ttsCfg.enabled ?? false);
  features.tts = {
    enabled: ttsEnabled,
    providers: ttsEnabled ? [String(ttsCfg.provider ?? "edge-tts")] : [],
  };

  // 子 Agent：pi **支持**，方式是 SDK 的进程内会话（docs/sdk.md 的
  // createAgentSession + SessionManager.inMemory；官方示例 examples/extensions/subagent
  // 用子进程做同一件事，Maxma 因便携包只带 bun、pi CLI 在 bun 下起不来而选 SDK）。
  // 装配见 kernel/subagent.ts，开关/并发/超时来自本面板。
  features.sub_agents = {
    enabled: Boolean(subagentCfg.enabled ?? false),
    engine_supported: true,
    mechanism: "pi-sdk-in-process",
    reason: null,
    max_concurrent: Number(subagentCfg.max_concurrent ?? 4) || 4,
    timeout_seconds: Number(subagentCfg.timeout_seconds ?? 300) || 300,
  };

  features.collab = { enabled: true, persistence: "sqlite" };
  features.doc_store = {
    enabled: (process.env.MAXMA_DOC_STORE ?? "on").trim().toLowerCase() !== "off" &&
      (process.env.MAXMA_DOC_STORE ?? "on").trim().toLowerCase() !== "false" &&
      process.env.MAXMA_DOC_STORE !== "0",
    kinds: ["deck", "canvas"],
    conflict: "base_revision",
    fallback: "agent-store-shadow",
  };

  // PLUGIN-001：Maxma 插件（kind=dsh）子系统已落地（真实注册表 + 管理页）。
  // marketplace 仍为 false —— 这类插件**没有**签名分发通道，且热插拔无法保证
  // 卸载干净（定时器/端口/子进程）。要开得先解决这两件事，不是加个开关。
  features.plugins = { enabled: true, marketplace: false };

  // EXT-MARKET-001：pi 扩展市场走**签名**而不是代码审查（pi 扩展不是沙箱，
  // 见 security-contract.md §3.1）。只有官方私钥签过的 index.json 才被采信。
  // 未配置公钥时市场整体关闭 —— 不降级为「不验签」，那等于信任任何人。
  features.extensions = {
    enabled: true,
    bundled: ["maxma-approval", "maxma-blocker", "request-telemetry"],
    marketplace: Boolean(MARKET_PUBLIC_KEY_B64),
    marketplace_trust: "ed25519-signed-index",
  };

  features.rules = { enabled: true, custom_rules: true };

  // Workbench 2.0：文件读写、编辑器、变更/diff、命令运行器、任务面板与浏览器
  // 均已在桌面端落地；终端仍是诚实降级：只有无 TTY 的命令运行器。
  // 这些是 UI 能力，不是 Agent 工具的路径白名单。
  features.workbench = {
    files: { enabled: true, scope: "workspace", mode: "readwrite", desktop_only: true },
    browser: { enabled: true, scope: "desktop", desktop_only: true, reason: null, agent_control: true },
    editor: { enabled: true, runtime: "codemirror", conflict: "base_hash" },
    terminal: { enabled: false, reason: "command-runner-only", commands: true },
    git: { enabled: Boolean(Bun.which("git")), runtime: "system-git", write: "approval-required", push: false },
  };

  const tools = (gathered.tools as Array<Record<string, unknown>>) ?? [];
  const builtinCount = tools.filter((t) => t.source !== "custom").length;
  const customCount = tools.filter((t) => t.source === "custom").length;
  const categories = [...new Set(tools.map((t) => String(t.category ?? "other")))].sort();
  features.tools = {
    builtin_count: builtinCount,
    custom_count: customCount,
    categories,
    // W1 工具发现：tool_search 常驻；codemode 只在非 read_only 档装配，
    // read_only 下 MCP 的 codemode 暴露会降级为 deferred（由 tool_search 加载）。
    discovery: {
      tool_search: "always",
      codemode: "mcp-only",
      read_only_mcp_exposure: "deferred",
    },
  };

  const providers = (gathered.providers as Array<Record<string, unknown>>) ?? [];
  const providerNames = [...new Set(providers.map((p) => p.provider).filter((p): p is string => typeof p === "string" && p.length > 0))].sort();
  features.models = {
    providers: providerNames,
    total_models: providers.length,
  };

  // Cowork 任务层（M1）：任务对象、状态机、运行器与任务 UI 已接入。
  // 默认开启；MAXMA_COWORK=0 可整体隐藏入口并让 /api/cowork/tasks 返回 503。
  // `user_toggleable: false`：这是版本能力开关，不是设置页里的用户开关。
  const coworkEnabled = process.env.MAXMA_COWORK !== "0";
  features.cowork = {
    enabled: coworkEnabled,
    engine_supported: true,
    user_toggleable: false,
    stage: "m4-trust",
    reason: coworkEnabled ? null : "Cowork 已由 MAXMA_COWORK=0 关闭",
    tasks: { enabled: coworkEnabled },
    artifacts: { enabled: coworkEnabled },
    pptx: { enabled: coworkEnabled, reason: coworkEnabled ? null : "Cowork 已由 MAXMA_COWORK=0 关闭" },
    office_com: { enabled: false },
    doc_index: { enabled: true, formats: ["pdf", "docx", "xlsx", "md", "txt", "html"], ocr: false },
    schedules: { enabled: coworkEnabled, timezone: true, missed_policy: ["skip", "run_once"] },
    connectors: { enabled: coworkEnabled, write: "approval-required" },
    model_router: {
      enabled: coworkEnabled,
      profiles: ["private", "balanced", "quality"],
      local_only_blocks_cloud: true,
      cost_estimate: true,
      unknown_cost_is_null: true,
    },
    approvals: { enabled: coworkEnabled, batch: "low-risk-read-only", kinds: ["plan", "tool", "export", "delete"] },
    data_boundary: { enabled: coworkEnabled, local_only_zero_cloud: true, explicit_cloud_consent: true },
    file_safety: { enabled: coworkEnabled, backups: true, restore: true, versioned_export: true },
    share: {
      enabled: coworkEnabled,
      format: "zip",
      includes: ["artifacts", "sources.json", "README.md"],
    },
  };

  return {
    version: appVersion(),
    features,
    // sidecar 状态字段保留兼容形状，version 报引擎版本；新前端优先读 engine（name + version）。
    sidecar: { status: "running", version: engineVersion() },
    // 引擎身份 + 配置目录落点。agent_dir_inside_expected=false 意味着便携/桌面壳
    // 注入的 env 没生效，pi 正在往用户主目录写数据（见 kernel/engine-info.ts）。
    engine: { ...engineIdentity(), ...agentDirDiagnostics(dataDir()) },
    endpoints: deps.endpoints(),
  };
}

export function createCapabilitiesRoutes(deps: CapabilitiesDeps): Hono {
  const app = new Hono();

  app.get("/api/capabilities", (c) => {
    const result: Record<string, unknown> = {
      settings: {},
      tools: [],
      mcp_servers: [],
      providers: [],
      env: {},
      system: {},
    };

    // 1. Settings——经 settings-global 读取（显式覆盖优先，其次引擎默认值）。
    //    旧实现直接读那个 in-memory 单例，重启后面板改动就消失了，这里跟着丢。
    try {
      const gathered: Record<string, unknown> = {};
      for (const p of CORE_SETTING_PATHS) {
        const value = getSettingValue(p);
        if (value !== undefined) gathered[p] = value;
      }
      result.settings = gathered;
    } catch (err) {
      result.settings_error = String(err);
    }

    // 1.5 shell 状态：无 bash 的机器会切 powershell（MAXMA_SHELL_FORCE=none 可复现）。
    try {
      result.shell = shellStatus();
    } catch (err) {
      result.shell_error = String(err);
    }

    // 2. 工具列表
    try {
      const toolList = currentToolList();
      result.tools = toolList;
      result.tool_categories = categorizeTools(toolList);
      result.tool_availability = toolAvailability(toolList, shellStatus(), hasPowerShell());
    } catch {
      /* noop */
    }

    // 2.1 统一 CapabilityDescriptor（与 Agent 的 capability_list / capability_get 同一注册表）
    try {
      const browserAvailable = isBrowserAgentAvailable();
      result.capability_descriptors = evaluateCapabilities({
        browserAvailable,
        desktopAvailable: browserAvailable,
      }).map((item) => item.descriptor);
    } catch {
      /* noop */
    }

    // 3. MCP 服务器（脱敏，同 GET /api/mcp/servers）
    try {
      result.mcp_servers = loadMcpRaw().map((e) => redactSensitive(e));
    } catch {
      /* noop */
    }

    // 4. MCP 自动发现——从活跃 pi 会话的工具注册表读 `mcp__<server>__<tool>`；
    //    没有活跃会话或 MCP 尚未连接时为空数组（不伪造静态条目）。
    try {
      result.discovered_mcp = deps.mcpTools?.() ?? [];
    } catch {
      result.discovered_mcp = [];
    }

    // 5. Provider 列表（providers.yaml → 前端展示字段映射）
    try {
      const providers = loadProviders();
      result.providers = providers.map((p) => ({
        id: p.id ?? null,
        name: p.label ?? p.name ?? null,
        provider: p.provider_type ?? p.provider ?? null,
        model: Array.isArray(p.models) && p.models.length > 0 ? p.models[0] : null,
        enabled: p.enabled ?? true,
      }));
    } catch {
      /* noop */
    }

    // 5.5 系统环境
    try {
      result.env = {
        // 会话的工作目录，不是后端进程的 cwd（后者通常是 `bun-backend/`，
        // 页面标成「工作目录」会让用户以为 Agent 在子目录里干活）。
        cwd: path.resolve(
          process.env.MAXMA_DATA_DIR ?? process.env.MAXMA_PROJECT_ROOT ?? bundleDir(),
        ),
        process_cwd: process.cwd(),
        platform: process.platform,
        project_root: process.env.MAXMA_PROJECT_ROOT ?? "",
      };
      result.system = {
        sidecar_available: true,
        session_count: deps.sessionCount(),
      };
    } catch {
      /* noop */
    }

    // 6. 记忆统计
    try {
      result.memory = memoryStats();
    } catch {
      /* noop */
    }

    // 7. 配置来源分析
    try {
      result.config_sources = getConfigSources();
    } catch {
      /* noop */
    }

    // 8. Phase4 能力清单
    try {
      Object.assign(result, buildManifest(deps, result));
    } catch {
      /* noop */
    }

    return c.json(result);
  });

  // 项目信任：W0b 的读写口。信任键用 realpath(cwd)，与内核解析保持同一套规则。
  // 这里只改信任存储；已存在的会话需要用户点「重新加载」或新建会话后生效。
  const projectTrustStatus = (cwd: string) => {
    const agentDir = process.env.PI_CODING_AGENT_DIR
      ? path.resolve(process.env.PI_CODING_AGENT_DIR)
      : path.join(os.homedir(), ".pi", "agent");
    const defaultRaw = String(getSettingValue("defaultProjectTrust") ?? "ask");
    const defaultProjectTrust = defaultRaw === "always" || defaultRaw === "never" ? defaultRaw : "ask";
    const stored = isProjectTrusted(agentDir, cwd);
    const trusted = defaultProjectTrust === "always" ? true : defaultProjectTrust === "never" ? false : stored;
    return {
      cwd: path.resolve(cwd),
      trusted,
      stored,
      default_project_trust: defaultProjectTrust,
      source: defaultProjectTrust === "always"
        ? "default:always"
        : defaultProjectTrust === "never"
          ? "default:never"
          : stored ? "project-store" : "default:ask",
      store_path: projectTrustStorePath(agentDir),
    };
  };

  app.get("/api/project-trust", (c) => {
    const cwd = c.req.query("cwd") || path.resolve(
      process.env.MAXMA_DATA_DIR ?? process.env.MAXMA_PROJECT_ROOT ?? bundleDir(),
    );
    return c.json(projectTrustStatus(cwd));
  });

  app.post("/api/project-trust", async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : "";
    if (!cwd) return c.json({ detail: "缺少 cwd" }, 400);
    if (typeof body.trusted !== "boolean") return c.json({ detail: "trusted 必须是布尔值" }, 400);
    const resolved = path.resolve(cwd);
    try {
      if (!fs.statSync(resolved).isDirectory()) return c.json({ detail: "cwd 不是目录" }, 400);
    } catch {
      return c.json({ detail: "cwd 不存在" }, 400);
    }
    const agentDir = process.env.PI_CODING_AGENT_DIR
      ? path.resolve(process.env.PI_CODING_AGENT_DIR)
      : path.join(os.homedir(), ".pi", "agent");
    setProjectTrusted(agentDir, resolved, body.trusted);
    return c.json({ ...projectTrustStatus(resolved), changed: true });
  });

  // Skills 自动发现：使用 pi 官方 loader，和实际会话使用同一套默认目录。
  app.get("/api/skills/discovered", (c) => {
    try {
      const result = discoverMaxmaSkills();
      const skills = result.skills;
      if (c.req.query("details") === "1") {
        return c.json({ skills, diagnostics: result.diagnostics });
      }
      return c.json(skills);
    } catch (err) {
      console.warn(`[skills] discovery failed: ${String(err)}`);
      return c.json(c.req.query("details") === "1" ? { skills: [], diagnostics: [{ message: String(err) }] } : []);
    }
  });


  // SkillHub 市场翻页/回退频繁；正向 60s、失败 30s，断网连点不会积压 15s 超时请求。
  const SKILL_MARKET_TTL_MS = 60_000;
  const SKILL_MARKET_FAIL_TTL_MS = 30_000;
  const skillMarketCache = new Map<string, { at: number; ok: boolean; body: unknown }>();
  const rememberSkillMarket = (key: string, value: { at: number; ok: boolean; body: unknown }) => {
    if (skillMarketCache.size >= 200) {
      const oldest = skillMarketCache.keys().next().value;
      if (oldest !== undefined) skillMarketCache.delete(oldest);
    }
    skillMarketCache.set(key, value);
  };

  app.get("/api/skills/market", async (c) => {
    const keyword = (c.req.query("q") ?? "").trim().slice(0, 160);
    const page = Math.max(1, Math.min(5000, Number(c.req.query("page") ?? 1) || 1));
    const pageSize = Math.max(1, Math.min(50, Number(c.req.query("page_size") ?? 20) || 20));
    const key = `${keyword}\u0000${page}\u0000${pageSize}`;
    const cached = skillMarketCache.get(key);
    if (cached && Date.now() - cached.at < (cached.ok ? SKILL_MARKET_TTL_MS : SKILL_MARKET_FAIL_TTL_MS)) {
      return c.json(cached.body, cached.ok ? 200 : 502);
    }
    const fail = (detail: string) => {
      rememberSkillMarket(key, { at: Date.now(), ok: false, body: { detail } });
      return c.json({ detail }, 502);
    };
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize), sortBy: "downloads", order: "desc" });
    if (keyword) query.set("keyword", keyword);
    try {
      const response = await fetch("https://api.skillhub.cn/api/skills?" + query.toString(), { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return fail("SkillHub 暂不可用（HTTP " + response.status + "）");
      const payload = await response.json() as { code?: number; message?: string; data?: { total?: number; skills?: unknown[] } };
      if (payload.code !== 0 || !payload.data) return fail(payload.message ?? "SkillHub 响应异常");
      const body = { total: payload.data.total ?? 0, skills: payload.data.skills ?? [], page, page_size: pageSize };
      rememberSkillMarket(key, { at: Date.now(), ok: true, body });
      return c.json(body);
    } catch (error) {
      return fail("SkillHub 连接失败: " + (error instanceof Error ? error.message : String(error)));
    }
  });

  app.post("/api/skills/market/install", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const slug = typeof body.slug === "string" ? body.slug.trim() : "";
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(slug)) return c.json({ detail: "无效的 Skill 标识" }, 400);

    const installRoot = getUserSkillsDir();
    const target = path.join(installRoot, slug);
    if (fs.existsSync(target)) return c.json({ detail: "Skill 已安装: " + slug }, 409);

    // 下载 → 结构校验 → 原子落盘。校验与扩展市场**同一实现**
    // （services/package-integrity.ts）：两份拷贝会漂移，而这类漏洞的
    // 后果是「写到你磁盘任意位置」，漏一次就是事故。
    let archive: Uint8Array;
    try {
      const response = await fetch("https://api.skillhub.cn/api/v1/download?slug=" + encodeURIComponent(slug), {
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) return c.json({ detail: "SkillHub 下载失败（HTTP " + response.status + "）" }, 502);
      archive = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      return c.json({ detail: "Skill 下载失败: " + (error instanceof Error ? error.message : String(error)) }, 502);
    }

    try {
      const entries = await readZipEntries(archive);
      const skillFile = entries.find(([name]) => name === "SKILL.md" || name.endsWith("/SKILL.md"));
      if (!skillFile) return c.json({ detail: "压缩包中没有 SKILL.md" }, 422);
      const rootPrefix = skillFile[0].endsWith("/SKILL.md") ? skillFile[0].slice(0, -"SKILL.md".length) : "";
      writeZipEntries(target, entries, rootPrefix);
      return c.json({ status: "installed", slug, path: target });
    } catch (error) {
      if (error instanceof PackageIntegrityError) return c.json({ detail: "Skill 安装失败: " + error.message }, 422);
      return c.json({ detail: "Skill 安装失败: " + (error instanceof Error ? error.message : String(error)) }, 502);
    }
  });

  return app;
}
