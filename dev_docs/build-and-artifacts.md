# 构建流程与产物位置（唯一事实源）

> 建立日期：2026-10-08
> 目的：把「每次构建跑什么、产物落在哪、怎么验证」固定下来，便于排障与交接。
> **本文档与脚本冲突时以脚本为准，并立刻回来改本文档。**

## 1. 三种构建形态与固定产物位置

| # | 形态 | 命令 | 产物位置（固定） | 用户拿到什么 |
| --- | --- | --- | --- | --- |
| 1 | **后端 bundle**（中间产物） | `build\build-server.bat` | `dist\bun-server\` | 不直接分发 |
| 2 | **Web 便携包** | `build-portable.bat` | `dist\web-portable\` | 整个目录（拷走即用） |
| 3 | **Electron 桌面便携包** | `powershell -File build-desktop-portable.ps1` | `dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip` + `.sha256` | zip + 校验文件 |

### 1.1 `dist\bun-server\` 的内容（1 与 2、3 的共同输入）

```text
dist\bun-server\
  server.js          ← bun build --target bun 打包的后端（入口）
  bun.exe            ← 固定版运行时（约 94MB）
  externals.json     ← **运行时依赖清单**（由 build-server.mjs 推导生成）
  node_modules\
    sharp\ @img\ ... ← sharp 原生件（贴纸上传的图片转换）
    dsh-codearts-auth\ @deepseek-ai\ ... jose\ undici\   ← 插件栈
    @earendil-works\ ...        ← **pi 引擎**（外置，见 §4.8）
```

⚠️ **`externals.json` 是构建链的关键契约**，别删也别手改：它由
`bun-backend/build-server.mjs` 从插件栈 + 引擎的 `package.json` **递归求依赖闭包**得到
（当前 139 个包），`build-server.bat`、`electron-builder.config.cjs`、
`portable-smoke-test.ps1` 三处都读它。

## 2. 依赖顺序

```text
build-server.bat  ──┬─→ dist\bun-server\ ──┬─→ build-portable.bat ──→ dist\web-portable\
                    │                      │
                    │                      └─→ build-desktop-portable.ps1 ──→ dist\electron-portable\*.zip
                    │
                    └─ 产出 externals.json（被上面两条链读取）
```

**先跑 `build-server.bat` 再跑 2 或 3**（后两者本身也会重建 bundle，但显式顺序更易排障）。
`build-desktop-portable.ps1` 会自己调 `build-server.mjs`，**不会**调 `build-server.bat`
—— 所以插件栈的暂存逻辑必须在 `.ps1` 里也有一份（见 §4 的踩坑记录）。

### 2.1 `build-portable.bat` 内部三步

| 步 | 动作 | 失败后果 |
| --- | --- | --- |
| 1 | `call build\build-server.bat` → `dist\bun-server\` | 后两步无输入，脚本 `exit /b 1` |
| 2 | 组装 `dist\web-portable\`（详见下） | 布局不全，`[VERIFY]` 报缺件 |
| 3 | 打 Magpie 安装包（第三方 MIT，随包分发、不改其源码） | 缺 `magpie\`，零配置渠道不可用 |

第 2 步的顺序**不能调**：

```text
删旧产物 dist\web-portable\        ← 每次全量重建，不做增量
  ↓
重建内置表情索引（用 dist\bun-server\bun.exe 跑 scripts\build-sticker-pack.ts）
  → config\stickers\index.db       ← 必须早于拷贝，否则打进旧索引
  ↓
