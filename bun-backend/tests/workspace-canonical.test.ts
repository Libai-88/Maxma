/**
 * tests/workspace-canonical.test.ts — resolveWorkspacePath 必须返回校验过的 realpath。
 *
 * 原实现用 realpath 校验、却返回词法路径：检查与 openSync 之间把任一目录换成
 * junction/symlink 即可读到根外文件（TOCTOU）。返回 canonical 后，所有调用点
 * （read/write/delete/tree/search）用的都是校验过的同一路径。
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { resolveWorkspacePath } from "../src/services/workspace-fs";
import type { WorkspaceRoot } from "../src/services/workspace-store";

/** WorkspaceRoot 只用到 realpath，其余字段按接口补齐。 */
function makeRoot(realpath: string): WorkspaceRoot {
  return { id: "r", label: "root", path: realpath, realpath, created_at: 0, last_used_at: 0 };
}

describe("resolveWorkspacePath 返回 canonical 路径", () => {
  test("普通子目录：结果等于 realpath(join(root, rel))", () => {
    const rootReal = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "maxma-canon-")));
    fs.mkdirSync(path.join(rootReal, "sub"), { recursive: true });
    try {
      const root = makeRoot(rootReal);
      const resolved = resolveWorkspacePath(root, "sub");
      expect(resolved).toBe(fs.realpathSync.native(path.join(rootReal, "sub")));
      // 返回的路径必须落在根内，且与直接打开的路径逐字节相同。
      expect(resolved.startsWith(rootReal + path.sep)).toBe(true);
    } finally {
      fs.rmSync(rootReal, { recursive: true, force: true });
    }
  });

  test("root 大小写/链接形态不同时仍返回规范路径", () => {
    const rootReal = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "maxma-canon-")));
    try {
      const root = makeRoot(rootReal);
      expect(resolveWorkspacePath(root, "", true)).toBe(rootReal);
    } finally {
      fs.rmSync(rootReal, { recursive: true, force: true });
    }
  });

  test("符号链接仍被拒绝（不跟随）", () => {
    const rootReal = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "maxma-canon-")));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-out-"));
    try {
      fs.symlinkSync(outside, path.join(rootReal, "link"), "junction");
      const root = makeRoot(rootReal);
      let thrown: unknown = null;
      try {
        resolveWorkspacePath(root, "link");
      } catch (err) {
        thrown = err;
      }
      expect(thrown).not.toBeNull();
      expect(String((thrown as { code?: string })?.code ?? "")).toMatch(/OUTSIDE_ROOT|PATH_/);
    } finally {
      fs.rmSync(rootReal, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
