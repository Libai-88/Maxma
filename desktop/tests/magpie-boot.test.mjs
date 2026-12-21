/**
 * magpie-boot 的单元测试。
 *
 * 只测纯逻辑与文件系统判定，不真的启动 Magpie（那会污染用户机器）。
 * 网关探测用本地临时 HTTP 服务模拟，避免依赖真实 Magpie。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const boot = require("../electron/magpie-boot.cjs");

let tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function startFakeGateway(payload, status = 200) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === "/api/hello") {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, addr: `127.0.0.1:${port}` });
    });
  });
}

afterEach(() => {
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  tempDirs = [];
});

describe("magpie 网关探测", () => {
  test("name=magpie 时判定为已运行", async () => {
    const { server, addr } = await startFakeGateway({ name: "magpie", version: "1.0.0" });
    try {
      expect(await boot.probe(addr, 2000)).toBe(true);
    } finally {
      server.close();
    }
  });

  test("别的服务占用端口时判定为未运行", async () => {
    const { server, addr } = await startFakeGateway({ name: "not-magpie" });
    try {
      expect(await boot.probe(addr, 2000)).toBe(false);
    } finally {
      server.close();
    }
  });

  test("非 200 响应判定为未运行", async () => {
    const { server, addr } = await startFakeGateway({ name: "magpie" }, 500);
    try {
      expect(await boot.probe(addr, 2000)).toBe(false);
    } finally {
      server.close();
    }
  });

  test("端口无人监听时判定为未运行且不抛错", async () => {
    expect(await boot.probe("127.0.0.1:1", 800)).toBe(false);
  });

  test("非法地址不抛错", async () => {
    expect(await boot.probe("not-an-addr", 500)).toBe(false);
    expect(await boot.probe("", 500)).toBe(false);
  });
});

describe("gateway.json 地址发现", () => {
  const originalXdg = process.env.XDG_CONFIG_HOME;

  beforeEach(() => {
    const dir = makeTempDir("magpie-cfg-");
    process.env.XDG_CONFIG_HOME = dir;
  });

  afterEach(() => {
    if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalXdg;
  });

  test("没有 gateway.json 时回落默认端口", () => {
    expect(boot.discoverAddr()).toBe(boot.DEFAULT_ADDR);
  });

  test("读出自定义端口", () => {
    const file = path.join(boot.magpieConfigDir(), "gateway.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ addr: "127.0.0.1:4999" }));
    expect(boot.discoverAddr()).toBe("127.0.0.1:4999");
  });

  test("0.0.0.0 监听映射到回环地址", () => {
    const file = path.join(boot.magpieConfigDir(), "gateway.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ addr: "0.0.0.0:3425" }));
    expect(boot.discoverAddr()).toBe("127.0.0.1:3425");
  });

  test("损坏的 gateway.json 回落默认端口", () => {
    const file = path.join(boot.magpieConfigDir(), "gateway.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{ not json");
    expect(boot.discoverAddr()).toBe(boot.DEFAULT_ADDR);
  });

  test("形状不对的 addr 回落默认端口", () => {
    const file = path.join(boot.magpieConfigDir(), "gateway.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ addr: "http://example.com/v1" }));
    expect(boot.discoverAddr()).toBe(boot.DEFAULT_ADDR);
  });
});

describe("随包可执行文件的解压与缓存", () => {
  const silentLogger = { info() {}, warn() {} };

  function setupBundle({ packed = false, plain = false, xz = false } = {}) {
    const bundleDir = makeTempDir("magpie-bundle-");
    const dataDir = makeTempDir("magpie-data-");
    fs.mkdirSync(path.join(bundleDir, "magpie"), { recursive: true });
    fs.mkdirSync(path.join(bundleDir, "tools"), { recursive: true });
    if (packed) fs.writeFileSync(path.join(bundleDir, "magpie", "magpie-windows-amd64.exe.xz"), Buffer.alloc(1024));
    if (plain) fs.writeFileSync(path.join(bundleDir, "magpie", "magpie-windows-amd64.exe"), Buffer.alloc(2048));
    if (xz) fs.writeFileSync(path.join(bundleDir, "tools", "xz.exe"), Buffer.alloc(64));
    return { bundleDir, dataDir };
  }

  test("包内直接带未压缩 exe 时优先使用它", async () => {
    const { bundleDir, dataDir } = setupBundle({ plain: true });
    const result = await boot.ensureExecutable(bundleDir, dataDir, silentLogger);
    expect(result.reason).toBe("bundled-plain");
    expect(result.exe).toBe(path.join(bundleDir, "magpie", "magpie-windows-amd64.exe"));
  });

  test("既无压缩包也无 exe 时报告 missing-package", async () => {
    const { bundleDir, dataDir } = setupBundle();
    const result = await boot.ensureExecutable(bundleDir, dataDir, silentLogger);
    expect(result.reason).toBe("missing-package");
    expect(result.exe).toBeNull();
  });

  test("有压缩包但缺 xz 时报告 missing-xz 而不是崩溃", async () => {
    const { bundleDir, dataDir } = setupBundle({ packed: true });
    const result = await boot.ensureExecutable(bundleDir, dataDir, silentLogger);
    expect(result.reason).toBe("missing-xz");
    expect(result.exe).toBeNull();
  });

  test("缓存命中时不重复解压（用已存在的 cache 与匹配戳）", async () => {
    const { bundleDir, dataDir } = setupBundle({ packed: true, xz: true });
    const runtimeDir = path.join(dataDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });
    // 伪造一个足够大的缓存文件与匹配的尺寸戳
    const packedSize = fs.statSync(path.join(bundleDir, "magpie", "magpie-windows-amd64.exe.xz")).size;
    fs.writeFileSync(path.join(runtimeDir, "magpie.exe"), Buffer.alloc(51 * 1024 * 1024));
    fs.writeFileSync(path.join(runtimeDir, "magpie.exe.size"), String(packedSize));
    const result = await boot.ensureExecutable(bundleDir, dataDir, silentLogger);
    expect(result.reason).toBe("cached");
    expect(result.exe).toBe(path.join(runtimeDir, "magpie.exe"));
  });

  test("尺寸戳不匹配时不会误用旧缓存", async () => {
    const { bundleDir, dataDir } = setupBundle({ packed: true, xz: true });
    const runtimeDir = path.join(dataDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, "magpie.exe"), Buffer.alloc(51 * 1024 * 1024));
    fs.writeFileSync(path.join(runtimeDir, "magpie.exe.size"), "999999");
    const result = await boot.ensureExecutable(bundleDir, dataDir, silentLogger);
    // 戳不匹配 → 走解压路径；假 xz 无法产出合法 exe，因此失败而不是返回旧缓存
    expect(result.reason).not.toBe("cached");
    expect(result.exe).toBeNull();
  });
});

describe("用户自带 Magpie 的发现", () => {
  test("找不到时返回 null", () => {
    const home = makeTempDir("magpie-home-");
    // 传空 env：本机若真装了 Magpie，默认 env 会让这条断言失去意义。
    expect(boot.findUserMagpie(home, {})).toBeNull();
  });

  test("能在 LOCALAPPDATA\\Programs\\Magpie 下找到", () => {
    const home = makeTempDir("magpie-home-");
    const localAppData = makeTempDir("magpie-lad-");
    const target = path.join(localAppData, "Programs", "Magpie", "magpie.exe");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "x");
    expect(boot.findUserMagpie(home, { LOCALAPPDATA: localAppData })).toBe(target);
  });
});

describe("就绪流程的短路行为", () => {
  const silentLogger = { info() {}, warn() {} };
  /** 空环境：确保测试不去读本机真实安装的 Magpie。 */
  const EMPTY_ENV = {};

  test("网关已在运行时沿用现有实例，不启动任何进程", async () => {
    const { server, addr } = await startFakeGateway({ name: "magpie" });
    const originalXdg = process.env.XDG_CONFIG_HOME;
    const cfgDir = makeTempDir("magpie-cfg-");
    process.env.XDG_CONFIG_HOME = cfgDir;
    try {
      fs.mkdirSync(boot.magpieConfigDir(), { recursive: true });
      fs.writeFileSync(path.join(boot.magpieConfigDir(), "gateway.json"), JSON.stringify({ addr }));
      const state = await boot.ensureMagpieReady({
        bundleDir: makeTempDir("magpie-bundle-"),
        dataDir: makeTempDir("magpie-data-"),
        logger: silentLogger,
        env: EMPTY_ENV,
      });
      expect(state.status).toBe("running");
      expect(state.source).toBe("existing");
    } finally {
      server.close();
      if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = originalXdg;
    }
  });

  test("显式禁用时即使网关在跑也不接管", async () => {
    const originalXdg = process.env.XDG_CONFIG_HOME;
    const cfgDir = makeTempDir("magpie-cfg-");
    process.env.XDG_CONFIG_HOME = cfgDir;
    try {
      const state = await boot.ensureMagpieReady({
        bundleDir: makeTempDir("magpie-bundle-"),
        dataDir: makeTempDir("magpie-data-"),
        logger: silentLogger,
        enabled: false,
        env: EMPTY_ENV,
      });
      expect(state.status).toBe("disabled");
    } finally {
      if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = originalXdg;
    }
  });

  test("包内没有 magpie 且网关未跑时报告 unavailable 而不是抛错", async () => {
    const originalXdg = process.env.XDG_CONFIG_HOME;
    const cfgDir = makeTempDir("magpie-cfg-");
    process.env.XDG_CONFIG_HOME = cfgDir;
    // 隔离的 home：否则本机真实安装的 Magpie 会被找到，这条断言就失去意义。
    const fakeHome = makeTempDir("magpie-home-");
    try {
      fs.mkdirSync(boot.magpieConfigDir(), { recursive: true });
      fs.writeFileSync(path.join(boot.magpieConfigDir(), "gateway.json"), JSON.stringify({ addr: "127.0.0.1:1" }));
      const state = await boot.ensureMagpieReady({
        bundleDir: makeTempDir("magpie-bundle-"),
        dataDir: makeTempDir("magpie-data-"),
        logger: silentLogger,
        waitForBoot: false,
        env: {},
        homeDir: fakeHome,
      });
      expect(state.status).toBe("unavailable");
      expect(state.reason).toBe("missing-package");
    } finally {
      if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = originalXdg;
    }
  });

  test("用户自带 magpie 时优先用它而不是随包副本", async () => {
    const originalXdg = process.env.XDG_CONFIG_HOME;
    const cfgDir = makeTempDir("magpie-cfg-");
    process.env.XDG_CONFIG_HOME = cfgDir;
    const localAppData = makeTempDir("magpie-lad-");
    const userExe = path.join(localAppData, "Programs", "Magpie", "magpie.exe");
    fs.mkdirSync(path.dirname(userExe), { recursive: true });
    // 必须是真实可执行文件：spawn 一个非可执行占位会直接 ENOENT/EACCES。
    // 用系统自带的 ping 复制过去，它启动后会自己退出，不污染环境。
    const source = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "ping.exe");
    fs.copyFileSync(source, userExe);
    try {
      fs.mkdirSync(boot.magpieConfigDir(), { recursive: true });
      fs.writeFileSync(path.join(boot.magpieConfigDir(), "gateway.json"), JSON.stringify({ addr: "127.0.0.1:1" }));
      const state = await boot.ensureMagpieReady({
        bundleDir: makeTempDir("magpie-bundle-"),
        dataDir: makeTempDir("magpie-data-"),
        logger: silentLogger,
        waitForBoot: false,
        env: { LOCALAPPDATA: localAppData },
      });
      expect(state.source).toBe("user");
      expect(state.status).toBe("starting");
    } finally {
      if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = originalXdg;
    }
  });
});
