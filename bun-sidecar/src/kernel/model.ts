/**
 * kernel/model.ts — 模型解析与凭据注入（阶段一 §6.2 任务 7）。
 *
 * 全部走 pi 官方 ModelRuntime API（官方 SDK 示例 02-custom-model / 09-api-keys-and-oauth）：
 *   - ModelRuntime.create()                          ← 规范的 auth/model 运行时
 *   - modelRuntime.setRuntimeApiKey(provider, key)   ← 运行时密钥覆盖（示例 09）
 *   - modelRuntime.getModel(provider, id)            ← registry 查找（含 models.json 自定义）
 *   - modelRuntime.registerProvider(id, config)      ← 自定义 provider 程序化注册（baseUrl/apiKey/api/models）
 *
 * 参数语义镜像 OMP 版 parseModel（src/model.ts）：provider 覆写存在时 modelStr
 * 整体视为 model id。registry 未命中且带 baseUrl/providerType 时注册单模型
 * 自定义 provider（ProviderConfigInput，字段默认值镜像 OMP Option B 兜底）。
 */

import {
  ModelRuntime,
  resolveModelScopeWithDiagnostics,
  type ModelRuntime as ModelRuntimeType,
  type ModelScopeDiagnostic,
  type ScopedModel,
} from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import { engineApiNames, resolveEngineApiName } from "./engine-info";
import { registerOpencodeZenTransport } from "./opencode-zen";
import { KILO_PROVIDER_ID, registerKiloTransport } from "./kilo-free";
import { registerPluginProviderOn } from "./plugin-models";

export interface MaxmaModelParams {
  /** "provider/model-id" 或裸 model id（provider 覆写存在时整体视为 id）。 */
  model: string;
  /** 显式 provider（Maxma providers.yaml）。 */
  provider?: string;
  /** 自定义端点。 */
  baseUrl?: string;
  /** 凭据信封解密后的 API key。 */
  apiKey?: string;
  /** provider api 类型（如 openai-completions / anthropic-messages），来自 providers.yaml。 */
  providerType?: string;
  contextWindow?: number;
  maxTokens?: number;
  /**
   * THINK-CAP-002：该渠道的模型是否支持思考档位（providers.yaml 的 `reasoning`）。
   *
   * 不提供时按 false 注册：pi 的 `getAvailableThinkingLevels()` 对
   * `reasoning: false` 的模型只返回 `["off"]`，用户就选不到思考强度。
   * 由渠道面板显式声明后才放开——乱开会让 reasoning_effort 打到不支持它的模型上。
   */
  reasoning?: boolean;
  /**
   * 该渠道模型是否接受图片输入（providers.yaml 的 `supports_vision`）。
   * 默认 false：pi 的 Model.input 是请求前的硬约束，乱开会让纯文本模型收到
   * image 块后整轮报错，而不是优雅降级。
   */
  supportsVision?: boolean;
}

export interface ResolvedPiModel {
  model: Model<Api>;
  modelRuntime: ModelRuntimeType;
  priceStatus: "catalog_estimate" | "unknown";
  cacheStatus: "catalog" | "unknown";
}

/**
 * R5：把 providers.yaml 里的一个渠道连同它的**全部模型**注册进同一个
 * ModelRuntime。`resolvePiModel()` 只注册当前选中的那一个模型（自定义渠道的
 * 单模型 fallback），这会让 `enabledModels` / `cycleModel` 看不到同渠道的其它
 * 模型。catalog 只在用户配置了模型范围时由后端下发，避免把每个会话都变成
 * “全渠道模型目录”。
 */
export interface MaxmaModelCatalogEntry {
  provider: string;
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  providerType?: string;
  models: string[];
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  supportsVision?: boolean;
  /**
   * 该渠道内支持图片输入的模型 id 白名单。
   *
   * `supportsVision` 是渠道级默认值；一旦给出非空白名单，就以模型级为准。
   * 一个渠道同时挂文本模型和视觉模型时，不能靠渠道开关表达。
   */
  visionModels?: string[];
}

function modelInput(supportsVision: boolean | undefined, visionModels: readonly string[] | undefined, modelId: string): Array<"text" | "image"> {
  const vision = Array.isArray(visionModels) && visionModels.length > 0
    ? visionModels.includes(modelId)
    : supportsVision === true;
  return vision ? ["text", "image"] : ["text"];
}

