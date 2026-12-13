/**
 * services/magpie.ts — Magpie 本地网关作为供应商渠道。
 *
 * Magpie（https://usemagpie.ai）在本机 `127.0.0.1:3425` 跑一个 LLM 网关，
 * 把用户配置的订阅、API key、本地模型与路由组统一暴露成 OpenAI 兼容端点
 * （`/v1/chat/completions`、`/v1/models`）。把它作为**又一个**供应商加进
 * providers.yaml，用户就能在 Maxma 里直接用到 magpie 的整个生态，
 * 而不必在 Maxma 里重复配置每家厂商的 key。
 *
 * 设计要点（对齐 magpie 官方接入文档的明确要求）：
 * 1. **保留用户自己的供应商**，magpie 只是新增一条，不是替换——关掉 magpie
 *    就只是换选另一个渠道。
 * 2. **模型列表从 `/v1/models` 实时读**，不在 Maxma 内置一份：用户会在 magpie
 *    里增删供应商，写死的列表必然过期（这正是现有免费渠道过时的根因）。
 * 3. **不可用时静默降级**：magpie 没装/没跑时，`ensure` 不注入、`sync` 直接
 *    返回未同步，绝不影响 Maxma 自身的其它渠道与启动。
 * 4. 模型 id 原样透传（形如 `auto/deepseek-v4.1-flash`、`group/never-stuck`），
 *    因为这些 id 在 magpie 侧已经是唯一寻址键，重命名只会让路由失配。
 * 5. **端口自动发现**：magpie 的端口存在 `gateway.json` 的 `addr` 里（不是
 *    文档所说的 settings.json —— 实测该文件没有 port 键）。用户改过端口时，
 *    写死 3425 会静默失效，所以每次探测前都先读这个文件。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  findProvider,
  loadProviders,
  saveProviders,
  type ProviderEntry,
} from "../routes/providers/store";
import { encryptApiKey } from "../security/credential-envelope";
import { getCredentialKeyPath } from "../app-paths";

export const MAGPIE_PROVIDER_ID = "magpie";
export const MAGPIE_LABEL = "Magpie 网关";
/** 本机网关默认端口；magpie 的 settings.json 可改端口，用户可手工改 base_url。 */
export const MAGPIE_DEFAULT_BASE_URL = "http://127.0.0.1:3425/v1";
/**
 * 本机访问时 magpie 接受任意 key；用它标明调用来自 Maxma，
 * 这样 magpie 的用量页与按 Agent 的路由规则里会记成 `maxma`。
 */
export const MAGPIE_APP_KEY = "magpie-maxma";

/**
 * magpie 的配置目录（与它自己的解析顺序一致）：
 * `$XDG_CONFIG_HOME/magpie` → `~/.config/magpie`。
 * Windows 上同样落在用户目录下的 `.config`，这是 magpie 的既有行为。
 */
function magpieConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.trim() ? xdg : path.join(os.homedir(), ".config");
  return path.join(base, "magpie");
}

/**
 * 从 `gateway.json` 读出真实监听地址。
 *
 * 这是**端口的权威来源**：magpie 运行时会把自己的 `addr`（如 `127.0.0.1:3425`）
 * 写在这里，改过端口的用户也据此被发现。文件不存在或格式不对时返回 null，
 * 由调用方回落到默认端口——绝不因为读不到而让整个探测失败。
 */
export function discoverMagpieAddr(): string | null {
  try {
    const file = path.join(magpieConfigDir(), "gateway.json");
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const addr = typeof raw.addr === "string" ? raw.addr.trim() : "";
    // 只接受 host:port 形状，避免把异常内容拼进 URL。
    return /^[\w.\-]+:\d+$/.test(addr) ? addr : null;
  } catch {
    return null;
  }
}

/** 由监听地址拼出 OpenAI base URL（探测与渠道配置共用）。 */
export function magpieBaseUrlFromAddr(addr: string | null): string {
  if (!addr) return MAGPIE_DEFAULT_BASE_URL;
  // 0.0.0.0 / :: 是本机监听的全部接口，客户端连回环地址。
  const hostPort = addr.replace(/^0\.0\.0\.0:/, "127.0.0.1:").replace(/^\[::\]:/, "127.0.0.1:");
  return `http://${hostPort}/v1`;
}

/** 当前应使用的 magpie base URL：优先配置发现的端口，其次默认值。 */
export function resolveMagpieBaseUrl(): string {
  return magpieBaseUrlFromAddr(discoverMagpieAddr());
}

const PROBE_TIMEOUT = 2_000;
const SYNC_TIMEOUT = 8_000;

export interface MagpieSyncResult {
  synced: boolean;
  models: string[];
  provider_id: string;
  /** 未同步时的人话原因，供路由层回给前端。 */
  detail?: string;
}

