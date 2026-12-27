/**
 * routes/workspace.ts — Workbench 文件面板的工作区接口（P0 只读）。
 *
 * 这些接口只服务于本机 UI 文件面板：
 *  - 全局 auth middleware 已要求 X-Maxma-Token；
 *  - 这里再要求请求来自 loopback，远程 Web 访问不能浏览宿主机文件系统；
 *  - 工作区根是用户显式授权，不是 Agent 的全局路径白名单。
 */

import type { Context } from "hono";
import { Hono } from "hono";
import { requestIsLoopback } from "../middleware/loopback";
import * as fs from "node:fs";
import * as path from "node:path";
import { readWorkbookRows } from '../../../bun-sidecar/src/docintel/extract';
import { evidenceCellValue, readSnapshot } from '../../../bun-sidecar/src/evidence/source';
import { evidenceFile } from '../services/evidence';

import {
  addWorkspaceRoot,
  getWorkspaceRoot,
  listWorkspaceRoots,
  removeWorkspaceRoot,
  renameWorkspaceRoot,
  touchWorkspaceRoot,
  type WorkspaceRoot,
} from "../services/workspace-store";
import {
  createEntry,
  deleteEntry,
  listTree,
  moveEntry,
  readBlobFile,
  readTextFile,
  resolveWorkspacePath,
  searchWorkspaceFiles,
  writeTextFile,
  WorkspaceError,
} from "../services/workspace-fs";
import {
  runWorkspaceCommand,
  cancelWorkspaceCommand,
  isValidRunId,
  CommandPolicyError,
} from "../services/command-runner";

function workspaceError(c: Context, error: unknown) {
  if (error instanceof WorkspaceError) {
    return c.json(
      { error: { code: error.code, message: error.message } },
      error.status as 400 | 403 | 404 | 413 | 415 | 500,
    );
  }
  return c.json(
    { error: { code: "WORKSPACE_ERROR", message: error instanceof Error ? error.message : String(error) } },
    500,
  );
}

function rootFor(c: Context, rootId: string): WorkspaceRoot {
  if (!rootId) {
    throw new WorkspaceError("WORKSPACE_ROOT_NOT_FOUND", 404, "缺少 root_id");
  }
  const root = getWorkspaceRoot(rootId);
  if (!root) throw new WorkspaceError("WORKSPACE_ROOT_NOT_FOUND", 404, "工作区不存在");
  return root;
}

