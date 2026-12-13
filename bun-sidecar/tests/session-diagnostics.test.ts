/**
 * tests/session-diagnostics.test.ts — S3 诊断收集器。
 *
 * 只测“从官方会话对象上取诊断并归一成可上报形状”，不启动真实会话。
 */

import { describe, expect, test } from "bun:test";

import { collectSessionDiagnostics } from "../src/kernel/session-diagnostics";

function fakeSession(overrides: Record<string, unknown> = {}) {
  let drained = 0;
  const session = {
    settingsManager: {
      drainErrors: () => {
        drained += 1;
        return [
          { scope: "global", path: "/tmp/settings.json", error: new Error("bad json") },
          // 与上一条同 type/message，应被去重
          { scope: "global", path: "/tmp/settings.json", error: new Error("bad json") },
        ];
      },
    },
    resourceLoader: {
      getExtensions: () => ({
        errors: [{ path: "/tmp/ext.ts", error: "load failed" }],
        warnings: [{ path: "/tmp/ext.ts", warning: "deprecated api" }],
      }),
      getSkills: () => ({
        diagnostics: [{ type: "warning", message: "duplicate skill", path: "/tmp/skills" }],
      }),
      getPrompts: () => ({ diagnostics: [] }),
      getThemes: () => ({ diagnostics: [] }),
    },
    ...overrides,
  };
  return { session, drained: () => drained };
}

describe("session diagnostics", () => {
  test("收集设置/扩展/资源诊断，按 type+message 去重", () => {
    const { session, drained } = fakeSession();
    const out = collectSessionDiagnostics(session as never);

    expect(drained()).toBe(1);
    expect(out).toHaveLength(4);
    expect(out[0]).toEqual({
      type: "error",
      message: "设置加载失败（global /tmp/settings.json）：bad json",
    });
    expect(out[1]).toEqual({
      type: "error",
      message: "扩展加载失败（/tmp/ext.ts）：load failed",
    });
    expect(out[2]).toEqual({
      type: "warning",
      message: "扩展加载告警（/tmp/ext.ts）：deprecated api",
    });
    expect(out[3]).toEqual({
      type: "warning",
      message: "技能资源诊断 /tmp/skills：duplicate skill",
    });
  });

  test("超长诊断消息截断到 2000 字", () => {
    const long = "x".repeat(2100);
    const { session } = fakeSession({
      settingsManager: {
        drainErrors: () => [{ scope: "global", error: new Error(long) }],
      },
      resourceLoader: {
        getExtensions: () => ({ errors: [], warnings: [] }),
        getSkills: () => ({ diagnostics: [] }),
        getPrompts: () => ({ diagnostics: [] }),
        getThemes: () => ({ diagnostics: [] }),
      },
    });
    const out = collectSessionDiagnostics(session as never);
    expect(out).toHaveLength(1);
    expect(out[0]!.message.length).toBe(2001); // 2000 + 省略号
    expect(out[0]!.message.endsWith("…")).toBe(true);
  });
});
