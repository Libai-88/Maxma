/**
 * routes/providers/routes.ts — Provider 管理的 13 个 HTTP 端点。
 *
 * 从 `routes/providers.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 这一层只做 HTTP 编解码与状态码：请求体交给 `validate.ts`，存储交给
 * `store.ts`，上游探测交给 `probe.ts`。领域逻辑一律不在这一层。
 *
 * 端点顺序有讲究：`/api/providers/test`、`/discover-models`、`/encrypt-keys`
 * 必须**先于** `/:providerId` 注册，否则参数路由会抢匹配。
 */

import { Hono } from "hono";
import * as fs from "node:fs";

import { getCredentialKeyPath } from "../../app-paths";
import { encryptApiKey, isCredentialEnvelope, isLegacyEncrypted } from "../../security/credential-envelope";
import { ensureOpencodeZenProvider, syncOpencodeZenModels } from "../../services/opencode-zen";
import { ensureKiloFreeProvider, syncKiloModels } from "../../services/kilo-free";
import { forgetProviderHealth, readAllProviderHealth, recordProviderHealth } from "../../services/provider-health";
import {
  YamlCorruptedError,
  decryptProviderKey,
  encryptApiKeyIfNeeded,
  findProvider,
  loadProviders,
  publicProvider,
  saveProviders,
  type ProviderEntry,
} from "./store";
import { validateCreate, validateUpdate } from "./validate";
import { httpGetModels, jsonError, readJsonBody, validateTestBody } from "./probe";
import { validateProviderBaseUrl } from "./url-policy";
import { migratePlaintextKeysToEncrypted } from "./store";

/** 把持久化健康状态并到渠道对象上（列表与重排共用，避免两处返回形状不一致）。 */
function withHealth(providers: ProviderEntry[]) {
  const health = readAllProviderHealth();
  return providers.map((provider) => {
    const base = publicProvider(provider);
    const record = health.get(String(provider.id));
    if (!record) return base;
    return {
      ...base,
      health_status: record.status,
      health_detail: record.detail,
      health_latency_ms: record.latency_ms,
      consecutive_failures: record.consecutive_failures,
      last_check_time: record.last_checked_at,
      last_ok_at: record.last_ok_at,
    };
  });
}

/** 损坏文件 → 503 响应（PROVIDERS-CORRUPT-001）。 */
function corruptResponse(c: import("hono").Context) {
  return c.json(
    { detail: "Provider 配置文件已损坏，为保护现有配置已拒绝写入，请检查 providers.yaml" },
    503,
  );
}

