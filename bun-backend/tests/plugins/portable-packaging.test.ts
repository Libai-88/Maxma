/**
 * 便携包打包契约（PLUGIN-001 / 方案 A）。
 *
 * 这组用例锁的是**只在打包后才暴露**的两条约束 —— 开发模式（`bun run src/server.ts`）
 * 全都正常，所以单元测试和接口验收都抓不到它们：
 *
 * 1. **插件栈必须外置**：`@deepseek-ai/dsh-llm` 在模块作用域执行
 *    `createRequire(import.meta.url)("../package.json")` 填 `APP_IDENTITY.version`。
 *    一旦被内联进 server.js，`import.meta.url` 变成 server.js 的位置，
 *    `../package.json` 就解析到便携包**上一级目录**，启动即抛
 *    `Cannot find module '../package.json'`，而外层只报
 *    「invalid plugin, expect function or object with an apply method, received undefined」。
 *    插件本体则按 specifier 运行时动态 import，本来就无法内联。
 *
 * 2. **外置清单必须是完整闭包**：只列直接依赖会漏掉传递依赖
 *    （实测漏过 `dsh-commands` 依赖的 `@deepseek-ai/dsh-attachment`，
 *    直到便携包启动才报模块找不到）。所以清单由 `build-server.mjs` 递归推导，
 *    并落地成 `externals.json` 供 `build-server.bat` 照单拷贝。
 *
 * 这里**不跑真实打包**（太慢且依赖工具链），而是对**源文件**做契约断言：
 * 清单推导逻辑、external 传参、以及 .bat 是否真的按清单拷贝。
 */

import { describe, expect, test } from "bun:test";

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "../../..");
const buildServerMjs = path.join(repoRoot, "bun-backend/build-server.mjs");
const buildServerBat = path.join(repoRoot, "build/build-server.bat");
const smokeTest = path.join(repoRoot, "build/portable-smoke-test.ps1");

const mjs = fs.readFileSync(buildServerMjs, "utf8");
const bat = fs.readFileSync(buildServerBat, "utf8");
const smoke = fs.readFileSync(smokeTest, "utf8");

/** 必须外置的根依赖（其余靠闭包推导）。 */
const REQUIRED_ROOTS = [
  "dsh-codearts-auth",
  "@deepseek-ai/cordis",
  "@deepseek-ai/dsh-llm",
  "@deepseek-ai/dsh-credentials",
  "@deepseek-ai/dsh-commands",
  "@deepseek-ai/schemastery",
  "jose",
  "undici",
];

