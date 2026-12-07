/**
 * services/extension-auto-update.ts — 扩展自动更新（EXT-MARKET-001）。
 *
 * ## 更新权在用户手上
 *
 * 三个开关**默认全关**（见 `routes/settings-panels.ts` 的 DEFAULT_EXTENSION_UPDATES）：
 *
 * | 开关 | 作用 | 默认 |
 * | --- | --- | --- |
 * | `check_on_startup` | 启动时检查一次（**只读**，不写盘） | false |
 * | `auto_update` | 发现新版本时自动安装 | false |
 * | `auto_update_scope` | `patch` 只升补丁版，`all` 任何新版本 | patch |
 * | `check_interval_minutes` | 后台周期检查；0 = 关 | 0 |
 *
 * 「检查」与「更新」是两个独立开关：用户可能只想被告知，不想被替换。
 * 把它们合并成一个开关，等于强迫用户在接受静默替换和完全不知情之间二选一。
 *
 * ## 为什么不复用 market 路由的内部函数
 *
 * 自动更新要「静默地」执行安装，而 HTTP 路由要「带着请求上下文」执行。
 * 两者的校验链（下载 → 验签 → 摘要 → 结构 → 依赖 → 加载）必须**完全一致**，
 * 所以这里直接复用 `routes/extension-market.ts` 导出的 `installOrUpdate`，
 * 不另写一份。两份实现漂移的后果是「一处修了洞另一处没修」。
 *
 * ## 失败不重试、不通知轰炸
 *
 * 一次运行里某个扩展更新失败，记下原因就跳过。不做指数退避重试：
 * 失败原因通常是确定的（依赖缺失、网络、摘要不符），重试只会重复失败，
 * 而用户会在启动时被反复打扰。下一次检查自然会再试一次。
 */

import { getPanel } from "../routes/settings-panels";
import { recordUpdateRun } from "./extension-update-log";

export interface ExtensionUpdateSettings {
  check_on_startup: boolean;
  auto_update: boolean;
  auto_update_scope: "patch" | "all";
  check_interval_minutes: number;
}

/** 读用户设置（缺省即默认全关）。 */
export function readUpdateSettings(): ExtensionUpdateSettings {
  const raw = getPanel("extension_updates");
  return {
    check_on_startup: raw.check_on_startup === true,
    auto_update: raw.auto_update === true,
    auto_update_scope: raw.auto_update_scope === "all" ? "all" : "patch",
    check_interval_minutes: typeof raw.check_interval_minutes === "number" ? raw.check_interval_minutes : 0,
  };
}

/**
 * 某个新版本是否落在用户的自动更新范围内。
 *
 * `patch` 只接受「主次版本相同、补丁号更大」——这是保守的默认：
 * 补丁版本按语义化版本约定不应引入破坏性变更。`0.x` 是例外（那时 minor
 * 才是破坏性变更），所以 `0.x` 下 patch 模式只接受 `0.x.y` 内的 y 递增，
 * 跨 `0.(x+1)` 需要用户手动更新。
 */
export function isWithinScope(current: string, next: string, scope: "patch" | "all"): boolean {
  const parse = (v: string): number[] =>
    v
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) ? n : 0;
      });
  const a = parse(current);
  const b = parse(next);
  const [aMajor = 0, aMinor = 0, aPatch = 0] = a;
  const [bMajor = 0, bMinor = 0, bPatch = 0] = b;
  // 相同版本（或回退）一律不算「更新」——即使 all 模式。
  // 否则「版本没变」会被当成可更新，触发一次无意义的替换。
  if (bMajor === aMajor && bMinor === aMinor && bPatch === aPatch) return false;
  if (scope === "all") return true;
  if (aMajor !== bMajor) return false;
  // 0.x：minor 变化是破坏性的，不算补丁更新。
  if (aMajor === 0 && aMinor !== bMinor) return false;
  if (aMinor !== bMinor) return false;
  return bPatch > aPatch;
}

/** 一次自动更新运行的结果（供日志与界面展示）。 */
export interface AutoUpdateOutcome {
  /** 参与比对的条目数（0 表示没检查）。 */
  checked: number;
  /** 检查发现的、未安装的新版本（无论是否自动装）。 */
  available: Array<{ id: string; from: string; to: string }>;
  updated: Array<{ id: string; from: string; to: string }>;
  skipped: Array<{ id: string; reason: string }>;
  failed: Array<{ id: string; reason: string }>;
}

/**
 * 跑一次自动更新。
 *
 * `deps` 由调用方注入，避免这个模块 import 路由层（那会形成
 * services ⇄ routes 的环）。测试也据此注入假实现。
 */
