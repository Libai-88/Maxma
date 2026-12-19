/**
 * routes/providers/validate.ts — 请求体校验（Pydantic 错误形状逐字段对齐）。
 *
 * 从 `routes/providers.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 这是全文件最大的一块（约 360 行），但它**不该再切**：`validateCreate` 与
 * `validateUpdate` 共用全部 `coerce*` 与错误构造函数。切成「创建校验 + 更新校验」
 * 会把「一个字段的校验规则」变成改两个文件，而这正是 Pydantic 直译最容易漂的地方。
 *
 * 契约：校验失败返回 `{ detail: [{type, loc, msg, input, ctx?}] }`，key 顺序与
 * FastAPI `RequestValidationError` 一致（type/loc/msg/input/ctx），`input` 为
 * 整 body（missing）或字段值。前端按这个形状渲染字段级错误。
 */

import { validateProviderBaseUrl } from "./url-policy";

type DetailEntry = Record<string, unknown>;

export interface ValidationError {
  detail: DetailEntry[];
}

export function missingFieldError(field: string, body: unknown): ValidationError {
  return { detail: [{ type: "missing", loc: ["body", field], msg: "Field required", input: body }] };
}

export function stringTooShortError(field: string, value: unknown): ValidationError {
  return {
    detail: [
      {
        type: "string_too_short",
        loc: ["body", field],
        msg: "String should have at least 1 character",
        input: value,
        ctx: { min_length: 1 },
      },
    ],
  };
}

export function stringTypeError(field: string, value: unknown): ValidationError {
  return {
    detail: [{ type: "string_type", loc: ["body", field], msg: "Input should be a valid string", input: value }],
  };
}

export function urlValidationError(field: string, value: unknown): ValidationError {
  return {
    detail: [
      {
        type: "value_error",
        loc: ["body", field],
        msg: "Value error, base_url must be an absolute HTTP(S) URL",
        input: value,
        ctx: { error: {} },
      },
    ],
  };
}

export function nonDictBodyError(value: unknown): ValidationError {
  return {
    detail: [
      {
        type: "model_attributes_type",
        loc: ["body"],
        msg: "Input should be a valid dictionary or object to extract fields from",
        input: value,
      },
    ],
  };
}

export interface CreateBody {
  id: string;
  provider_type: string;
  label: string;
  api_key: string;
  base_url: string;
  models: string[];
  enabled: boolean;
  priority: number;
  context_window: number | null;
  max_tokens: number | null;
  temperature: number | null;
  top_p: number | null;
  timeout: number | null;
  extra_headers: Record<string, unknown> | null;
  /**
   * THINK-CAP-002：该渠道的模型是否支持思考档位。
   *
   * 此前 kernel 给**所有**自定义渠道硬编码 `reasoning: false`，于是 pi 的
   * `getAvailableThinkingLevels()` 只返回 `["off"]`——用户自建渠道永远选不到
   * 思考强度，界面上只有一个「关闭」。这里把它做成渠道字段。
   *
   * 默认 null（= false）：不知道的渠道不乱开，避免把 reasoning_effort 发给
   * 不支持它的模型。
   */
  reasoning: boolean | null;
  /** 该渠道模型是否接受图片输入；缺省 false，避免把 image 块发给纯文本模型。 */
  supports_vision: boolean | null;
  /** 该渠道内支持图片输入的模型 id 白名单；非空时覆盖 supports_vision。 */
  vision_models: string[] | null;
}

// Pydantic v2 lax 模式标量强转（对齐 Python 可观测行为：前端发正确类型，
// 但直连 API 的边缘 payload 需同语义，保证双跑零差异）
function coerceBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (["true", "1", "on", "yes", "y", "t"].includes(s)) return true;
    if (["false", "0", "off", "no", "n", "f"].includes(s)) return false;
    return null;
  }
  if (typeof v === "number") {
    if (v === 1) return true;
    if (v === 0) return false;
    return null;
  }
  return null;
}

function coerceInt(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null; // float 带小数 → 拒绝
  if (typeof v === "string") {
    const n = Number(v.trim());
    return Number.isInteger(n) ? n : null;
  }
  return null;
}

