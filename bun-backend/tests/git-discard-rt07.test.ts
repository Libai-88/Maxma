import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createGitRoutes } from "../src/routes/git";
import { addWorkspaceRoot, getWorkspaceRoot, removeWorkspaceRoot } from "../src/services/workspace-store";
import { GitError, gitDiff, gitDiscardWorktree, gitStage, gitStatus } from "../src/services/git-service";

let tmpRoot = "";
let dataDir = "";
let prevDataDir: string | undefined;
let rootId = "";

function runGit(...args: string[]) {
  const r = spawnSync("git", args, { cwd: tmpRoot, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

beforeEach(() => {
  prevDataDir = process.env.MAXMA_DATA_DIR;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-gitdata-"));
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rt07-gitrepo-"));
  process.env.MAXMA_DATA_DIR = dataDir;
  runGit("init", "-q");
  runGit("config", "user.email", "t@t.local");
  runGit("config", "user.name", "t");
  runGit("config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(tmpRoot, "notes.txt"), "original-line\n");
  fs.writeFileSync(path.join(tmpRoot, "-dash.txt"), "dash-base\n");
  runGit("add", ".");
  runGit("commit", "-qm", "init");
  fs.writeFileSync(path.join(tmpRoot, "notes.txt"), "modified-by-agent\n");
  const root = addWorkspaceRoot(tmpRoot, "RT07 测试仓库");
  rootId = root.id;
});

afterEach(() => {
  try { if (rootId) removeWorkspaceRoot(rootId); } catch { /* ignore */ }
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR; else process.env.MAXMA_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const loopbackEnv = { server: { requestIP: () => ({ address: "127.0.0.1" }) } };
const remoteEnv = { server: { requestIP: () => ({ address: "8.8.8.8" }) } };

describe("整文件工作区回退接口（RT-07 无假按钮底层）", () => {
  test("gitDiscardWorktree 把修改的工作区文件恢复到索引版本并刷新 status", async () => {
    const root = getWorkspaceRoot(rootId)!;
    const st = await gitDiscardWorktree(root, ["notes.txt"], true);
    expect(st.reverted).toEqual(["notes.txt"]);
    expect(fs.readFileSync(path.join(tmpRoot, "notes.txt"), "utf8")).toBe("original-line\n");
    const diff = await gitDiff(root, "notes.txt", false);
    expect(diff.patch).toBe("");
    expect(st.files.find((f) => f.path === "notes.txt")).toBeUndefined();
  });

  test("gitDiscardWorktree 对未跟踪文件拒绝删除且文件原样保留", async () => {
    fs.writeFileSync(path.join(tmpRoot, "untracked-keep.txt"), "do not delete");
    try {
      await gitDiscardWorktree(getWorkspaceRoot(rootId)!, ["untracked-keep.txt"], true);
      throw new Error("应当拒绝未跟踪文件");
    } catch (err) {
      expect(err).toBeInstanceOf(GitError);
      expect((err as GitError).message).toContain("未跟踪");
    }
    expect(fs.readFileSync(path.join(tmpRoot, "untracked-keep.txt"), "utf8")).toBe("do not delete");
  });

  test("gitDiscardWorktree 对未 confirm、路径越界、以 - 开头文件名做安全拦截或字面量处理", async () => {
    await expect(gitDiscardWorktree(getWorkspaceRoot(rootId)!, ["notes.txt"], false)).rejects.toMatchObject({ status: 400 });
    await expect(gitDiscardWorktree(getWorkspaceRoot(rootId)!, ["../outside.txt"], true)).rejects.toMatchObject({ code: "PATH_INVALID" });
    // 以 - 开头的文件名经 :(literal) 与 -- 传递，不被当成 git 选项
    fs.writeFileSync(path.join(tmpRoot, "-dash.txt"), "dash-changed\n");
    const r = await gitDiscardWorktree(getWorkspaceRoot(rootId)!, ["-dash.txt"], true);
    expect(r.reverted).toEqual(["-dash.txt"]);
    expect(fs.readFileSync(path.join(tmpRoot, "-dash.txt"), "utf8")).toBe("dash-base\n");
  });

  test("HTTP 路由 POST /api/git/discard-worktree：confirm、loopback、root_id 校验与真实回滚", async () => {
    const app = createGitRoutes();
    const url = "/api/git/discard-worktree";
    const body = JSON.stringify({ root_id: rootId, paths: ["notes.txt"], confirm: true });
    const init = { method: "POST", headers: { "content-type": "application/json" }, body };

    // 非 loopback 拒绝 403
    const deny = await app.request(url, init as never, remoteEnv);
    expect(deny.status).toBe(403);

    // 未 confirm 拒绝 400
    const noConfirm = await app.request(url, { ...init, body: JSON.stringify({ root_id: rootId, paths: ["notes.txt"] }) } as never, loopbackEnv);
    expect(noConfirm.status).toBe(400);
    expect(fs.readFileSync(path.join(tmpRoot, "notes.txt"), "utf8")).toBe("modified-by-agent\n");

    // 正常回环 + 确认 → 200 且返回最新 status
    const ok = await app.request(url, init as never, loopbackEnv);
    expect(ok.status).toBe(200);
    const json = (await ok.json()) as { reverted: string[]; files: unknown[] };
    expect(json.reverted).toEqual(["notes.txt"]);
    expect(fs.readFileSync(path.join(tmpRoot, "notes.txt"), "utf8")).toBe("original-line\n");

    // 再次回退干净文件 → 400（无工作区变更）
    const again = await app.request(url, init as never, loopbackEnv);
    expect(again.status).toBe(400);

    // 不存在的 root_id → 404
    const missing = await app.request(url, { ...init, body: JSON.stringify({ root_id: "no-such-root", paths: ["notes.txt"], confirm: true }) } as never, loopbackEnv);
    expect(missing.status).toBe(404);

    void gitStage; void gitStatus;
  });
});
