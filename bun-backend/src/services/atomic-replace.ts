/**
 * services/atomic-replace.ts — 目录的原子替换（带回滚）。
 *
 * 扩展更新是「用新目录换掉旧目录」。天真的写法是
 * `rmSync(旧) → renameSync(新, 旧)`：一旦 rename 失败（Windows 上文件被
 * 占用、跨卷、权限），旧版本已经删掉了——那不是「更新失败」，是「扩展丢了」。
 *
 * 这里的顺序保证**任何时刻磁盘上都有一份完整可用的扩展**：
 *
 * ```text
 * rename(旧 → 备份)      失败 → 旧版本没动，删新目录，报错
 * rename(新 → 旧)        失败 → rename(备份 → 旧) 回滚，删新目录，报错
 * 删备份                 失败 → 只留下一个孤儿备份目录，不影响可用性
 * ```
 *
 * 单独成一个模块是为了能测：路由层的函数带一整套市场/签名/网络依赖，
 * 想只测「rename 失败会不会回滚」就得 mock 掉大半个后端。
 */

import * as fs from "node:fs";
import { randomUUID } from "node:crypto";

/**
 * 用 `staging` 替换 `target`。`staging` 与 `target` 必须是同一卷上的目录。
 *
 * @throws 替换失败时抛出；抛出前保证 `target` 仍是替换前的完整内容
 *         （除非回滚本身也失败，那时错误信息里会给出备份目录的位置）。
 */
export function replaceDirectoryAtomically(staging: string, target: string): void {
  const backup = `${target}.old-${randomUUID()}`;

  try {
    fs.renameSync(target, backup);
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error(`替换失败（无法移走旧版本）：${(err as Error).message}`);
  }

  try {
    fs.renameSync(staging, target);
  } catch (err) {
    try {
      fs.renameSync(backup, target);
    } catch (rollbackErr) {
      throw new Error(
        `替换失败且回滚失败，旧版本在 ${backup}：${(err as Error).message} / ${(rollbackErr as Error).message}`,
      );
    }
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error(`替换失败（已回滚到旧版本）：${(err as Error).message}`);
  }

  fs.rmSync(backup, { recursive: true, force: true });
}
