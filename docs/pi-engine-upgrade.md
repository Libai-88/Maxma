# Pi 引擎升级操作手册（后端跟着上游更新怎么办）

Maxma 的 Agent 推理与工具循环跑在上游 npm 包 `@earendil-works/pi-*`（下称「Pi 引擎」）里，我们**不改 `node_modules` 里的 Pi 源码**，只在自己的 sidecar / backend / Electron / web 层做适配。所以上游修了 bug、发了新版，Maxma 要做的只是「受控地换一次引擎版本」，而不是自己 cherry-pick 补丁。

这条链路由三件东西保证：

| 环节 | 载体 | 作用 |
| --- | --- | --- |
| 仓库内升级 | `scripts/upgrade-pi.mjs` | 统一改两个 workspace（`bun-sidecar`、`bun-backend`）的 8 项 `@earendil-works/*` 版本声明与 `pi-contract.ts` 的 `PI_ENGINE_VERSION`，装依赖、跑验证，失败自动回滚 |
| 接口契约 | `bun-sidecar/src/kernel/pi-contract.ts` + `tests/pi-contract.test.ts`、`tests/engine-boundary.test.ts` | 锁定事件映射、RPC、设置键、导出符号、工具清单、provider API 等接口面；上游破坏兼容时在这里先炸 |
| 已部署产物热替换 | `scripts/swap-engine.mjs <产物目录>` | 只替换产物 `node_modules/@earendil-works/` 下的 8 个引擎包；校验成员与版本，便携目录会自动跑 `build/portable-smoke-test.ps1`，冒烟不过自动还原旧引擎 |

## 上游发新版时的标准流程

1. **看有没有新版本、有没有 Breaking**（只读，不改任何文件）：
   ```powershell
   node scripts/upgrade-pi.mjs --check
   ```
   会输出 npm latest、目标版本可用性、`current → target` 之间 CHANGELOG 的 `### Breaking Changes` 段落、两把 `bun.lock` 与声明是否一致。有 Breaking 段落就逐条对照 `pi-contract.ts`。
2. **跑受控升级**（同 major 自动；跨 major 要加 `--force`；`--dry-run` 只验证不动文件）：
   ```powershell
   node scripts/upgrade-pi.mjs latest        # 或指定版本号，例如 1.11.0
   ```
   脚本按顺序执行并在任一步失败时回滚两个 `package.json`、两把 `bun.lock` 与 `pi-contract.ts`，再 `bun install --frozen-lockfile` 还原 `node_modules`：
   - 写入两个 workspace 的引擎声明与 `pi-contract.ts` 的 `PI_ENGINE_VERSION`，`bun install`；
   - `bunx tsc --noEmit`（bun-sidecar）；
   - `tests/pi-contract.test.ts`、`tests/engine-boundary.test.ts`；
   - `bun-sidecar` 与 `bun-backend` 全量测试；
   - 锁文件家族版本一致校验；
   - `bun scripts/verify-ui-chat-roundtrip.mjs`：起本地假 OpenAI 服务 + 真 Electron 渲染前端，走「打字→发送→看到回复→下一轮提示」整条链路（零额度）。
3. **验证通过后**：升 Maxma 版本号 → `bun install` 后的产物重新打包（`build-desktop-portable.ps1`）发新版；`api/data/news.yaml` 记一条。
4. **只给已部署的老版本打引擎补丁**（不重新打包）：
   ```powershell
   node scripts/swap-engine.mjs dist\electron-portable\win-unpacked\resources\maxma --dry-run   # 先看会换哪些包
   node scripts/swap-engine.mjs dist\electron-portable\win-unpacked\resources\maxma
   ```
   只复制、只校验引擎 scope，不碰 `server.js`；便携目录会自跑冒烟（起服务 → auth/health/news/settings/plugins/externals/providers/stickers → 停服务 → 清运行期数据），冒烟失败自动把旧引擎换回来。

## 2026-12-25 实测记录：1.10.0 → 1.11.0