export function createProvidersRoutes(): Hono {
  const app = new Hono();

  // 端点 1: GET /providers
  app.get("/api/providers", async (c) => {
    try {
      ensureOpencodeZenProvider();
    } catch (err) {
      console.warn(`[providers] builtin opencode-zen injection failed (non-fatal): ${String(err)}`);
    }
    try {
      ensureKiloFreeProvider();
    } catch (err) {
      console.warn(`[providers] builtin kilo-free injection failed (non-fatal): ${String(err)}`);
    }
    // 一次带出持久化健康状态：前端刷新后仍能看到「上次成功/失败次数」，
    // 不必等用户再手动探一次。
    return c.json({ providers: withHealth(loadProviders()) });
  });

  // 原子重排：页面上的跑道顺序与回退遍历顺序写回同一份 providers 列表。
  app.post("/api/providers/reorder", async (c) => {
    const raw = await readJsonBody(c);
    if (raw.kind !== "object") return jsonError(c, raw);
    const ids = (raw.value as Record<string, unknown>).ids;
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
      return c.json({ detail: "ids 必须是渠道 ID 字符串数组" }, 422);
    }
    const items = loadProviders();
    if (ids.length !== items.length || new Set(ids).size !== ids.length) {
      return c.json({ detail: "渠道顺序必须完整且不能重复" }, 409);
    }
    const byId = new Map(items.map((item) => [String(item.id ?? ""), item]));
    if (ids.some((id) => !byId.has(id))) {
      return c.json({ detail: "渠道顺序包含未知 ID" }, 409);
    }
    const ordered = ids.map((id, index) => ({ ...byId.get(id)!, priority: index }));
    try {
      saveProviders(ordered);
    } catch (err) {
      if (err instanceof YamlCorruptedError) return corruptResponse(c);
      throw err;
    }
    return c.json({ providers: withHealth(ordered) });
  });

  // 端点 2: POST /providers
  app.post("/api/providers", async (c) => {
    const raw = await readJsonBody(c);
    if (raw.kind !== "object") return jsonError(c, raw);
    const validated = validateCreate(raw.value);
    if (!validated.ok) return c.json(validated.error, 422);
    const b = validated.value;
    const items = loadProviders();
    if (findProvider(items, b.id) !== null) {
      return c.json({ detail: `provider id '${b.id}' 已存在` }, 409);
    }
    const provider: ProviderEntry = {
      id: b.id,
      provider_type: b.provider_type,
      label: b.label,
      api_key: encryptApiKeyIfNeeded(b.api_key),
      base_url: b.base_url,
      models: [...b.models],
      enabled: b.enabled,
      priority: b.priority,
    };
    // 可选字段逐个落库。此前只写了 context_window，max_tokens / temperature /
    // top_p / timeout / extra_headers 校验完就丢——表单能填、保存后读不回来，
    // 用户会以为"设了但没生效"。
    for (const key of ["context_window", "max_tokens", "temperature", "top_p", "timeout"] as const) {
      if (b[key] !== null && b[key] !== undefined) provider[key] = b[key];
    }
    if (b.extra_headers !== null && b.extra_headers !== undefined) provider.extra_headers = b.extra_headers;
    // THINK-CAP-002：显式声明才写（缺省不写 = false，不污染既有 providers.yaml）。
    if (b.reasoning === true) provider.reasoning = true;
    if (b.supports_vision === true) provider.supports_vision = true;
    if (b.vision_models !== null) provider.vision_models = b.vision_models;
    items.push(provider);
    try {
      saveProviders(items);
    } catch (err) {
      if (err instanceof YamlCorruptedError) return corruptResponse(c);
      throw err;
    }
    return c.json(publicProvider(provider));
  });

  // 端点 6: POST /providers/test（先于 /:id 注册，避免参数路由抢匹配）
  app.post("/api/providers/test", async (c) => {
    const raw = await readJsonBody(c);
    if (raw.kind !== "object") return jsonError(c, raw);
    const urlErr = validateTestBody(raw.value);
    if (urlErr) return c.json(urlErr, 422);
    const body = raw.value;
    const apiKey = typeof body.api_key === "string" ? body.api_key : "";
    const r = await httpGetModels(String(body.base_url), apiKey);
    return c.json({ status: r.ok ? "ok" : "error", latency_ms: r.latencyMs, detail: r.detail });
  });

  // 端点 7: POST /providers/discover-models
  app.post("/api/providers/discover-models", async (c) => {
    const raw = await readJsonBody(c);
    if (raw.kind !== "object") return jsonError(c, raw);
    const urlErr = validateTestBody(raw.value);
    if (urlErr) return c.json(urlErr, 422);
    const body = raw.value;
    const apiKey = typeof body.api_key === "string" ? body.api_key : "";
    const r = await httpGetModels(String(body.base_url), apiKey);
    return c.json({ models: r.models });
  });

  // 端点 10: POST /providers/encrypt-keys
  app.post("/api/providers/encrypt-keys", (c) => {
    const n = migratePlaintextKeysToEncrypted();
    return c.json({ status: "ok", encrypted: n });
  });

  // 端点 11: POST /providers/opencode-zen/sync-models
  app.post("/api/providers/opencode-zen/sync-models", async (c) => {
    try {
      const result = await syncOpencodeZenModels();
      return c.json({
        status: result.synced ? "ok" : "error",
        synced: result.synced,
        models: result.models,
      });
    } catch (err) {
      return c.json({ status: "error", synced: false, detail: String(err) });
    }
  });

  // 端点 12: POST /providers/kilo-free/sync-models（第二免费车道，与 zen 同形状）
  app.post("/api/providers/kilo-free/sync-models", async (c) => {
    try {
      const result = await syncKiloModels();
      return c.json({
        status: result.synced ? "ok" : "error",
        synced: result.synced,
        models: result.models,
      });
    } catch (err) {
      return c.json({ status: "error", synced: false, detail: String(err) });
    }
  });

  // 端点 3: GET /providers/{id}
  app.get("/api/providers/:providerId", (c) => {
    const target = findProvider(loadProviders(), c.req.param("providerId"));
    if (!target) return c.json({ detail: `provider '${c.req.param("providerId")}' 不存在` }, 404);
    return c.json(publicProvider(target));
  });

  // 端点 4: PUT /providers/{id}
  app.put("/api/providers/:providerId", async (c) => {
    const providerId = c.req.param("providerId");
    const raw = await readJsonBody(c);
    if (raw.kind !== "object") return jsonError(c, raw);
    // FastAPI 先校验 body（422）再进 handler（404）——顺序对齐
    const validated = validateUpdate(raw.value);
    if (!validated.ok) return c.json(validated.error, 422);
    const items = loadProviders();
    const target = findProvider(items, providerId);
    if (!target) return c.json({ detail: `provider '${providerId}' 不存在` }, 404);
    if (target.builtin === true) {
      return c.json({ detail: "内置免费模型由 Maxma 管理，不可修改" }, 403);
    }
    const updateFields = validated.fields;
    if ("api_key" in updateFields) {
      const val = updateFields.api_key;
      if (typeof val === "string") updateFields.api_key = encryptApiKeyIfNeeded(val);
    }
    for (const [key, value] of Object.entries(updateFields)) target[key] = value;
    try {
      saveProviders(items);
    } catch (err) {
      if (err instanceof YamlCorruptedError) return corruptResponse(c);
      throw err;
    }
    return c.json(publicProvider(target));
  });

  // 端点 5: DELETE /providers/{id}
  app.delete("/api/providers/:providerId", (c) => {
    const providerId = c.req.param("providerId");
    const items = loadProviders();
    const target = findProvider(items, providerId);
    if (target === null) {
      return c.json({ detail: `provider '${providerId}' 不存在` }, 404);
    }
    if (target.builtin === true) {
      return c.json({ detail: "内置免费模型由 Maxma 管理，不可删除" }, 403);
    }
    const newItems = items.filter((e) => e.id !== providerId);
    try {
      saveProviders(newItems);
    } catch (err) {
      if (err instanceof YamlCorruptedError) return corruptResponse(c);
      throw err;
    }
    // 渠道删了就清掉它的健康记录，避免留下指向已不存在渠道的孤儿行。
    forgetProviderHealth(providerId);
    return c.json({ status: "ok" });
  });

  // 端点 8: POST /providers/{id}/test
  app.post("/api/providers/:providerId/test", async (c) => {
    const providerId = c.req.param("providerId");
    const target = findProvider(loadProviders(), providerId);
    if (!target) return c.json({ detail: `provider '${providerId}' 不存在` }, 404);
    const r = await httpGetModels(String(target.base_url ?? ""), decryptProviderKey(target.api_key));
    return c.json({ status: r.ok ? "ok" : "error", latency_ms: r.latencyMs, detail: r.detail });
  });

  // 端点 9: POST /providers/{id}/discover-models
  app.post("/api/providers/:providerId/discover-models", async (c) => {
    const providerId = c.req.param("providerId");
    const target = findProvider(loadProviders(), providerId);
    if (!target) return c.json({ detail: `provider '${providerId}' 不存在` }, 404);
    const r = await httpGetModels(String(target.base_url ?? ""), decryptProviderKey(target.api_key));
    return c.json({ models: r.models });
  });

  // 端点补充: POST /providers/{id}/health（Python 端点 12）
  app.post("/api/providers/:providerId/health", async (c) => {
    const providerId = c.req.param("providerId");
    const target = findProvider(loadProviders(), providerId);
    if (!target) return c.json({ detail: `provider '${providerId}' 不存在` }, 404);
    const r = await httpGetModels(String(target.base_url ?? ""), decryptProviderKey(target.api_key));
    // 落库：此前 consecutive_failures 是当场算的 0/1，刷新就没了，
    // 用户无法判断「挂了几次、上次成功是什么时候」。
    const stored = recordProviderHealth(providerId, {
      ok: r.ok,
      latencyMs: r.latencyMs,
      detail: r.detail ?? null,
    });
    const now = Date.now() / 1000;
    return c.json({
      status: r.ok ? "ok" : "error",
      latency_ms: r.latencyMs,
      detail: r.detail,
      last_check_time: stored?.last_checked_at ?? now,
      // 失败次数来自历史累计，不是「这次是否失败」。
      consecutive_failures: stored?.consecutive_failures ?? (r.ok ? 0 : 1),
      last_ok_at: stored?.last_ok_at ?? null,
    });
  });

  return app;
}
