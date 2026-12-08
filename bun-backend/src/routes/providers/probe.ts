/**
 * routes/providers/probe.ts — 连接测试、模型发现、JSON body 读取。
 *
 * 从 `routes/providers.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 为什么这些在一起：它们都是「路由处理器的输入/输出边界」——
 * `readJsonBody` 把 HTTP 请求体变成校验器的输入，`httpGetModels` 把
 * 上游 /v1/models 变成路由的响应。与 provider CRUD 的领域逻辑无关，
 * 可以独立测（不起 app，直接打一个本地假服务器）。
 *
 * `readJsonBody` 的错误形状与 `validate.ts` 共用同一套构造函数：
 * body 层错误（非对象/非法 JSON）也是 FastAPI `RequestValidationError` 形状。
 */

import { Hono } from "hono";
import type { Context } from "hono";

import { nonDictBodyError, missingFieldError, stringTooShortError, stringTypeError, urlValidationError, type ValidationError } from "./validate";
import { validateProviderBaseUrl } from "./url-policy";

const HTTP_TIMEOUT = 10_000;

interface ModelsProbeResult {
  ok: boolean;
  latencyMs: number | null;
  detail: string | null;
  models: string[];
}

export async function httpGetModels(baseUrl: string, apiKey: string): Promise<ModelsProbeResult> {
  let validated: string;
  try {
    validated = validateProviderBaseUrl(baseUrl);
  } catch {
    return { ok: false, latencyMs: null, detail: "提供商地址无效", models: [] };
  }
  const url = validated.replace(/\/+$/, "") + "/models";
  const headers: Record<string, string> = {};
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  const start = performance.now();
  let resp: Response;
  try {
    resp = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(HTTP_TIMEOUT) });
  } catch (e) {
    return { ok: false, latencyMs: null, detail: `网络请求失败：${String(e)}`, models: [] };
  }
  const latencyMs = Math.floor((performance.now() - start) * 1000); // int() 截断，同 Python
  if (resp.status >= 300) {
    return { ok: false, latencyMs, detail: `服务器返回 HTTP ${resp.status}`, models: [] };
  }
  let data: unknown;
  try {
    data = await resp.json();
  } catch {
    return { ok: true, latencyMs, detail: null, models: [] };
  }
  const models: string[] = [];
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const items = (data as Record<string, unknown>).data;
    if (Array.isArray(items)) {
      for (const m of items) {
        if (m && typeof m === "object" && !Array.isArray(m) && (m as Record<string, unknown>).id !== undefined) {
          models.push(String((m as Record<string, unknown>).id));
        }
      }
    }
  }
  return { ok: true, latencyMs, detail: null, models };
}

export type BodyResult =
  | { kind: "object"; value: Record<string, unknown> }
  | { kind: "error"; error: ValidationError };

/** 解析请求体：非法 JSON / 非对象（数组/标量/null）→ 422 形状错误。 */
export async function readJsonBody(c: import("hono").Context): Promise<BodyResult> {
  let parsed: unknown;
  try {
    parsed = await c.req.json();
  } catch {
    return {
      kind: "error",
      error: {
        detail: [
          {
            type: "json_invalid",
            loc: ["body", 0],
            msg: "JSON decode error",
            input: {},
            ctx: { error: "Expecting value" },
          },
        ],
      },
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "error", error: nonDictBodyError(parsed) };
  }
  return { kind: "object", value: parsed as Record<string, unknown> };
}

export function jsonError(c: import("hono").Context, result: Extract<BodyResult, { kind: "error" }>) {
  return c.json(result.error, 422);
}

/** TestConnectionBody/DiscoverModelsBody 的 base_url 校验（必填 min1 + validator）。 */
export function validateTestBody(body: Record<string, unknown>): ValidationError | null {
  if (body.base_url === undefined) return missingFieldError("base_url", body);
  if (typeof body.base_url !== "string") return stringTypeError("base_url", body.base_url);
  if (body.base_url.length < 1) return stringTooShortError("base_url", body.base_url);
  try {
    validateProviderBaseUrl(body.base_url);
  } catch {
    return urlValidationError("base_url", body.base_url);
  }
  return null;
}
