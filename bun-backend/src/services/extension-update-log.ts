/**
 * services/extension-update-log.ts — 自动更新结果的落盘与读取。
 *
 * ## 为什么需要落盘
 *
 * 自动更新发生在**后端启动后 10 秒**，而前端此时可能还没连上 WS，
 * 也可能用户当时在看别处。只往 console 打一行 `[extension-auto-update]`
 * 等于「更新了但没人知道」——而更新替换的是磁盘上的可执行代码，
 * 用户有权知道发生了什么。
 *
 * 广播通道（`hub.broadcast`）是按会话的，没有「全局」出口；
 * 为一个低频事件硬造一条全局 WS 通道不值得。落盘 + 前端启动时读一次，
 * 是最小的可靠方案。
 *
 * ## 已读语义
 *
 * `seen` 存在同一个文件里。前端展示过一次后调 ack 置 true，
 * 避免每次刷新页面都弹同一句。下一次自动更新会写新记录并重置 seen。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { getApiDataDir } from "../app-paths";

/** 一次自动更新的落盘记录。字段与 `AutoUpdateOutcome` 对齐并加时间与已读位。 */
export interface ExtensionUpdateLog {
  /** 运行完成时间（ISO）。 */
  at: string;
  checked: number;
  available: Array<{ id: string; from: string; to: string }>;
  updated: Array<{ id: string; from: string; to: string }>;
  skipped: Array<{ id: string; reason: string }>;
  failed: Array<{ id: string; reason: string }>;
  /** 用户是否已看过这条记录。 */
  seen: boolean;
}

function logPath(): string {
  return path.join(getApiDataDir(), "extension-auto-update-last.json");
}

/** 读取上次运行结果；没有记录或文件损坏时返回 null（不报错）。 */
export function readUpdateLog(): ExtensionUpdateLog | null {
  try {
    const raw = fs.readFileSync(logPath(), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const log = parsed as Partial<ExtensionUpdateLog>;
    // 只信任结构对得上的记录：缺字段就当作没有，而不是让界面渲染 undefined。
    if (typeof log.at !== "string" || typeof log.checked !== "number") return null;
    return {
      at: log.at,
      checked: log.checked,
      available: Array.isArray(log.available) ? log.available : [],
      updated: Array.isArray(log.updated) ? log.updated : [],
      skipped: Array.isArray(log.skipped) ? log.skipped : [],
      failed: Array.isArray(log.failed) ? log.failed : [],
      seen: log.seen === true,
    };
  } catch {
    return null;
  }
}

/**
 * 写入一次运行结果。
 *
 * 空跑（`checked === 0`，即市场不可用或没有条目）不写：那种「结果」
 * 对用户没有信息量，写了只会让界面显示「上次检查：0 个」。
 */
export function recordUpdateRun(outcome: Omit<ExtensionUpdateLog, "at" | "seen">): void {
  if (outcome.checked <= 0) return;
  const log: ExtensionUpdateLog = {
    at: new Date().toISOString(),
    ...outcome,
    seen: false,
  };
  try {
    const file = logPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(log, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    // 落盘失败不该影响更新本身（更新已经完成）。降级为日志。
    console.warn(`[extension-update-log] 写入失败（不影响更新结果）：${String(err)}`);
  }
}

/** 标记已读。没有记录时是 no-op。 */
export function markUpdateLogSeen(): void {
  const log = readUpdateLog();
  if (!log || log.seen) return;
  try {
    const file = logPath();
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...log, seen: true }, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    console.warn(`[extension-update-log] 标记已读失败：${String(err)}`);
  }
}