- `--check`：`npm latest: 1.11.0`，8 项声明都可用，CHANGELOG 1.10.0→1.11.0 **无 Breaking Changes 段**，两把锁与声明一致。
- `node scripts/upgrade-pi.mjs latest`：
  - tsc 0 错；
  - 契约与边界 33 pass / 0 fail；
  - `bun-sidecar` 813 pass / 0 fail（108 files）；
  - `bun-backend` 839 pass / 0 fail（127 files）；
  - `verify-ui-chat-roundtrip.mjs`：`✅ 界面链路验证通过`；
  - 结论：`升级到 1.11.0 完成`。
- `swap-engine.mjs` 对 8 项引擎包替换后 `✓ 8 个引擎包已验证为 1.11.0`，便携冒烟 `PASS: portable bundle startup + all verification points OK`（news 113 entries、externals 139 declared / 0 missing）。

### 本次踩到的三个坑（已修，写在这里防重犯）

1. **`npm` 不在 PATH 上或指向坏的副本时，升级脚本第一步就 `MODULE_NOT_FOUND: ./cache/policy.js`**。脚本通过 shell 调 `npm view`，会用到 PATH 里第一个 `npm`；如果本机有多个 node（比如沙箱运行时自带一份残缺 npm），先把真实 node 目录放到 PATH 前面再跑：
   ```powershell
   $env:PATH = 'D:\NodeJS;D:\NodeGlobal;' + $env:PATH
   ```
2. **死 override 会让热替换误判「家族版本不一致」**。`@earendil-works/chord` 从 v2.6.12 起挂在两个 workspace 的 `overrides` 里，但 1.10.0 和 1.11.0 的引擎包**谁都不依赖它**（锁文件里从来没有它的包条目），`bun install` 也不会清理旧目录，于是 workspace 的 `node_modules/@earendil-works/` 里一直躺着 `chord@1.0.4`（backend 是 `0.99.0`）。`swap-engine.mjs` 原来按「scope 目录里有什么」判家族版本，直接报 `源引擎家族版本不一致：@earendil-works/chord=0.99.0`。已做两处修正：
   - 从两个 `package.json` 的 `overrides` 删掉死条目 `@earendil-works/chord`（引擎声明从 9 项变 8 项，锁文件同步刷新）；
   - `swap-engine.mjs` 的家族集合改为「源 workspace `dependencies`+`overrides` 声明的 `@earendil-works/*` ∪ 产物 `externals.json` 声明的引擎包」，源 scope 里未声明的目录只打印警告、不再参与版本校验、也不会被拷进产物。
3. **没启动过的开发产物上跑热替换，冒烟会因 `news: 0 entries` 失败**。便携冒烟要求数据目录里已有 `news.yaml`（真实用户首次启动后会被播种），未启动过的开发 `win-unpacked\resources\maxma\data\api\data` 是空的，冒烟脚本要加 `-SeedDefaults` 才会自动补种子；`swap-engine.mjs` 调冒烟时不带这个开关，所以对「从未启动过的产物」需要先把 `news.yaml`、`mcp_servers.yaml` 放进 `data\api\data\`（或先手动启动一次）。失败时脚本会把旧引擎原样还原（实测回滚生效，引擎仍为 1.10.0）。

## 1.11.0 里对我们有用的上游修复

- Windows 上 `powershell` / `bash` 工具不再每条命令都先跑 `where.exe`（和 Git 不在 `Program Files` 时的 `git var`），每条命令省约 100–250ms（`pwsh` 实测 ≈456ms → ≈331ms）。
- 流式 Markdown 里不含 `mermaid` 字样的文本不再逐帧做 Mermaid 词法分析；长对话流式渲染 CPU 明显下降。
- `ModelRuntime.dispose()`：会话替换时停掉旧模型目录刷新与凭据解析；OAuth 刷新期间退出/切会话丢登录的问题被修掉。
- 决策模型 / 图像模型可在 `models.json` 用 `type: "classifier" | "image"` 声明，并新增 `classifierModelOverrides` / `imageModelOverrides`。
- Claude Opus 5.6 / Sonnet 5.6、Gemini Helium 等新模型；`models.json` override `headers` 优先级修正；决策模型走错客户端等问题修复。