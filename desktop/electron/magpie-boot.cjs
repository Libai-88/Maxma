/**
 * magpie-boot.cjs — 让随包的 Magpie 桌面端在用户机器上「开箱即用」。
 *
 * ## 为什么是「桌面端」而不是「后台服务」
 *
 * Magpie 的 `magpie-windows-amd64.exe` 本身就是完整应用（窗口 + 托盘 + 快捷面板 +
 * web 界面），不是安装程序。用户需要在图形界面里登录各家 AI 服务、配供应商，
 * 这些事没法靠命令行代替。所以这里拉起的是完整 GUI，用户看到的和单独安装
 * Magpie 一模一样。
 *
 * ## 为什么要先探测再启动
 *
 * 用户可能自己装过 Magpie 并且在跑。那种情况下必须**沿用用户那份**：
 * 它的配置、订阅、用量历史都在他自己的 `~/.config/magpie` 里，版本通常也更新。
 * 贸然再起一个随包副本会抢同一个网关端口（默认 127.0.0.1:3425）。
 * Magpie 自己也有单实例保护，但我们不该依赖它——先在应用层判断更可靠。
 *
 * ## 为什么解压要带 size 戳
 *
 * 安装包是 xz 压缩的（111 MB → 36 MB，占了整包近三成）。解压约 10 秒，
 * 只在首次做。用压缩包字节数作戳：包换了（升级）就自动重新解压，
 * 没换就直接用缓存，避免每次启动都等 10 秒。
 */

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

/** 默认网关端口，与 bun-backend/src/services/magpie.ts 的常量保持一致。 */
const DEFAULT_ADDR = "127.0.0.1:3425";
const PROBE_TIMEOUT_MS = 1_500;
/** 解压超时：111 MB 的 xz 在慢机器上可能要 30 秒以上。 */
const EXTRACT_TIMEOUT_MS = 180_000;
/** 启动后等待网关应答的上限。Magpie 冷启动要加载插件与供应商。 */
const BOOT_WAIT_MS = 45_000;

function log(logger, message) {
  try {
    logger.info?.(`[magpie-boot] ${message}`);
  } catch {
    /* 日志失败不影响启动 */
  }
}

function warn(logger, message) {
  try {
    logger.warn?.(`[magpie-boot] ${message}`);
  } catch {
    /* 同上 */
  }
}

/** Magpie 的配置目录（与它自己的解析顺序一致：XDG_CONFIG_HOME → ~/.config）。 */
function magpieConfigDir() {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.trim() ? xdg : path.join(require("node:os").homedir(), ".config");
  return path.join(base, "magpie");
}

/**
 * 从 gateway.json 读出真实监听地址。
 *
 * 这是端口的权威来源：用户在 Magpie 设置里改过端口时，写死 3425 会静默失效。
 * 文件不存在或形状不对时回落默认值，绝不因此让整个探测失败。
 */
function discoverAddr() {
  try {
    const file = path.join(magpieConfigDir(), "gateway.json");
    if (!fs.existsSync(file)) return DEFAULT_ADDR;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const addr = typeof raw?.addr === "string" ? raw.addr.trim() : "";
    if (!/^[\w.\-]+:\d+$/.test(addr)) return DEFAULT_ADDR;
    // 0.0.0.0 / [::] 是监听全部接口，客户端连回环地址。
    return addr.replace(/^0\.0\.0\.0:/, "127.0.0.1:").replace(/^\[::\]:/, "127.0.0.1:");
  } catch {
    return DEFAULT_ADDR;
  }
}

/** 探测网关是否在跑：`/api/hello` 是 Magpie 的身份探针。 */
function probe(addr, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const [host, portText] = String(addr).split(":");
    const port = Number(portText);
    if (!host || !Number.isInteger(port)) {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const request = http.get(
      { hostname: host, port, path: "/api/hello", timeout: timeoutMs },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          finish(false);
          return;
        }
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          text += chunk;
          if (text.length > 8192) request.destroy();
        });
        response.on("end", () => {
          try {
            finish(JSON.parse(text)?.name === "magpie");
          } catch {
            finish(false);
          }
        });
      },
    );
    request.on("timeout", () => {
      request.destroy();
      finish(false);
    });
    request.on("error", () => finish(false));
  });
}

/**
 * 判断用户机器上是否已有自己的 Magpie 可执行文件。
 *
 * 只在「网关没在跑」时才需要这个判断：有自己那份就优先拉起它，
 * 而不是随包副本——用户的配置、订阅、用量都在他自己那份里。
 */
