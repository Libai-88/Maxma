/**
 * kernel/engine-info.ts — 引擎身份的唯一出口（pi 版本 + 包名）。
 *
 * ## 为什么放这里而不是 bun-backend
 *
 * `docs`/`kernel/types.ts` 立的纪律是"只有本目录允许 import `@earendil-works/*`"。
 * 后端要展示引擎版本，也必须经这里出去，否则纪律又多一个绕过者。
 *
 * ## 版本来源
 *
 * pi 在产物中以外部依赖运行，`VERSION` 会读取包内 package.json 的版本；
 * 若运行环境拿不到该文件，再回落到 `pi-contract.ts` 的声明值。
 */

import { VERSION as PI_CODING_AGENT_VERSION, getAgentDir } from "@earendil-works/pi-coding-agent";
import * as path from "node:path";

import { PI_PROVIDER_API_RENAMES, PI_PROVIDER_APIS, PI_ENGINE_VERSION } from "./pi-contract";

/** pi 根模块导出的当前运行版本。 */
const PI_REPORTED_VERSION = PI_CODING_AGENT_VERSION;

/** 引擎版本：优先使用 pi 自报版本，读不到 package.json 时回落 Maxma 声明值。 */
export function engineVersion(): string {
  return PI_REPORTED_VERSION && PI_REPORTED_VERSION !== "0.0.0"
    ? PI_REPORTED_VERSION
    : PI_ENGINE_VERSION;
}

/** 引擎标识，供 /api/capabilities 与诊断导出如实标注"当前跑的是哪个引擎的哪个版本"。 */
export function engineIdentity(): { name: string; version: string } {
  return { name: "@earendil-works/pi-coding-agent", version: engineVersion() };
}

/**
 * 语义化版本比较：`versionAtLeast("1.0.3", "1.0.3") === true`。
 * 只取 major.minor.patch 的数值，忽略预发布后缀（上游不发 prerelease）。
 */
export function versionAtLeast(current: string, target: string): boolean {
  const a = current.split(".").map((n) => parseInt(n, 10) || 0);
  const b = target.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}

/**
 * **当前安装的引擎**认识的 api 标识集合。
 *
 * 改名不能靠"两个名字都收进白名单"糊过去：那样在 0.99.0 上会把一个引擎并不认识
 * 的名字当成合法 api，用户配置 Azure 时从"静默回落 openai-completions"变成
 * "发送时报错"——修 bug 顺手造出一条新的用户可见报错路径。
 *
 * 正确做法是按版本选实名：`since` 之前用旧名，之后用新名；**两个方向都能解析**，
 * 所以升级当天不需要改任何用户配置，也不会报错。
 */
export function engineApiNames(): string[] {
  const version = engineVersion();
  const out = new Set<string>(PI_PROVIDER_APIS);
  for (const rename of PI_PROVIDER_API_RENAMES) {
    if (versionAtLeast(version, rename.since)) {
      out.delete(rename.from);
      out.add(rename.to);
    } else {
      out.delete(rename.to);
      out.add(rename.from);
    }
  }
  return [...out];
}

/** 把一个 api/provider 名归一到当前引擎认识的写法。 */
export function resolveEngineApiName(name: string): string {
  const known = new Set(engineApiNames());
  if (known.has(name)) return name;
  for (const rename of PI_PROVIDER_API_RENAMES) {
    const useNew = versionAtLeast(engineVersion(), rename.since);
    if (name === rename.from) return useNew ? rename.to : rename.from;
    if (name === rename.to) return useNew ? rename.to : rename.from;
  }
  return name;
}

/**
 * 引擎配置目录落点诊断。
 *
 * ## 为什么要有这个
 *
 * 便携版与桌面壳靠一个环境变量把 pi 的配置目录搬进包内数据目录
 * （`desktop/electron/main.cjs:121`、`start.bat:10` 等注入 `PI_CODING_AGENT_DIR`），
 * 而这个名字是 pi **自己拼出来的**：`config.js:432` 的
 * `ENV_AGENT_DIR = ${APP_NAME.toUpperCase()}_CODING_AGENT_DIR`。
 * 上游一改命名（或改 `getAgentDir()` 的回落语义），注入就**静默失效**：
 * 便携包会把会话/凭据/设置写进用户主目录的 `~/.pi/agent`，既不迁移也不报错。
 *
 * ## 判据
 *
 * 不去比字符串（那等于再赌一次 env 名），而是**验结果**：直接问引擎
 * `getAgentDir()` 现在解析到哪儿，再判断它是否落在期望的数据目录内。
 * env 名换了、回落逻辑变了，这里都会当场发现。
 */
export function agentDirDiagnostics(expectedRoot?: string): {
  agent_dir: string;
  expected_root: string | null;
  agent_dir_inside_expected: boolean | null;
} {
  let agentDir = "";
  try {
    agentDir = getAgentDir();
  } catch (err) {
    agentDir = `(getAgentDir 失败: ${String(err)})`;
  }
  if (!expectedRoot) {
    return { agent_dir: agentDir, expected_root: null, agent_dir_inside_expected: null };
  }

  const resolvedAgent = path.resolve(agentDir);
  const resolvedExpected = path.resolve(expectedRoot);
  const inside =
    resolvedAgent === resolvedExpected ||
    resolvedAgent.startsWith(resolvedExpected + path.sep);
  return {
    agent_dir: resolvedAgent,
    expected_root: resolvedExpected,
    agent_dir_inside_expected: inside,
  };
}
