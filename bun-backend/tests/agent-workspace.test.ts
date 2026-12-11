/**
 * 工作区并入 create_session 参数：显式 cwd 优先、空 root 不动、root 必须进允许根。
 * 三条 create_session 入口都走它——漏一处，UI 会话就会在应用目录里工作。
 */
import { describe, expect, test } from "bun:test";
import { mergeWorkspaceDefaults } from "../src/services/agent-workspace";

describe("mergeWorkspaceDefaults", () => {
  test("没设工作区：参数原样返回", () => {
    const params = { skills_enabled: true };
    expect(mergeWorkspaceDefaults(params, undefined)).toBe(params);
  });

  test("设了工作区：补 cwd 并把根并入 allowed_roots", () => {
    const out = mergeWorkspaceDefaults({ allowed_roots: ["D:\\other"] }, "D:\\proj");
    expect(out.cwd).toBe("D:\\proj");
    expect(out.allowed_roots).toEqual(["D:\\other", "D:\\proj"]);
  });

  test("工作区已在允许根里：不重复追加", () => {
    const out = mergeWorkspaceDefaults({ allowed_roots: ["D:\\proj"] }, "D:\\proj");
    expect(out.allowed_roots).toEqual(["D:\\proj"]);
  });

  test("调用方显式指定 cwd：尊重它，不覆盖", () => {
    const params = { cwd: "D:\\cowork-task", allowed_roots: [] };
    expect(mergeWorkspaceDefaults(params, "D:\\proj")).toBe(params);
  });
});