function coerceFloat(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function intTypeError(field: string, value: unknown): ValidationError {
  return {
    detail: [{ type: "int_type", loc: ["body", field], msg: "Input should be a valid integer", input: value }],
  };
}

function floatTypeError(field: string, value: unknown): ValidationError {
  return {
    detail: [{ type: "float_type", loc: ["body", field], msg: "Input should be a valid number", input: value }],
  };
}

function boolTypeError(field: string, value: unknown): ValidationError {
  return {
    detail: [{ type: "bool_parsing", loc: ["body", field], msg: "Input should be a valid boolean, unable to interpret input", input: value }],
  };
}

function listTypeError(field: string, value: unknown): ValidationError {
  return {
    detail: [{ type: "list_type", loc: ["body", field], msg: "Input should be a valid list", input: value }],
  };
}

/** 可选 int 字段：未提供/None → null；否则 lax 强转（非法 → 错误）。 */
function optInt(
  body: Record<string, unknown>,
  field: string,
  errors: DetailEntry[],
): number | null {
  if (!(field in body) || body[field] === null) return null;
  const n = coerceInt(body[field]);
  if (n === null) {
    errors.push(intTypeError(field, body[field]).detail[0]!);
    return null;
  }
  return n;
}

function optFloat(
  body: Record<string, unknown>,
  field: string,
  errors: DetailEntry[],
): number | null {
  if (!(field in body) || body[field] === null) return null;
  const n = coerceFloat(body[field]);
  if (n === null) {
    errors.push(floatTypeError(field, body[field]).detail[0]!);
    return null;
  }
  return n;
}

/** ProviderCreateBody 校验（必填 id/label(min1)/base_url；其余默认）。 */
export function validateCreate(body: Record<string, unknown>): { ok: true; value: CreateBody } | { ok: false; error: ValidationError } {
  const detail: DetailEntry[] = [];
  // id: str 必填 min_length=1
  if (body.id === undefined) detail.push(missingFieldError("id", body).detail[0]!);
  else if (typeof body.id !== "string") detail.push(stringTypeError("id", body.id).detail[0]!);
  else if (body.id.length < 1) detail.push(stringTooShortError("id", body.id).detail[0]!);
  // label: str 必填 min_length=1
  if (body.label === undefined) detail.push(missingFieldError("label", body).detail[0]!);
  else if (typeof body.label !== "string") detail.push(stringTypeError("label", body.label).detail[0]!);
  else if (body.label.length < 1) detail.push(stringTooShortError("label", body.label).detail[0]!);
  // base_url: str 必填 min_length=1 + field_validator
  if (body.base_url === undefined) detail.push(missingFieldError("base_url", body).detail[0]!);
  else if (typeof body.base_url !== "string") detail.push(stringTypeError("base_url", body.base_url).detail[0]!);
  else if (body.base_url.length < 1) detail.push(stringTooShortError("base_url", body.base_url).detail[0]!);
  else {
    try {
      validateProviderBaseUrl(body.base_url);
    } catch {
      detail.push(urlValidationError("base_url", body.base_url).detail[0]!);
    }
  }
  // models: list[str] 默认 []
  if ("models" in body && body.models !== null && body.models !== undefined && !Array.isArray(body.models)) {
    detail.push(listTypeError("models", body.models).detail[0]!);
  }
  // provider_type / api_key: str（默认值补齐）
  for (const key of ["provider_type", "api_key"] as const) {
    if (key in body && body[key] !== undefined && body[key] !== null && typeof body[key] !== "string") {
      detail.push(stringTypeError(key, body[key]).detail[0]!);
    }
  }
  // extra_headers: dict | None
  if (
    "extra_headers" in body &&
    body.extra_headers !== null &&
    body.extra_headers !== undefined &&
    (typeof body.extra_headers !== "object" || Array.isArray(body.extra_headers))
  ) {
    detail.push({
      type: "dict_type",
      loc: ["body", "extra_headers"],
      msg: "Input should be a valid dictionary",
      input: body.extra_headers,
    });
  }
  // enabled: bool 默认 True（lax 强转）
  let enabled = true;
  if ("enabled" in body && body.enabled !== undefined && body.enabled !== null) {
    const b = coerceBool(body.enabled);
    if (b === null) detail.push(boolTypeError("enabled", body.enabled).detail[0]!);
    else enabled = b;
  }
  // 可选数值字段（context_window/max_tokens/timeout int；temperature/top_p float）
  const contextWindow = optInt(body, "context_window", detail);
  const maxTokens = optInt(body, "max_tokens", detail);
  const timeout = optInt(body, "timeout", detail);
  const priority = optInt(body, "priority", detail) ?? 0;
  const temperature = optFloat(body, "temperature", detail);
  const topP = optFloat(body, "top_p", detail);

  if (detail.length > 0) return { ok: false, error: { detail } };

  const str = (v: unknown, d: string): string => (typeof v === "string" ? v : d);
  const models = Array.isArray(body.models) ? body.models.map((m) => String(m)) : [];
  // THINK-CAP-002：可选布尔；缺失/null 视为 false（不乱猜）。
  let reasoning: boolean | null = null;
  if ("reasoning" in body && body.reasoning !== null && body.reasoning !== undefined) {
    const b = coerceBool(body.reasoning);
    if (b === null) detail.push(boolTypeError("reasoning", body.reasoning).detail[0]!);
    else reasoning = b;
  }
  let supportsVision: boolean | null = null;
  if ("supports_vision" in body && body.supports_vision !== null && body.supports_vision !== undefined) {
    const b = coerceBool(body.supports_vision);
    if (b === null) detail.push(boolTypeError("supports_vision", body.supports_vision).detail[0]!);
    else supportsVision = b;
  }
  let visionModels: string[] | null = null;
  if ("vision_models" in body && body.vision_models !== null && body.vision_models !== undefined) {
    if (!Array.isArray(body.vision_models)) {
      detail.push(listTypeError("vision_models", body.vision_models).detail[0]!);
    } else {
      visionModels = body.vision_models.map((id) => String(id)).filter((id) => id.trim().length > 0);
    }
  }
  return {
    ok: true,
    value: {
      id: body.id as string,
      provider_type: str(body.provider_type, "openai"),
      label: body.label as string,
      api_key: str(body.api_key, ""),
      base_url: body.base_url as string,
      models,
      enabled,
      priority,
      context_window: contextWindow,
      max_tokens: maxTokens,
      temperature,
      top_p: topP,
      timeout,
      extra_headers:
        body.extra_headers && typeof body.extra_headers === "object" && !Array.isArray(body.extra_headers)
          ? (body.extra_headers as Record<string, unknown>)
          : null,
      reasoning,
      supports_vision: supportsVision,
      vision_models: visionModels,
    },
  };
}

/** ProviderUpdateBody：全部可选；返回 exclude_unset 语义的更新字段集（含 lax 强转）。 */
export function validateUpdate(body: Record<string, unknown>): { ok: true; fields: Record<string, unknown> } | { ok: false; error: ValidationError } {
  const fields: Record<string, unknown> = {};
  const detail: DetailEntry[] = [];
  const strOrNull = (v: unknown): boolean => v === null || typeof v === "string";
  const dictOrNull = (v: unknown): boolean =>
    v === null || (typeof v === "object" && !Array.isArray(v));

  for (const key of ["provider_type", "label", "api_key"] as const) {
    if (key in body) {
      if (!strOrNull(body[key])) detail.push(stringTypeError(key, body[key]).detail[0]!);
      else fields[key] = body[key];
    }
  }
  if ("base_url" in body) {
    const v = body.base_url;
    if (v === null || v === undefined) {
      // str | None：null 合法（validator 返回 None）
      fields.base_url = v;
    } else if (typeof v !== "string") {
      detail.push(stringTypeError("base_url", v).detail[0]!);
    } else {
      try {
        validateProviderBaseUrl(v);
        fields.base_url = v;
      } catch {
        detail.push(urlValidationError("base_url", v).detail[0]!);
      }
    }
  }
  if ("models" in body) {
    const v = body.models;
    if (v === null || Array.isArray(v)) fields.models = Array.isArray(v) ? v.map((m) => String(m)) : null;
    else detail.push(listTypeError("models", v).detail[0]!);
  }
  if ("enabled" in body) {
    const v = body.enabled;
    if (v === null) fields.enabled = null;
    else {
      const b = coerceBool(v);
      if (b === null) detail.push(boolTypeError("enabled", v).detail[0]!);
      else fields.enabled = b;
    }
  }
  if ("reasoning" in body) {
    const v = body.reasoning;
    if (v === null) fields.reasoning = null;
    else {
      const b = coerceBool(v);
      if (b === null) detail.push(boolTypeError("reasoning", v).detail[0]!);
      else fields.reasoning = b;
    }
  }
  if ("supports_vision" in body) {
    const v = body.supports_vision;
    if (v === null) fields.supports_vision = null;
    else {
      const b = coerceBool(v);
      if (b === null) detail.push(boolTypeError("supports_vision", v).detail[0]!);
      else fields.supports_vision = b;
    }
  }
  if ("vision_models" in body) {
    const v = body.vision_models;
    if (v === null) fields.vision_models = null;
    else if (Array.isArray(v)) fields.vision_models = v.map((id) => String(id)).filter((id) => id.trim().length > 0);
    else detail.push(listTypeError("vision_models", v).detail[0]!);
  }
  for (const key of ["priority", "context_window", "max_tokens", "timeout"] as const) {
    if (key in body) {
      const v = body[key];
      if (v === null) fields[key] = null;
      else {
        const n = coerceInt(v);
        if (n === null) detail.push(intTypeError(key, v).detail[0]!);
        else fields[key] = n;
      }
    }
  }
  for (const key of ["temperature", "top_p"] as const) {
    if (key in body) {
      const v = body[key];
      if (v === null) fields[key] = null;
      else {
        const n = coerceFloat(v);
        if (n === null) detail.push(floatTypeError(key, v).detail[0]!);
        else fields[key] = n;
      }
    }
  }
  if ("extra_headers" in body) {
    const v = body.extra_headers;
    if (dictOrNull(v)) fields.extra_headers = v;
    else
      detail.push({
        type: "dict_type",
        loc: ["body", "extra_headers"],
        msg: "Input should be a valid dictionary",
        input: v,
      });
  }
  if (detail.length > 0) return { ok: false, error: { detail } };
  return { ok: true, fields };
}

