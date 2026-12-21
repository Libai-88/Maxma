/**
 * routes/extension-market.ts — 扩展市场（EXT-MARKET-001）。
 *
 * ## 信任模型：签名，不是审查
 *
 * pi 扩展**不是沙箱**（`docs/security-contract.md` §3.1）：`jiti.import()` 在同进程
 * 直接加载，扩展代码拥有与 Maxma 相同的用户权限——能 `exec`、能读全部会话、
 * 能改发给模型的提示词。所以「审查代码」不可行：恶意行为可以藏在任何地方，
 * 静态扫描永远追不上。
 *
 * 这里改用**控制谁能发布**：只有官方 Ed25519 私钥签过的 `index.json` 才被采信。
 * `index.json` 是唯一信任根，它列出每个扩展包的 sha256；验一次签名即可信整份清单，
 * 无需逐包签名。用户装到的包，其摘要必须与已验签清单逐字节一致。
 *
 * ## 结构层校验与技能市场共用
 *
 * 路径穿越、条目上限、解压炸弹、目录声明不一致——这些在
 * `services/package-integrity.ts` 里，与 `POST /api/skills/market/install` 同一实现。
 * 两份拷贝会漂移，而这类漏洞的后果是「写到你磁盘任意位置」。
 *
 * ## 未配置公钥时整个市场关闭
 *
 * `MARKET_PUBLIC_KEY_B64` 为空 → `GET /api/extensions/market` 返回
 * `enabled: false` + 原因，安装端点 501。**不降级为「不验签」**：那等于把
 * 「装了就等于信任官方」换成「装了就等于信任任何人」。
 */

import { Hono } from "hono";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { defaultAgentDir, extensionsDirFor } from "../../../bun-sidecar/src/kernel/extensions";
import { describeDepProblems, scanExtensionImports, verifyDeclaredDeps } from "../services/extension-deps";
import { replaceDirectoryAtomically } from "../services/atomic-replace";
import { markUpdateLogSeen, readUpdateLog } from "../services/extension-update-log";
import { probeExtensionsSnapshot } from "../../../bun-sidecar/src/kernel/pi-session";
import { maxmaProjectRoot } from "../../../bun-sidecar/src/kernel/project-paths";
import {
  compareVersions,
  forgetInstall,
  getInstallRecord,
  listInstallRecords,
  recordInstall,
  recordUpdate,
} from "../services/extension-installs";
import {
  digestMatches,
  MARKET_PUBLIC_KEY_B64,
  PackageIntegrityError,
  readZipEntries,
  sha256Hex,
  verifyIndexSignature,
  writeZipEntries,
} from "../services/package-integrity";

/** 市场索引地址（GitHub Releases 上的固定资产）。 */
function marketIndexUrl(): string {
  // 每次调用时读 env：测试要能在同一进程里换地址（模块级常量做不到）。
  return (
    process.env.MAXMA_MARKET_INDEX_URL ??
    "https://github.com/Libai-88/Maxma/releases/download/extensions/index.json"
  );
}

/** 索引缓存：避免每次打开扩展页都打一次 GitHub。 */
const INDEX_TTL_MS = 10 * 60_000;

interface MarketEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  /** 下载地址（GitHub Release 资产）。 */
  url: string;
  /** 包的 SHA-256（小写 hex）。 */
  sha256: string;
  /** 字节数，用于安装前展示与上限预检。 */
  size?: number;
  tags?: string[];
}

interface MarketIndex {
  version: 1;
  generated_at?: string;
  extensions: MarketEntry[];
}

interface CachedIndex {
  at: number;
  index: MarketIndex | null;
  /** 失败原因；index 为 null 时非空。 */
  error: string;
}

let cache: CachedIndex | null = null;

/** 清空缓存（测试与「刷新」按钮用）。 */
export function clearMarketCache(): void {
  cache = null;
}

/**
 * 拉取并验签市场索引。
 *
 * 签名覆盖的是**原始字节**，不是解析后的对象——重序列化会改键序/空白，
 * 签名必然对不上。所以这里先 `arrayBuffer()` 再解析。
 */
