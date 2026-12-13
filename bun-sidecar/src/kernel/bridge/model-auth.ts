/**
 * bridge/model-auth.ts — M3：pi 原生模型 OAuth 登录面。
 *
 * 这里不复制任何 provider 的 OAuth 实现：直接调用 `ModelRuntime.login()`，
 * 由 pi-ai 内置 provider 完成授权码/设备码/手动 code 流程。Maxma 只提供两样
 * 东西：
 *   - `AuthInteraction`：把 auth_url / device_code 打开浏览器，把
 *     text / secret / select / manual_code 转成已有的扩展 UI 对话框
 *     （前端 extension_ui_request/response 链路，无需新协议）；
 *   - 脱敏后的结果：绝不把 access_token / refresh_token 回给 HTTP 层。
 */

import { spawn } from "node:child_process";

import type { AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

import type { ExtensionUiBridge, MaxmaExtensionUiContext } from "../extension-ui";
import type { RpcContext } from "./shared";

const LOGIN_PROMPT_TIMEOUT_MS = 10 * 60 * 1000;

export interface ModelAuthRecord {
  session: { modelRuntime: ModelRuntime };
  extensionUi: ExtensionUiBridge;
}

export interface ModelAuthProviderInfo {
  id: string;
  name: string;
  login_label: string;
  oauth_name: string;
  subscription: boolean;
  configured: boolean;
  using_oauth: boolean;
}

export interface ModelAuthStatusInfo extends ModelAuthProviderInfo {
  auth_status: unknown;
}

function openExternal(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
  const command = process.platform === "win32"
    // 不用 cmd /c start：URL 里的 & 会被 cmd 当成命令分隔符。
    ? { file: "rundll32.exe", args: ["url.dll,FileProtocolHandler", parsed.toString()] }
    : process.platform === "darwin"
      ? { file: "open", args: [parsed.toString()] }
      : { file: "xdg-open", args: [parsed.toString()] };
  try {
    const child = spawn(command.file, command.args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    // 打不开浏览器不是致命错误：URL 仍会通过 dialog/notice 文案展示。
  }
}

function promptToDialog(
  ui: MaxmaExtensionUiContext,
  prompt: AuthPrompt,
): Promise<string> {
  const signal = prompt.signal;
  if (prompt.type === "select") {
    const labels = prompt.options.map((option) =>
      option.description ? `${option.label} — ${option.description}` : option.label,
    );
    return ui.select(prompt.message, labels, {
      timeout: LOGIN_PROMPT_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    }).then((picked) => {
      if (picked === undefined) throw new Error("登录已取消");
      const index = labels.indexOf(picked);
      return prompt.options[index]?.id ?? picked;
    });
  }
  const input = prompt.type === "secret"
    ? (title: string, placeholder: string, opts: Parameters<typeof ui.inputSecret>[2]) =>
        ui.inputSecret(title, placeholder, opts)
    : ui.input.bind(ui);
  return input(prompt.message, prompt.placeholder ?? "", {
    timeout: LOGIN_PROMPT_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  }).then((value) => {
    if (value === undefined) throw new Error("登录已取消");
    return value;
  });
}

function createInteraction(record: ModelAuthRecord): AuthInteraction {
  const ui = record.extensionUi.uiContext;
  return {
    prompt: (prompt) => promptToDialog(ui, prompt),
    notify: (event) => {
      if (event.type === "auth_url") {
        openExternal(event.url);
        ui.notify(`已打开浏览器授权页；若未打开请手动访问：${event.url}`, "info");
        return;
      }
      if (event.type === "device_code") {
        openExternal(event.verificationUri);
        ui.notify(
          `请在浏览器完成设备授权：${event.verificationUri}，代码 ${event.userCode}`,
          "info",
        );
        return;
      }
      if (event.type === "info") {
        ui.notify(event.message, "info");
        return;
      }
      if (event.type === "progress") {
        ui.notify(event.message, "info");
      }
    },
  };
}

export function listModelAuthProviders(record: ModelAuthRecord): ModelAuthProviderInfo[] {
  const runtime = record.session.modelRuntime;
  return runtime.getProviders()
    .filter((provider) => provider.auth.oauth !== undefined)
    .map((provider) => ({
      id: provider.id,
      name: provider.name,
      login_label: provider.auth.oauth?.loginLabel ?? `Sign in with ${provider.name}`,
      oauth_name: provider.auth.oauth?.name ?? provider.name,
      subscription: provider.auth.oauth?.isSubscription === true,
      configured: runtime.hasConfiguredAuth(provider.id),
      using_oauth: runtime.isUsingOAuth(provider.id),
    }));
}

export function modelAuthStatus(record: ModelAuthRecord, providerId?: string): ModelAuthStatusInfo[] {
  const runtime = record.session.modelRuntime;
  const providers = providerId
    ? listModelAuthProviders(record).filter((p) => p.id === providerId)
    : listModelAuthProviders(record);
  return providers.map((provider) => ({
    ...provider,
    auth_status: runtime.getProviderAuthStatus(provider.id),
  }));
}

export async function loginModelProvider(
  record: ModelAuthRecord,
  providerId: string,
  type: "oauth" | "api_key" = "oauth",
): Promise<{ provider: string; type: string; ok: true }> {
  const runtime = record.session.modelRuntime;
  const provider = runtime.getProvider(providerId);
  if (!provider) throw new Error(`未知 provider：${providerId}`);
  if (type === "oauth" && !provider.auth.oauth) {
    throw new Error(`provider ${providerId} 没有 pi 原生 OAuth 登录方式`);
  }
  await runtime.login(providerId, type, createInteraction(record), {
    getDeviceId: () => "maxma-desktop",
  });
  return { provider: providerId, type, ok: true };
}

export async function logoutModelProvider(
  record: ModelAuthRecord,
  providerId: string,
): Promise<{ provider: string; ok: true }> {
  await record.session.modelRuntime.logout(providerId);
  return { provider: providerId, ok: true };
}

// ── RPC 包装 ──────────────────────────────────────────────

export async function rpcModelAuthProviders(ctx: RpcContext): Promise<void> {
  try {
    ctx.io.send(ctx.id, { ok: true, providers: listModelAuthProviders(ctx.record) });
  } catch (error) {
    ctx.io.sendError(ctx.id, `model_auth_providers failed: ${String(error)}`);
  }
}

export async function rpcModelAuthStatus(ctx: RpcContext): Promise<void> {
  try {
    const providerId = typeof ctx.params.provider === "string" ? ctx.params.provider : undefined;
    ctx.io.send(ctx.id, { ok: true, providers: modelAuthStatus(ctx.record, providerId) });
  } catch (error) {
    ctx.io.sendError(ctx.id, `model_auth_status failed: ${String(error)}`);
  }
}

export async function rpcModelLogin(ctx: RpcContext): Promise<void> {
  try {
    const providerId = String(ctx.params.provider ?? "");
    if (!providerId) {
      ctx.io.sendError(ctx.id, "model_login 需要 provider");
      return;
    }
    const type = ctx.params.type === "api_key" ? "api_key" : "oauth";
    const result = await loginModelProvider(ctx.record, providerId, type);
    ctx.io.send(ctx.id, { ...result });
  } catch (error) {
    ctx.io.sendError(ctx.id, `model_login failed: ${String(error)}`);
  }
}

export async function rpcModelLogout(ctx: RpcContext): Promise<void> {
  try {
    const providerId = String(ctx.params.provider ?? "");
    if (!providerId) {
      ctx.io.sendError(ctx.id, "model_logout 需要 provider");
      return;
    }
    const result = await logoutModelProvider(ctx.record, providerId);
    ctx.io.send(ctx.id, { ...result });
  } catch (error) {
    ctx.io.sendError(ctx.id, `model_logout failed: ${String(error)}`);
  }
}