interface MagpieModel {
  id: string;
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoning?: boolean;
}

/** 探测本机 magpie 是否在跑（`/api/hello` 是它的身份探针）。 */
export async function probeMagpie(baseUrl?: string): Promise<boolean> {
  const target = baseUrl ?? resolveMagpieBaseUrl();
  const origin = target.replace(/\/v1\/?$/, "");
  try {
    const resp = await fetch(`${origin}/api/hello`, {
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT),
    });
    if (resp.status >= 300) return false;
    const body = (await resp.json()) as Record<string, unknown>;
    return body?.name === "magpie";
  } catch {
    return false;
  }
}

/**
 * 从 magpie 读模型目录。
 *
 * 只取对话模型（不带 `kind` 的条目）；magpie 的 `/v1/models` 默认就只列对话模型，
 * 图像/视频/嵌入需要显式 `?kind=`，所以这里不需要过滤。
 * 单个模型读不到 context_window 时给一个保守默认值，避免内核把它当 0 处理。
 */
export async function fetchMagpieModels(baseUrl?: string): Promise<MagpieModel[]> {
  const target = baseUrl ?? resolveMagpieBaseUrl();
  let data: unknown;
  try {
    const resp = await fetch(`${target.replace(/\/$/, "")}/models`, {
      headers: { Authorization: `Bearer ${MAGPIE_APP_KEY}` },
      redirect: "manual",
      signal: AbortSignal.timeout(SYNC_TIMEOUT),
    });
    if (resp.status >= 300) {
      console.warn(`[magpie] models fetch HTTP ${resp.status} (non-fatal)`);
      return [];
    }
    data = await resp.json();
  } catch {
    console.warn("[magpie] models fetch failed (non-fatal)");
    return [];
  }

  const items = (data as Record<string, unknown> | null)?.data;
  if (!Array.isArray(items)) return [];

  const out: MagpieModel[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const m = raw as Record<string, unknown>;
    const id = typeof m.id === "string" ? m.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      displayName: typeof m.display_name === "string" ? m.display_name : undefined,
      contextWindow: Number(m.context_window) > 0 ? Number(m.context_window) : undefined,
      maxOutputTokens: Number(m.max_output_tokens) > 0 ? Number(m.max_output_tokens) : undefined,
      reasoning: m.reasoning === true,
    });
  }
  return out;
}

/** 构造内置供应商条目（api_key 走加密信封，与 zen/kilo 同形状）。 */
export function buildMagpieProviderEntry(baseUrl?: string): ProviderEntry {
  return {
    id: MAGPIE_PROVIDER_ID,
    provider_type: "openai",
    label: MAGPIE_LABEL,
    api_key: encryptApiKey(MAGPIE_APP_KEY, getCredentialKeyPath()),
    base_url: baseUrl ?? resolveMagpieBaseUrl(),
    models: [] as string[],
    enabled: true,
    // 保守默认；同步后每条模型各自带 context_window（见 magpieModelMeta）。
    context_window: 128_000,
    builtin: true,
  };
}

/**
 * 幂等注入：仅在 magpie 确实在跑时加入 providers.yaml。
 *
 * 与 zen 的差异：zen 是「离线也注入兜底模型」，magpie 是**本地服务**，
 * 不在跑时注入只会给用户一个选中必报错的空渠道。所以先探测再注入；
 * 已存在的条目一律保留用户改动，只补全缺失字段。
 */
/**
 * 注入与同步共用一把锁。
 *
 * 为什么需要：`loadProviders()` 有 3 秒缓存，而启动期多个后台任务
 * （zen / kilo / magpie）会并发跑。各自读到同一份旧快照、各自 `unshift` 后
 * 写回，后写者覆盖前者 —— 实测在 providers.yaml 里堆出 11 条重复的 magpie。
 * 串行化 + 写前重读，保证「检查-写入」是一个原子段。
 */
let magpieLock: Promise<unknown> = Promise.resolve();

function withMagpieLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = magpieLock.then(fn, fn);
  // 吞掉链上的失败，避免一次错误让后续所有调用都跟着 reject。
  magpieLock = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/** 清掉历史遗留的重复 magpie 条目（只保留第一条）。返回是否发生了清理。 */
function dedupeMagpieEntries(items: ProviderEntry[]): boolean {
  const idx: number[] = [];
  items.forEach((entry, i) => {
    if (entry.id === MAGPIE_PROVIDER_ID) idx.push(i);
  });
  if (idx.length <= 1) return false;
  // 优先保留带模型的那条（用户/同步真正用过的），否则保留第一条。
  let keep = idx[0]!;
  for (const i of idx) {
    const models = items[i]!.models;
    if (Array.isArray(models) && models.length > 0) {
      keep = i;
      break;
    }
  }
  for (let k = idx.length - 1; k >= 0; k--) {
    const i = idx[k]!;
    if (i !== keep) items.splice(i, 1);
  }
  return true;
}

