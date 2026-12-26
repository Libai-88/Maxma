# 构建流程与产物位置（唯一事实源）

> 本文与构建脚本冲突时以脚本为准，并同步更新本文。
> 所有构建产物都在 `.gitignore` 中，交付通过重建与拷贝完成。

## 1. 固定产物位置

| 形态 | 命令 | 产物位置（固定） | 用途 |
| --- | --- | --- | --- |
| 前端静态文件 | `cd web && npm run build` | `web\dist\` | 后端托管的前端产物；`build\build-server.bat` 与桌面构建会自动重建 |
| 后端 bundle | `build\build-server.bat` | `dist\bun-server\` | Web 与桌面便携包的共同输入 |
| Web 便携包 | `build-portable.bat` | `dist\web-portable\` | 整个目录拷走即用；发布时打包为 `dist\MaxmaHere-v<版本>-Portable.zip` |
| Electron 桌面便携包 | `powershell -File build-desktop-portable.ps1` | `dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip` + `.sha256` | 分发 zip 与校验文件 |

### 1.1 `web\dist\` 的清理约定

- Vite 配置为 `emptyOutDir: false`，由 `web/scripts/clean-dist.mjs` 在 `npm run build` 前清理旧内容。
- 清理脚本保留 `web\dist` 目录本身，只把目录内旧条目移到同卷的 `dist_old_*` 隔离目录，避免 Windows ACL 下重命名 `dist` 目录失败；移动失败会回滚，隔离目录超过 60 秒后尽力清理。
- Vite 开发服务忽略 `dist`、`dist_old_*`，避免监听句柄占用待清理产物。
- `build\build-server.bat` 在调用 `npm run build` 前也会先删除 `web\dist`，保证前端产物不混入旧 hash chunk。

### 1.2 `dist\bun-server\` 的内容

```text
dist\bun-server\
  server.js          ← bun build --target bun 打包的后端入口
  bun.exe            ← 固定版运行时
  externals.json     ← 运行时依赖清单（由 build-server.mjs 推导生成）
  node_modules\
    sharp\ @img\ ...           ← 贴纸上传的图片转换原生件
    dsh-codearts-auth\ ...     ← 插件栈
    @earendil-works\ ...       ← pi 引擎（外置）
```

`externals.json` 是构建链的关键契约，由 `bun-backend/build-server.mjs` 从插件栈与引擎的 `package.json` 递归求依赖闭包得到。`build-server.bat`、`electron-builder.config.cjs`、`portable-smoke-test.ps1` 都读取它。

## 2. 依赖顺序

```text
web\dist\ ───────────────┐
                         ├─→ dist\bun-server\ ─┬─→ build-portable.bat ──→ dist\web-portable\
build\build-server.bat ──┘                     └─→ build-desktop-portable.ps1 ──→ dist\electron-portable\*.zip
```

`build\build-server.bat` 负责前端构建、后端 bundle 与运行时暂存；两条便携链都以它产出的 `dist\bun-server\` 为基础。`build-portable.bat` 内部会再次调用 `build\build-server.bat`；`build-desktop-portable.ps1` 自己调用前端构建与 `build-server.mjs`，并独立完成运行时资源暂存。

### 2.1 `build-portable.bat` 内部步骤

| 步 | 动作 |
| --- | --- |
| 1 | 调用 `build\build-server.bat`，生成 `web\dist\` 与 `dist\bun-server\` |
| 2 | 删除旧 `dist\web-portable\`，重建内置表情索引，组装后端、前端、人设模板、宏、技能与版本文件 |
| 3 | 写入 `portable.flag`、启动器与数据目录；压缩 `bun.exe`；存在 Magpie 安装包时压缩并随包附带 |

组装阶段必须全量重建，不增量拷贝：

```text
删除旧 dist\web-portable\
  ↓
用 dist\bun-server\bun.exe 运行 scripts\build-sticker-pack.ts
  → config\stickers\index.db（必须早于拷贝）
  ↓
