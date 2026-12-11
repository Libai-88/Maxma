import * as fs from "node:fs";
import * as path from "node:path";

/**
 * 成品布局自检（与 bun-backend/src/app-paths.ts 同一条判据）：脚本旁边就是
 * `portable.flag` 或 `web/dist/index.html`。用户绕过启动器直接跑 server.js 时，
 * 不能再把包根退到上一层——否则 `.maxma/skills`（含 genui/canvas）会全部丢失。
 */
function packagedDir(): string | null {
  const here = import.meta.dir;
  try {
    if (
      fs.existsSync(path.join(here, "portable.flag")) ||
      fs.existsSync(path.join(here, "web", "dist", "index.html"))
    ) {
      return here;
    }
  } catch { /* 读不到就当开发模式 */ }
  return null;
}

/** Resolve Maxma's writable data root when launched from bun-backend. */
export function maxmaDataRoot(): string {
  if (process.env.MAXMA_DATA_DIR) return path.resolve(process.env.MAXMA_DATA_DIR);
  if (process.env.MAXMA_PROJECT_ROOT) return path.resolve(process.env.MAXMA_PROJECT_ROOT);
  const packaged = packagedDir();
  if (packaged) return path.join(packaged, "data");
  return path.resolve(path.join(import.meta.dir, "../../.."));
}

/** Resolve bundled read-only assets, with the project root as development fallback. */
export function maxmaBundleRoot(): string {
  if (process.env.MAXMA_BUNDLE_DIR) return path.resolve(process.env.MAXMA_BUNDLE_DIR);
  if (process.env.MAXMA_PROJECT_ROOT) return path.resolve(process.env.MAXMA_PROJECT_ROOT);
  const packaged = packagedDir();
  if (packaged) return packaged;
  return path.resolve(path.join(import.meta.dir, "../../.."));
}

/** Backward-compatible alias for callers that need the data root. */
export const maxmaProjectRoot = maxmaDataRoot;