function findUserMagpie(homeDir, env = process.env) {
  const home = homeDir || require("node:os").homedir();
  const candidates = [
    path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Programs", "Magpie", "magpie.exe"),
    path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Magpie", "magpie.exe"),
    path.join(env.ProgramFiles || "C:\\Program Files", "Magpie", "magpie.exe"),
    path.join(home, ".local", "bin", "magpie.exe"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* 权限不足等：继续找下一个 */
    }
  }
  return null;
}

/** 解压工具位置：随包的 tools/xz.exe（与 liblzma-5.dll 同目录）。 */
function xzPath(bundleDir) {
  return path.join(bundleDir, "tools", "xz.exe");
}

/**
 * 把 xz 压缩的安装包解压到 data/runtime 下的可执行文件。
 *
 * 用「压缩包字节数」当缓存戳：包升级后字节数变了就重新解压，
 * 没变就直接复用，避免每次启动都等解压。
 *
 * ⚠️ 两个坑都踩过，别再改回去：
 * 1. 不能用 spawnSync 的 stdout 缓冲：解压结果是 111 MB，会直接 ENOBUFS。
 * 2. 不能用 Atomics.wait 同步等待：那会冻结事件循环，子进程的 close 事件
 *    永远送不进来，必然走到超时。
 * 所以这里全程异步 + 流式写盘。
 */
async function ensureExecutable(bundleDir, dataDir, logger) {
  const packed = path.join(bundleDir, "magpie", "magpie-windows-amd64.exe.xz");
  const plain = path.join(bundleDir, "magpie", "magpie-windows-amd64.exe");
  const runtimeDir = path.join(dataDir, "runtime");
  const cache = path.join(runtimeDir, "magpie.exe");
  const stamp = path.join(runtimeDir, "magpie.exe.size");

  // 构建时若直接放了未压缩的 exe（旧包形态），优先用它。
  if (fs.existsSync(plain)) return { exe: plain, reason: "bundled-plain" };

  if (!fs.existsSync(packed)) return { exe: null, reason: "missing-package" };

  let packedSize;
  try {
    packedSize = fs.statSync(packed).size;
  } catch {
    return { exe: null, reason: "missing-package" };
  }

  const upToDate = (() => {
    try {
      if (!fs.existsSync(cache) || fs.statSync(cache).size < 50 * 1024 * 1024) return false;
      const recorded = fs.readFileSync(stamp, "utf8").trim();
      return recorded === String(packedSize);
    } catch {
      return false;
    }
  })();
  if (upToDate) return { exe: cache, reason: "cached" };

  const xz = xzPath(bundleDir);
  if (!fs.existsSync(xz)) {
    warn(logger, `缺少解压工具 ${xz}，无法展开随包 Magpie`);
    return { exe: null, reason: "missing-xz" };
  }

  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
  } catch (err) {
    warn(logger, `创建运行时目录失败：${String(err)}`);
    return { exe: null, reason: "mkdir-failed" };
  }

  const temp = `${cache}.part`;
  const result = await spawnXzToFile(xz, packed, temp);
  if (!result.ok) {
    warn(logger, `解压失败：${result.detail}`);
    try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
    return { exe: null, reason: "extract-failed" };
  }
  try {
    const size = fs.statSync(temp).size;
    if (size < 50 * 1024 * 1024) {
      warn(logger, `解压结果过小（${size} 字节），疑似失败`);
      fs.rmSync(temp, { force: true });
      return { exe: null, reason: "extract-failed" };
    }
    fs.renameSync(temp, cache);
    fs.writeFileSync(stamp, String(packedSize), "utf8");
  } catch (err) {
    warn(logger, `写入解压结果失败：${String(err)}`);
    try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
    return { exe: null, reason: "extract-failed" };
  }
  log(logger, "随包 Magpie 已解压就绪");
  return { exe: cache, reason: "extracted" };
}

/**
 * 用 xz 解压到指定文件（异步 + 流式）。
 *
 * xz 的 `-d -c` 写 stdout；把 stdout 直接接到文件流，内存占用与包体无关。
 * 产物大小由调用方校验：xz 在管道模式下偶有非 0 退出（下游提前关闭），
 * 只要字节数对得上就说明解压完整。
 */
