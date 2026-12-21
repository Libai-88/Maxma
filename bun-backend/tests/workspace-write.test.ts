/**
 * 工作区写操作的测试。
 *
 * 这些能力此前完全不存在（只有「写已有文件」），文件面板在结构上是只读的。
 * 写操作比读危险得多，所以这里重点守边界：覆盖、越界、递归删除、移进子目录。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createEntry, deleteEntry, moveEntry, WorkspaceError } from "../src/services/workspace-fs";

let rootDir = "";
let root: { id: string; label: string; path: string; realpath: string; created_at: number; last_used_at: number };

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-wswrite-"));
  root = {
    id: "root1",
    label: "test",
    path: rootDir,
    // realpath 是路径校验的基准：缺了它根目录会被判定为不存在。
    realpath: fs.realpathSync.native(rootDir),
    created_at: Date.now(),
    last_used_at: Date.now(),
  };
});

afterEach(() => {
  try {
    fs.rmSync(rootDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof WorkspaceError) return error.code;
    throw error;
  }
  return "NO_ERROR";
}

describe("新建文件与目录", () => {
  test("新建文件成功且内容为空", () => {
    const result = createEntry(root, "a.ts", "file");
    expect(result.kind).toBe("file");
    expect(fs.existsSync(path.join(rootDir, "a.ts"))).toBe(true);
    expect(fs.readFileSync(path.join(rootDir, "a.ts"), "utf8")).toBe("");
  });

  test("新建目录成功", () => {
    createEntry(root, "src", "dir");
    expect(fs.statSync(path.join(rootDir, "src")).isDirectory()).toBe(true);
  });

  test("同名已存在时拒绝，绝不覆盖已有内容", () => {
    fs.writeFileSync(path.join(rootDir, "a.ts"), "重要内容");
    expect(codeOf(() => createEntry(root, "a.ts", "file"))).toBe("FILE_EXISTS");
    // 关键：原内容必须完好
    expect(fs.readFileSync(path.join(rootDir, "a.ts"), "utf8")).toBe("重要内容");
  });

  test("上级目录不存在时拒绝，不自动建多级目录", () => {
    expect(codeOf(() => createEntry(root, "no/such/dir/a.ts", "file"))).toBe("PATH_INVALID");
  });

  test("越界路径被拒绝", () => {
    expect(codeOf(() => createEntry(root, "../outside.ts", "file"))).toBe("PATH_OUTSIDE_ROOT");
    expect(codeOf(() => createEntry(root, "/etc/passwd", "file"))).toBe("PATH_OUTSIDE_ROOT");
    expect(codeOf(() => createEntry(root, "C:/Windows/x.ts", "file"))).toBe("PATH_OUTSIDE_ROOT");
  });
});

describe("删除", () => {
  test("删除文件成功", () => {
    fs.writeFileSync(path.join(rootDir, "a.ts"), "x");
    deleteEntry(root, "a.ts");
    expect(fs.existsSync(path.join(rootDir, "a.ts"))).toBe(false);
  });

  test("空目录可删", () => {
    fs.mkdirSync(path.join(rootDir, "empty"));
    deleteEntry(root, "empty");
    expect(fs.existsSync(path.join(rootDir, "empty"))).toBe(false);
  });

  test("非空目录拒绝删除，不递归误伤", () => {
    fs.mkdirSync(path.join(rootDir, "full"));
    fs.writeFileSync(path.join(rootDir, "full", "keep.ts"), "重要");
    expect(codeOf(() => deleteEntry(root, "full"))).toBe("DIR_NOT_EMPTY");
    expect(fs.existsSync(path.join(rootDir, "full", "keep.ts"))).toBe(true);
  });

  test("不能删除工作区根目录", () => {
    expect(codeOf(() => deleteEntry(root, ""))).toBe("PATH_INVALID");
    expect(fs.existsSync(rootDir)).toBe(true);
  });

  test("目标不存在时报错而不是静默成功", () => {
    expect(codeOf(() => deleteEntry(root, "nope.ts"))).toBe("PATH_INVALID");
  });

  test("越界路径被拒绝", () => {
    expect(codeOf(() => deleteEntry(root, "../x"))).toBe("PATH_OUTSIDE_ROOT");
  });
});

describe("移动与重命名", () => {
  test("重命名文件", () => {
    fs.writeFileSync(path.join(rootDir, "old.ts"), "内容");
    const result = moveEntry(root, "old.ts", "new.ts");
    expect(result.to).toBe("new.ts");
    expect(fs.existsSync(path.join(rootDir, "old.ts"))).toBe(false);
    expect(fs.readFileSync(path.join(rootDir, "new.ts"), "utf8")).toBe("内容");
  });

  test("移动到子目录", () => {
    fs.mkdirSync(path.join(rootDir, "src"));
    fs.writeFileSync(path.join(rootDir, "a.ts"), "x");
    moveEntry(root, "a.ts", "src/a.ts");
    expect(fs.existsSync(path.join(rootDir, "src", "a.ts"))).toBe(true);
  });

  test("目标已存在时拒绝，不覆盖", () => {
    fs.writeFileSync(path.join(rootDir, "a.ts"), "A");
    fs.writeFileSync(path.join(rootDir, "b.ts"), "B");
    expect(codeOf(() => moveEntry(root, "a.ts", "b.ts"))).toBe("FILE_EXISTS");
    expect(fs.readFileSync(path.join(rootDir, "b.ts"), "utf8")).toBe("B");
  });

  test("不能把目录移进自己的子目录", () => {
    fs.mkdirSync(path.join(rootDir, "dir"));
    fs.mkdirSync(path.join(rootDir, "dir", "sub"));
    expect(codeOf(() => moveEntry(root, "dir", "dir/sub/dir"))).toBe("PATH_INVALID");
  });

  test("不能移动工作区根目录", () => {
    fs.mkdirSync(path.join(rootDir, "x"));
    expect(codeOf(() => moveEntry(root, "", "x"))).toBe("PATH_INVALID");
  });

  test("源不存在时报错", () => {
    expect(codeOf(() => moveEntry(root, "nope.ts", "x.ts"))).toBe("PATH_INVALID");
  });

  test("目标上级目录不存在时拒绝", () => {
    fs.writeFileSync(path.join(rootDir, "a.ts"), "x");
    expect(codeOf(() => moveEntry(root, "a.ts", "no/such/a.ts"))).toBe("PATH_INVALID");
  });

  test("越界路径被拒绝", () => {
    fs.writeFileSync(path.join(rootDir, "a.ts"), "x");
    expect(codeOf(() => moveEntry(root, "a.ts", "../out.ts"))).toBe("PATH_OUTSIDE_ROOT");
  });
});