export function createWorkspaceRoutes(): Hono {
  const app = new Hono();

  app.use("/api/workspace/*", async (c, next) => {
    if (!requestIsLoopback(c)) {
      return c.json(
        { error: { code: "LOOPBACK_ONLY", message: "工作区文件接口仅允许本机访问" } },
        403,
      );
    }
    return await next();
  });

  app.get('/api/workspace/xlsx', async (c) => {
    const relative = c.req.query('path') ?? '';
    const start = Number(c.req.query('start') ?? 1);
    const requested = c.req.query('sheet');
    if (!relative.toLowerCase().endsWith('.xlsx') || !Number.isSafeInteger(start) || start < 1 || start > 1048576) {
      return c.json({ detail: '工作表坐标无效。' }, 400);
    }
    try {
      const file = evidenceFile(rootFor(c, c.req.query('root_id') ?? ''), relative);
      const snapshot = await readSnapshot(file);
      const version = c.req.query('version');
      if (version && version !== snapshot.version) return c.json({ detail: '表格已在外部修改，请重新加载。' }, 409);
      const workbook = readWorkbookRows(snapshot.bytes);
      const sheet = requested === undefined ? workbook[0] : workbook.find(({ name }) => name === requested);
      if (!sheet) return c.json({ detail: '工作表不存在。' }, 404);
      const rows = sheet.rows.filter(({ number }) => number >= start && number < start + 100).map(({ number, cells }) => ({
        number, cells: cells.filter(({ reference }) => /^[A-Z]\d|^A[A-D]\d/.test(reference)).map((entry) => ({
          reference: entry.reference, text: evidenceCellValue(entry.value, entry.style).slice(0, 4000), editable: !entry.formula && !entry.error,
        })),
      }));
      c.header('Cache-Control', 'no-store');
      return c.json({ version: snapshot.version, sheet: sheet.name, sheets: workbook.map(({ name }) => name), start,
        lastRow: sheet.rows.reduce((last, row) => Math.max(last, row.number), 0), rows });
    } catch (error) {
      if (error instanceof WorkspaceError) return workspaceError(c, error);
      return c.json({ detail: (error as Error).message }, 422);
    }
  });

  app.get("/api/workspace/roots", (c) => {
    return c.json({
      roots: listWorkspaceRoots().map((root) => ({
        ...root,
        available: fs.existsSync(root.realpath),
      })),
    });
  });

  app.post("/api/workspace/roots", async (c) => {
    const body = await c.req.json().catch(() => null) as { path?: unknown; label?: unknown } | null;
    if (!body || typeof body.path !== "string" || !body.path) {
      return c.json({ error: { code: "PATH_INVALID", message: "缺少文件夹路径" } }, 400);
    }
    try {
      const root = addWorkspaceRoot(body.path, typeof body.label === "string" ? body.label : undefined);
      return c.json({ root: { ...root, available: true } }, 201);
    } catch (error) {
      return workspaceError(c, new WorkspaceError("PATH_INVALID", 400, error instanceof Error ? error.message : "无法添加工作区"));
    }
  });

  app.delete("/api/workspace/roots/:id", (c) => {
    const removed = removeWorkspaceRoot(c.req.param("id"));
    if (!removed) {
      return c.json({ error: { code: "WORKSPACE_ROOT_NOT_FOUND", message: "工作区不存在" } }, 404);
    }
    return c.json({ removed });
  });

  app.patch("/api/workspace/roots/:id", async (c) => {
    const body = await c.req.json().catch(() => null) as { label?: unknown } | null;
    if (!body || typeof body.label !== "string") {
      return c.json({ error: { code: "PATH_INVALID", message: "缺少标签" } }, 400);
    }
    try {
      const renamed = renameWorkspaceRoot(c.req.param("id"), body.label);
      if (!renamed) {
        return c.json({ error: { code: "WORKSPACE_ROOT_NOT_FOUND", message: "工作区不存在" } }, 404);
      }
      return c.json({ root: { ...renamed, available: fs.existsSync(renamed.realpath) } });
    } catch (error) {
      return workspaceError(c, new WorkspaceError("PATH_INVALID", 400, error instanceof Error ? error.message : "无法重命名工作区"));
    }
  });

  app.get("/api/workspace/search", (c) => {
    try {
      const root = rootFor(c, c.req.query("root_id") ?? "");
      touchWorkspaceRoot(root.id);
      const result = searchWorkspaceFiles(root, c.req.query("q") ?? "", c.req.query("show_ignored") === "1");
      return c.json(result);
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  app.get("/api/workspace/tree", (c) => {
    try {
      const root = rootFor(c, c.req.query("root_id") ?? "");
      touchWorkspaceRoot(root.id);
      const result = listTree(root, c.req.query("path") ?? "", c.req.query("show_ignored") === "1");
      return c.json(result);
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  app.get("/api/workspace/file", (c) => {
    try {
      const root = rootFor(c, c.req.query("root_id") ?? "");
      touchWorkspaceRoot(root.id);
      return c.json({ file: readTextFile(root, c.req.query("path") ?? "") });
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  // ── 工作区写操作：新建 / 删除 / 移动 ────────────────────────────────
  // 此前只有 PUT /api/workspace/file（写已有文件），文件面板在结构上是只读的：
  // 想新建一个文件必须让 Agent 动手。这三个端点补上用户自己的写能力。
  app.post("/api/workspace/entry", async (c) => {
    try {
      const body = await c.req.json<{
        root_id?: string;
        path?: string;
        kind?: string;
      }>().catch(() => null);
      if (!body || typeof body !== "object") {
        throw new WorkspaceError("PATH_INVALID", 400, "请求体必须是 JSON 对象");
      }
      const kind = body.kind === "dir" ? "dir" : "file";
      const root = rootFor(c, body.root_id ?? "");
      touchWorkspaceRoot(root.id);
      return c.json({ entry: createEntry(root, body.path ?? "", kind) });
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  app.delete("/api/workspace/entry", async (c) => {
    try {
      const body = await c.req.json<{
        root_id?: string;
        path?: string;
      }>().catch(() => null);
      if (!body || typeof body !== "object") {
        throw new WorkspaceError("PATH_INVALID", 400, "请求体必须是 JSON 对象");
      }
      const root = rootFor(c, body.root_id ?? "");
      touchWorkspaceRoot(root.id);
      return c.json({ removed: deleteEntry(root, body.path ?? "") });
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  app.post("/api/workspace/entry/move", async (c) => {
    try {
      const body = await c.req.json<{
        root_id?: string;
        from?: string;
        to?: string;
      }>().catch(() => null);
      if (!body || typeof body !== "object") {
        throw new WorkspaceError("PATH_INVALID", 400, "请求体必须是 JSON 对象");
      }
      const root = rootFor(c, body.root_id ?? "");
      touchWorkspaceRoot(root.id);
      return c.json({ moved: moveEntry(root, body.from ?? "", body.to ?? "") });
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  app.put("/api/workspace/file", async (c) => {
    try {
      const body = await c.req.json<{
        root_id?: string;
        path?: string;
        content?: string;
        base_hash?: string;
      }>().catch(() => null);
      if (!body || typeof body !== "object") {
        throw new WorkspaceError("PATH_INVALID", 400, "请求体必须是 JSON 对象");
      }
      const root = rootFor(c, body.root_id ?? "");
      touchWorkspaceRoot(root.id);
      return c.json({
        file: writeTextFile(root, body.path ?? "", body.content ?? "", body.base_hash ?? ""),
      });
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  app.post("/api/workspace/run", async (c) => {
    try {
      const body = await c.req.json<{
        root_id?: string;
        command?: string;
        timeout_ms?: number;
        allow_network?: boolean;
        run_id?: string;
      }>().catch(() => null);
      if (!body || typeof body !== "object") throw new WorkspaceError("PATH_INVALID", 400, "请求体必须是 JSON 对象");
      if (body.run_id !== undefined && !isValidRunId(body.run_id)) {
        throw new WorkspaceError("PATH_INVALID", 400, "run_id 不合法");
      }
      const root = rootFor(c, body.root_id ?? "");
      touchWorkspaceRoot(root.id);
      const result = await runWorkspaceCommand(root, body.command ?? "", body.timeout_ms, {
        allowNetwork: body.allow_network === true,
        ...(body.run_id ? { runId: body.run_id } : {}),
        signal: c.req.raw.signal,
      });
      return c.json(result);
    } catch (error) {
      if (error instanceof WorkspaceError) return workspaceError(c, error);
      if (error instanceof CommandPolicyError) {
        return c.json({ error: { code: error.code, message: error.message } }, 403);
      }
      return c.json({ error: "COMMAND_FAILED", message: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  app.post("/api/workspace/run/cancel", async (c) => {
    try {
      const body = await c.req.json<{ run_id?: string }>().catch(() => null);
      if (!body || typeof body !== "object") throw new WorkspaceError("PATH_INVALID", 400, "请求体必须是 JSON 对象");
      if (!isValidRunId(body.run_id)) throw new WorkspaceError("PATH_INVALID", 400, "run_id 不合法");
      return c.json({ cancelled: cancelWorkspaceCommand(body.run_id) });
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  /**
   * 文件变更 SSE：给打开中的预览页用。
   *
   * Office 文件是 ZIP 容器，写到一半时不可解析；这里只报“路径有变化”，
   * 前端拿到事件后重新读 blob。300ms 去抖 + 目录级 watch，能覆盖 Agent
   * `write` 的 truncate/write 和 `write_office_file` 的原子替换两种写法。
   */
  app.get("/api/workspace/watch", (c) => {
    try {
      const root = rootFor(c, c.req.query("root_id") ?? "");
      touchWorkspaceRoot(root.id);
      const relative = c.req.query("path") ?? "";
      const fullPath = resolveWorkspacePath(root, relative);
      const directory = path.dirname(fullPath);
      const baseName = path.basename(fullPath).toLowerCase();
      const encoder = new TextEncoder();
      let watcher: fs.FSWatcher | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let debounce: ReturnType<typeof setTimeout> | null = null;
      let closed = false;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (event: string, payload: Record<string, unknown>) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`));
            } catch {
              cleanup();
            }
          };
          const snapshot = () => {
            try {
              const stat = fs.statSync(fullPath);
              send("file", {
                path: relative,
                state: "ready",
                mtime: stat.mtimeMs,
                size: stat.size,
              });
            } catch {
              // 原子替换的中间态：文件暂时不存在。前端保留旧画面，等下一次事件。
              send("file", { path: relative, state: "writing" });
            }
          };
          const cleanup = () => {
            if (closed) return;
            closed = true;
            if (debounce) {
              clearTimeout(debounce);
              debounce = null;
            }
            if (heartbeat) {
              clearInterval(heartbeat);
              heartbeat = null;
            }
            try { watcher?.close(); } catch { /* already closed */ }
            watcher = null;
            try { controller.close(); } catch { /* client gone */ }
          };
          send("ready", { path: relative });
          try {
            watcher = fs.watch(directory, { persistent: false }, (_event, filename) => {
              const changed = filename ? path.basename(String(filename)).toLowerCase() : "";
              if (changed && changed !== baseName) return;
              if (debounce) clearTimeout(debounce);
              debounce = setTimeout(() => {
                debounce = null;
                snapshot();
              }, 300);
            });
            watcher.on("error", () => {
              send("error", { path: relative, message: "文件监听失败" });
              cleanup();
            });
          } catch (error) {
            send("error", {
              path: relative,
              message: error instanceof Error ? error.message : "文件监听失败",
            });
            cleanup();
            return;
          }
          heartbeat = setInterval(() => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(": keepalive\n\n"));
            } catch {
              cleanup();
            }
          }, 15_000);
          if (typeof heartbeat.unref === "function") heartbeat.unref();
          c.req.raw.signal.addEventListener("abort", cleanup, { once: true });
        },
        cancel() {
          closed = true;
          if (debounce) clearTimeout(debounce);
          if (heartbeat) clearInterval(heartbeat);
          try { watcher?.close(); } catch { /* already closed */ }
          watcher = null;
        },
      });

      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        },
      });
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  app.get("/api/workspace/blob", (c) => {
    try {
      const root = rootFor(c, c.req.query("root_id") ?? "");
      touchWorkspaceRoot(root.id);
      const result = readBlobFile(root, c.req.query("path") ?? "");
      return c.body(new Uint8Array(result.content), 200, {
        "Content-Type": result.contentType,
        "Content-Length": String(result.size),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });
    } catch (error) {
      return workspaceError(c, error);
    }
  });

  return app;
}
