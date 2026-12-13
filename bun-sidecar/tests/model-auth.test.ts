/**
 * tests/model-auth.test.ts — M3 模型 OAuth 纯逻辑（不联网、不登录）。
 */

import { describe, expect, test } from "bun:test";

import {
  listModelAuthProviders,
  loginModelProvider,
  modelAuthStatus,
  type ModelAuthRecord,
} from "../src/kernel/bridge/model-auth";

function fakeRecord(): ModelAuthRecord {
  const providers = [
    {
      id: "anthropic",
      name: "Anthropic",
      auth: { oauth: { name: "Anthropic (Claude Pro/Max)", loginLabel: "Sign in with Claude" } },
    },
    {
      id: "local",
      name: "Local",
      auth: { apiKey: { name: "Local key" } },
    },
  ];
  return {
    session: {
      modelRuntime: {
        getProviders: () => providers,
        getProvider: (id: string) => providers.find((provider) => provider.id === id),
        hasConfiguredAuth: (id: string) => id === "anthropic",
        isUsingOAuth: (id: string) => id === "anthropic",
        getProviderAuthStatus: (id: string) => ({ provider: id, configured: id === "anthropic" }),
      },
    },
    extensionUi: {
      uiContext: {
        notify: () => {},
      },
    },
  } as unknown as ModelAuthRecord;
}

describe("model-auth（M3）", () => {
  test("只列出有 pi 原生 OAuth 的 provider，并带登录标签/状态", () => {
    const providers = listModelAuthProviders(fakeRecord());
    expect(providers.map((p) => p.id)).toEqual(["anthropic"]);
    expect(providers[0]!.login_label).toBe("Sign in with Claude");
    expect(providers[0]!.configured).toBe(true);
    expect(providers[0]!.using_oauth).toBe(true);
    expect(modelAuthStatus(fakeRecord(), "anthropic")).toHaveLength(1);
  });

  test("未知 provider 明确报错，不发起网络", async () => {
    await expect(loginModelProvider(fakeRecord(), "nope")).rejects.toThrow("未知 provider");
  });

  test("没有 OAuth 的 provider 明确拒绝，而不是退化成 api_key", async () => {
    await expect(loginModelProvider(fakeRecord(), "local")).rejects.toThrow("没有 pi 原生 OAuth");
  });
});
