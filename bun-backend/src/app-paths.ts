/**
 * app-paths.ts — 路径解析（api/app_paths.py 的 Bun 直译，阶段二 2.0）。
 *
 * 与 Python 版保持同一套目录语义，保证灰度期两端读写同一批数据文件：
 *   开发模式：BUNDLE_DIR = DATA_DIR = 项目根目录
 *   便携模式：可执行文件旁 data/（需 portable.flag）
 *   标准打包：%APPDATA%/MaxmaHere
 *
 * ⚠️ 全部路径导出为**惰性 getter**（每次调用读 env）——测试隔离（per-test
 * 临时数据目录）与运行时 env 变更都依赖这一点；不要缓存返回值。
 * 阶段二打包形态为 Bun 单文件可执行（无 PyInstaller _MEIPASS）。
 */

import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";

export const PORTABLE_FLAG_FILENAME = "portable.flag";

/**
 * 成品布局自检：`server.js` 旁边就是 `portable.flag` 或 `web/dist/index.html`。
 * 为什么需要：此前 打包资源根 完全依赖启动器导出的 MAXMA_BUNDLE_DIR。用户绕过
 * MaxmaHere.bat（直接 `bun.exe run server.js`、或双击 server.js）时，根会退到包的
 * **上一层**，于是随包技能（`.maxma/skills/`）与前端（`web/dist`）全部“找不到”——
 * 现象就是「文件明明都在，但提示读不到 skills、生成式 UI 不可用、页面 404」。
 */
export function looksPackaged(dir: string): boolean {
  try {
    return (
      fs.existsSync(path.join(dir, PORTABLE_FLAG_FILENAME)) ||
      fs.existsSync(path.join(dir, "web", "dist", "index.html"))
    );
  } catch {
    return false;
  }
}

/** 打包资源根目录（只读）。成品布局=脚本同目录；开发模式 = 项目根。 */
export function bundleDir(): string {
  if (process.env.MAXMA_BUNDLE_DIR) return path.resolve(process.env.MAXMA_BUNDLE_DIR);
  if (looksPackaged(import.meta.dir)) return import.meta.dir;
  return path.resolve(path.join(import.meta.dir, "..", ".."));
}

function checkPortable(): boolean {
  try {
    const exeDir = process.env.MAXMA_EXE_DIR;
    if (!exeDir) return false;
    return fs.existsSync(path.join(exeDir, PORTABLE_FLAG_FILENAME));
  } catch {
    return false;
  }
}

/** 用户数据根目录（可写）。 */
export function dataDir(): string {
  if (process.env.MAXMA_DATA_DIR) return path.resolve(process.env.MAXMA_DATA_DIR);
  const exeDir = process.env.MAXMA_EXE_DIR;
  if (exeDir && checkPortable()) {
    return path.join(path.resolve(exeDir), "data");
  }
  // 成品布局：数据落在脚本旁的 data/（便携语义，删目录即卸载）
  if (looksPackaged(import.meta.dir)) return path.join(import.meta.dir, "data");
  // 开发模式：数据就在项目根目录
  return bundleDir();
}

export function isPortable(): boolean {
  return checkPortable();
}

// ── 常用子路径快捷方式（与 Python 版同名同义，惰性） ──

/** 打包资源（只读） */
export const getWebDistDir = (): string => path.join(bundleDir(), "web", "dist");
export const getConfigDir = (): string => path.join(bundleDir(), "config");
export const getPersonasDir = (): string => path.join(getConfigDir(), "personas");

/** 用户数据（可写） */
export const getPersonasDataDir = (): string => path.join(dataDir(), "config", "personas");
export const getApiDataDir = (): string => path.join(dataDir(), "api", "data");
export const getLogsDir = (): string => path.join(dataDir(), "logs");
export const getUploadsDir = (): string => path.join(dataDir(), "uploads");

/**
 * 用户级 skills 安装根。默认 `os.homedir()/.agents/skills`，可用
 * `MAXMA_USER_SKILLS_DIR` 覆盖（与 `MAXMA_DATA_DIR` 同一信任级：都由启动器/
 * 测试注入，不接受请求体传值——这个路径决定 Skill 安装写到哪，不能让 HTTP 侧控制）。
 *
 * 为什么要显式覆盖口而不是让测试改 `HOME`：Bun 的 `os.homedir()` 在 Linux 上
 * 不跟随 `$HOME`（Windows 上读 `USERPROFILE`，所以本地一直是绿的），
 * 靠改环境变量的测试在 CI 上会把文件写到真实家目录然后读不到。
 */
export const getUserSkillsDir = (): string =>
  process.env.MAXMA_USER_SKILLS_DIR
    ? path.resolve(process.env.MAXMA_USER_SKILLS_DIR)
    : path.join(os.homedir(), ".agents", "skills");

/** news.yaml（与 Python NEWS_YAML_PATH 一致）。 */
export const getNewsYamlPath = (): string => path.join(getApiDataDir(), "news.yaml");
/** providers.yaml（与 Python PROVIDERS_YAML_PATH 一致）。 */
export const getProvidersYamlPath = (): string => path.join(getApiDataDir(), "providers.yaml");
/** mcp_servers.yaml（与 Python MCP_CONFIG_PATH 一致）。 */
export const getMcpConfigPath = (): string => path.join(getApiDataDir(), "mcp_servers.yaml");
/** mcp_oauth_tokens.yaml（与 Python mcp_oauth.OAUTH_TOKENS_PATH 一致）。 */
export const getMcpOAuthTokensPath = (): string => path.join(getApiDataDir(), "mcp_oauth_tokens.yaml");
/** Fernet 凭据密钥文件（与 Python API_DATA_DIR/credential.key 一致）。 */
export const getCredentialKeyPath = (): string => path.join(getApiDataDir(), "credential.key");
/** 引导状态文件（与 Python ONBOARDING_STATE_PATH 一致）。 */
export const getOnboardingStatePath = (): string => path.join(dataDir(), "config", "onboarding.json");

// ── 插件子系统（PLUGIN-001） ──

/** 已安装插件的根目录。 */
export const getPluginsDir = (): string => path.join(dataDir(), "plugins");

/** 插件注册表（启用状态、安装来源等）。 */
export const getPluginsRegistryPath = (): string => path.join(getPluginsDir(), "registry.json");

/**
 * DSH 插件子系统的状态根目录。
 *
 * 会作为 `DSH_HOME` / `DSH_JET_HUB_STATE_DIR` 注入插件（见 plugins/dsh/host.ts），
 * 使插件的账号池与令牌留在 Maxma 自己的数据目录内，而不是写用户主目录的 `~/.dsh`。
 */
export const getDshPluginStateDir = (): string => path.join(getPluginsDir(), "dsh");