async function fetchIndex(force = false): Promise<CachedIndex> {
  if (!force && cache && Date.now() - cache.at < INDEX_TTL_MS) return cache;

  if (!MARKET_PUBLIC_KEY_B64) {
    cache = { at: Date.now(), index: null, error: "扩展市场未配置签名公钥，已关闭" };
    return cache;
  }

  try {
    const indexUrl = marketIndexUrl();
    const response = await fetch(indexUrl, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      cache = { at: Date.now(), index: null, error: `市场索引不可用（HTTP ${response.status}）` };
      return cache;
    }
    const raw = new Uint8Array(await response.arrayBuffer());

    // 签名来源：优先响应头（自建服务可设），否则读同目录的 `index.sig`。
    // GitHub Releases 不支持自定义响应头，所以发布形态下走的是后者。
    let signature = response.headers.get("x-market-signature") ?? "";
    if (!signature) {
      try {
        // 索引名是 index.json，签名名是 index.sig（去掉 .json 后缀再加 .sig）。
        const sigUrl = indexUrl.replace(/\.json$/i, "") + ".sig";
        const sigResponse = await fetch(sigUrl, { signal: AbortSignal.timeout(15_000) });
        if (sigResponse.ok) signature = (await sigResponse.text()).trim();
      } catch {
        /* 拉不到签名 = 下面按缺失处理 */
      }
    }
    if (!signature) {
      cache = { at: Date.now(), index: null, error: "市场索引缺少签名，已拒绝" };
      return cache;
    }
    // 公钥可被环境变量覆盖：测试要能在不碰发布私钥的前提下验签。
    // 生产不设这个变量，走代码里的常量。
    const publicKey = process.env.MAXMA_MARKET_PUBLIC_KEY || undefined;
    if (!(await verifyIndexSignature(raw, signature, publicKey))) {
      cache = { at: Date.now(), index: null, error: "市场索引签名校验失败，已拒绝" };
      return cache;
    }

    const parsed = JSON.parse(new TextDecoder().decode(raw)) as Partial<MarketIndex>;
    if (parsed.version !== 1 || !Array.isArray(parsed.extensions)) {
      cache = { at: Date.now(), index: null, error: "市场索引格式不正确" };
      return cache;
    }
    // 逐项校验形状：外部输入，任一项不合格整份拒绝（不做「跳过坏的」）。
    const extensions: MarketEntry[] = [];
    for (const item of parsed.extensions) {
      if (
        !item ||
        typeof item !== "object" ||
        typeof (item as MarketEntry).id !== "string" ||
        typeof (item as MarketEntry).name !== "string" ||
        typeof (item as MarketEntry).version !== "string" ||
        typeof (item as MarketEntry).url !== "string" ||
        typeof (item as MarketEntry).sha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test((item as MarketEntry).sha256)
      ) {
        cache = { at: Date.now(), index: null, error: "市场索引含格式不正确的条目" };
        return cache;
      }
      extensions.push(item as MarketEntry);
    }

    cache = { at: Date.now(), index: { version: 1, generated_at: parsed.generated_at, extensions }, error: "" };
    return cache;
  } catch (error) {
    cache = { at: Date.now(), index: null, error: `市场索引拉取失败：${(error as Error).message}` };
    return cache;
  }
}

/** 已安装的扩展 id（= `<extensions_dir>` 下的直接子目录名）。 */
function installedIds(): Set<string> {
  const root = extensionsDirFor(defaultAgentDir());
  try {
    return new Set(
      fs
        .readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
    );
  } catch {
    return new Set();
  }
}


/**
 * 下载并校验一个市场条目，成功后原子落盘到 `target`。
 *
 * 顺序不能反：**先比摘要再解包**——摘要不对就根本不解它。
 * 安装与更新共用这一条链，避免两份实现漂移（一处修了洞另一处没修）。
 */
async function downloadAndVerify(
  entry: MarketEntry,
  target: string,
): Promise<{ ok: true } | { ok: false; status: 502 | 422 | 500; detail: string }> {
  let archive: Uint8Array;
  try {
    const response = await fetch(entry.url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) return { ok: false, status: 502, detail: `下载失败（HTTP ${response.status}）` };
    archive = new Uint8Array(await response.arrayBuffer());
  } catch (err) {
    return { ok: false, status: 502, detail: `下载失败：${(err as Error).message}` };
  }

  if (!digestMatches(entry.sha256, sha256Hex(archive))) {
    return { ok: false, status: 502, detail: "包摘要与已验签清单不一致，已拒绝安装" };
  }

  try {
    const entries = await readZipEntries(archive);
    const indexFile = entries.find(([name]) => name === "index.ts" || name.endsWith("/index.ts"));
    if (!indexFile) return { ok: false, status: 422, detail: "包内没有 index.ts，不是合法的 pi 扩展" };
    const rootPrefix = indexFile[0].endsWith("/index.ts") ? indexFile[0].slice(0, -"index.ts".length) : "";
    writeZipEntries(target, entries, rootPrefix);
    return { ok: true };
  } catch (err) {
    if (err instanceof PackageIntegrityError) return { ok: false, status: 422, detail: err.message };
    return { ok: false, status: 500, detail: `安装失败：${(err as Error).message}` };
  }
}

