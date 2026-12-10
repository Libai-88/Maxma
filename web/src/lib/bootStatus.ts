/**
 * bootStatus — 启动等待时的进度文案。
 *
 * 背景：`waitForBackend` 最多重试 45 次 × 2s（90 秒）。这段时间里引导页只有一句
 * "正在连接后端服务"，用户无法区分「在重试」和「已经卡死」。端口被另一个实例占着、
 * 便携包从慢速 U 盘启动、数据库损坏，三种情况的等待时间天差地别，但界面一模一样。
 *
 * 这里只做文案，不碰 DOM/timer，便于单测。
 */

/** 超过这个时长才提示排查路径：太早会吓到正常的首次启动。 */
const HINT_AFTER_MS = 15_000;

/** 「正在连接后端服务 · 第 3/45 次 · 4 秒」 */
export function bootStatusText(attempt: number, maxAttempts: number, elapsedMs: number): string {
  const total = Math.max(1, Math.floor(maxAttempts));
  const current = Math.min(Math.max(1, Math.floor(attempt)), total);
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return `正在连接后端服务 · 第 ${current}/${total} 次 · ${seconds} 秒`;
}

/** 超过 15 秒才给出排查提示；否则返回 null（保持安静）。 */
export function bootHintText(elapsedMs: number): string | null {
  if (elapsedMs < HINT_AFTER_MS) return null;
  return '仍在重试。如果一直停在这里：确认没有第二个 Maxma 实例占着端口，或查看数据目录下的 logs/diagnostics.jsonl。';
}

export const BOOT_HINT_AFTER_MS = HINT_AFTER_MS;