xcopy dist\bun-server\             ← server.js / bun.exe / externals.json / node_modules\
xcopy web\dist\ → web\dist\
xcopy config\personas\{AGENTS,MAXMA,SOUL.example,USER.example}.md
xcopy macros\ / .maxma\skills\ / version.py
写 portable.flag
```

两条容易忽略的约束：

- **全量重建，不增量**：先 `rmdir /s /q` 再重建。增量拷贝会让上一版的旧 hash chunk
  留在 `web\dist\` 里（§4.8 就是这个坑）。
- **`SOUL.md` 永不进包**：那是用户本地人设（`.gitignore` 忽略）。构建时用已提交的
  `SOUL.example.md` 生成默认值，否则会把开发者私人设定打进安装包。

### 2.1.1 裁剪 node_modules（`build/prune-runtime-node-modules.ps1`）

`build-server.bat` 的最后一步会调用它，删掉运行时**绝不会加载**的文件：

| 删什么 | 实测省 | 为什么安全 |
| --- | --- | --- |
| `*.map`（sourcemap） | 31.9 MB | bun 不自动读；`server.js` 里那几处 `sourceMappingURL` 指向的 `.map` 从来就不存在 |
| `*.d.ts` / `*.d.mts` / `*.d.cts` | 22.7 MB | 运行时只认 JS |
| `docs/` `examples/` `test/` 等目录 | ~4 MB | 包自带的文档与测试 |
| 包根 `CHANGELOG*.md` / `HISTORY*.md` | 少量 | 保留 `README` 与 `LICENSE`（后者法律要求） |

**实测 146.2 MB → 88.5 MB，每次构建省约 58 MB。**

⚠️ **两条踩过的坑**（都靠真实启动烟雾测试才抓到，静态检查看不出来）：

1. **不能只按目录名删**。`yaml/dist/doc/` 是真实运行时代码目录，按 `doc` 删会直接打坏 yaml：
   `Cannot find module '../doc/directives.js'`。所以规则加了内容检查——目录里只要还有
   `.js/.mjs/.cjs/.node/.wasm/.dll/.json` 就整个跳过，且带 `package.json` 的（嵌套依赖）绝不删。
2. **CHANGELOG 匹配必须限定 `.md`**。曾用 `^(CHANGELOG|HISTORY)` 前缀全树匹配，把
   `pi-coding-agent/dist/utils/changelog.js` 删了——那是运行时模块：
   `Cannot find module '../../utils/changelog.js'`。

脚本自带两道自检：裁剪后 `node_modules` 小于 30 MB 视为规则误删；每个包目录必须仍能
找到 `package.json`（scope 目录 `@scope/` 除外，它本身不是包）。

**改这个脚本后必须跑一次真实启动**（`MaxmaHere.bat` → `/api/health` 200 →
`/api/stickers/index` 返回 328 张），只看构建退出码不够——上面两个坑构建都是"成功"的。

### 2.2 调用方式：`cmd.exe /c`，不是 `cmd //c`

Git-Bash 下 `cmd //c "build-portable.bat"` 会把参数吞掉、只回显 `Microsoft Windows [版本 ...]`
就返回 0 —— 看起来"成功"，实际什么都没构建。必须写 `cmd.exe /c "build-portable.bat"`。
排障提示：脚本正常会打印 `[1/3]`、`[2/3]`、`[3/3]`；只看到版本号就是参数没进去。

## 3. 验证（一个脚本验两种布局）

```powershell
# Web 便携包
powershell -NoProfile -ExecutionPolicy Bypass -File build\portable-smoke-test.ps1

# 桌面运行目录（zip 解开后的实际运行位置）
powershell -NoProfile -ExecutionPolicy Bypass -File build\portable-smoke-test.ps1 `
  -PortableDir dist\electron-portable\win-unpacked\resources\maxma -Port 8020 -SeedDefaults