/**
 * 安装/更新后的依赖校验：先静态核对声明，再真跑一次加载。
 *
 * 静态查得出「声明的包不在目录里」；动态 `require` 只有真加载才发现。
 * 所以两条都跑——静态那条能给出精确的缺失包名，动态那条是最终裁判。
 *
 * @returns 问题列表；空数组表示能正常加载。
 */
/**
 * 最近一次校验里「无法静态判定」的动态 import。
 *
 * 用模块级变量而不是改 verifyInstalledExtension 的返回类型：那个函数只该回答
 * 「能不能装」，盲区是给界面看的附注，混进错误列表会让人以为装失败了。
 * 安装/更新都是串行的（同一时刻只有一个 HTTP 请求在改扩展目录），
 * 所以这个暂存不会串号。
 */
let lastUnresolvable: Array<{ expression: string; kind: "template" | "non-literal" }> = [];

async function verifyInstalledExtension(id: string, target: string): Promise<string[]> {
  const problems: string[] = [];
  lastUnresolvable = [];

  // 1) 声明的 dependencies 是否真的带在包里。
  problems.push(...describeDepProblems(verifyDeclaredDeps(target)));

  // 2) **静态扫描 import**：这是唯一能在安装时发现「依赖没带」的手段。
  //
  //    实测 jiti 对未使用的缺失 import 完全不报错：
  //      import { missing } from "not-bundled-lib";   // 加载成功
  //    只有真正读到 missing 才抛 Cannot find package。而扩展常常在命令
  //    处理函数里才用到依赖——「装的时候没问题、模型真调用时才炸」。
  const scan = scanExtensionImports(target);
  if (scan.unresolved.length > 0) {
    problems.push(
      `代码 import 了但未随包的依赖：${scan.unresolved.join("、")}（作者需要把这些包放进扩展的 node_modules）`,
    );
  }
  // 无法静态判定的动态 import **不阻断安装**——它是合法写法，只是校验盲区。
  // 但必须如实报告，否则用户会以为「没报错 = 依赖都查过了」。
  lastUnresolvable = scan.unresolvable;

  // 3) 真加载一次：能捕获语法错误、顶层副作用抛错等静态扫描看不出的问题。
  //    注意它**不能**替代第 2 步——见上面的实测。
  try {
    const snapshot = await probeExtensionsSnapshot({
      cwd: maxmaProjectRoot(),
      agentDir: defaultAgentDir(),
      disabledExtensions: [],
    });
    const mine = snapshot.errors.filter((entry) => entry.path.includes(target) || entry.path.includes(id));
    for (const entry of mine) problems.push(`加载失败：${entry.error}`);
  } catch (err) {
    problems.push(`无法验证加载：${(err as Error).message}`);
  }

  return problems;
}

/**
 * 供自动更新复用的入口：列出市场条目（含本地状态）。
 *
 * 与 `GET /api/extensions/market` 用同一份逻辑，只是不经过 HTTP。
 * 自动更新必须走这里而不是自己拼，否则「检查」与「安装」看到的世界会不一样。
 */
export async function listMarketEntriesForAutoUpdate(): Promise<
  Array<{
    id: string;
    version: string;
    installed: boolean;
    installed_version?: string | null;
    update_available?: boolean;
    digest_changed?: boolean;
  }>
> {
  const { index } = await fetchIndex();
  if (!index) return [];
  const installed = installedIds();
  const records = listInstallRecords();
  return index.extensions.map((entry) => {
    const record = records[entry.id];
    const onDisk = installed.has(entry.id);
    const versionDiff = record ? compareVersions(entry.version, record.version) : 0;
    const digestChanged = record ? record.sha256 !== entry.sha256 : false;
    return {
      id: entry.id,
      version: entry.version,
      installed: onDisk && Boolean(record),
      installed_version: record?.version ?? null,
      update_available: Boolean(record) && onDisk && (versionDiff > 0 || digestChanged),
      digest_changed: Boolean(record) && onDisk && versionDiff <= 0 && digestChanged,
    };
  });
}

