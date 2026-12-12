/**
 * 便携包验证脚本共用的运行时准备/清理。
 *
 * 发布包只带 bun.exe.xz（26 MB），启动器 MaxmaHere.bat 首启解到
 * data/runtime/bun.exe。验证脚本必须走同一条路径，否则会把“还没首启”
 * 误判成“包坏了”。清理时保留解压缓存与预置配置，只删本次运行产物。
 */
import * as fs from "node:fs";
import * as path from "node:path";

export function ensureBunRuntime(portableDir) {
  const bundledBun = path.join(portableDir, "bun.exe");
  const cachedBun = path.join(portableDir, "data", "runtime", "bun.exe");
  if (fs.existsSync(bundledBun)) return bundledBun;
  if (fs.existsSync(cachedBun)) return cachedBun;

  const archive = path.join(portableDir, "bun.exe.xz");
  const xz = path.join(portableDir, "tools", "xz.exe");
  if (!fs.existsSync(archive) || !fs.existsSync(xz)) return null;

  fs.mkdirSync(path.dirname(cachedBun), { recursive: true });
  const r = Bun.spawnSync([xz, "-d", "-c", archive], { cwd: portableDir });
  if (r.exitCode !== 0) {
    throw new Error(`解压 bun.exe.xz 失败（xz exit ${r.exitCode}）：${r.stderr?.toString() ?? ""}`);
  }
  fs.writeFileSync(cachedBun, r.stdout);
  fs.writeFileSync(path.join(path.dirname(cachedBun), ".xz-stamp"), String(fs.statSync(archive).size));
  return cachedBun;
}

export function cleanupPortableData(dataDir) {
  const keep = new Set([
    path.join(dataDir, "api", "data", "mcp_servers.yaml"),
    path.join(dataDir, "api", "data", "news.yaml"),
    // 解压后的运行时是首启缓存，不是本次验证的产物；删掉会让下次首启重新解压。
    path.join(dataDir, "runtime", "bun.exe"),
    path.join(dataDir, "runtime", ".xz-stamp"),
  ]);
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(p);
        try { fs.rmdirSync(p); } catch { /* 非空则留 */ }
      } else if (!keep.has(p)) {
        try { fs.rmSync(p, { force: true }); } catch { /* 占用则留 */ }
      }
    }
  };
  walk(dataDir);
}
