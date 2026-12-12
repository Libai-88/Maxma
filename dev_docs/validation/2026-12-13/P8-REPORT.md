# P8 真实用户路径回归（2026-12-13）

环境：Windows 10/11 本机，`D:\Maxma\MaxmaHere`，便携包 `dist/web-portable`（v2.8.10），
Electron 驱动使用 `desktop/node_modules/electron`。所有日志在本目录，命令均可复跑。

## 结论

| # | 路径 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 首启：解包 → 启动 → 人格/聊天 | PASS | `portable-user-path.log`、`ui-chat-roundtrip.log` |
| 2 | 无 bash 降级 | PASS | `portable-no-bash.log`、`sidecar-shell-availability*.log` |
| 3 | 断线/重连语义 | PARTIAL（协议层 PASS） | `sidecar-session-io-rebind.log`、`bun-stability.test.log`、`bun-chat-ws-2.3b.log` |
| 4 | 长任务 >30s | PASS | `ui-long-task-35s.log` |
| 5 | 大文件 / 大目录 | PASS | `ui-workbench-large-dir.log` |
| 6 | 设置 / 主题 | PASS | `ui-settings.log`、`web-theme.test.log`、`web-themeBoot.test.log` |
| 7 | 四档权限 | PASS | `bun-permission-mode-contract.test.log` |
| 8 | 双包冒烟 | PASS | `portable-smoke-v2.8.11.log`、`electron-smoke-v2.8.11.log`、`electron-render-v2.8.11.log`、`release-zip-smoke-v2.8.11.log` |

**未发现产品 BLOCKER。** 本轮修的是验证工具与 Windows 测试隔离；P8 过程中出现的两次“红”
都定位为测试装置自身的假设过期，不是产品回归。

## 逐项记录

### 1. 首启
- `bun scripts/verify-portable-user-path.mjs`：从 `bun.exe.xz` 解出运行时 → 起包内 `server.js`
  → 人格列表 `SOUL.md / SOUL.饱饱.md` → 逐个切换 200 → `active_file` 跟随 → 免费渠道模型列表正常。
- `bun scripts/verify-ui-chat-roundtrip.mjs`：真实 Electron 界面输入 → 发送 → 收到
  “界面链路已验证通过”；完成后验收浮窗 `position=fixed`，决策后收起；console 0 错误。
- 便携包冒烟（health/news/plugins/externals/stickers）此前已 PASS；W4 会再对最终包跑一次。

### 2. 无 bash 降级
- `bun scripts/verify-portable-no-bash.mjs`：`MAXMA_SHELL_FORCE=none` 起便携后端，
  `/api/capabilities` 返回 `shell.forced="none"`、`bash.ok=false`、`fallbackActive=true`。
- `bun-sidecar`：`shell-availability` 14 pass、运行时 3 pass（强制 none/bash、缓存、工具替换）。
- 注意：`/api/capabilities.tools` 是全局工具注册表，不是本会话白名单；bash→powershell 的替换在
  `create_session` 的 `planFallbackTools()`，由 sidecar 测试锁住。不要拿注册表断言降级结果。

### 3. 断线 / 重连
- `session-io-rebind`：会话复活/重连后事件发往新 WS，旧 io 收不到（1 pass）。
- `stability`：超时回合清理、在途回合断开取消、最后一连接断开清幂等窗口（8 pass）。
- `chat-ws-2.3b`：13 pass，含“最后一个连接断开会取消在途回合”。
- 未自动化：浏览器网络从在线→离线→在线的真实切换（`_ws-outage-harness.mjs` 目前是手动装置）。
  列入 v2.8.12 NEXT，不作为本轮发布阻断项。

### 4. 长任务（35s 无新 token）
- `scripts/verify-ui-chat-roundtrip.mjs` 新增 `STUB_DELAY_MS`：首 token 后停 35s 再补齐。
- 第一次失败是假服务 `Bun.serve` 默认 `idleTimeout=10s` 掐断连接；给假服务设 120s 后，
  真实界面完整收到回复、验收浮窗正常、console 0 错误。
- 结论：产品侧 35s 空窗不触发前端/WS 误判断线；失败是测试装置配置，不是产品缺陷。

