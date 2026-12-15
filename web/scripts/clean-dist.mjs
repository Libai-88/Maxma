/**
 * 构建前清空 web/dist，配合 vite.config.ts 的 emptyOutDir:false，
 * 避免旧 hash chunk 累积在新产物旁边。
 *
 * 保留 dist 目录本身，只把目录内条目移到同卷的 dist_old_* 隔离目录。
 * Windows 下 dist 的 ACL 可能允许修改、删除子项但不允许重命名目录本身，
 * 直接 renameSync(distDir, ...) 会 EPERM。隔离目录超过 60 秒后尽力清理，
 * 清理失败不阻断构建，也不影响 dist 中的新产物。
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const RETRYABLE = new Set(["EACCES", "EBUSY", "EPERM", "ENOTEMPTY"]);
const RETRY_DELAYS = [100, 200, 400, 800, 1200, 1600, 2000, 2000, 2000];

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameWithRetry(from, to) {
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const delay = RETRY_DELAYS[attempt];
      if (!RETRYABLE.has(error.code) || delay === undefined) throw error;
      sleep(delay);
    }
  }
}

const distDir = join(process.cwd(), "dist");
if (!existsSync(distDir)) {
  console.log("[clean-dist] dist 不存在，无需清理");
  process.exit(0);
}

const entries = readdirSync(distDir);
if (entries.length === 0) {
  console.log("[clean-dist] dist 已为空，无需清理");
} else {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
  const quarantined = `${distDir}_old_${stamp}_${randomUUID().slice(0, 8)}`;
  mkdirSync(quarantined, { recursive: true });
  const moved = [];
  try {
    for (const name of entries) {
      renameWithRetry(join(distDir, name), join(quarantined, name));
      moved.push(name);
    }
  } catch (error) {
    for (const name of moved.reverse()) {
      try {
        renameWithRetry(join(quarantined, name), join(distDir, name));
      } catch {
        /* 保留原错误，由调用方看到失败的构建 */
      }
    }
    try {
      rmSync(quarantined, { recursive: true, force: true });
    } catch {
      /* 隔离目录清理失败不影响原目录恢复 */
    }
    throw error;
  }
  console.log(`[clean-dist] 已隔离 ${moved.length} 项旧产物 -> ${quarantined.split(/[\\/]/).pop()}`);
}

for (const name of readdirSync(process.cwd())) {
  if (!name.startsWith("dist_old_")) continue;
  const p = join(process.cwd(), name);
  try {
    const age = Date.now() - statSync(p).mtimeMs;
    if (age < 60_000) continue;
    rmSync(p, { recursive: true, force: true });
    if (!existsSync(p)) console.log(`[clean-dist] 已删除历史隔离目录 ${name}`);
  } catch {
    /* 占用或权限限制时保留隔离目录，下次构建再清理 */
  }
}
