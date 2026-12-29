# Windows 便携版构建

## 固定入口

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File build-desktop-portable.ps1 -SkipDependencyInstall
```

本地构建使用 D 盘。先准备 Node.js、桌面和前端依赖，以及 `bun-sidecar\bun.exe`。CI 使用同一入口，通过 `-AllowAnyDrive` 适配 Windows 托管运行器。

## 成品与验证

| 位置 | 用途 |
| --- | --- |
| `dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip` | Windows x64 便携版 |
| 同名 `.sha256` | ZIP 校验文件 |
| `dist\cache` | 依赖缓存、构建锁和临时验收数据 |
| 解压目录下的 `data` | 会话、设置和便携运行数据 |

旧的 `build-portable.bat` 只转发到固定入口。`build\build-server.bat` 用于开发时单独构建或验证后端 bundle。

固定入口完成前端编译、Bun bundle 和 Electron 组装，在缓存区生产并检查 ZIP，再把 ZIP 和校验文件发布到固定目录。成功后清理组装暂存。既有解包目录可能存有用户数据，因此发布仅替换同名 ZIP 和校验文件。

将 ZIP 解压到 D 盘的独立验收目录，然后运行以下检查。示例使用 `dist\cache\portable-smoke`。

```powershell
Get-FileHash -Algorithm SHA256 dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip
.\build\portable-smoke-test.ps1 -PortableDir dist\cache\portable-smoke\resources\maxma -SeedDefaults
.\scripts\verify-desktop-render.ps1 -PortableRoot dist\cache\portable-smoke
```

将哈希与同名校验文件核对。冒烟脚本会向验收副本写入运行数据。

## 构建约束

- `version.py`、`web/package.json` 与 `desktop/package.json` 的版本需一致。
- `bun-backend/build-server.mjs` 从依赖声明推导 `externals.json`。插件和 Pi 运行时依赖外置，Electron 根据清单逐包拷贝并校验。
- 构建使用已提交的人格模板、技能和默认配置。ZIP 内 `data/api/data` 随包播种新闻和 MCP 默认配置。
- 含中文的 PowerShell 脚本使用 UTF-8 BOM，批处理文件使用 CRLF。SHA-256 文件使用二进制模式标记 `*` 和 LF。

## 依赖闭包与运行时资源

### 插件栈与引擎必须外置

`@deepseek-ai/dsh-llm` 在模块作用域通过 `createRequire(import.meta.url)("../package.json")` 读取版本号。若内联进 `server.js`，`import.meta.url` 会指向 bundle 所在位置，启动时报 `Cannot find module '../package.json'`。

`@earendil-works/*` 同样外置，既避免体积膨胀，也支持部署后原地替换引擎。`build-server.mjs` 通过 `ENGINE_ROOTS` 将引擎加入 external，并用 `INLINE_MARKERS` 阻止引擎被重新内联。

### 清单必须推导，守卫必须检查包目录

`externals.json` 只能由 `build-server.mjs` 的 `dependencyClosure()` 推导，不能手写。守卫检查 `node_modules/<pkg>/package.json` 是否存在，不能只检查清单文件存在。

### electron-builder 的 `extraResources`

`desktop/electron-builder.config.cjs` 的 `extraResources` 会过滤 `node_modules`。该配置读取 `externals.json`，逐包生成 `extraResources`，避免出现 zip 正常生成但插件静默缺失的情况。

## 随包组件

- **Magpie**：随包分发官方**桌面应用本体**（`magpie-windows-amd64.exe` 是完整 GUI，不是安装程序），保持原始内容不变。
  - 桌面链由 `desktop/electron/magpie-boot.cjs` 在首次启动时自动就绪：先探测本机网关（含 `gateway.json` 的自定义端口），已在跑就沿用；没跑但用户装过就拉起用户那份；都没有才用 `tools\xz.exe` 解压到 `data\runtime\` 并启动 GUI。用户无需解压或安装。
  - 压缩包与 exe 必须同版本：构建脚本用 exe 字节数作指纹（`.exe-size`），不一致就重新压缩，防止「旧 xz 配新 SOURCE.json」的错配。
  - `THIRD-PARTY-NOTICE.md`、`README.md` 与 `SOURCE.json` 随包附带；桌面链在产物校验阶段强制检查它们与 `xz.exe`/`liblzma-5.dll` 齐备，缺失直接构建失败。
  - 下载官方包使用 `node scripts\fetch-magpie-installer.mjs`。设 `MAXMA_NO_MAGPIE=1` 可让桌面壳完全不碰 Magpie。
- **内置表情**：内置图库随包本地分发，不依赖线上 CDN；远程图库通过 `bun-backend/src/stickers/market.ts` 的市场机制按需安装。