/**
 * 把用户在当前回合选择的思考档位应用到模型对象。
 *
 * 渠道配置里的 reasoning 只负责声明长期能力；用户主动选择非关闭档位时，应该直接
 * 对当前回合生效，而不是要求先去设置页开开关。Spark X2.6 的 OpenAI 兼容端点用
 * `reasoning_effort: "none"` 关闭思考，因此为它补齐 off 映射。
 */
export function applyRequestedThinking(model: Model<Api>, requestedLevel: string | undefined): Model<Api> {
  if (!requestedLevel) return model;
  const isSpark = model.id.startsWith("spark-") || /xf-yun\.com/i.test(model.baseUrl ?? "");
  const needsReasoning = isSpark || requestedLevel !== "off";
  if (!needsReasoning) return model;
  const hasSparkOffMapping = !isSpark || model.thinkingLevelMap?.off === "none";
  if (model.reasoning === true && hasSparkOffMapping) return model;
  return {
    ...model,
    reasoning: true,
    ...(isSpark
      ? { thinkingLevelMap: { ...(model.thinkingLevelMap ?? {}), off: model.thinkingLevelMap?.off ?? "none" } }
      : {}),
  };
}

/** 注册一个渠道的全部模型；内建渠道无需注册，只补运行时密钥。 */
export async function registerMaxmaModelCatalog(
  modelRuntime: ModelRuntimeType,
  entries: readonly MaxmaModelCatalogEntry[] | undefined,
): Promise<void> {
  if (!entries?.length) return;

  for (const entry of entries) {
    const provider = typeof entry?.provider === "string" ? entry.provider.trim() : "";
    const models = Array.isArray(entry?.models)
      ? [...new Set(entry.models.filter((id): id is string => typeof id === "string" && id.trim().length > 0))]
      : [];
    if (!provider || models.length === 0) continue;

    if (entry.apiKey) {
      await modelRuntime.setRuntimeApiKey(provider, entry.apiKey);
    } else if (provider === "opencode-zen" || provider === KILO_PROVIDER_ID) {
      // 免费车道的传输层自己固定授权（opencode 发 Bearer public、Kilo 剥掉
      // Authorization），但 pi 的 getAvailable() 仍要求 provider 有“已配置
      // 凭据”才把模型算进可用列表。放一个哨兵值只为通过可用性判定，不会
      // 改变请求头语义。
      await modelRuntime.setRuntimeApiKey(provider, "maxma-free");
    }

    if (provider === "opencode-zen") {
      registerOpencodeZenTransport(modelRuntime, models, entry.baseUrl);
      continue;
    }
    if (provider === KILO_PROVIDER_ID) {
      registerKiloTransport(modelRuntime, models, entry.baseUrl);
      continue;
    }

    // 自定义渠道：一次注册整组模型，cycle/scoped 才有可切换目标。
    if (entry.baseUrl || entry.providerType) {
      modelRuntime.registerProvider(provider, {
        name: entry.name ?? provider,
        ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
        ...(entry.apiKey ? { apiKey: entry.apiKey } : {}),
        api: resolvePiApi(entry.providerType),
        models: models.map((modelId) => ({
          id: modelId,
          name: modelId,
          input: modelInput(entry.supportsVision, entry.visionModels, modelId),
          cost: ZERO_COST,
          reasoning: entry.reasoning === true,
          contextWindow: entry.contextWindow ?? 128_000,
          maxTokens: entry.maxTokens ?? 8_192,
        })),
      });
      continue;
    }

    // 插件渠道（Jet Hub 等）的模型由插件注册器提供；逐个尝试，未装时是 no-op。
    for (const modelId of models) {
      await registerPluginProviderOn(modelRuntime, provider, modelId);
    }
  }
}

/** 把 `enabledModels` 模式解析成 pi 官方 scoped models；空模式 = 不限制。 */
export async function resolveMaxmaModelScope(
  patterns: readonly unknown[] | undefined,
  modelRuntime: ModelRuntimeType,
): Promise<{ scopedModels: ScopedModel[]; diagnostics: ModelScopeDiagnostic[] }> {
  const cleaned = Array.isArray(patterns)
    ? [...new Set(patterns.filter((p): p is string => typeof p === "string" && p.trim().length > 0).map((p) => p.trim()))]
    : [];
  if (cleaned.length === 0) return { scopedModels: [], diagnostics: [] };
  return await resolveModelScopeWithDiagnostics(cleaned, modelRuntime);
}