拷贝 dist\bun-server\ 与 web\dist\
拷贝 config\personas\{AGENTS,MAXMA,SOUL.example,USER.example}.md
拷贝 macros\、.maxma\skills\、version.py
写入 portable.flag
```

`SOUL.md` 是用户本地人设，永不进包。构建链使用已提交的 `SOUL.example.md` 生成默认 `SOUL.md`，内置人设使用已提交的 `SOUL.饱饱.md`。

### 2.2 裁剪运行时 `node_modules`

`build\build-server.bat` 的最后一步调用 `build/prune-runtime-node-modules.ps1`，删除运行时不加载的文件：

| 删除内容 | 说明 |
| --- | --- |
| `*.map` | bun 不自动读取 sourcemap |
| `*.d.ts` / `*.d.mts` / `*.d.cts` | 运行时只认 JS |
| `docs/`、`examples/`、`test/` 等目录 | 包自带的文档与测试 |
| 包根 `CHANGELOG*.md` / `HISTORY*.md` | 保留 `README` 与 `LICENSE` |

裁剪规则必须保留两条保护：

1. 不能只按目录名删除。`yaml/dist/doc/` 是真实运行时代码目录；规则需检查目录内是否仍有 `.js/.mjs/.cjs/.node/.wasm/.dll/.json`，且带 `package.json` 的嵌套依赖目录绝不删除。
2. `CHANGELOG` / `HISTORY` 匹配限定为 `.md`，不能误删运行时的 `changelog.js`。

脚本自带自检：裁剪后 `node_modules` 过小视为规则误删；每个包目录必须仍能找到 `package.json`。改完规则后必须跑一次真实启动冒烟，确认 `/api/health` 与 `/api/stickers/index` 正常。

### 2.3 调用方式：`cmd.exe /c`

在 Git Bash 下使用 `cmd //c "build-portable.bat"` 会吞掉参数、只回显系统版本并以 0 退出。必须使用：

```text
cmd.exe /c "build-portable.bat"
```

正常构建会打印 `[1/3]`、`[2/3]`、`[3/3]`；只看到版本号说明参数没有传入。

## 3. 验证

```powershell
# Web 便携包
powershell -NoProfile -ExecutionPolicy Bypass -File build\portable-smoke-test.ps1

# 桌面运行目录（zip 解开后的实际运行位置）
powershell -NoProfile -ExecutionPolicy Bypass -File build\portable-smoke-test.ps1 `
  -PortableDir dist\electron-portable\win-unpacked\resources\maxma -Port 8020 -SeedDefaults