```

两种布局**同构**（都有 `server.js` / `bun.exe` / `portable.flag` / `version.py` /
`externals.json`），所以同一个脚本都能验。差别只有默认配置位置：
桌面版播种在 `win-unpacked\data\api\data\`（程序旁），Web 包在 `PortableDir\data\api\data\`
—— `-SeedDefaults` 会两个都试。

冒烟脚本检查的关键点（**不是**「接口返回 200」那种弱检查）：

```text
[portable-smoke] auth: ok
[portable-smoke] health: status=ok version=v2.6.13      ← 版本与随包 version.py 比对
[portable-smoke] news: 49 entries
[portable-smoke] plugins: 1 registered                   ← 注册表里有内置插件
[portable-smoke] plugin provider routes: 15              ← **插件运行时真的加载了**
[portable-smoke] externals: 23 declared, 0 missing       ← 外置包一个不缺
```

## 4. 踩过的坑（改构建脚本前先读）

### 4.1 插件栈必须外置，不能内联进 server.js

`@deepseek-ai/dsh-llm` 在模块作用域执行
`createRequire(import.meta.url)("../package.json")` 读自己的版本号。内联进 `server.js` 后
`import.meta.url` 变成 server.js 的位置，`../package.json` 就解析到**便携包上一级目录**，
启动即抛 `Cannot find module '../package.json'`。外层只表现为
`invalid plugin, expect function or object with an apply method, received undefined`，
**看不出是版本号读取引起的**。

### 4.2 清单必须推导，不能手写

手写清单漏过 `dsh-commands` 依赖的 `@deepseek-ai/dsh-attachment`（只在便携包启动时暴露）。
现在唯一来源是 `build-server.mjs` 的 `dependencyClosure()`。

### 4.3 electron-builder 的 `extraResources` 会过滤掉 node_modules

`desktop/electron-builder.config.cjs` 第一条 `extraResources` 的 filter 是
`["**/*", "!node_modules/{**/*}"]` —— **只有显式列出的包才会进包**。
这里曾经漏掉整个插件栈：**zip 照常生成、大小正常**，用户装上后插件静默不工作。
现在该文件读 `externals.json` 逐包 `map` 出 `extraResources`。

### 4.4 守卫不能只检查「清单文件存在」

`externals.json` 由 `.mjs` 生成，**永远存在**；缺的是 `node_modules` 里的包。
所以守卫一律校验**包目录**（`node_modules/<pkg>/package.json`）。

### 4.5 `.ps1` 含中文字符串必须带 UTF-8 BOM

Windows PowerShell 5.1 对**无 BOM** 的 `.ps1` 按系统 ANSI（中文机器上是 GBK）解码。
中文在**注释**里无害，但在**字符串**里时会把引号吃掉：

```text
Write-Host "中文输出：测试"
  → The string is missing the terminator: ".
