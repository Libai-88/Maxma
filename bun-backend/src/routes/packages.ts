/**
 * routes/packages.ts — R6：pi packages 管理 HTTP 门面。
 *
 * 安装/更新由 sidecar 里的官方 `DefaultPackageManager` 执行；本层只做参数
 * 校验、审计与 HTTP 状态映射。包管理是全局能力，不要求先打开聊天会话。
 */

import { Hono } from "hono";

import { maxmaProjectRoot } from "../../../bun-sidecar/src/kernel/project-paths";
import { resolveAgentWorkspaceRoot } from "../services/agent-workspace";

import type { KernelRpcResult } from "./chat-ws";

type CallRpc = (method: string, params: Record<string, unknown>) => Promise<KernelRpcResult>;

export interface PackagesDeps {
  callRpc: CallRpc;
  audit?: (type: string, target: string, targetId: string, detail: string) => void;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function rpcErrorStatus(message: string): 403 | 422 {
  // 项目未信任是权限边界，不是输入错误：给 403 让前端提示先信任项目。
  if (/project.*trust|未信任|信任.*项目/i.test(message)) return 403;
  return 422;
}

export function createPackagesRoutes(deps: PackagesDeps): Hono {
  const app = new Hono();

  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const result = await deps.callRpc(method, {
      // project scope 的 `.pi/settings.json` 应该落在用户当前工作区，而不是
      // Maxma 安装目录；没有选工作区时才回退到项目根。
      cwd: resolveAgentWorkspaceRoot() ?? maxmaProjectRoot(),
      ...params,
    });
    return result;
  };

  app.get("/api/packages", async (c) => {
    const result = await call("packages_list");
    if (!result.ok) {
      return c.json({ detail: result.error }, rpcErrorStatus(result.error));
    }
    return c.json(result.result);
  });

  app.get("/api/packages/updates", async (c) => {
    const result = await call("packages_check_updates");
    if (!result.ok) {
      return c.json({ detail: result.error }, rpcErrorStatus(result.error));
    }
    return c.json(result.result);
  });

  app.post("/api/packages/install", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const source = readString(body.source);
    const local = body.local === true;
    if (!source) return c.json({ detail: "包来源不能为空" }, 400);
    if (source.length > 2048) return c.json({ detail: "包来源过长" }, 400);

    deps.audit?.("package_install", local ? "project" : "user", source, "开始安装 pi 包");
    const result = await call("packages_install", {
      source,
      local,
    });
    if (!result.ok) {
      deps.audit?.("package_install", local ? "project" : "user", source, `失败：${result.error}`);
      return c.json({ detail: result.error }, rpcErrorStatus(result.error));
    }
    deps.audit?.("package_install", local ? "project" : "user", source, "安装完成");
    return c.json(result.result);
  });

  app.post("/api/packages/remove", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const source = readString(body.source);
    const local = body.local === true;
    if (!source) return c.json({ detail: "包来源不能为空" }, 400);

    const result = await call("packages_remove", { source, local });
    if (!result.ok) {
      return c.json({ detail: result.error }, rpcErrorStatus(result.error));
    }
    deps.audit?.("package_remove", local ? "project" : "user", source, "已移除 pi 包");
    return c.json(result.result);
  });

  app.post("/api/packages/filters", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const source = readString(body.source);
    const scope: "user" | "project" = body.scope === "project" ? "project" : "user";
    if (!source) return c.json({ detail: "包来源不能为空" }, 400);
    if (body.filters !== null && body.filters !== undefined && typeof body.filters !== "object") {
      return c.json({ detail: "包过滤必须是对象或 null" }, 400);
    }

    const result = await call("packages_set_filters", {
      source,
      scope,
      filters: body.filters ?? null,
    });
    if (!result.ok) {
      return c.json({ detail: result.error }, rpcErrorStatus(result.error));
    }
    deps.audit?.("package_filters", scope, source, "更新 pi 包资源过滤");
    return c.json(result.result);
  });

  app.post("/api/packages/update", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const source = readString(body.source);
    const result = await call("packages_update", {
      ...(source ? { source } : {}),
    });
    if (!result.ok) {
      return c.json({ detail: result.error }, rpcErrorStatus(result.error));
    }
    deps.audit?.("package_update", "user", source || "*", "更新 pi 包");
    return c.json(result.result);
  });

  return app;
}