```

两种布局同构，都有 `server.js` / `bun.exe` / `portable.flag` / `version.py` / `externals.json`。冒烟脚本检查版本、新闻、设置、插件注册与插件路由、外置依赖完整性、Cowork 能力、模型渠道、内置表情索引、Agent 目录等关键点，不只检查接口返回 200。

其他交付前验证：

```text
bun scripts\verify-portable-user-path.mjs           # 便携包用户路径
powershell -File scripts\verify-desktop-render.ps1  # 桌面壳与渲染层
bun scripts\verify-ui-chat-roundtrip.mjs            # 真实前端聊天往返（本地假模型，零额度）
bash scripts/verify-all-gates.sh                    # 全部静态与测试闸门
```

## 4. 构建约束与常见问题

### 4.1 插件栈与引擎必须外置

`@deepseek-ai/dsh-llm` 在模块作用域通过 `createRequire(import.meta.url)("../package.json")` 读取版本号。若内联进 `server.js`，`import.meta.url` 会指向 bundle 所在位置，启动时报 `Cannot find module '../package.json'`。

`@earendil-works/*` 同样外置，既避免体积膨胀，也支持部署后原地替换引擎。`build-server.mjs` 通过 `ENGINE_ROOTS` 将引擎加入 external，并用 `INLINE_MARKERS` 阻止引擎被重新内联。

### 4.2 清单必须推导，守卫必须检查包目录

`externals.json` 只能由 `build-server.mjs` 的 `dependencyClosure()` 推导，不能手写。守卫检查 `node_modules/<pkg>/package.json` 是否存在，不能只检查清单文件存在。

### 4.3 electron-builder 的 `extraResources`

`desktop/electron-builder.config.cjs` 的 `extraResources` 会过滤 `node_modules`。该配置读取 `externals.json`，逐包生成 `extraResources`，避免出现 zip 正常生成但插件静默缺失的情况。

### 4.4 脚本编码与换行

- 含非 ASCII 字符的 `.ps1` 必须带 UTF-8 BOM，否则 Windows PowerShell 5.1 会按系统 ANSI 解码并在字符串处报语法错误。
- `.bat` 必须保持 CRLF，`cmd.exe` 无法解析纯 LF。
- 编辑 `build-desktop-portable.ps1`、`build\portable-smoke-test.ps1` 等脚本时不要丢失 BOM 与 CRLF；`bun-backend/tests/plugins/portable-packaging.test.ts` 有自动化守卫。

### 4.5 冒烟脚本路径

`build\portable-smoke-test.ps1` 的 `-PortableDir` 会在入口解析为绝对路径。相对路径会导致子进程中的 `bun.exe` / `server.js` 解析错误并瞬间退出。

### 4.6 `web\dist` 与桌面暂存的旧 hash chunk

Vite 关闭 `emptyOutDir` 后，有两处需要显式清理：

1. 仓库 `web\dist`：由 `web/scripts/clean-dist.mjs` 在构建前隔离旧条目（见 §1.1）。
2. 桌面链运行目录：`build-desktop-portable.ps1` 在拷贝 `web\dist` 前先删除 `$RuntimeDir\web\dist` 内的旧内容，再镜像拷贝，并校验目标路径位于运行目录内。

诊断特征：`web\dist\assets` 中同一入口出现两个不同 hash 的 chunk。打包测试覆盖「前端构建前清空 dist」与「桌面链先清后拷」。

### 4.7 `.sha256` 格式

桌面包的校验文件使用二进制模式与 LF：

```text
<hash> *<name>\n
```

不要使用两个空格（coreutils 文本模式）或 `Set-Content` 默认补的 CRLF。打包测试会检查真实产物的第 65 字节、结尾换行与无 CR。

zip 内各条目保存 mtime，因此同一份源码重复构建得到的 zip 哈希可能不同；`.sha256` 用于确认分发副本一致，不用于判断源码是否变化。

### 4.8 引擎升级与替换

仓库内升级：

```text
node scripts/upgrade-pi.mjs --check
node scripts/upgrade-pi.mjs <version|latest> [--force] [--dry-run]
```

脚本从两个 workspace 读取全部 `@earendil-works/*` 直接依赖与 overrides，要求精确且同版本；验证 npm 目标版本、上游 Breaking Changes、两把 `bun.lock` 的解析结果。升级后写入清单与 `pi-contract.ts`，运行 `bun install`、类型检查、契约/边界测试、前后端全量测试、锁校验与真实前端消息往返。任一步失败会恢复清单、锁文件、契约文件与原依赖树。`--dry-run` 只执行验证，不写文件。

已部署产物替换：

```text
node scripts/swap-engine.mjs <产物目录> [--from bun-backend|bun-sidecar] [--dry-run]
```

脚本校验源引擎家族版本一致、目标 `externals.json` 声明包齐全，替换目标 `node_modules/@earendil-works` 后逐包校验版本；失败时恢复旧目录。Windows 便携包会自动运行 `build/portable-smoke-test.ps1`，通过后清理旧引擎备份，未通过则保留备份并报告路径。替换完成后重启后端生效。

## 5. 回归测试

```text
cd bun-backend && bun test tests/plugins/portable-packaging.test.ts
```

覆盖 external 参数、依赖闭包推导、manifest 落地、批处理清单拷贝、`.bat` CRLF、`.ps1` BOM、冒烟脚本强度、两条便携链的构建期守卫、electron-builder 的 `extraResources` 派生、插件依赖声明、`.sha256` 字节格式，以及前端 dist 清理与桌面暂存清理。

## 6. 版本一致性

发布前核对：

```text
version.py                    ← 单一数据源
web/package.json
desktop/package.json
git tag
```

`portable.flag` 由 `build-portable.bat` 从 `version.py` 读取并写入。`build-desktop-portable.ps1` 的版本检查会强制前两项与 `version.py` 一致。

## 7. 交付流程

构建产物不进版本控制，`git clone` 不包含便携包。交付时按以下顺序重建、验证、拷贝：

```text
1) bash scripts/verify-all-gates.sh
2) 重建
   build\build-server.bat           → web\dist\ + dist\bun-server\
   build-portable.bat               → dist\web-portable\
   powershell -File build-desktop-portable.ps1
                                    → dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip + .sha256
3) 验证
   powershell -File build\portable-smoke-test.ps1
   bun scripts\verify-portable-user-path.mjs
   powershell -File scripts\verify-desktop-render.ps1
   bun scripts\verify-ui-chat-roundtrip.mjs
4) 交付
   - Web 便携包：拷贝整个 dist\web-portable\ 目录，或使用
     python scripts\pack-portable-zip.py 生成顶层目录为 MaxmaHere 的发布 zip
   - 桌面包：分发 zip 与同名 .sha256
```

交付前确认产物时间不早于最后一次源码修改，并至少对解压副本做一次启动冒烟。

## 8. 便携包运行约定

### 8.1 启动器与自检

- 主入口 `MaxmaHere.exe` 由 `build/templates/launcher/MaxmaHere.cs` 在构建时编译；`MaxmaHere.bat` 保留为 .NET 不可用时的退路。
- 启动器首次将 `bun.exe.xz` 解压到 `data\runtime\bun.exe`，用 `.xz` 字节数作为缓存标记；解压工具 `tools\xz.exe` 与 `liblzma-5.dll` 随包分发。
- 启动器导出 `MAXMA_BUNDLE_DIR` / `MAXMA_EXE_DIR` / `MAXMA_DATA_DIR` / `PI_CODING_AGENT_DIR`。后端与 sidecar 也会根据 `server.js` 旁的 `portable.flag` 或 `web/dist/index.html` 自行识别便携布局。
- `tools\precheck.ps1` 在启动前检查必需文件、磁盘空间、`data` 可写性、运行时 SHA-256、端口占用；端口被其他程序占用时报告进程名并拒绝强杀，已有健康实例则直接打开界面。
- 启动器与自检脚本要求包内同时带 `README.txt`（UTF-8 BOM），包含解压位置、启动方式、失败对照与数据位置。

### 8.2 第三方组件

- **Magpie**：随包分发官方**桌面应用本体**（`magpie-windows-amd64.exe` 是完整 GUI，不是安装程序），保持原始内容不变。
  - 两条构建链都随包：`build-portable.bat`（Web 链）与 `build-desktop-portable.ps1`（桌面链）。
  - 桌面链由 `desktop/electron/magpie-boot.cjs` 在首次启动时自动就绪：先探测本机网关（含 `gateway.json` 的自定义端口），已在跑就沿用；没跑但用户装过就拉起用户那份；都没有才用 `tools\xz.exe` 解压到 `data\runtime\` 并启动 GUI。用户无需解压或安装。
  - 压缩包与 exe 必须同版本：构建脚本用 exe 字节数作指纹（`.exe-size`），不一致就重新压缩，防止「旧 xz 配新 SOURCE.json」的错配。
  - `THIRD-PARTY-NOTICE.md`、`README.md` 与 `SOURCE.json` 随包附带；桌面链在产物校验阶段强制检查它们与 `xz.exe`/`liblzma-5.dll` 齐备，缺失直接构建失败。
  - 下载官方包使用 `node scripts\fetch-magpie-installer.mjs`。设 `MAXMA_NO_MAGPIE=1` 可让桌面壳完全不碰 Magpie。
- **内置表情**：内置图库随包本地分发，不依赖线上 CDN；远程图库通过 `bun-backend/src/stickers/market.ts` 的市场机制按需安装。

### 8.3 批处理约束

- 批处理里新增的 `REM` 注释必须使用 ASCII，避免 `chcp 65001` 生效前被按 GBK 解析。
- `EnableDelayedExpansion` 下，`if` / `for` 块内赋值使用 `!VAR!`，不要使用 `%VAR%`。
- `for /f` 读取 `certutil` 哈希时必须过滤末尾的 `CertUtil:` 行。
- 括号块内的 `echo` 不要包含裸括号，或使用 `^(` / `^)` 转义。

## 9. 工作区与证据产物清理规范

- `dist/` 仅保留构建缓存（`cache/`）与当前基线成品（`electron-portable/`）；历史截图、旧构建日志与一次性探针脚本不得长期堆积在 `dist/`。
- 桌面便携链自动执行前后清理：`build-desktop-portable.ps1` 在前端构建前删除历史 `web\dist_old_*`，打包前镜像清空 `dist\electron-runtime`、`dist\bun-server` 与输出目录内的旧 `win-unpacked`、跨版本旧 zip/sha256；在 ZIP 与 `.sha256` 校验通过后，自动删除 `dist\electron-runtime`、`dist\bun-server`、`dist\temp`、输出目录内的 `builder-debug.yml` 以及本轮产生的 `web\dist_old_*`。因此打包结束后 `dist\` 下只剩 `cache\` 与 `electron-portable\`（`MaxmaHere-<版本>-portable-x64.zip`、`.sha256` 与可直接运行的 `win-unpacked\`），无需手工清理。
- `artifacts/` 为临时验收与像素回归工作目录（已 gitignore），用完可整体清空；像素基线需要时用 `scripts/verify-ui-visual.mjs --update-baseline` 重建。
- 本地探针脚本与截图证据优先写入系统临时目录并在验证后删除，不提交进 Git，也不在 `dev_docs/` 堆积一次性阶段验收流水账（历史回溯走 Git 提交记录）。
- `.openbitfun/plans/` 只维护 `current-baseline.plan.md` 一份活跃基线规划，原地更新，不逐轮新建长文档。