/** 注入主体（调用方必须已持锁）。 */
async function ensureMagpieLocked(): Promise<ProviderEntry | null> {
  const items = loadProviders();

  // 无论注入与否，先清掉历史重复项 —— 这是锁要防的坏状态的修复。
  if (dedupeMagpieEntries(items)) {
    try {
      saveProviders(items);
      console.info("[magpie] removed duplicate provider entries");
    } catch (err) {
      console.error(`[magpie] failed to dedupe provider entries: ${String(err)}`);
    }
  }

  const existing = findProvider(items, MAGPIE_PROVIDER_ID);
  if (existing !== null) {
    // 条目已在：不覆盖 base_url/api_key/模型（用户可能手工改过端口）。
    // magpie 若此刻没跑也不删除——用户可能只是暂时关了它。
    return existing;
  }

  if (!(await probeMagpie())) return null;

  const provider = buildMagpieProviderEntry();
  // 放在列表头：前端无历史选择时优先选第一个 enabled provider。
  items.unshift(provider);
  try {
    saveProviders(items);
  } catch (err) {
    console.error(`[magpie] failed to persist provider entry: ${String(err)}`);
    return null;
  }
  console.info("[magpie] provider injected");
  return provider;
}

export async function ensureMagpieProvider(): Promise<ProviderEntry | null> {
  return withMagpieLock(() => ensureMagpieLocked());
}

/**
 * 同步模型列表到 providers.yaml。
 *
 * 与 zen 的关键差异：**magpie 不可达时保留现有模型**，不清空。用户可能只是
 * 关掉了 magpie 去做别的事，把列表清空会让下一次启动的渠道选择器变成空的。
 */
/** 同步主体（调用方必须已持锁）。 */
async function syncMagpieLocked(): Promise<MagpieSyncResult> {
  const items = loadProviders();
  const target = findProvider(items, MAGPIE_PROVIDER_ID);

  if (target === null) {
    return {
      synced: false,
      models: [],
      provider_id: MAGPIE_PROVIDER_ID,
      detail: "未检测到本机 magpie 网关（未安装、未运行，或端口不同）",
    };
  }

  const baseUrl = typeof target.base_url === "string" && target.base_url
    ? target.base_url
    : resolveMagpieBaseUrl();

  const remote = await fetchMagpieModels(baseUrl);
  if (remote.length === 0) {
    const current = Array.isArray(target.models) ? target.models.map(String) : [];
    return {
      synced: false,
      models: current,
      provider_id: MAGPIE_PROVIDER_ID,
      detail: "magpie 未返回模型（服务未运行或目录为空），已保留现有列表",
    };
  }

  const ids = remote.map((m) => m.id);
  target.models = ids;
  // 单条模型元数据（context_window/reasoning）供内核按模型注册时使用。
  target.model_meta = remote.reduce<Record<string, Record<string, unknown>>>((acc, m) => {
    const meta: Record<string, unknown> = {};
    if (m.displayName) meta.name = m.displayName;
    if (m.contextWindow) meta.context_window = m.contextWindow;
    if (m.maxOutputTokens) meta.max_output_tokens = m.maxOutputTokens;
    if (typeof m.reasoning === "boolean") meta.reasoning = m.reasoning;
    if (Object.keys(meta).length > 0) acc[m.id] = meta;
    return acc;
  }, {});

  try {
    saveProviders(items);
  } catch (err) {
    console.error(`[magpie] sync persist failed: ${String(err)}`);
    return {
      synced: false,
      models: [...ids],
      provider_id: MAGPIE_PROVIDER_ID,
      detail: `写回 providers.yaml 失败：${String(err)}`,
    };
  }
  console.info(`[magpie] models synced: ${ids.length}`);
  return { synced: true, models: [...ids], provider_id: MAGPIE_PROVIDER_ID };
}

export async function syncMagpieModels(): Promise<MagpieSyncResult> {
  return withMagpieLock(async () => {
    // 「magpie 后启动」场景：用户先开 Maxma、再开 magpie。这里补一次探测注入，
    // 让手动同步 / 前端轮询能自愈，不必重启整个后端。
    // ⚠️ 用无锁的 ensureLocked，否则同一把锁重入会死等。
    if (findProvider(loadProviders(), MAGPIE_PROVIDER_ID) === null) {
      await ensureMagpieLocked();
    }
    return syncMagpieLocked();
  });
}

