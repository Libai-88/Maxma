/** 统一 prompt 入口的可选模型应用：把 provider_id/model_name 解析为引擎模型并设置到会话。 */
import type { PiSessionRecord } from "../../../bun-sidecar/src/kernel/bridge-pi";
import { applyRequestedThinking, resolvePiModel } from "../../../bun-sidecar/src/kernel/model";
import { decryptProviderKey, findProvider, loadProviders, providerModelSupportsVision } from "../routes/providers";
import { isPluginProvider } from "../plugins/dsh";
import { modelTuning } from "./magpie";
import type { RuntimeError } from "./session-runtime";
import type { RuntimePromptOptions } from "./runtime-entry";

export type PromptModelApplyResult = { ok: true } | { ok: false; error: RuntimeError };

export async function applyPromptModelSelection(
  record: PiSessionRecord,
  options: RuntimePromptOptions,
  thinkingLevel?: string,
): Promise<PromptModelApplyResult> {
  const providerId = options.provider_id?.trim() ?? "";
  const modelName = options.model_name?.trim() ?? "";
  if (!providerId || !modelName) {
    if (providerId || modelName) {
      return { ok: false, error: { code: "MODEL_CONFIG_ERROR", message: "provider_id 与 model_name 必须同时提供", retryable: false } };
    }
    return { ok: true };
  }
  try {
    const provider = findProvider(loadProviders(), providerId);
    const pluginProvided = !provider && isPluginProvider(providerId);
    if ((!provider && !pluginProvided) || (provider && provider.enabled === false)) {
      return { ok: false, error: { code: "MODEL_CONFIG_ERROR", message: `所选提供商不可用：${providerId}`, retryable: false } };
    }
    let resolved = await resolvePiModel({
      model: modelName,
      provider: providerId,
      ...(provider
        ? {
            baseUrl: typeof provider.base_url === "string" ? provider.base_url : undefined,
            apiKey: decryptProviderKey(provider.api_key),
            providerType: typeof provider.provider_type === "string" ? provider.provider_type : undefined,
            ...modelTuning(provider, modelName),
            supportsVision: providerModelSupportsVision(provider, modelName),
          }
        : {}),
    }, record.session.modelRuntime);
    if (thinkingLevel) resolved = { ...resolved, model: applyRequestedThinking(resolved.model, thinkingLevel) };
    record.modelPriceStatus = resolved.priceStatus;
    record.modelCacheStatus = resolved.cacheStatus;
    await record.session.setModel(resolved.model);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: { code: "MODEL_CONFIG_ERROR", message: error instanceof Error ? error.message : String(error), retryable: false },
    };
  }
}
