/**
 * routes/providers.ts — Provider 管理（api/routes/providers.py 的 Bun 直译，
 * 阶段二 2.4）。
 *
 * 存储：providers.yaml（`providers: [...]`，与 Python 同文件同格式）。
 * api_key 加密：Fernet 兼容信封（src/security/credential-envelope.ts，
 * 向量测试锁定互操作）——Python 侧旧凭据可直接解密使用。
 *
 * 契约对齐：
 * - URL 校验（scheme/凭据/query/fragment/端口/IDNA/元数据地址黑名单）
 *   逐分支直译 _validate_provider_base_url
 * - 校验失败 422 {detail:[{loc,msg,type}]}（Pydantic 错误形状）
 * - 3s TTL 列表缓存 + 写失效（PERF-PROVIDERS-CACHE-001）
 * - PROVIDERS-CORRUPT-001：损坏文件拒绝覆盖写（503）
 * - 13 端点：list/create/get/update/delete/test/discover-models/
 *   {id}/test/{id}/discover-models/{id}/health/encrypt-keys/
 *   opencode-zen/sync-models/kilo-free/sync-models
 *
 * ## 本文件是门面
 *
 * 原先 918 行的实现已按职责拆到 `routes/providers/`，这里只保留**对外契约**
 * 的 re-export。`server.ts`、`hardware.ts`、`services/*` 与
 * `tests/providers-2.4.test.ts` 的 import 路径全部不变。
 *
 * 拆分的主要动机不只是体量：`routes/providers.ts` 与
 * `services/{opencode-zen,kilo-free,magpie,cowork-model}.ts` 之间原本存在
 * **循环依赖**（服务层为了拿 `loadProviders` 必须 import 路由文件）。现在
 * 服务层改从 `providers/store` 取，环已打断。
 */

// ── 存储层 ────────────────────────────────────────────────
// 读写 providers.yaml + 3s TTL 缓存 + 凭据加解密。
// providersCache 与读写它的函数同文件：拆开就有第二份缓存。
export {
  YamlCorruptedError,
  decryptProviderKey,
  encryptApiKeyIfNeeded,
  findProvider,
  loadProviders,
  migratePlaintextKeysToEncrypted,
  providersYamlPath,
  providerCredentialStatus,
  providerModelSupportsVision,
  publicProvider,
  saveProviders,
  type ProviderCredentialStatus,
  type ProviderEntry,
} from "./providers/store";

// ── URL 校验 ──────────────────────────────────────────────
// 独立公共契约：routes/hardware.ts 也直接用它校验用户填的 base_url。
export { validateProviderBaseUrl } from "./providers/url-policy";

// ── 路由装配 ──────────────────────────────────────────────
// 13 个端点。这一层只做 HTTP 编解码与状态码。
export { createProvidersRoutes } from "./providers/routes";