```

症状是一堆看不懂的语法错（`Try statement is missing its Catch…`），**不是**「编码错误」。
`.bat` 同理必须保持 **CRLF**（cmd.exe 无法解析纯 LF）。

### 4.6 编辑这些文件时不要弄丢 BOM / 换行

用会重写整个文件的工具编辑 `build-desktop-portable.ps1`、`build\portable-smoke-test.ps1`
等脚本时，务必确认 BOM 与 CRLF 保留。`bun-backend/tests/plugins/portable-packaging.test.ts`
里有自动化守卫（BOM 规则 + CRLF 规则），改完跑一次后端测试即可。

### 4.7 冒烟脚本传相对 `-PortableDir` 会让 bun 瞬间退出（不是超时）

`build\portable-smoke-test.ps1` 用 `-PortableDir` 拼 bun.exe / server.js / 各 env。
传**相对路径**（如 `dist\...`）时这些全是相对解析，bun 进程**瞬间退出（exit 1）**，
脚本却只会傻等 120s 超时——症状与「服务起不来」难以区分（真机踩过，排障半多小时）。
现在脚本入口 `Resolve-Path -LiteralPath $PortableDir` 强制绝对路径，守卫见打包测试
「冒烟脚本必须把 -PortableDir 解析成绝对路径」。

### 4.8 产物里的旧 hash chunk（dist 累积与叠加拷贝）

vite 关闭了 `emptyOutDir`（safe-delete 钩子对 >50 文件的 rmSync 会**静默失败但退出 0**，
见 `web/vite.config.ts` 注释）。由此有两处会累积旧 hash 的 chunk：

1. **仓库 `web\dist`**：由 `web/scripts/clean-dist.mjs`（接入 `npm run build` 前置）
   用 rename 隔离解决 —— rmSync 不可靠，rename 不受钩子拦截。
2. **桌面链 win-unpacked**：`build-desktop-portable.ps1` 往**上次构建残留**里叠加拷贝。
   已改为暂存 `web\dist` 前先删再拷（镜像语义，路径护栏与 stale-data 相同）。
   实测修复后 ZIP 从 266.5MB 瘦到 245.6MB。

诊断特征：`web\dist\assets` 里同一入口出现两个 hash（如 `JetHubView-CHP0TWVG.js` +
`JetHubView-CZBEl02D.js`）。守卫见打包测试「前端构建必须先清空 dist」「桌面链暂存
web\dist 必须先清后拷」。

### 4.9 `.sha256` 的格式：两空格 + CRLF 会让下载方验不过

桌面包的校验文件原先写 `"$hash  $name"`（两空格）并用 `Set-Content` 落盘，两个坑叠在一起：

1. **两空格在 coreutils 语义里是「文本模式」**。对 zip 这种内容里全是 `0D 0A` 字节的
   二进制产物，文本模式算出来的摘要与二进制不同 → 值明明对，`sha256sum -c` 报 FAILED。
   必须写 `<hash> *<name>`（星号 = 二进制模式）。
2. **`Set-Content` 不带 `-NoNewline` 时在 Windows 上补 CRLF**，行尾 `\r` 跟着进文件，
   非 Windows 侧的校验工具会把它当文件名的一部分。

守卫：打包测试「桌面包的 .sha256 用二进制模式 + LF」既查脚本写法，也对**真实产物**
断言无 CR、第 65 字节是 ` *`、以 LF 结尾。

另需知道：`dist\electron-portable\...zip` **不可复现** —— zip 里存了各条目的 mtime，
代码一字不动重跑一次，SHA-256 也会变（实测 `29e3…` → `ca4f…`）。所以 sha256 只能用于
"确认对方拿到的是我这次给的同一个包"，不能用来判断"代码有没有变"。

### 4.10 引擎（pi）也必须外置：一键换引擎的前提

2026-12 之前 `@earendil-works/*` 被内联进 `server.js`（34.7MB、1210 处引擎符号），
于是"升级 pi"只能重跑 `build-server` + 重打便携包，用户手里那份只能整体替换。

现在 `build-server.mjs` 把引擎根包列进 `ENGINE_ROOTS`，与插件栈同一条 external 路径：

- `server.js` 从 34.7MB 降到 **14.7MB**，只剩 Maxma 自己的代码；
- 引擎在运行时从 `node_modules/@earendil-works/*` 解析（`import` 语句，不是内联）；
- **换引擎 = 换那个目录**，`server.js` 一个字节都不用动：
  `node scripts/swap-engine.mjs <产物目录>`（备份旧目录 → 拷新闭包 → 版本校验 → 失败回滚）；
- 内联守卫：`INLINE_MARKERS` 里加了 `"@earendil-works/pi-coding-agent": "isBunBinary"`，
  一旦有人把引擎从 external 里拿掉，构建当场报错（标记词取自 pi 实现内部，
  不在 import 行或错误文案里出现——第一版用 `DefaultResourceLoader` 会误报，
  因为它是具名导入、会出现在 `import { … }` 那一行）。

升级流程因此变成两段：`upgrade-pi.mjs` 改版本 + 装依赖 + 跑契约测试（仓库内），
`swap-engine.mjs` 把新引擎拷进已部署产物（现场），两者都不需要重打 `server.js`。

## 5. 回归测试

```text
cd bun-backend && bun test tests/plugins/portable-packaging.test.ts   （16 条）
```

覆盖：external 传参、闭包推导（**用真实 node_modules 实跑**）、manifest 落地、
`.bat` 按清单拷贝并校验、`.bat` CRLF、`.ps1` BOM、冒烟脚本强度、
两条便携链的构建期守卫、electron-builder 的 `extraResources` 派生、插件依赖声明、
`.sha256` 的二进制模式与 LF 字节形状。

## 6. 版本一致性

发布前核对四处（`build-desktop-portable.ps1` 的 [5/5] 会强制前两项）：

```text
version.py                    ← 单一数据源
web/package.json
desktop/package.json
git tag
```

`portable.flag` 由 `build-portable.bat` 从 `version.py` 读出后写入（第 4 个数字），
所以便携包自身的版本号也跟随单一数据源，不需要手改。

## 6.1 产物不进版本控制，交付靠"重建 + 拷走"（2026-10-28 明确）

**这是有意设计，不是遗漏**：

| 产物 | 在 git 里？ | 原因 |
| --- | --- | --- |
| `dist/**` | ❌ 否（`.gitignore`） | 245MB 级二进制 + 每次构建都变的 hash 文件名；进仓库会让 clone 与 diff 都不可用 |
| `dist\web-portable\` | ❌ 否（`dist/` 在子模块 `.gitignore`） | 同上，且它在子模块**之外**（父仓跟踪数 0） |
| 源码 + 构建脚本 + 守卫测试 | ✅ 是 | 交付物是"可复现地重建产物"的能力，而不是产物本身 |

因此 **`git clone` 拿不到便携包**。要交付给别人，按下面顺序做（前两步决定产物是否
与代码一致，第三步才是拷贝）：

```text
1) 确认工作区干净、闸门通过        bash scripts/verify-all-gates.sh
2) 重建（顺序不能颠倒，产物链有依赖）
   build\build-server.bat           → dist\bun-server\（后端 bundle，两条链的共同输入）
   cd web && npm run build          → web\dist\（前端；build-portable.bat 会用）
   build-portable.bat               → dist\web-portable\          （Web 便携包）
   powershell -File build-desktop-portable.ps1
                                    → dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip + .sha256
3) 验证（不要只确认"文件在"）
   powershell -File build\portable-smoke-test.ps1      # 包内 Bun 后端：启动 + 端点 + 资源清单
   bun scripts\verify-portable-user-path.mjs          # 便携包真实用户路径：人格列表/切换、免费渠道模型
   powershell -File scripts\verify-desktop-render.ps1  # 桌面包：壳 + 渲染层真的在跑
   bun scripts\verify-ui-chat-roundtrip.mjs           # 真实前端界面：打字 → 发送 → 收到回复（零额度）
4) 交付
   - Web 便携包：整个 `dist\web-portable\` 目录拷走即用
   - 桌面包：分发 `MaxmaHere-<版本>-portable-x64.zip` **连同 `.sha256`**
```

⚠️ 两条最容易踩的：① **产物比代码旧**是常态（改完代码忘了重建），
交付前用 `stat`/时间戳比一次"产物 mtime ≥ 最后一次代码提交"；
② 只确认"zip 存在、体积正常"说明不了能用——本仓有过"zip 照常生成、大小正常，
装上后插件静默不工作"的先例（§4.1/§4.4）。第 3 步两个脚本就是为此存在。

## 7. 体积基线（2026-10-08，含插件）

| 产物 | 体积 |
| --- | --- |
| `dist\bun-server\server.js` | **7.3 MB**（2026-12-10 开 `minify`；此前 14.7 MB 未压缩） |
| `dist\bun-server\bun.exe` | 94 MB |
| `dist\bun-server\node_modules\`（sharp + 插件栈） | 约 40 MB |
| `dist\web-portable\` | **181 MB**（2026-12-10 再减 88 MB；上一版 269 MB，原始 395 MB） |
| `dist\electron-portable\...zip` | 245.6 MB（清掉累积的旧 hash chunk 后） |

插件带来的增量约 **+20MB**（Web 包）—— 插件本体 9.8MB + 23 个依赖。

### 7.1 `dist\web-portable\` 实测构成（2026-12-10，181 MB）

| 项 | 占用 | 说明 |
| --- | --- | --- |
| `node_modules\` | **84 MB** | 裁剪后。sharp 原生件 + 各 provider SDK（`@earendil-works` 20M、`@img` 19M、`openai` 7.2M、`dsh-codearts-auth` 6.3M、`@google` 5.8M） |
| `magpie\` | **37 MB** | Magpie 官方安装包，xz 压缩态（原 113 MB）+ `Install-Magpie.bat` + MIT 声明 |
| `bun.exe.xz` | **25 MB** | Bun 运行时（压缩态，首启解压到 `data\runtime\`；原 94 MB） |
| `config\stickers\` | 24 MB | 内置表情 328 张图 + `index.db` |
| `server.js` | **7.4 MB** | 后端 bundle（已 minify） |
| `web\dist\` | 5.2 MB | 前端产物 |

上一版（2026-12-07）为 269 MB，构成是 magpie 113 + node_modules 89 + bun.exe.xz 25 +
表情 24 + server.js 15。本次减掉的 88 MB 来自三处：magpie 压缩 −76.5、server.js
minify −7.4、node_modules 包根文档/示例 −4。

### 7.1.1 bun.exe 压缩：xz 运行时解压（2026-12-07）

`bun.exe` 94 MB 是便携包第二大项。**UPX 不可用**，只能运行时解压：

| 方案 | 大小 | 首启 | 结论 |
| --- | --- | --- | --- |
| 原样 | 94 MB | 0 | 基准 |
| UPX `-9 --lzma` | 26 MB | — | ❌ 静默崩溃（`--version` 无输出） |
| UPX NRV（`-1`） | 45 MB | — | ❌ `Segmentation fault` |
| ZIP + `Expand-Archive` | 37 MB | 1.83s | 可用，但多占 12 MB |
| **xz `-9` + 随包 `xz.exe`** | **25 MB** | **1.2s** | ✅ 采用 |

**UPX 为什么不行**：Bun 用的 JavaScriptCore 引擎含自修改代码，UPX 解压后的
stub 与 JIT 改写内存页冲突。这是引擎性质，换参数修不好——实测两种模式
（lzma / NRV）都崩，`exit code 0xC0000005`。

**实现**：

- `build-portable.bat` 最后一步用 `tools\xz.exe -9 -T0` 把 `bun.exe` 压成
  `bun.exe.xz`，然后**删掉原文件**（不删就等于没压）。
- `tools\xz.exe`（124 KB，XZ Utils 5.8.3）随包分发，用户无需预装任何解压工具。
  来源与校验见 `resources/xz/SOURCE.json`；它直接入库（124 KB 不值得写下载脚本，
  也避免"构建机没网就构建不了"）。
- 启动器 `MaxmaHere.bat` 首启解压到 `data\runtime\bun.exe`，之后复用。
  重解条件用 **`.xz` 文件大小**做标记（`data\runtime\.xz-stamp`）——
  cmd 的 `%%~tA LSS %%~tB` 是字符串比较，对时间戳格式不可靠，实测会导致每次
  启动都重解。

**改这块时必须实测**：解压后跑 `bun.exe --version` 和一次完整启动。
UPX 那两种失败都是"构建成功、二进制是坏的"，静态检查看不出来。

### 7.2 决策记录：内置表情保持本地，不做线上化（2026-12-07 否决）

评估过「表情系统改成线上免费 CDN」以减重，**否决**：

- **收益可忽略**：表情占包体 6%（24/395 MB），砍光只降到 371 MB。
- **功能倒退**：断网表情全空、每张图多一次往返、依赖 jsdelivr 可用性（被墙/限流即全废）、
  每次渲染都向外部域名发起请求。
- **架构本就支持线上**：`bun-backend/src/stickers/market.ts` 已有远程市场
  （jsdelivr + `raw.githubusercontent` + `ghfast.top` 等镜像兜底），用户可自行装远程包。
  内置这 24 MB 是「开箱即用」的底线，与市场机制并存不冲突。
- **许可**：内置包是自有 `LicenseRef-Maxma-Bundled`；线上托管不消除许可义务，
  只是把责任从本机搬到 CDN。

**减重优先级**（若将来要做）：`node_modules` 非必需 SDK ~60 MB ≫ 表情压缩 ~15 MB。

`magpie` 的 113 MB 曾是"产品决策，暂不动"。2026-12-10 负责人要求压包，处理方式是
**只改传输形态、不动分发内容**：官方安装包 xz 压缩后随包发（113 → 36.5 MB），
`Install-Magpie.bat` 首次点击时解压到 `data\runtime\` 再启动，解压结果与官方 exe
**逐字节一致**（SHA-256 对过）。MIT 声明、`SOURCE.json`、README 仍随包。
这不是 repack、不是改名、不是静默安装——用户点的仍是官方安装程序。

### 7.1.2 Magpie 安装包 xz 化（2026-12-10）

| 方案 | 大小 | 首点 | 结论 |
| --- | --- | --- | --- |
| 原样发 exe | 113 MB | 0 | 基准 |
| **xz -9 + `Install-Magpie.bat`** | **36.5 MB** | 约 10s（只首次） | ✅ 采用 |

- 压缩在 `build-portable.bat` 里做，缓存到 `resources\magpie\magpie-windows-amd64.exe.xz`，
  用 `.exe-size`（源文件字节数）判新旧：换上游版本才重压，每次构建不再吃 60s。
- `Install-Magpie.bat` 解压到 `data\runtime\magpie-installer.exe`，用 `.magpie-stamp`
  （`.xz` 的字节数）判是否需要重解，然后 `start` 它。老布局里若还有裸 exe，脚本直接启动它。
- **批处理里新增的 REM 注释必须 ASCII**：cmd 在 `chcp 65001` 生效前按 GBK 读文件，
  中文注释会撕裂解析、把注释当命令执行（2026-12-10 实测：构建直接失败）。
- **块内赋值要用 `!VAR!`**：`build-portable.bat` 开着 `EnableDelayedExpansion`，
  而 `if exist ( ... )` 整块在解析期就展开了 `%VAR%`，值一律是块外的旧值——
  第一次写成本块的逻辑时压缩被静默跳过，只报"copy failed"。

## 产物里的人格文件

`config/personas/SOUL.md` 是**用户本地人设**（`.gitignore` 已忽略），不属于仓库、
也不允许进产物。便携/桌面两条构建链统一用已提交的 `SOUL.example.md` 生成默认
`SOUL.md`；内置人格只要求已提交的 `SOUL.饱饱.md`。因此新 clone 与 CI 不需要
本地人设文件也能构建——此前两条脚本都把它当必需项，CI 直接失败，本地构建还会
把开发者私人设定打进安装包。

## 便携包开箱体验：用户报「启动失败」的四类真因（2026-12）

全部在包内解决，不靠事后补文档：

| 反馈 | 真实原因 | 现在的处理 |
| --- | --- | --- |
| 缺少文件 / 脚本运行失败 | 解压被中断，或杀毒软件跳过、截断文件 | `tools/precheck.ps1` 先列必需文件，缺哪个报哪个，并写 `data\logs\precheck.log` |
| 启动后立刻崩溃 | 杀毒软件截断了 `data\runtime\bun.exe` | 构建时把 `bun.exe` 的 SHA-256 写进 `tools\runtime-manifest.txt`，首启后校验；不一致就提示删 `data\runtime` 重来 |
| 端口被占 / 起了两个 | 8000 被别的程序占用，或旧版 detach 启动 | 自检报出占用进程名并**拒绝强杀**；已有健康实例则直接开浏览器（返回码 2） |
| 解压了不该解压的、步骤不清 | zip 顶层是构建内部名 `web-portable`，包内没有说明 | zip 顶层固定 `MaxmaHere`；包内带 `README.txt`（解压位置、启动方式、失败对照表、数据位置） |

两条 batch 坑（都在 `build-portable.bat` 里踩过，改脚本前必读）：

1. **`for /f` 取 `certutil` 的哈希必须过滤**。`certutil` 最后一行是 `CertUtil: -hashfile ...`，
   用 `skip=1 tokens=1` 逐行 `set` 会被最后一行覆盖成 `CertUtil:`，校验清单直接废掉。
   正确写法：`certutil ... | findstr /r /x /c:"[0-9a-f][0-9a-f]*"`，再用 `!VAR:~63,1!` 验长度。
2. **括号块内的 `echo` 不能带裸括号**。`echo truncated (antivirus ...).` 里的 `)` 会被当成块结束，
   下一行报 `. was unexpected at this time.`。文案去掉括号，或写 `^(` `^)`。