/**
 * 从 providers.yaml 的 magpie 条目里取出某模型的覆盖元数据。
 *
 * 抽在这里而不是内联进 chat-ws：那个文件已是体量棘轮上的既有 offender，
 * 每多一行都会让它更胖。`model_meta` 是外部输入（可被手改坏），
 * 所以逐层校验形状，任何一层不对就返回空对象——绝不让坏数据进到模型解析。
 */
export function perModelMeta(
  provider: Record<string, unknown> | null | undefined,
  modelName: string,
): Record<string, unknown> {
  const table = provider?.model_meta;
  if (!table || typeof table !== "object" || Array.isArray(table)) return {};
  const entry = (table as Record<string, unknown>)[modelName];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return {};
  return entry as Record<string, unknown>;
}

/** 渠道级与模型级字段的合并：模型级优先，缺失时回落渠道级。 */
export function resolveModelWindow(
  meta: Record<string, unknown>,
  provider: Record<string, unknown> | null | undefined,
): number | undefined {
  const perModel = Number(meta.context_window);
  if (Number.isFinite(perModel) && perModel > 0) return perModel;
  const channel = Number(provider?.context_window);
  if (Number.isFinite(channel) && channel > 0) return channel;
  return undefined;
}

/** 思考档位：模型级布尔优先，否则取渠道级 `reasoning === true`。 */
export function resolveModelReasoning(
  meta: Record<string, unknown>,
  provider: Record<string, unknown> | null | undefined,
): boolean {
  return typeof meta.reasoning === "boolean" ? meta.reasoning : provider?.reasoning === true;
}

/** 路由挂载：由 providers.ts 调用，避免它自己膨胀（体量棘轮上的既有 offender）。 */
export function registerMagpieRoutes(app: {
  post: (path: string, handler: (c: any) => Promise<Response> | Response) => unknown;
  get: (path: string, handler: (c: any) => Promise<Response> | Response) => unknown;
}): void {
  // 端点 13：按需同步模型目录（magpie 未运行时保留现有列表并回 detail）
  app.post("/api/providers/magpie/sync-models", async (c) => {
    try {
      const result = await syncMagpieModels();
      return c.json({
        status: result.synced ? "ok" : "error",
        synced: result.synced,
        models: result.models,
        detail: result.detail,
      });
    } catch (err) {
      return c.json({ status: "error", synced: false, detail: String(err) });
    }
  });

  // 端点 14：探测本机 magpie 是否在跑
  app.get("/api/providers/magpie/status", async (c) => {
    return c.json({ running: await probeMagpie(), provider_id: MAGPIE_PROVIDER_ID });
  });
}

/**
 * 启动注入入口：延迟 3s 且 unref，探测本机 magpie 后注入并同步一次。
 *
 * 为什么延迟 + unref（不是立即执行）：探测会发真实 fetch。同步执行会让每次
 * `createApp()`（含单元测试）都打一次网络，测试里被 mock 的 globalThis.fetch
 * 会把这个请求计入调用数，从而污染无关断言（实测 local-model-setup 两条用例）。
 * unref 保证它不吊住进程退出；与 zen 的 SYNC_FIRST_DELAY_MS 同节奏。
 */
export function startMagpieBootstrap(delayMs = 3_000): void {
  // 测试/多实例会切换 MAXMA_DATA_DIR；延迟回调必须只在“调度它的那个数据目录”
  // 仍然有效时运行，否则一个早先 createApp() 的定时器会写进后一个测试的临时目录，
  // 造成 providers.yaml 串写（magpie 全量套件的既有 flake 根因之一）。
  const scheduledDataDir = process.env.MAXMA_DATA_DIR;
  const timer = setTimeout(() => {
    if (process.env.MAXMA_DATA_DIR !== scheduledDataDir) return;
    void (async () => {
      try {
        const provider = await ensureMagpieProvider();
        if (!provider) return;
        const result = await syncMagpieModels();
        if (result.synced) console.info(`[magpie] ready: ${result.models.length} models`);
        else console.info(`[magpie] injected, sync deferred: ${result.detail ?? "no models"}`);
      } catch (err) {
        console.warn(`[magpie] startup injection failed (non-fatal): ${String(err)}`);
      }
    })();
  }, delayMs);
  if (typeof timer.unref === "function") timer.unref();
}

/** chat-ws 的单次取用：三个字段一起解析，调用点只占一行。 */
export function modelTuning(
  provider: Record<string, unknown> | null | undefined,
  modelName: string,
): { contextWindow: number | undefined; reasoning: boolean } {
  const meta = perModelMeta(provider, modelName);
  return {
    contextWindow: resolveModelWindow(meta, provider),
    reasoning: resolveModelReasoning(meta, provider),
  };
}