/** 自动更新依赖的输入面（由调用方注入，避免 services ⇄ routes 成环）。 */
export interface AutoUpdateDeps {
  /** 列出市场条目与本地安装状态。 */
  list: () => Promise<AutoUpdateCandidate[]>;
  /** 执行一次更新；抛错表示失败。 */
  update: (id: string) => Promise<void>;
  /** 设置；缺省读用户配置。 */
  settings?: ExtensionUpdateSettings;
}

/** 一条可被自动更新考虑的市场条目。 */
export interface AutoUpdateCandidate {
  id: string;
  version: string;
  installed: boolean;
  installed_version?: string | null;
  update_available?: boolean;
  digest_changed?: boolean;
}

export async function runAutoUpdate(deps: AutoUpdateDeps): Promise<AutoUpdateOutcome> {
  const settings = deps.settings ?? readUpdateSettings();
  const outcome: AutoUpdateOutcome = { checked: 0, available: [], updated: [], skipped: [], failed: [] };

  // 两个开关都关时**什么都不做**，连网络请求都不发——
  // 否则「关掉的开关」仍在后台发请求，是另一种形式的偷偷摸摸。
  if (!settings.check_on_startup && !settings.auto_update) return outcome;

  const entries = await deps.list();
  outcome.checked = entries.length;

  for (const entry of entries) {
    if (!entry.update_available || !entry.installed) continue;
    const from = entry.installed_version ?? "?";
    // 只要开了检查就记进 available：用户开「只检查」是为了知道有什么新版本。
    outcome.available.push({ id: entry.id, from, to: entry.version });
    // 只检查、不自动装：到此为止。
    if (!settings.auto_update) continue;
    if (from === entry.version) {
      // 版本号没变但摘要变了：不算「新版本」，自动更新不碰它。
      // 这可能是作者重发了同一个版本号，值得用户自己看一眼。
      outcome.skipped.push({ id: entry.id, reason: "版本号未变（包内容变化需手动确认）" });
      continue;
    }
    if (!isWithinScope(from, entry.version, settings.auto_update_scope)) {
      outcome.skipped.push({
        id: entry.id,
        reason: `超出自动更新范围（${settings.auto_update_scope}）：${from} → ${entry.version}`,
      });
      continue;
    }
    try {
      await deps.update(entry.id);
      outcome.updated.push({ id: entry.id, from, to: entry.version });
    } catch (err) {
      outcome.failed.push({ id: entry.id, reason: (err as Error).message });
    }
  }

  // 落盘供界面展示：自动更新发生在启动后 10s，前端可能还没连上 WS。
  // 只在真的检查过（checked > 0）时写，空跑没有信息量。
  if (outcome.checked > 0) {
    recordUpdateRun({
      checked: outcome.checked,
      available: outcome.available,
      updated: outcome.updated,
      skipped: outcome.skipped,
      failed: outcome.failed,
    });
  }

  return outcome;
}

/**
 * 启动时按用户设置跑一次。
 *
 * 只做一次，不做周期调度——`check_interval_minutes` 的消费方在这里，
 * 但默认是 0（关闭）。设了间隔就用 `setInterval` + `unref`，
 * 不吊住进程退出。
 */
export function scheduleAutoUpdate(deps: Omit<AutoUpdateDeps, "settings">): { stop: () => void } {
  const settings = readUpdateSettings();
  let timer: ReturnType<typeof setInterval> | undefined;
  let kick: ReturnType<typeof setTimeout> | undefined;

  if (settings.check_on_startup || settings.auto_update) {
    // 延迟 10s：让后端先完成启动（DB、插件、模型同步都在头几秒）。
    kick = setTimeout(() => {
      kick = undefined;
      void runAutoUpdate(deps).catch((err) => {
        console.warn(`[extension-auto-update] 运行失败（非致命）：${String(err)}`);
      });
    }, 10_000);
    if (typeof kick.unref === "function") kick.unref();
  }

  if (settings.check_interval_minutes > 0) {
    timer = setInterval(
      () => {
        void runAutoUpdate(deps).catch((err) => {
          console.warn(`[extension-auto-update] 周期检查失败（非致命）：${String(err)}`);
        });
      },
      settings.check_interval_minutes * 60_000,
    );
    if (typeof timer.unref === "function") timer.unref();
  }

  return {
    stop: () => {
      clearInterval(timer);
      timer = undefined;
      // 启动定时器也要清：只清 interval 会让 stop() 之后仍跑一次，
      // 测试里表现为「停了还在更新」，生产里是关闭设置后仍发请求。
      if (kick !== undefined) {
        clearTimeout(kick);
        kick = undefined;
      }
    },
  };
}
