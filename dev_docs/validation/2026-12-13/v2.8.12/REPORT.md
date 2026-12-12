# v2.8.12 质量收口验收报告（2026-12-13）

## 基线

- 基线：`main@df4ea692`，即已发布的 `v2.8.11`。
- 发布分支：`release/v2.8.12`。
- 目标：不新增大功能，把断线恢复、四档权限、主题首帧、工具可用性四条真实用户路径做成可重复验收，再按结果发布。

## 回归

| 项 | 结果 |
| --- | --- |
| 后端全量 | **638 pass / 0 fail**，94 个文件，3560 个 expect |
| sidecar 全量 | **417 pass / 0 fail**，54 个文件，25 snapshots |
| 前端全量 | **309 pass / 0 fail**，43 个文件，1540 个 expect |
| 三端 `tsc --noEmit` | 后端 / sidecar / web 全 0 错 |
| W1 断线重连 | 最终复跑通过：单窗口中断提示 + 自动重连 + 第二轮完整回复；双窗口只踢最老连接 |
| W2 四档权限 | 最终复跑通过：四档选择器、后端状态、第二窗口广播、刷新保持、写入/执行探针全过 |
| W3 主题首帧 | 最终复跑通过：10 个家族 × light/dark 共 **20 个主题 ID**，20 张截图 + contact sheet |
| W4 工具可用性 | 后端三态单测 + 路由契约；`MAXMA_SHELL_FORCE=none` 下真实 Electron 界面验到「本机没有 bash」与 `Bash · 降级→powershell` 角标，连续 3 次通过 |

对应日志见本目录 `regression-*.log`、`tsc-*.log`、`w1-*.log`、`w2-*.log`、`w3-*.log`、`ui-capabilities-no-bash.log`。

## 构建

| 产物 | 大小（字节） | SHA-256 |
| --- | --- | --- |
| `dist/MaxmaHere-v2.8.12-Portable.zip` | 119,636,449 | `ac5463133bfb361d190fbf9cc2636e2e2340785132e7ad902ad456bfb175d467` |
| `dist/electron-portable/MaxmaHere-2.8.12-portable-x64.zip` | 289,413,729 | `1ca21898e82ae2d1451bb2f07a77d5753bd258d6c2784264a363681d5541d61a` |

- Web 包内 `version.py` 与 `web/dist` 均为 v2.8.12；7731 个 zip 条目。
- Electron 包内 `resources/maxma/version.py` 为 v2.8.12。
- 两个 zip 的 SHA-256 与生成的 `.sha256` 文件逐字节一致。

## 冒烟

- Web 便携包：`/api/health` = v2.8.12，news 57 条，plugins 1 个、provider routes 15 条，externals 139 声明 / 0 缺失，stickers 328，PASS。
- 桌面包运行目录（`-SeedDefaults`）：同样 PASS。
- `verify-portable-user-path.mjs`：人格列表与逐个切换 200，免费渠道 5 个模型，PASS。
- `verify-portable-no-bash.mjs`：`forced=none / bash.ok=false / fallbackActive=true`，且 `tool_availability.bash` 为 `fallback` → `powershell`，PASS。
- `verify-desktop-render.ps1`：Electron 壳拉起后端、渲染层连上 WS、主进程存活，PASS。

## 这轮修掉的验证工具问题

- `verify-portable-user-path.mjs` / `verify-portable-no-bash.mjs` 对命令行传入的**相对便携包路径**没有先 `path.resolve`，`ensureBunRuntime` 会拿相对路径去 spawn `tools/xz.exe`，报 ENOENT。已改为入口处绝对化。
- `verify-ui-capabilities.mjs` 没有展开「配置来源」折叠区，断言读到的是摘要而非表格；驱动已先点开再断言。
- W1 驱动把 Electron console warning 当 error；已把收集阈值收敛到 level >= 3。
- W2 驱动用整页文本判断 `denied`，被上一档残留文案污染；已只截取本条 probe 标记后的文本。
- W3 驱动在 `documentElement` 尚未创建时 `observe(null)`；已改为轮询等根节点再挂观察器，并按实际的 20 个主题 ID 校验。

## 结论

**PASS。** v2.8.12 可以发布；本报告与 `PROJECT_INDEX.md` 的 v2.8.12 章节、`api/data/news.yaml` 的 v2.8.12 条目共同构成发布证据链。