/**
 * 供自动更新复用的入口：静默更新一个扩展。
 *
 * 与 `POST /api/extensions/market/update` 走**完全相同**的链：
 * 下载 → 验签摘要 → 结构校验 → 依赖扫描 → 真加载 → 临时目录替换。
 * 任何一步失败都抛错，且旧版本保持不动。
 */
export async function updateExtensionSilently(id: string): Promise<void> {
  const { index, error } = await fetchIndex();
  if (!index) throw new Error(error || "市场索引不可用");

  const entry = index.extensions.find((item) => item.id === id);
  if (!entry) throw new Error(`市场中没有扩展 '${id}'`);

  const record = getInstallRecord(id);
  if (!record) throw new Error("不是从市场安装的扩展");

  const target = path.join(extensionsDirFor(defaultAgentDir()), id);
  if (!fs.existsSync(target)) throw new Error("扩展目录不存在");

  const staging = `${target}.update-${crypto.randomUUID()}`;
  const result = await downloadAndVerify(entry, staging);
  if (!result.ok) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error(result.detail);
  }

  const problems = await verifyInstalledExtension(id, staging);
  if (problems.length > 0) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error(`新版本无法加载：${problems.join("；")}`);
  }

  replaceDirectoryAtomically(staging, target);

  recordUpdate(id, entry.version, entry.sha256);
}

