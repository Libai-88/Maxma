/**
 * kernel/bridge/model-scope.ts — R5 模型范围与循环 RPC。
 *
 * pi 的 `enabledModels` 是真实的 Settings 字段，`AgentSession` 也已经有
 * `setScopedModels()` / `cycleModel()`。Maxma 此前只在设置契约里登记了
 * `enabledModels`，没有任何消费面：用户在模型页设置的范围不会进入会话，
 * 输入框也没有“下一个模型”的入口。
 *
 * 这里只做两件事：
 *   1. 按当前 SettingsManager 的 `enabledModels` 解析 scoped models；
 *   2. 调官方 `cycleModel()` 并把真实选中模型回执给前端。
 *
 * 不自己维护“第几个模型”的索引——pi 的 cycle 已经处理了 scoped / all、
 * forward / backward 和 thinking level 绑定。
 */

import {
  registerMaxmaModelCatalog,
  resolveMaxmaModelScope,
  type MaxmaModelCatalogEntry,
} from "../model";
import type { RpcContext } from "./shared";

export async function rpcCycleModel(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;

  const direction = params?.direction === "backward" ? "backward" : "forward";
  // 后端可在同一次请求里带上最新设置，避免会话创建后模型页刚改完、当前
  // session 的 SettingsManager 还是旧值。没带则读会话自己的真实设置。
  const patterns = Array.isArray(params?.patterns)
    ? params.patterns
    : record.session.settingsManager.getEnabledModels();

  try {
    // 未配置 enabledModels 时，创建会话只会注册“当前选中的一个模型”；
    // 这里补上后端随点击带来的目录，cycle 才看得到同渠道的其它模型。
    if (Array.isArray(params?.model_catalog)) {
      await registerMaxmaModelCatalog(
        record.session.modelRuntime,
        params.model_catalog as MaxmaModelCatalogEntry[],
      );
    }

    const scope = await resolveMaxmaModelScope(patterns ?? undefined, record.session.modelRuntime);

    // 配置了范围但一个也没命中：不能退化成“全部模型”静默循环。用户在模型页
    // 明确圈了范围，结果却跳到范围外的模型，比报错更难理解。
    if (Array.isArray(patterns) && patterns.some((p) => typeof p === "string" && p.trim())
      && scope.scopedModels.length === 0) {
      io.sendError(id, "模型范围没有匹配到任何可用模型；请检查模型页的「模型范围」设置");
      return;
    }

    if (Array.isArray(patterns)) {
      // 显式传 patterns（包括空数组）表示“以这份设置为准”：空数组要能把
      // 当前会话从旧的 scoped 列表恢复成全部可用，不能因为长度为 0 就跳过。
      record.session.setScopedModels(scope.scopedModels);
    } else if (scope.scopedModels.length > 0) {
      record.session.setScopedModels(scope.scopedModels);
    }

    const result = await record.session.cycleModel(direction, { persist: false });
    io.send(id, {
      ok: true,
      model: result
        ? {
            provider: result.model.provider,
            id: result.model.id,
            name: result.model.name,
            thinking_level: result.thinkingLevel,
          }
        : null,
      is_scoped: result?.isScoped ?? false,
      diagnostics: scope.diagnostics.map((diagnostic) => ({
        type: "warning" as const,
        code: diagnostic.code,
        pattern: diagnostic.pattern,
        message: diagnostic.message,
      })),
    });
  } catch (error) {
    io.sendError(id, `切换模型失败：${error instanceof Error ? error.message : String(error)}`);
  }
}