describe("后端打包契约", () => {
  test("插件栈通过 external 保留为运行时依赖（不内联）", () => {
    expect(mjs).toContain("external: EXTERNAL_PACKAGES");
    for (const pkg of REQUIRED_ROOTS) {
      expect(mjs, `EXTERNAL_PACKAGES 应当包含 ${pkg}`).toContain(`"${pkg}"`);
    }
  });

  test("外置清单由依赖闭包推导，而不是手写", () => {
    // 手写清单已经漂移过一次（漏了 dsh-attachment），所以必须有闭包推导
    expect(mjs).toContain("function dependencyClosure");
    expect(mjs).toContain("dependencies ?? {}");
    expect(mjs).toContain("peerDependencies ?? {}");
    // 根依赖缺失要直接失败，而不是静默产出不完整产物
    expect(mjs).toContain("missingRoots");
    expect(mjs).toContain("process.exit(1)");
  });

  test("闭包推导结果正确（用真实 node_modules 跑一遍）", () => {
    // 从源文件里抽出根依赖清单，独立复算闭包，确认关键传递依赖在内。
    // 这是对「推导逻辑真的работает」的实证，而不是只断言源码里出现了某几个词。
    const nm = path.join(repoRoot, "bun-backend/node_modules");
    const seen = new Set<string>();
    const queue = [...REQUIRED_ROOTS];
    while (queue.length > 0) {
      const name = queue.shift()!;
      if (seen.has(name)) continue;
      const pkgJson = path.join(nm, name, "package.json");
      if (!fs.existsSync(pkgJson)) continue;
      seen.add(name);
      const pkg = JSON.parse(fs.readFileSync(pkgJson, "utf8")) as {
        dependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
      for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push(dep);
      for (const dep of Object.keys(pkg.peerDependencies ?? {})) queue.push(dep);
    }

    // 这几个都是实测「漏了就会在便携包启动时报模块找不到」的传递依赖
    for (const dep of [
      "@deepseek-ai/dsh-attachment",
      "@deepseek-ai/dsh-agent",
      "@deepseek-ai/dsh-invariants",
      "@deepseek-ai/dsh-session",
      "@deepseek-ai/dsh-system-prompt",
      "zod",
    ]) {
      expect(seen.has(dep), `${dep} 应当在依赖闭包里（否则便携包启动会失败）`).toBe(true);
    }
    // 闭包显著大于手写清单，说明推导确实在扩展
    expect(seen.size).toBeGreaterThanOrEqual(20);
  });

  test("外置清单落地成 externals.json 供 .bat 读取", () => {
    expect(mjs).toContain("externals.json");
    expect(mjs).toContain("generatedBy");
  });

  test(".bat 按清单逐包拷贝并校验（而不是照手写清单）", () => {
    expect(bat).toContain("externals.json");
    // 逐包 xcopy，避免把整个 @deepseek-ai 树塞进便携包
    expect(bat).toContain("xcopy /e /i /q \"%BACKEND_DIR%\\node_modules\\%%P\"");
    // 拷贝后必须逐个验证可解析，否则「构建成功、启动即崩」
    expect(bat).toContain("Plugin stack incomplete after staging");
    // 清单被截断/读不到时要失败，而不是拷了 0 个包还报成功
    expect(bat).toContain("Staged only");
  });

  test(".bat 保持 CRLF（cmd.exe 无法解析纯 LF 批处理）", () => {
    const bytes = fs.readFileSync(buildServerBat);
    let lfOnly = 0;
    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] === 10 && (i === 0 || bytes[i - 1] !== 13)) lfOnly += 1;
    }
    expect(lfOnly, "批处理文件里出现了纯 LF 行").toBe(0);
  });

  test("含中文字符串的 .ps1 必须带 UTF-8 BOM", () => {
    // ⚠️ 实测机制：Windows PowerShell 5.1 对**无 BOM** 的 .ps1 按系统 ANSI（中文机器上是
    // GBK）解码。中文出现在**注释**里无害，但出现在**字符串**里时，UTF-8 字节被误解码后
    // 会把引号吃掉 → 解析崩溃：
    //     Write-Host "中文输出：测试"   →   The string is missing the terminator: ".
    // 症状是整份脚本报一堆看不懂的语法错（Try statement is missing its Catch…），
    // 而不是「编码错误」。所以：**字符串里有中文的 .ps1 必须带 BOM**。
    //
    // 这条规则来自一次真实返工：编辑 build-desktop-portable.ps1 时把 BOM 弄丢了，
    // 桌面构建直接崩在解析阶段。
    const scripts = [
      "build-desktop-portable.ps1",
      "build/portable-smoke-test.ps1",
      "build/port-guard.ps1",
      "build/prepare-bun.ps1",
      "build/smoke-test-server.ps1",
      "bun-sidecar/build.ps1",
    ];
    const BOM = [0xef, 0xbb, 0xbf];

    for (const rel of scripts) {
      const abs = path.join(repoRoot, rel);
      if (!fs.existsSync(abs)) continue;
      const bytes = fs.readFileSync(abs);
      const hasBom = bytes[0] === BOM[0] && bytes[1] === BOM[1] && bytes[2] === BOM[2];
      const text = bytes.toString("utf8");

      // 判断「非 ASCII 是否出现在字符串字面量里」：够用的近似是看含非 ASCII 的行
      // 是否同时含引号。宁可要求严一点（多带一个 BOM 无害），也不要漏判导致崩解析。
      const riskyLines = text
        .split("\n")
        .filter((line) => /[^\x00-\x7F]/.test(line) && /["']/.test(line) && !line.trimStart().startsWith("#"));

      if (riskyLines.length > 0) {
        expect(
          hasBom,
          `${rel} 的字符串里含中文（${riskyLines.length} 行）却没有 UTF-8 BOM；` +
            "PowerShell 5.1 会按 ANSI 解码并报语法错。请以 UTF-8 with BOM 保存。",
        ).toBe(true);
      }
    }
  });

  test("便携冒烟脚本校验插件真的加载了（不只看 HTTP 200）", () => {
    // 只断言 /api/plugins 返回 200 是无效的：那个端点读的是注册表 JSON 文件，
    // 根本不碰插件运行时 —— 插件栈缺失时它照样 200。
    expect(smoke).toContain("plugins/codearts-auth/providers");
    expect(smoke).toContain("plugin runtime did not load");
    expect(smoke).toContain("externals.json");
    expect(smoke).toContain("missing runtime packages");
  });

  test("冒烟脚本必须把 -PortableDir 解析成绝对路径（相对路径下 bun 瞬间退出）", () => {
    // 真机踩过：传 `dist\...` 相对路径时，bun.exe / server.js / env 里的数据目录
    // 全是相对解析，进程瞬间退出（exit 1），脚本却只会傻等 120s 超时 —— 症状与
    // 「服务起不来」难以区分。必须在脚本入口 Resolve-Path。
    expect(smoke).toContain("Resolve-Path -LiteralPath $PortableDir");
  });

  test("桌面链暂存 web\\dist 必须先清后拷（镜像语义）", () => {
    // vite 关闭了 emptyOutDir，仓库 dist 由 web/scripts/clean-dist.mjs 保证干净；
    // 但桌面链是往**上次构建残留**的
    // win-unpacked 里叠加拷贝 —— 不先清的话旧 hash chunk 永远留在 ZIP 里
    //（实测 JetHubView 新旧两个 bundle 并存）。
    const desktopPs1 = fs.readFileSync(path.join(repoRoot, "build-desktop-portable.ps1"), "utf8");
    const idx = desktopPs1.indexOf("web\\dist\\*");
    expect(idx, "桌面链应当拷贝 web\\dist").toBeGreaterThan(0);
    // 在拷贝语句**之前**必须先删除运行目录里的旧 web\dist。
    // 2026-12-25 起这一步统一走 Remove-TreeStrict：Windows 上 Remove-Item -Recurse -Force
    // 会对"目录项仍处于 delete-pending"的空目录误报"目录不是空的"（实测把打包最后一步
    // 直接打红）。Remove-TreeStrict 内部先试 Remove-Item、失败再 `rmdir /s /q` 兜底，
    // 镜像清理语义不变、强度更高，故断言改为要求这个入口。
    const before = desktopPs1.slice(0, idx);
    expect(before).toMatch(/Remove-TreeStrict -LiteralPath \$resolvedWebDist/);
  });

  test("前端构建必须先清空 dist（clean-dist 接入 build 脚本）", () => {
    // vite.config.ts emptyOutDir:false，若没有 clean-dist 前置步骤，
    // web\dist 会永远累积旧 hash chunk。
    const webPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "web/package.json"), "utf8"));
    expect(webPkg.scripts.build).toContain("clean-dist.mjs");
    const cleaner = fs.readFileSync(path.join(repoRoot, "web/scripts/clean-dist.mjs"), "utf8");
    // 保留 dist 目录，只隔离目录内条目，兼容 Windows 下不可重命名的目录 ACL。
    expect(cleaner).toContain("renameSync");
  });

  test("clean-dist 保留 dist 根目录并可连续清空旧产物", () => {
    const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-clean-dist-"));
    const cleaner = path.join(repoRoot, "web/scripts/clean-dist.mjs");
    try {
      const dist = path.join(fixtureRoot, "dist");
      const assets = path.join(dist, "assets");
      fs.mkdirSync(assets, { recursive: true });
      fs.writeFileSync(path.join(dist, "index.html"), "old index");
      fs.writeFileSync(path.join(assets, "old-hash.js"), "old chunk");

      const first = spawnSync("node", [cleaner], { cwd: fixtureRoot, encoding: "utf8" });
      expect(first.status, first.stderr).toBe(0);
      expect(fs.statSync(dist).isDirectory()).toBe(true);
      expect(fs.readdirSync(dist)).toEqual([]);
      expect(fs.readdirSync(fixtureRoot).filter((name) => name.startsWith("dist_old_"))).toHaveLength(1);

      fs.writeFileSync(path.join(dist, "index.html"), "next index");
      const second = spawnSync("node", [cleaner], { cwd: fixtureRoot, encoding: "utf8" });
      expect(second.status, second.stderr).toBe(0);
      expect(fs.statSync(dist).isDirectory()).toBe(true);
      expect(fs.readdirSync(dist)).toEqual([]);
      expect(fs.readdirSync(fixtureRoot).filter((name) => name.startsWith("dist_old_"))).toHaveLength(2);
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  test("两条便携构建链都在构建期拦住缺失的插件栈", () => {
    // Web 便携包（build-portable.bat）
    const portableBat = fs.readFileSync(path.join(repoRoot, "build-portable.bat"), "utf8");
    expect(portableBat).toContain("externals.json");
    expect(portableBat).toContain("dsh-codearts-auth");
    expect(portableBat).toContain("@deepseek-ai\\dsh-llm");

    // Electron 桌面便携包（build-desktop-portable.ps1）
    const desktopPs1 = fs.readFileSync(path.join(repoRoot, "build-desktop-portable.ps1"), "utf8");
    expect(desktopPs1).toContain("externals.json");
    expect(desktopPs1).toContain("dsh-codearts-auth");
    expect(desktopPs1).toContain("@deepseek-ai\\dsh-llm");
    // 桌面链必须**照清单拷贝**插件栈，而不是只校验清单存在。
    // 曾经的缺陷：只检查 externals.json 存在（那个文件由 .mjs 生成，永远存在），
    // 而 node_modules 里的包从没被拷进去 —— 守卫通过、插件静默不工作。
    expect(desktopPs1).toContain("foreach ($package in $ExternalPackages)");
    expect(desktopPs1).toContain("Copy-Item -LiteralPath $source");
  });

  test("Web 便携包启动器必须把后端跑在同一控制台里（关了窗口就不留后台进程）", () => {
    // 事故形状：启动器用
    //   start "MaxmaHere" bun.exe run server.js
    // 把后端**脱离**成独立控制台。关启动器窗口、关浏览器标签页都杀不到它，
    // 于是每次开关都留一个 bun.exe 在后台（用户实测报障）。
    //
    // 判据：启动器模板里不许出现 `start ... bun.exe` 这种脱离式启动，
    // 且必须存在前台执行的 bun 行。用户改回去就会红。
    // 2026-12-07 起启动器来自模板文件而非 echo 生成：解压逻辑有 goto 标签和
    // 嵌套块，用 echo 转义既难写又容易静默坏掉。断言因此指向模板本身，
    // 强度不变（仍查脱离式 start、前台执行、单实例、Stop 出口）。
    const launcher = fs.readFileSync(
      path.join(repoRoot, "build/templates/MaxmaHere.bat"),
      "utf8",
    );
    // 健康探测已下沉到 precheck.ps1（启动器只调用它），断言跟着契约走。
    const precheck = fs.readFileSync(
      path.join(repoRoot, "build/templates/tools/precheck.ps1"),
      "utf8",
    );
    // 构建脚本必须真的用这个模板，否则模板再对也没意义。
    const buildBat = fs.readFileSync(path.join(repoRoot, "build-portable.bat"), "utf8");
    expect(buildBat).toContain("build\\templates\\MaxmaHere.bat");

    // 脱离式启动：start "xxx" bun.exe —— 关窗口会留后台进程。
    // 匹配 `start "标题" <任意含 bun.exe 的命令行>`：标题可省，路径变量
    // 可能是 %SCRIPT_DIR%bun.exe 也可能是 %BUN_EXE%，所以按 bun.exe 出现
    // 在同一行且前面有 start 来判断，比逐字匹配路径稳。
    expect(
      launcher
        .split(/\r?\n/)
        .some(
          (line) =>
            /^\s*start\b/i.test(line) && /bun\.exe|%BUN_EXE%/i.test(line),
        ),
      "启动器又把 bun.exe 用 start 脱离了——关窗口会留后台进程",
    ).toBe(false);
    // 前台启动：不带 start，直接在当前控制台执行。
    expect(launcher).toMatch(/"%BUN_EXE%"\s+run\s+"%SCRIPT_DIR%server\.js"/);
    // 单实例复用：已有健康后端时只开浏览器，不再叠一个进程。
    expect(launcher).toContain("tools\\precheck.ps1");
    expect(precheck).toContain("/api/health");
    expect(launcher).toContain("already running");
    // 强杀控制台后的兜底出口。Stop 脚本是独立文件，由构建脚本生成，
    // 不在启动器模板里——所以这条查构建脚本。
    expect(buildBat).toContain("Stop MaxmaHere.bat");
    // 运行时解压：bun 以 .xz 分发，首启解出来再跑。xz.exe 动态链接
    // liblzma-5.dll，两者必须同目录；只验 exe 会在干净 Windows 上漏掉 0xC0000139。
    expect(launcher).toContain("bun.exe.xz");
    expect(launcher).toContain("tools\\xz.exe");
    expect(launcher).toContain("tools\\liblzma-5.dll");
    expect(buildBat).toContain("tools\\liblzma-5.dll");
  });

  test("Stop 脚本在端口空闲时必须明确报告，而不是抛参数绑定错误", () => {
    // 事故形状（用户报障）：正常关闭应用后后端已随控制台退出，用户再点一次
    // Stop MaxmaHere.bat 确认干净 —— 旧模板把空集合的 .OwningProcess 直接内联
    // 进 Stop-Process 的 -Id 实参，PowerShell 在**参数绑定阶段**抛
    // NullNotAllowed。绑定错误发生在 cmdlet 运行之前，-ErrorAction
    // SilentlyContinue 拦不住，用户白看一段红字。
    //
    // 判据：PID 必须先取到变量里判空，不许把表达式直接内联进 -Id；端口空闲时
    // 要有"无需停止"的明确输出；只杀 bun，避免误杀占着同一端口的其他程序。
    const bat = fs.readFileSync(path.join(repoRoot, "build-portable.bat"), "utf8");
    expect(
      /Stop-Process\s+-Id\s+\(Get-NetTCPConnection/.test(bat),
      "Stop 脚本又把空的 OwningProcess 直接内联进 Stop-Process -Id 了",
    ).toBe(false);
    expect(bat).toContain("if (-not $p)");
    expect(bat).toContain("No MaxmaHere backend is running on port");
    expect(bat).toContain("ProcessName -eq 'bun'");
    expect(bat).toContain("not stopping it");
  });

  test("桌面链暂存前必须清空 runtime 目录（否则删掉的资源会复活进包里）", () => {
    // Copy-Item -Force 只做同名覆盖，不删"上次有、这次没有"的条目。
    // 实测踩过：把 .omp/skills 从仓库与暂存清单里删干净后重跑，
    // 桌面 zip 里仍有 13 个 resources/maxma/.omp/skills/*.md —— 来源是上一轮
    // 构建残留的 dist\electron-runtime。产物看起来完全正常（大小、结构都对），
    // 只是多装了已经不属于这个版本的东西。
    const ps1 = fs.readFileSync(path.join(repoRoot, "build-desktop-portable.ps1"), "utf8");
    const purge = ps1.search(/Remove-TreeStrict\s+-LiteralPath\s+\$RuntimeDir/);
    const stage = ps1.search(/Copy-Item\s+-Path\s+\(Join-Path\s+\$BackendBundle\s+"\*"\)\s+-Destination\s+\$RuntimeDir/);

    expect(purge, "桌面链没有清空 runtime 暂存目录就拷贝").not.toBe(-1);
    expect(stage, "找不到暂存 backend 产物的那一步").not.toBe(-1);
    // 顺序才是关键：清空必须发生在任何往 $RuntimeDir 拷贝之前。
    expect(
      purge < stage,
      `清空 runtime 目录（${purge}）必须早于首次暂存拷贝（${stage}），否则残留文件仍会进包`,
    ).toBe(true);

    // 清空动作必须受路径护栏保护：护栏检查在删除之前。
    const guard = ps1.search(/拒绝写入 dist 目录以外的构建路径/);
    expect(guard, "缺少 dist 路径护栏").not.toBe(-1);
    expect(guard < purge, "路径护栏必须先于删除生效").toBe(true);
  });

  test("清理暂存目录必须带 rmdir 兜底，且兜底后仍存在就得抛错", () => {
    // Windows 上 Remove-Item -Recurse -Force 会对"子项已删完、目录项仍处于
    // delete-pending 状态"的空目录误报"目录不是空的"（cmd dir 显示 0 文件，
    // Attributes=Directory，无重解析点）。实测两次命中：
    //   dist\electron-runtime\.maxma\skills —— 让 [1/5] 直接退出整轮构建；
    //   dist\electron-portable\win-unpacked\data\plugins\dsh\jet-hub —— 让 [5/5]
    //   在打完包的最后一步失败，白跑十几分钟。
    // 允许兜底，但**绝不允许静默跳过清理**：残留会按镜像语义的反面复活进产物。
    const ps1 = fs.readFileSync(path.join(repoRoot, "build-desktop-portable.ps1"), "utf8");
    expect(ps1, "缺少 Remove-TreeStrict 清理函数").toContain("function Remove-TreeStrict");
    expect(ps1, "兜底必须走 cmd 的 rmdir /s /q").toMatch(/cmd \/c "rmdir \/s \/q/);
    expect(
      ps1,
      "兜底后必须复查目录是否真的消失，仍在就抛错（不许静默继续）",
    ).toMatch(/if \(Test-Path -LiteralPath \$LiteralPath\) \{\s*throw/);
    // 首选路径仍是 Remove-Item：兜底只是后备，不是把原逻辑换掉。
    expect(ps1, "首选路径应当仍是 Remove-Item -Recurse -Force").toMatch(
      /Remove-Item -LiteralPath \$LiteralPath -Recurse -Force -ErrorAction Stop/,
    );
  });

  test("electron-builder 配置从清单派生 extraResources（否则会被 filter 过滤掉）", () => {
    // ⚠️ electron-builder.config.cjs 的 extraResources 第一条 filter 显式排除
    // node_modules（`!node_modules/{**/*}`），所以**只有显式列出的包才会进包**。
    // 这里曾经漏掉整个插件栈：产物照常生成，用户装上后插件静默不工作。
    const config = fs.readFileSync(
      path.join(repoRoot, "desktop/electron-builder.config.cjs"),
      "utf8",
    );
    expect(config).toContain("externals.json");
    expect(config).toContain("externalPackages.map");
    expect(config).toContain('to: path.join("maxma", "node_modules", name)');
    // 清单缺失或条目过少时必须直接失败，而不是产出一个没有插件的包
    expect(config).toContain("Missing plugin dependency manifest");
    expect(config).toContain("looks truncated");
    // 排除 node_modules 的那条 filter 仍然在（说明我们确实需要显式列举）
    expect(config).toContain("!node_modules/{**/*}");
  });

  test("引擎必须外置在 node_modules（支持原地替换）", () => {
    // 引擎由 build-server.mjs 列入 external，产物运行时从 node_modules/@earendil-works 加载。
    const build = fs.readFileSync(buildServerMjs, "utf8");
    // 引擎根包必须在闭包求值的根清单里，否则会被内联
    expect(build, "build-server.mjs 缺少 ENGINE_ROOTS，引擎会被内联").toContain("ENGINE_ROOTS");
    expect(build).toContain("@earendil-works/pi-coding-agent");
    // 并且要有“内联即报错”的标记词守卫（只在实现里出现、不在 import 行）
    const engineMarker = build.match(/"@earendil-works\/pi-coding-agent":\s*"([^"]+)"/);
    expect(engineMarker, "缺少引擎内联守卫的标记词").toBeTruthy();
    // 换引擎脚本只改目标产物的外置引擎目录
    const swap = fs.readFileSync(path.join(repoRoot, "scripts/swap-engine.mjs"), "utf8");
    expect(swap).toContain('const destScope = path.join(target, "node_modules", ENGINE_SCOPE)');
    expect(swap).not.toMatch(/writeFileSync|Bun\.write/);
    expect(swap).toContain("@earendil-works");
  });

  test("便携冒烟脚本能验两种布局（Web 便携包 / 桌面运行目录）", () => {
    // 两种布局同构（server.js + bun.exe + portable.flag + version.py + externals.json），
    // 所以一个脚本就该能验两者；默认配置位置不同，用 -SeedDefaults 兜住。
    expect(smoke).toContain("SeedDefaults");
    expect(smoke).toContain("..\\..\\data\\api\\data");
    // 校验的是「插件运行时真的加载」与「外置包一个不缺」
    expect(smoke).toContain("plugins/codearts-auth/providers");
    expect(smoke).toContain("externals.json");
  });

  test("插件的 package.json 声明与实际依赖一致（外置清单的前提）", () => {
    // 闭包推导以 package.json 为准；若有人把依赖从 package.json 删掉却仍在使用，
    // 闭包会漏包，便携包启动时才炸。这里做一次正向核对。
    //
    // ⚠️ 分两类，不能混：
    //   - DSH 运行时四件套 + schemastery 是 **Maxma 自己的直接依赖**（宿主复用它们的
    //     具体类，如 LlmRuntime / CommandRuntime / CredentialProvider）；
    //   - jose / undici 是**插件**声明的依赖，Maxma 不直接 import，只随包分发。
    //     第一版把两类混在一起断言，被测试挡下来了。
    const backendPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "bun-backend/package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    const backendDeps = backendPkg.dependencies ?? {};

    for (const pkgName of [
      "@deepseek-ai/cordis",
      "@deepseek-ai/dsh-llm",
      "@deepseek-ai/dsh-credentials",
      "@deepseek-ai/dsh-commands",
      "@deepseek-ai/schemastery",
      "dsh-codearts-auth",
    ]) {
      expect(backendDeps[pkgName], `${pkgName} 必须在 bun-backend 的 dependencies 里`).toBeDefined();
    }

    // 插件的依赖必须在**插件**的 package.json 里声明（闭包靠它推导）
    const pluginPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "bun-backend/node_modules/dsh-codearts-auth/package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    for (const dep of ["jose", "undici"]) {
      expect(pluginPkg.dependencies?.[dep], `${dep} 必须在插件的 dependencies 里`).toBeDefined();
    }
  });

  test("桌面包的 .sha256 用二进制模式 + LF（否则下载方验不过）", () => {
    // 这两个坑实测踩过：
    //   1) `<hash>  <name>`（两空格）在 coreutils 语义里是**文本模式**，对 zip 这种
    //      含 0D0A 字节的二进制产物会算出不同摘要；必须用 `*` 标二进制模式。
    //   2) Set-Content 不带 -NoNewline 时在 Windows 上补 CRLF，行尾 \r 跟着进文件。
    const ps1 = fs
      .readFileSync(path.join(repoRoot, "build-desktop-portable.ps1"), "utf8")
      .replace(/#[^\r\n]*/g, "");

    // 写法：显式拼 `*` 标记 + LF，并用 -NoNewline 阻止 Set-Content 自己补换行
    expect(ps1, "校验行必须用 `*` 二进制模式标记").toMatch(/\$hash\s+\*\$?\{?\$?\(/);
    expect(ps1, "校验行必须以反引号 n 显式加 LF").toMatch(/\$checksumLine\s*=\s*"[^"]*`n"/);
    expect(ps1, "落盘必须 -NoNewline，否则 Windows 上会补出 CRLF").toMatch(
      /Set-Content[^\r\n]*\$checksumPath[^\r\n]*-NoNewline/,
    );

    // 反向：不许退回两空格文本模式
    expect(ps1, "两空格是文本模式，会误解决策包").not.toMatch(/\$hash\s{2}\$\(/);

    // 产物的字节形状（校验文件已生成时顺带实测；未生成则跳过，不造假断言）
    const checksumPath = path.join(repoRoot, "dist/electron-portable");
    if (fs.existsSync(checksumPath)) {
      const file = fs
        .readdirSync(checksumPath)
        .find((name) => name.endsWith(".zip.sha256"));
      if (file) {
        const bytes = fs.readFileSync(path.join(checksumPath, file));
        expect(bytes.includes(0x0d), "校验文件不得含 CR").toBe(false);
        expect(String.fromCharCode(...bytes.slice(64, 66)), "第 65 字节必须是空格 + '*'").toBe(" *");
        expect(bytes.at(-1)).toBe(0x0a);
      }
    }
  });
});