export function createExtensionMarketRoutes(): Hono {
  const app = new Hono();

  /** 市场列表 + 本地已装状态。签名不可信时 `enabled:false`，前端据此隐藏安装入口。 */
  /**
   * 上次自动更新的结果。前端启动时读一次，seen=false 就提示。
   *
   * 为什么不是一个推送通道：自动更新跑在后端启动后 10 秒，那时前端
   * 可能还没连上 WS；为一个低频事件造全局 WS 通道不值得。落盘 + 拉取
   * 是最小的可靠方案。
   */
  app.get("/api/extensions/market/auto-update-result", (c) => {
    return c.json({ log: readUpdateLog() });
  });

  /** 标记已读。前端展示过就调，避免每次刷新都弹同一句。 */
  app.post("/api/extensions/market/auto-update-result/ack", (c) => {
    markUpdateLogSeen();
    return c.json({ ok: true });
  });

  app.get("/api/extensions/market", async (c) => {
    const force = c.req.query("refresh") === "1";
    if (force) clearMarketCache();
    const { index, error } = await fetchIndex(force);
    const installed = installedIds();
    const records = listInstallRecords();
    return c.json({
      enabled: Boolean(MARKET_PUBLIC_KEY_B64),
      signed: index !== null,
      error: error || null,
      /** 没有签名公钥时整个市场关闭，前端不渲染任何安装按钮。 */
      extensions: (index?.extensions ?? []).map((entry) => {
        const record = records[entry.id];
        const onDisk = installed.has(entry.id);
        // 三种「已装」状态要分开说，界面才不会撒谎：
        //   installed        目录在，且是市场装的（有记录）
        //   unmanaged        目录在，但没记录（用户手放的，我们不知道版本）
        //   update_available 有记录，且索引里的版本更高或摘要变了
        const versionDiff = record ? compareVersions(entry.version, record.version) : 0;
        const digestChanged = record ? record.sha256 !== entry.sha256 : false;
        return {
          ...entry,
          installed: onDisk && Boolean(record),
          unmanaged: onDisk && !record,
          installed_version: record?.version ?? null,
          installed_at: record?.installed_at ?? null,
          updated_at: record?.updated_at ?? null,
          update_available: Boolean(record) && onDisk && (versionDiff > 0 || digestChanged),
          /** 版本没变但包变了：作者只改代码没 bump 版本号。 */
          digest_changed: Boolean(record) && onDisk && versionDiff <= 0 && digestChanged,
        };
      }),
    });
  });

  /** 安装。只有索引里存在、且摘要匹配的包才会落盘。 */
  app.post("/api/extensions/market/install", async (c) => {
    let body: { id?: unknown };
    try {
      body = (await c.req.json()) as { id?: unknown };
    } catch {
      return c.json({ detail: "请求体必须是 JSON" }, 400);
    }
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(id)) return c.json({ detail: "无效的扩展标识" }, 400);

    const { index, error } = await fetchIndex();
    if (!index) return c.json({ detail: error || "市场索引不可用" }, 503);

    const entry = index.extensions.find((item) => item.id === id);
    if (!entry) return c.json({ detail: `市场中没有扩展 '${id}'` }, 404);

    const target = path.join(extensionsDirFor(defaultAgentDir()), id);
    if (fs.existsSync(target)) return c.json({ detail: `扩展已安装：${id}` }, 409);

    const staging = `${target}.install-${crypto.randomUUID()}`;
    const result = await downloadAndVerify(entry, staging);
    if (!result.ok) {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best-effort */ }
      return c.json({ detail: result.detail }, result.status);
    }

    // 装完立刻验证依赖与可加载性；失败只清理独立 staging，最终目录从未出现。
    const problems = await verifyInstalledExtension(id, staging);
    if (problems.length > 0) {
      const cleaned = (() => {
        try {
          fs.rmSync(staging, { recursive: true, force: true });
          return true;
        } catch {
          return false;
        }
      })();
      return c.json({
        detail: cleaned
          ? `扩展无法加载，已回滚：${problems.join("；")}`
          : `扩展无法加载，且临时目录清理失败（${staging}）：${problems.join("；")}`,
      }, 422);
    }

    try {
      fs.renameSync(staging, target);
    } catch (err) {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best-effort */ }
      return c.json({ detail: `扩展安装落盘失败，未改动正式目录：${(err as Error).message}` }, 500);
    }

    // 记录版本与摘要：没有它就无法判断「有没有新版本」。
    recordInstall(id, entry.version, entry.sha256);
    return c.json({
      status: "installed",
      id,
      version: entry.version,
      path: target,
      // 校验盲区：这些动态 import 无法在安装时判定，界面需要如实告诉用户。
      unresolvable_imports: lastUnresolvable,
    });
  });

  /**
   * 更新：把已装的扩展替换成索引里的新版本。
   *
   * 与安装的差别只有两点：目标目录已存在（要先挪走再落盘），以及记录保留
   * 首次安装时间。下载/验签/摘要/结构校验全部复用同一条链。
   */
  app.post("/api/extensions/market/update", async (c) => {
    let body: { id?: unknown };
    try {
      body = (await c.req.json()) as { id?: unknown };
    } catch {
      return c.json({ detail: "请求体必须是 JSON" }, 400);
    }
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(id)) return c.json({ detail: "无效的扩展标识" }, 400);

    const record = getInstallRecord(id);
    if (!record) {
      return c.json({ detail: "这个扩展不是从市场安装的，无法更新（可能是手动放置的）" }, 403);
    }

    // 与自动更新走同一条链（updateExtensionSilently），只是错误映射成 HTTP 状态。
    lastUnresolvable = [];
    try {
      await updateExtensionSilently(id);
    } catch (err) {
      return c.json({ detail: (err as Error).message }, 422);
    }

    return c.json({
      status: "updated",
      id,
      version: getInstallRecord(id)?.version ?? null,
      unresolvable_imports: lastUnresolvable,
    });
  });

  /** 卸载：只允许删市场装出来的目录，不碰用户手放的其它扩展。 */
  app.delete("/api/extensions/market/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(id)) return c.json({ detail: "无效的扩展标识" }, 400);
    if (!getInstallRecord(id)) {
      return c.json({ detail: "这个扩展不是从市场安装的，无法卸载（可能是手动放置的）" }, 403);
    }

    const { index } = await fetchIndex();
    if (!index || !index.extensions.some((item) => item.id === id)) {
      return c.json({ detail: "该扩展不在市场清单里，拒绝删除（可能是用户手动放置的）" }, 403);
    }

    const root = path.resolve(extensionsDirFor(defaultAgentDir()));
    const target = path.resolve(root, id);
    // 越界防护：id 已过正则，这里再核一次父目录，防止符号链接把删除引到别处。
    if (!target.startsWith(root + path.sep)) return c.json({ detail: "扩展路径越界" }, 400);
    if (!fs.existsSync(target)) return c.json({ detail: "扩展未安装" }, 404);

    try {
      fs.rmSync(target, { recursive: true, force: true });
      forgetInstall(id);
      return c.json({ status: "uninstalled", id });
    } catch (err) {
      return c.json({ detail: `卸载失败：${(err as Error).message}` }, 500);
    }
  });

  return app;
}
