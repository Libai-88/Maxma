/**
 * services/extension-installs.ts — 市场安装记录（EXT-MARKET-001 更新检测）。
 *
 * ## 为什么需要它
 *
 * 「有没有新版本」需要知道**装的是哪一版**。而扩展目录里的 `package.json`
 * 是包作者写的，作者可以不写 version、可以写错、也可以在更新时不改——它不是
 * 我们的记录。所以安装时把「我装了什么」单独记一份，放在扩展目录**外面**：
 *
 *   <data>/api/data/extension-installs.json
 *
 * 不放进 `<agentDir>/extensions/` 是因为 pi 会扫那个目录（`discoverExtensionsInDir`
 * 读一级 `.ts`/`.js` 与子目录），多一个文件虽然不致命，但没有理由去赌它的
 * 发现规则将来不变。
 *
 * ## 记录什么，为什么
 *
 * - `version`：判断「有新版本」的依据（与索引里的 version 比）。
 * - `sha256`：**比版本更硬的依据**。作者可能只改代码不改版本号，摘要会变；
 *   两者都记，界面上能说清「同版本但内容变了」。
 * - `installed_at` / `updated_at`：用户问「什么时候装的」时能答。
 * - `source`：区分「市场装的」与「用户手放的」。卸载接口只认前者。
 */

import * as path from "node:path";

import { getApiDataDir } from "../app-paths";
import { readJsonSafe, writeJsonAtomic } from "../yaml-store";

export interface ExtensionInstallRecord {
  /** 安装时索引里的版本。 */
  version: string;
  /** 安装时校验通过的包摘要（小写 hex）。 */
  sha256: string;
  /** ISO 时间。 */
  installed_at: string;
  /** 最后一次更新的 ISO 时间；从未更新过则等于 installed_at。 */
  updated_at: string;
  /** 固定 "market"：只有市场装的才进这份记录。 */
  source: "market";
}

interface InstallsDocument {
  version: 1;
  extensions: Record<string, ExtensionInstallRecord>;
}

function installsFile(): string {
  return path.join(getApiDataDir(), "extension-installs.json");
}

function readDoc(): InstallsDocument {
  const parsed = readJsonSafe<Partial<InstallsDocument>>(installsFile());
  if (!parsed || parsed.version !== 1 || !parsed.extensions || typeof parsed.extensions !== "object") {
    return { version: 1, extensions: {} };
  }
  // 逐项校验形状：这份文件可被手改坏，坏条目直接丢（不影响其它扩展）。
  const extensions: Record<string, ExtensionInstallRecord> = {};
  for (const [id, record] of Object.entries(parsed.extensions)) {
    if (
      record &&
      typeof record === "object" &&
      typeof (record as ExtensionInstallRecord).version === "string" &&
      typeof (record as ExtensionInstallRecord).sha256 === "string" &&
      typeof (record as ExtensionInstallRecord).installed_at === "string"
    ) {
      extensions[id] = record as ExtensionInstallRecord;
    }
  }
  return { version: 1, extensions };
}

/** 全部安装记录。 */
export function listInstallRecords(): Record<string, ExtensionInstallRecord> {
  return readDoc().extensions;
}

/** 单条记录；没有则 null。 */
export function getInstallRecord(id: string): ExtensionInstallRecord | null {
  return readDoc().extensions[id] ?? null;
}

/** 记录一次安装。 */
export function recordInstall(id: string, version: string, sha256: string): ExtensionInstallRecord {
  const doc = readDoc();
  const now = new Date().toISOString();
  const record: ExtensionInstallRecord = {
    version,
    sha256,
    installed_at: now,
    updated_at: now,
    source: "market",
  };
  doc.extensions[id] = record;
  writeJsonAtomic(installsFile(), doc);
  return record;
}

/**
 * 记录一次更新：保留原 `installed_at`，只推 `updated_at`。
 *
 * 保留首次安装时间是有用的——用户问「这东西什么时候装的」时，
 * 更新几次之后 `installed_at` 仍应是第一次。
 */
export function recordUpdate(id: string, version: string, sha256: string): ExtensionInstallRecord {
  const doc = readDoc();
  const prev = doc.extensions[id];
  const now = new Date().toISOString();
  const record: ExtensionInstallRecord = {
    version,
    sha256,
    installed_at: prev?.installed_at ?? now,
    updated_at: now,
    source: "market",
  };
  doc.extensions[id] = record;
  writeJsonAtomic(installsFile(), doc);
  return record;
}

/** 删除记录（卸载时）。 */
export function forgetInstall(id: string): void {
  const doc = readDoc();
  if (!(id in doc.extensions)) return;
  delete doc.extensions[id];
  writeJsonAtomic(installsFile(), doc);
}

/**
 * 比较两个版本号，返回 -1 / 0 / 1。
 *
 * 只做语义化版本的数值比较（`1.10.0 > 1.9.0`），不处理预发布优先级
 * （`1.0.0-beta` 与 `1.0.0` 视为相等）——市场里的扩展是人工审核发布的，
 * 不会用预发布做灰度，为它引入完整的 semver 实现不值得。
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] =>
    v
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}