### 5. 大文件 / 大目录
- 工作台 fixture 增到 600 个 `zz-bulk-*.txt`：文件树 DOM 只渲染 17 行（阈值 200），窗口化生效。
- 2.5 MiB `zz-large.log`：后端返回 413，预览区显示“文本文件超过 2097152 字节”，
  不卡死、不把整文件塞进 DOM。
- 同时回归懒加载目录、过滤、多 tab、重命名根、HTML 仅源码、二进制提示、图片预览、调宽、最大化、
  命令面板、WebContentsView 浏览器、窄窗、纯 Web 降级；console 0 错误。

### 6. 设置 / 主题
- 设置页：“模型行为”“图片”“上下文管理”三个分区均可点开，10 个 pi 真实键可见。
- 数字框防抖竞态：连续快速改 4 次（17000→18000→19000→21000），重载后落盘为 21000，
  旧响应没有覆盖新值；验证后已还原原值。
- 主题：`theme` 2 pass（五套家族 × 浅/深，共 10 个 ID）、`themeBoot` 4 pass
  （三个存储键、家族白名单、首帧浅色引导、bundle 前同步加载）；工作台浅色主题刷新后恢复。

### 7. 四档权限
- `permission-mode-contract` 13 pass：REST 字段名双向一致、档位单源、前端四处副本逐字一致、
  审批门分支覆盖、PUT 改运行中会话的审批行为、非法档位 422、广播事件三侧字段一致、反副本。

### 8. 双包冒烟
- Web 便携包：见第 1 项；v2.8.11 构建后 `portable-smoke-v2.8.11.log` PASS
  （health v2.8.11、news 56、plugins 1、externals 139/0 missing、stickers 328）。
- 发布 zip 解压后 `release-zip-smoke-v2.8.11.log` PASS，版本 v2.8.11，确认包内文件完整。
- Electron 包：`electron-smoke-v2.8.11.log` 后端 PASS；`electron-render-v2.8.11.log`
  验证 Electron 壳拉起后端、渲染层建立 WS、主进程存活，`DESKTOP-RENDER-VERIFY: PASS`。
- sha256：Web `1dd43581e48d2f9db72bc8858612028cee7fd1c9a6d5a24ec365313cf1e725c5`；
  Electron `e01e88481b06afd6fbdded03eb412973de10c7d04397a50484445f0a588abe6c`。

## 本轮修掉的验证工具问题

1. `bun-backend/tests/settings-contract.test.ts` afterEach 在 Windows 上删临时目录 EBUSY：
   先 `resetDbInitForTest()` 关共享 SQLite 连接再删。
2. `scripts/_ui-settings-driver.cjs` 按 `button.textContent.trim()` 精确匹配“模型行为”，
   设置页改版后按钮含序号 span，永远点不到；改为读第一个 span 的文本。
3. `scripts/verify-portable-user-path.mjs` 只认 `bun.exe`，发布包只有 `bun.exe.xz`；
   抽出 `scripts/_portable-runtime.mjs`，复刻启动器解压到 `data/runtime/bun.exe` 并保留缓存。
4. `scripts/verify-ui-workbench.mjs` fixture 只有几个文件，无法证明大目录窗口化；
   加到 600 个文件 + 2.5 MiB 大文件，并在驱动里数 DOM 行数、验截断提示。
5. `scripts/verify-ui-chat-roundtrip.mjs` 的假模型 `Bun.serve` 默认 10s idleTimeout，
   长任务测试会先被假服务掐断；显式设 120s，并加 `STUB_DELAY_MS` 复现 35s 空窗。

## NEXT（v2.8.12，不阻断 v2.8.11）

- 把 `_ws-outage-harness.mjs` 接进 Electron 驱动，自动化“在线→离线→在线”并断言重连后的可用性。
- 四档权限再补一轮真实 UI 选择器矩阵（当前契约/内核行为已覆盖）。
- 10 套主题逐套首帧截图对比（当前单测覆盖 ID/引导色，工作台只截了浅色）。
- `/api/capabilities.tools` 是否要反映当前 shell 降级，产品语义待定；先记录，不擅自改契约。
