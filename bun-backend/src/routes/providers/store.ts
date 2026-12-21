/**
 * routes/providers/store.ts — providers.yaml 的读写与凭据加解密。
 *
 * 从 `routes/providers.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 独立成文件是为了打断一个真实存在的循环依赖：
 *
 * ```text
 * routes/providers.ts ──import──> services/opencode-zen.ts
 *                     ──import──> services/kilo-free.ts
 * services/opencode-zen.ts ──import──> routes/providers.ts
 * services/kilo-free.ts    ──import──> routes/providers.ts
 * ```
 *
 * 服务层要的只是这里的存储函数，却必须从路由文件里拿。拆出来后服务层
 * 改从这里取，环就断了。
 *
 * **`providersCache` 必须与读写它的函数同文件**：拆成「缓存模块 + 读写模块」
 * 会造出第二份缓存，线上表现为「改完 provider 列表 3 秒内看不到」。
 * 所以这里只导出函数，不导出缓存变量本身。
 */

import * as fs from "node:fs";

import { getProvidersYamlPath, getCredentialKeyPath } from "../../app-paths";
import {
  decryptApiKey,
  encryptApiKey,
  isCredentialEnvelope,
  isLegacyEncrypted,
} from "../../security/credential-envelope";
import { BunYamlSafeParse, writeYamlAtomic } from "../../yaml-store";

export type ProviderEntry = Record<string, unknown>;

// ── YAML 读写（含 TTL 缓存与损坏保护）──

type CacheEntry = { path: string; at: number; data: ProviderEntry[] };
let providersCache: CacheEntry | null = null;
const PROVIDERS_CACHE_TTL = 3; // 秒

export function providersYamlPath(): string {
  return getProvidersYamlPath();
}

/** 读取 providers 列表；文件不存在/为空/解析失败 → []（load_yaml 同语义）。 */
export function loadProviders(): ProviderEntry[] {
  const now = Date.now() / 1000;
  const cacheKey = providersYamlPath();
  if (providersCache && providersCache.path === cacheKey && now - providersCache.at < PROVIDERS_CACHE_TTL) {
    return providersCache.data;
  }
  const file = cacheKey;
  let result: ProviderEntry[] = [];
  if (fs.existsSync(file)) {
    try {
      const raw = BunYamlSafeParse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const items = (raw as Record<string, unknown>).providers;
        if (Array.isArray(items)) result = items.filter((e): e is ProviderEntry => !!e && typeof e === "object" && !Array.isArray(e));
      }
    } catch {
      result = [];
    }
  }
  providersCache = { path: cacheKey, at: now, data: result };
  return result;
}

/** 原子写；文件存在但解析失败 → 抛 CorruptedError（PROVIDERS-CORRUPT-001）。 */
export class YamlCorruptedError extends Error {}

export function saveProviders(items: ProviderEntry[]): void {
  const file = providersYamlPath();
  if (fs.existsSync(file)) {
    try {
      const parsed = Bun.YAML.parse(fs.readFileSync(file, "utf8"));
      if (parsed === null || parsed === undefined || typeof parsed !== "object") {
        // 空文档/标量按 Python load_yaml_strict 语义可继续（default=None 不抛）
      }
    } catch (exc) {
      throw new YamlCorruptedError(`YAML 解析失败: ${file}: ${String(exc)}`);
    }
  }
  writeYamlAtomic(file, { providers: items });
  providersCache = null;
}

export function findProvider(items: ProviderEntry[], providerId: string): ProviderEntry | null {
  for (const entry of items) {
    if (entry.id === providerId) return entry;
  }
  return null;
}

/**
 * 返回给浏览器的安全视图：凭据只在后端运行时解密，绝不下发加密信封。
 *
 * 注意：`api_key_configured` 不能只看密文是否存在。R9 真实验收就遇到过
 * providers.yaml 的密文与 credential.key 不匹配：列表显示「已配置」，聊天却报
 * `No API key`。这里以**解密结果**为准，并把失败原因显式暴露给前端：
 * - missing：没有填写凭据
 * - ok：密文/明文可正常用于请求
 * - decrypt_failed：有密文但当前 credential.key 解不开（迁移/换机/密钥丢失）
 */
export type ProviderCredentialStatus = "ok" | "missing" | "decrypt_failed";

export function providerCredentialStatus(
  value: unknown,
  keyPath: string = getCredentialKeyPath(),
): ProviderCredentialStatus {
  if (typeof value !== "string" || value.length === 0) return "missing";
  return decryptApiKey(value, keyPath).length > 0 ? "ok" : "decrypt_failed";
}

export function publicProvider(entry: ProviderEntry): ProviderEntry {
  const { api_key: apiKey, extra_headers: extraHeaders, ...publicFields } = entry;
  const status = providerCredentialStatus(apiKey);
  return {
    ...publicFields,
    api_key: "",
    api_key_configured: status === "ok",
    api_key_status: status,
    extra_headers_configured: Boolean(
      extraHeaders && typeof extraHeaders === "object" && !Array.isArray(extraHeaders)
      && Object.keys(extraHeaders).length > 0,
    ),
  };
}

/** 加密明文 key（已加密/空值跳过；create/update 路径共用）。 */
export function encryptApiKeyIfNeeded(value: string): string {
  if (value && !isCredentialEnvelope(value) && !isLegacyEncrypted(value)) {
    return encryptApiKey(value, getCredentialKeyPath());
  }
  return value;
}

export function decryptProviderKey(value: unknown): string {
  return decryptApiKey(value, getCredentialKeyPath());
}

/**
 * 某个具体模型是否接受图片输入。
 *
 * `supports_vision` 是渠道级默认值；`vision_models` 非空时按模型白名单覆盖。
 * 这样同一渠道可以同时挂文本模型和视觉模型，不会被渠道开关一刀切。
 */
export function providerModelSupportsVision(provider: ProviderEntry, modelId: string): boolean {
  const visionModels = provider.vision_models;
  if (Array.isArray(visionModels) && visionModels.length > 0) {
    return visionModels.some((id) => typeof id === "string" && id === modelId);
  }
  return provider.supports_vision === true;
}

// ── 加密迁移（migrate_plaintext_keys_to_encrypted，幂等）──

/**
 * 把明文 api_key 就地加密成信封，返回本次加密条数（幂等：已是信封的跳过）。
 *
 * 放在 store 而不是路由层：它读写的是 providers.yaml，与 HTTP 无关。
 * `server.ts` 启动时直接调它，不经过路由。
 */
export function migratePlaintextKeysToEncrypted(): number {
  const items = loadProviders();
  let encryptedCount = 0;
  for (const entry of items) {
    const value = entry.api_key;
    if (typeof value !== "string" || !value) continue;
    if (isCredentialEnvelope(value) || isLegacyEncrypted(value)) continue;
    entry.api_key = encryptApiKey(value, getCredentialKeyPath());
    encryptedCount += 1;
  }
  if (encryptedCount > 0) saveProviders(items);
  return encryptedCount;
}