/** 零成本兜底定价（Usage.cost 同形状；自定义端点无目录价可用）。 */
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/**
 * provider 的 api 标识白名单。**唯一来源是 `pi-contract.ts` + `engine-info.ts`
 * 的 `engineApiNames()`**：契约登记引擎认识的 api 与改过名的成对记录，
 * 实际接受哪一边由**已安装引擎的版本**决定。
 *
 * 接受集由已安装引擎决定。把引擎不认识的 api 名放进接受集，会让用户配置
 * 从静默回落变成发送时报错；版本选实名后，升级无需修改用户配置。
 */
const PI_APIS = new Set<string>(engineApiNames());
const PROVIDER_API_ALIASES: Record<string, Api> = {
  openai: "openai-completions",
  custom: "openai-completions",
  deepseek: "openai-completions",
  qwen: "openai-completions",
  ollama: "openai-completions",
  // Azure 的 provider 键是 `azure`，API 名是 `azure-openai-responses`
  azure: "azure-openai-responses",
  anthropic: "anthropic-messages",
  google: "google-generative-ai",
  gemini: "google-generative-ai",
  vertex: "google-vertex",
  bedrock: "bedrock-converse-stream",
};

function resolvePiApi(providerType?: string): Api {
  if (!providerType) return "openai-completions";
  // 先按引擎版本把改过名的写法归一到当前实名，再查白名单。
  const known = resolveEngineApiName(providerType);
  if (PI_APIS.has(known)) return known as Api;
  return PROVIDER_API_ALIASES[providerType.toLowerCase()] ?? "openai-completions";
}

export async function resolvePiModel(
  p: MaxmaModelParams,
  existingRuntime?: ModelRuntimeType,
): Promise<ResolvedPiModel> {
  const modelRuntime = existingRuntime ?? await ModelRuntime.create();

  // 与 OMP parseModel 相同的 provider/id 拆分语义
  const slashIdx = p.model.indexOf("/");
  const parsedProvider = slashIdx >= 0 ? p.model.slice(0, slashIdx) : "";
  const parsedModelId = slashIdx >= 0 ? p.model.slice(slashIdx + 1) : p.model;
  const provider = p.provider ?? parsedProvider;
  const modelId = p.provider ? p.model : parsedModelId;

  if (!provider) {
    throw new Error(`model string must be "provider/model-id" when no provider override is given: ${p.model}`);
  }

  // 1) 运行时密钥（官方示例 09：请求期覆盖 auth.json）
  if (p.apiKey) {
    await modelRuntime.setRuntimeApiKey(provider, p.apiKey);
  }

  if (provider === "opencode-zen") {
    registerOpencodeZenTransport(modelRuntime, modelId, p.baseUrl);
  } else if (provider === KILO_PROVIDER_ID) {
    // 内置第二免费车道（Kilo 免费池）：同 zen 的按请求注册模式。
    registerKiloTransport(modelRuntime, modelId, p.baseUrl);
  } else {
    // 插件提供的路由（Jet Hub 等）：把该路由的模型与自定义传输注册到本 runtime。
    // 未装注册器时是 no-op，不影响内建 provider。
    await registerPluginProviderOn(modelRuntime, provider, modelId);
  }

  // 2) registry 查找（内建目录 + models.json 自定义模型）
  let model = modelRuntime.getModel(provider, modelId);
  let usesCatalogPricing = Boolean(model) && !p.baseUrl;

  // 3) 未命中且带自定义端点/api 类型 → 注册单模型自定义 provider 后重查
  if (!model && (p.baseUrl || p.providerType)) {
    modelRuntime.registerProvider(provider, {
      name: provider,
      ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
      ...(p.apiKey ? { apiKey: p.apiKey } : {}),
      api: resolvePiApi(p.providerType),
      models: [
        {
          id: modelId,
          name: modelId,
          input: p.supportsVision === true ? ["text", "image"] : ["text"],
          cost: ZERO_COST,
          reasoning: p.reasoning === true,
          contextWindow: p.contextWindow ?? 128_000,
          maxTokens: p.maxTokens ?? 8_192,
        },
      ],
    });
    model = modelRuntime.getModel(provider, modelId);
    usesCatalogPricing = false;
  }

  if (!model) {
    throw new Error(
      `model not found in pi registry: ${provider}/${modelId}` +
        (p.baseUrl ? "" : "（自定义端点请随 providers.yaml 配置 base_url）"),
    );
  }

  const hasCatalogCachePricing = usesCatalogPricing && (model.cost.cacheRead > 0 || model.cost.cacheWrite > 0);
  return {
    model,
    modelRuntime,
    priceStatus: usesCatalogPricing ? "catalog_estimate" : "unknown",
    cacheStatus: hasCatalogCachePricing ? "catalog" : "unknown",
  };
}
