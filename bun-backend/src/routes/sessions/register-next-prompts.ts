/**
 * routes/sessions/register-next-prompts.ts — 下一轮提示建议（输入框上方的 chips）。
 *
 * 为什么是 HTTP 而不是 WS 事件：建议是"用户点之前就别挡路"的东西，晚到几秒
 * 也无所谓，失败更是可以静默。放 HTTP 好处是超时/取消天然跟着请求走，不必往
 * 回合状态里再塞一个可变对象，也不会在断线时留下半条广播。
 *
 * 模型解析顺序（真机踩出来的）：
 * 1. 前端带上来的 `provider`/`model` —— 用户此刻正在用的渠道，最可信；
 * 2. `record.session.model` —— 起轮时 `setModel` 写过，但**必须先校验它的渠道
 *    仍在 providers 配置里**。会话刚被接回内存时它是 pi 的占位值
 *    `openai/gpt-4o`，`completeSimple` 会立刻回 `Provider is not configured`，
 *    18ms 就落到兜底，看起来像"模型没生效"。
 * 都拿不到才用模板建议，永不 5xx。
 */

import { resolvePiModel } from "../../../../bun-sidecar/src/kernel/model";
import type { NextPromptResult } from "../../plugins/next-prompt";
import { createNextPrompts, fallbackSuggestions } from "../../plugins/next-prompt";
import { decryptProviderKey, findProvider, loadProviders } from "../providers";
import type { SessionsRouteCtx } from "./context";

/** 生成器要的模型类型，从函数签名推导——路由不必再 import 引擎类型（引擎边界纪律）。 */
type NextPromptModel = Parameters<typeof createNextPrompts>[1];

export function registerNextPrompts(ctx: SessionsRouteCtx): void {
  const { app, deps } = ctx;

  app.post("/api/sessions/:sessionId/next-prompts", async (c) => {
    const sid = c.req.param("sessionId");
    const record = deps.hub.sessions.get(sid);
    if (!record) return c.json({ detail: "会话不存在" }, 404);

    let question = "";
    let answer = "";
    let providerId = "";
    let modelName = "";
    try {
      const body = (await c.req.json()) as { question?: unknown; answer?: unknown; provider?: unknown; model?: unknown };
      if (typeof body.question === "string") question = body.question.slice(0, 4000);
      if (typeof body.answer === "string") answer = body.answer.slice(0, 8000);
      if (typeof body.provider === "string") providerId = body.provider;
      if (typeof body.model === "string") modelName = body.model;
    } catch {
      // 空 body：按"没带上下文"处理，仍给兜底建议，不 400 —— 前端不该因为
      // 少一个字段就整块消失。
    }

    let model: NextPromptModel | null = null;

    // 1) 前端的选择：与发送消息时读的是同一份 localStorage。
    if (providerId && modelName) {
      const provider = findProvider(loadProviders(), providerId);
      if (provider) {
        try {
          const resolved = await resolvePiModel(
            {
              model: modelName,
              provider: providerId,
              baseUrl: typeof provider.base_url === "string" ? provider.base_url : undefined,
              apiKey: decryptProviderKey(provider.api_key),
              providerType: typeof provider.provider_type === "string" ? provider.provider_type : undefined,
            },
            record.session.modelRuntime,
          );
          model = resolved.model;
        } catch {
          // 解析不出来继续往下试会话里的模型；都不行就走模板，不抛 500。
        }
      }
    }

    // 2) 会话里 setModel 过的模型 —— 渠道还在配置里才认，否则就是 pi 的占位值。
    if (!model && record.session.model) {
      const candidate = record.session.model as NextPromptModel;
      if (findProvider(loadProviders(), String(candidate.provider ?? ""))) model = candidate;
    }

    if (!model) {
      return c.json<NextPromptResult>({ suggestions: fallbackSuggestions(question), source: "fallback" });
    }

    // 注意：createNextPrompts 自己吞掉所有失败并返回 fallback，这里不需要再兜一层。
    const result = await createNextPrompts({ question, answer }, model, record.session.modelRuntime);
    return c.json<NextPromptResult>(result);
  });
}