function spawnXzToFile(xz, packed, dest) {
  return new Promise((resolve) => {
    let out;
    try {
      out = fs.createWriteStream(dest);
    } catch (err) {
      resolve({ ok: false, detail: `无法创建目标文件：${String(err)}` });
      return;
    }

    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    // spawn 对不可执行文件会**同步**抛（uv_spawn EUNKNOWN/EACCES），此时 child
    // 根本不存在，必须在这里兜住：一个坏掉的 xz.exe 不该让启动流程崩在异常里。
    let child;
    try {
      child = spawn(xz, ["-d", "-c", packed], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      try { out.destroy(); } catch { /* ignore */ }
      resolve({ ok: false, detail: `启动解压失败：${String(err)}` });
      return;
    }

    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      try { out.destroy(); } catch { /* ignore */ }
      finish({ ok: false, detail: `解压超时（${EXTRACT_TIMEOUT_MS} ms）` });
    }, EXTRACT_TIMEOUT_MS);
    if (typeof timer.unref === "function") timer.unref();

    try {
      child.stdout.pipe(out);
    } catch (err) {
      try { out.destroy(); } catch { /* ignore */ }
      finish({ ok: false, detail: `管道建立失败：${String(err)}` });
      return;
    }
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 4096) stderr += String(chunk);
    });
    child.on("error", (err) => {
      try { out.destroy(); } catch { /* ignore */ }
      finish({ ok: false, detail: String(err) });
    });
    out.on("error", (err) => {
      try { child.kill(); } catch { /* ignore */ }
      finish({ ok: false, detail: `写盘失败：${String(err)}` });
    });
    out.on("finish", () => {
      // 文件流收完即视为解压完成；child 的 close 可能稍晚，不必等。
      finish({ ok: true, detail: "" });
    });
    child.on("close", (code) => {
      // 兜底：若 stdout 提前结束导致 finish 未触发，这里补一次。
      if (!settled) {
        try { out.end(); } catch { /* ignore */ }
        if (code !== 0 && stderr.trim()) finish({ ok: false, detail: `xz exit=${code}：${stderr.trim().slice(0, 200)}` });
        else finish({ ok: true, detail: "" });
      }
    });
  });
}

/** 以图形界面方式启动 Magpie；它是常驻托盘程序，不等它退出。 */
function launchGui(exe, logger) {
  try {
    const child = spawn(exe, [], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    child.on("error", (err) => warn(logger, `启动 Magpie 失败：${String(err)}`));
    child.unref();
    return true;
  } catch (err) {
    warn(logger, `启动 Magpie 异常：${String(err)}`);
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 确保 Magpie 可用，返回最终状态。
 *
 * 顺序刻意如此：**先探测网关**，因为用户自己那份可能在跑，此时什么都不该做。
 * 只有在网关没应答时才去找可执行文件并拉起 GUI。
 *
 * 任何失败都返回状态而不是抛错：Magpie 是增强项，缺了它 Maxma 照常可用，
 * 绝不能因为第三方组件让主程序起不来。
 */
async function ensureMagpieReady({
  bundleDir,
  dataDir,
  logger = console,
  enabled = true,
  waitForBoot = true,
  // 测试注入点：默认读真实环境，测试里传隔离的 env/home 即可排除本机已装的 Magpie。
  env = process.env,
  homeDir,
}) {
  // 禁用优先于一切：用户明确关掉时连探测都不做，避免任何副作用。
  if (!enabled) return { status: "disabled", addr: discoverAddr(), source: "none" };

  const addr = discoverAddr();
  if (await probe(addr)) {
    log(logger, `检测到已运行的 Magpie（${addr}），沿用现有实例`);
    return { status: "running", addr, source: "existing" };
  }

  // 用户自己装过就优先用他那一份：配置、订阅与用量历史都在里面。
  const userExe = findUserMagpie(homeDir, env);
  if (userExe) {
    log(logger, `发现用户自行安装的 Magpie：${userExe}`);
    if (!launchGui(userExe, logger)) return { status: "launch-failed", addr, source: "user" };
    if (!waitForBoot) return { status: "starting", addr, source: "user" };
    if (await waitForGateway(addr)) return { status: "started", addr, source: "user" };
    return { status: "boot-timeout", addr, source: "user" };
  }

  const { exe, reason } = await ensureExecutable(bundleDir, dataDir, logger);
  if (!exe) return { status: "unavailable", addr, source: "bundled", reason };
  if (!launchGui(exe, logger)) return { status: "launch-failed", addr, source: "bundled" };
  if (!waitForBoot) return { status: "starting", addr, source: "bundled" };
  if (await waitForGateway(addr)) return { status: "started", addr, source: "bundled" };
  return { status: "boot-timeout", addr, source: "bundled" };
}

async function waitForGateway(addr, timeoutMs = BOOT_WAIT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probe(addr)) return true;
    await sleep(600);
  }
  return false;
}

module.exports = {
  DEFAULT_ADDR,
  discoverAddr,
  ensureExecutable,
  ensureMagpieReady,
  findUserMagpie,
  magpieConfigDir,
  probe,
};
