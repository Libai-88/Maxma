/**
 * kernel/bridge/settings-permission.ts — 设置与权限类 RPC。
 *
 * 从 `kernel/bridge-pi.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家：
 * 每个 `if (method === "x") { ... }` 的方法体原样复制进 `rpcX(ctx)`，
 * 分发器里对应位置改写成一行调用。
 *
 * 为什么这三个在一起：都是「读/写会话级设置」的入口，且 `set_permission_mode`
 * 与 `set_auto_approve`（在 interaction.ts）共用同一个写入点
 * `permission-write.ts`——权限档位的唯一写入与广播规则只有一份。 */

import { MAXMA_PERMISSION_MODES } from "../pi-contract";
import { writePermissionMode } from "./permission-write";
import type { MaxmaPermissionMode } from "../types";
import { buildNestedOverride, readDottedPath, type RpcContext } from "./shared";

// ---- get_settings ----
export async function rpcGetSettings(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    // 官方 SettingsManager 为类型化对象（无点路径 API）：从 getSettings()
    // 解析点路径；未知路径静默跳过（与 OMP 版行为一致）。
    const paths: string[] = Array.isArray(params?.paths) ? params.paths : [];
    const settings = record.session.settingsManager.getSettings();
    const result: Record<string, unknown> = {};
    for (const p of paths) {
      const value = readDottedPath(settings, p);
      if (value !== undefined) result[p] = value;
    }
    io.send(id, { settings: result });
    return;
  }

// ---- set_settings ----
export async function rpcSetSettings(ctx: RpcContext): Promise<void> {
  const { io, record, params, id } = ctx;
    const path: string = params?.path as string;
    const value: unknown = params?.value;
    if (!path) {
      io.sendError(id, "Missing required parameter: path");
      return;
    }
    // 先校验再落盘：非法枚举不该先写进 settings 再报错。
    if (path === "steeringMode" && value !== "all" && value !== "one-at-a-time") {
      io.sendError(id, `不支持的 steeringMode: ${String(value)}`);
      return;
    }
    if (path === "followUpMode" && value !== "all" && value !== "one-at-a-time") {
      io.sendError(id, `不支持的 followUpMode: ${String(value)}`);
      return;
    }
    if (path === "cacheWarming" && value !== "off" && value !== "streaming" && value !== "idle") {
      io.sendError(id, `不支持的 cacheWarming: ${String(value)}`);
      return;
    }
    try {
      // 官方 applyOverrides（在现有设置之上叠加）+ flush（落盘挂起写入）
      const overrides = buildNestedOverride(path, value);
      record.session.settingsManager.applyOverrides(overrides as never);
      await record.session.settingsManager.flush();
      // pi 的队列模式 / 缓存预热是「构造时同步到 agent」的运行时状态：
      // 只写 settingsManager 不会改当前会话行为，必须走官方 setter 才热生效。
      if (path === "steeringMode") {
        record.session.setSteeringMode(value as "all" | "one-at-a-time");
      } else if (path === "followUpMode") {
        record.session.setFollowUpMode(value as "all" | "one-at-a-time");
      } else if (path === "cacheWarming") {
        record.session.setCacheWarmingMode(value as "off" | "streaming" | "idle");
      }
      io.send(id, { ok: true });
    } catch (err) {
      io.sendError(id, `Failed to set setting: ${String(err)}`);
    }
    return;
  }

// ---- set_permission_mode ----
export async function rpcSetPermissionMode(ctx: RpcContext): Promise<void> {
  const { io, record, params, id, sessionId } = ctx;
    // 4 档权限模式运行时切换（AG-PERM-001：read_only/ask/operate/auto）
    const mode = params?.permission_mode as MaxmaPermissionMode;
    if (!MAXMA_PERMISSION_MODES.includes(mode)) {
      io.sendError(id, `不支持的权限模式: ${String(mode)}`);
      return;
    }
    writePermissionMode(record, io, sessionId, mode);
    io.send(id, { ok: true, permission_mode: mode });
    return;
  }
