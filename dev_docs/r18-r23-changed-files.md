# R18–R23 文件变更清单

基线为 commit `6d3a700d`（R11–R17 提交后的 R18–R23 计划立项提交）。清单仅包含 R18–R23 代码、脚本与文档改动，不含 `artifacts/`、`dist/` 构建与验收产物。

## 修改文件（40）

| 文件路径 | 说明 |
|---|---|
| `.openbitfun/plans/r18-r23-roam-architecture-deepening.plan.md` | R18–R23 计划台账：回填阶段状态、复选框、预算审批记录、证据记录与变更记录 |
| `build-desktop-portable.ps1` | 打包脚本纳入并校验 Worker 独立入口等运行时资源 |
| `bun-backend/build-server.mjs` | 构建后端 `server.js` 与独立 Worker bundle（`worker-bridge.js`）及外部依赖清单 |
| `bun-backend/src/app-routes.ts` | 挂载远程准入、Worker 监督与插件新增路由，接入统一主体认证中间件 |
| `bun-backend/src/routes/chat-ws.ts` | WS 连接携带 principal 主体信息，会话消息支持路由至 Worker 代理 |
| `bun-backend/src/routes/chat/client-messages.ts` | `process` 模式 prompt 懒唤醒 Worker；远程主体 `principalAllowsWsMessage` 权限检查 |
| `bun-backend/src/routes/collab.ts` | 兼容代理会话缺少完整 `session.messages` 的读取路径 |
| `bun-backend/src/routes/plugins.ts` | 插件严格模式诊断与单插件热重载接口适配 |
| `bun-backend/src/routes/runtime.ts` | 统一入口增加 `runtime:read`/`runtime:write` scope 与 `LOOPBACK_ONLY` 控制、presence 读写接口 |
| `bun-backend/src/routes/sessions/context.ts` | 会话存在性与上下文查询兼容代理会话句柄 |
| `bun-backend/src/routes/sessions/register-runtime-controls.ts` | 统一控制命令按 Worker 模式转发至对应会话 Worker |
| `bun-backend/src/routes/sessions/register-session-read.ts` | 会话列表读取兼容代理会话镜像字段（修复 `/api/sessions` 500） |
| `bun-backend/src/routes/sessions/shared.ts` | 共享会话辅助逻辑兼容代理会话记录 |
| `bun-backend/src/server.ts` | 装配 `MAXMA_SESSION_WORKER_MODE`、principal 认证中间件与 WS 升级主体解析 |
| `bun-backend/src/services/plugin-health.ts` | 插件健康状态包含边界与权限诊断 |
| `bun-backend/src/services/plugin-registry.ts` | 插件原子热重载（失败保留旧实例）、严格模式与 staging 接入 |
| `bun-backend/src/services/runtime-entry.ts` | 统一入口 `RuntimeCommandEntry` 按模式分发进程内执行或 Worker RPC |
| `bun-backend/src/services/session-cleanup.ts` | 删除会话时级联终止 Worker 子进程、清理代理句柄与 presence |
| `bun-backend/src/services/session-runtime.ts` | 运行时会话查找与 Worker 模式会话恢复适配 |
| `bun-sidecar/package.json` | 补充 v1 插件 SDK 公开子路径导出配置 |
| `bun-sidecar/src/kernel/bridge/create-session.ts` | 会话创建时注入 `getSessionTimeline`（从当前分支 entries 还原完整对话） |
| `bun-sidecar/src/plugins/plugin-loader.ts` | 插件导入边界扫描、`MAXMA_PLUGIN_SDK_STRICT` 三态与单插件加载边界 |
| `bun-sidecar/src/plugins/plugin-registry.ts` | 公开 v1 注册面校验与原子 overlay 替换支持 |
| `bun-sidecar/src/runtime/graph-mode.ts` | `MAXMA_OBJECT_GRAPH` 默认改为 `on`（保留 `shadow`/`off` 回滚） |
| `bun-sidecar/src/session-bridge.ts` | 单会话 Worker 运行契约、跨 sessionId 拒绝、审批/工具 broker 路由适配 |
| `bun-sidecar/src/store/agent-store.ts` | 新增 `remote_devices` 哈希令牌表与索引、原地 schema 升级与事务支持 |
| `bun-sidecar/src/store/doc-store.ts` | `docs` 写入与 `syncDocumentObject` 同事务提交/回滚及旧文档懒回填 |
| `bun-sidecar/src/store/object-store.ts` | 对象图原子投影、tombstone 保护、`shadow` 对账统计 `getObjectGraphShadowStats` |
| `bun-sidecar/src/tools/canvas.ts` | `CanvasToolContext` 增加可选 `getSessionTimeline` 供会话检索使用 |
| `bun-sidecar/src/tools/object-search.ts` | `object_search` 支持 `kind="conversation"` 与完整时间线检索，默认 `kind` 兼容与 `off` 优雅降级 |
| `bun-sidecar/tests/object-store.test.ts` | 同步对象图默认 `on` 后的既有测试断言 |
| `desktop/electron-builder.config.cjs` | electron-builder 配置纳入新增运行时打包资源 |
| `desktop/electron/main.cjs` | `MAXMA_BUN_HOST` 环境透传，`process` 模式接入 Worker 池监督客户端 |
| `desktop/electron/preload.cjs` | 桌面预加载桥接参数同步调整 |
| `desktop/electron/runtime-supervisor.cjs` | 支持独立于 backend 的 Worker 池健康项注册、真实进程明细与聚合刷新 |
| `docs/contracts/agent-rpc.md` | 补充会话级 Worker 相关 RPC 与通信契约说明 |
| `scripts/verify-packaged-desktop-r16.mjs` | 打包 R16 回归脚本断言适配进程模式与最新插件行为 |
| `web/src/components/settings/SettingsMaintenanceSection.tsx` | 设置页挂载远程访问管理卡片 `RemoteAccessSection` |
| `web/src/components/workbench/WorkbenchHost.tsx` | 接线工作台活动对象与选中态 presence 上报与清理 |
| `web/src/lib/runtimeTransport.ts` | 新增 `RemoteRuntimeTransport`（六方法、WS 子协议 token、断线 `after`/`epoch` 回放、错误码透传）与 `useServerErrorCode` 选项 |

## 新增文件（58）

| 文件路径 | 说明 |
|---|---|
| `bun-backend/src/middleware/auth-principal.ts` | 统一主体认证（本机 loopback token 与远程设备 token 隔离）、scope 鉴权与审计记录 |
| `bun-backend/src/routes/remote-auth.ts` | 远程配对、设备列表与吊销路由 |
| `bun-backend/src/routes/workers.ts` | `/api/supervisor/workers` 真实 Worker 进程池明细与重启接口 |
| `bun-backend/src/services/public-admission.ts` | `MAXMA_REMOTE_ACCESS` 开关与 Host 白名单准入判定 |
| `bun-backend/src/services/remote-auth.ts` | 配对码生成/限流/单次兑换、SHA-256 哈希设备令牌签发/校验/吊销与 TTL |
| `bun-backend/src/services/session-worker-proxy.ts` | Backend 侧 Worker 代理桥：RPC 路由、状态镜像、空闲标记保留与懒唤醒 |
| `bun-backend/src/services/session-worker-runner.ts` | 会话级 Worker 进程池：独立子进程创建、请求关联、超时、并发上限 `WORKER_POOL_FULL` 与空闲回收 |
| `bun-backend/src/services/workbench-presence.ts` | 内存易失 presence 存储、TTL 过期清理与会话删除清理 |
| `bun-backend/tests/plugin-reload-r20.test.ts` | 插件严格模式三态与热重载路由测试 |
| `bun-backend/tests/remote-auth-r23.test.ts` | 远程配对/哈希落库/限流/scope/Host/审计安全负向测试 |
| `bun-backend/tests/session-list-proxy-r19.test.ts` | 代理会话在会话列表中的兼容行为单测 |
| `bun-backend/tests/session-worker-proxy-r19.test.ts` | Worker 代理桥路由与空闲标记保留单测 |
| `bun-backend/tests/session-worker-runner.test.ts` | Worker 池并发上限、超时、请求关联与空闲回收单测 |
| `bun-backend/tests/workbench-presence-r21.test.ts` | presence 接口、`session_state` 回执、TTL 过期与清理测试 |
| `bun-sidecar/src/contracts/context-presence.ts` | 工作台 presence 数据结构契约定义 |
| `bun-sidecar/src/plugin-sdk/v1/index.ts` | 公开 v1 SDK 子路径统一导出 |
| `bun-sidecar/src/plugin-sdk/v1/runtime.ts` | v1 SDK 运行时接口（含命名空间 `getSecret`/`setSecret`） |
| `bun-sidecar/src/plugin-sdk/v1/testing.ts` | `testPlugin` 测试辅助：在独立 registry 注册并执行插件工具 |
| `bun-sidecar/src/plugin-sdk/v1/types.ts` | 插件公开 v1 契约类型定义（工具、Pane、能力与上下文接口） |
| `bun-sidecar/src/plugins/plugin-boundary.ts` | 插件 import 静态边界检查（`PLUGIN_IMPORT_FORBIDDEN`）与 `off`/`shadow`/`on` 三态判定 |
| `bun-sidecar/src/plugins/plugin-security.ts` | POSIX/Windows ACL 目录权限校验与插件级加密 secrets 命名空间 |
| `bun-sidecar/src/plugins/plugin-staging.ts` | 热重载新版本先在隔离 sink 构建再原子替换的支撑模块 |
| `bun-sidecar/src/tools/conversation-search.ts` | 会话完整时间线关键词/游标检索，过滤 base64 大块与工具回显噪声 |
| `bun-sidecar/src/worker/state-snapshot.ts` | Worker 向 Backend 推送轻量 `session_state_mirror`（含运行标记、`messageCount` 等） |
| `bun-sidecar/src/worker/worker-local-rpc.ts` | Worker 内部本地 RPC 处理（含 `worker_ensure_session`、模型与面板命令恢复） |
| `bun-sidecar/src/worker/worker-scope.ts` | Worker 单会话作用域归属校验与跨会话访问拦截 |
| `bun-sidecar/tests/conversation-search-compaction.test.ts` | 压缩后完整分支时间线检索与既有工具行为兼容测试 |
| `bun-sidecar/tests/conversation-search.test.ts` | 会话检索命中、游标、跨会话隔离、base64 过滤与 `off` 降级测试 |
| `bun-sidecar/tests/object-graph-atomic.test.ts` | 对象图默认 `on`、同事务回滚、tombstone/隔离与 `off` 回滚测试 |
| `bun-sidecar/tests/plugin-boundary.test.ts` | 插件允许/拒绝 import 矩阵与 `strict` 默认值测试 |
| `bun-sidecar/tests/plugin-cli.test.ts` | `plugin new`/`check`/`reload` CLI 端到端测试 |
| `bun-sidecar/tests/plugin-hot-reload.test.ts` | 单插件热重载失败回滚与成功原子替换测试 |
| `bun-sidecar/tests/plugin-sdk-v1.test.ts` | 公开 v1 SDK 契约与 `testPlugin` 实测测试 |
| `bun-sidecar/tests/plugin-security.test.ts` | 目录权限、Windows ACL 解析与插件 secrets 隔离/无明文落库测试 |
| `bun-sidecar/tests/session-worker-bridge.test.ts` | Worker 归属拒绝、父进程失联退出、优雅 shutdown 与镜像构建测试 |
| `desktop/electron/worker-supervisor-client.cjs` | Electron Supervisor 经 loopback 对接真实 Worker 池并在可达性翻转时刷新健康状态 |
| `desktop/tests/worker-supervisor-client.test.mjs` | Worker 池客户端可达性翻转刷新与 401 token 重试测试 |
| `dev_docs/r18-r23-acceptance-evidence.md` | R18–R23 完整验收证据汇总文档（命令、退出码、计数、样本、A/B 与打包证据） |
| `dev_docs/r18-r23-changed-files.md` | R18–R23 新增与修改文件清单 |
| `docs/remote-access.md` | 远程访问部署说明：反代 TLS 示例、Host/Upgrade 透传、网络边界与安全责任说明 |
| `scripts/bench/_bench-harness.mjs` | 基准隔离环境、服务启动与测量辅助 |
| `scripts/bench/_electron-driver.cjs` | 真实 Electron 基准交互驱动脚本 |
| `scripts/bench/_electron-preload.cjs` | Electron 基准窗口预加载测量脚本 |
| `scripts/bench/baseline.local-r18.json` | R18 `inprocess` 三次基准中位数基线 |
| `scripts/bench/compare-bench.mjs` | A/B 对比脚本：10% 容忍判定与 Pane/patch 绝对上限，输出 Markdown/JSON |
| `scripts/bench/mutation-baseline.json` | R18 变异检出率只升不降锁定下限（45.8% / 70% / 56.7%） |
| `scripts/bench/mutation-check.mjs` | 变异测试运行器：覆盖 3 个核心模块并与锁定下限比对 |
| `scripts/bench/README.md` | 基准与变异检查命令、指标口径说明 |
| `scripts/bench/run-bench.mjs` | 基准运行器：输出结构完整 `BenchReport`，支持 `inprocess`/`process` 模式与多指标采集 |
| `scripts/plugin-cli.mjs` | 插件开发者 CLI：`new`、`check --json`、`reload` |
| `scripts/verify-conversation-search-r22.mjs` | R22 正式 ZIP 真模型长会话自检索与材料复用端到端验收脚本 |
| `scripts/verify-packaged-r23.mjs` | R23 正式 ZIP 局域网非回环准入、安全负向、WS 回放与吊销 15 项验收脚本 |
| `scripts/verify-session-worker-r19.mjs` | R19 `process` 模式 21 项专项 E2E 验收脚本 |
| `scripts/verify-shadow-r21.mjs` | R21 `shadow` 并发写对账脚本（输出 `checks`/`mismatches`） |
| `web/src/components/settings/RemoteAccessSection.tsx` | 设置页远程开关、配对码生成与设备吊销管理界面 |
| `web/src/lib/workbenchPresence.ts` | 前端 presence 节流上报、切换清理逻辑 |
| `web/tests/remoteRuntimeTransportR23.test.ts` | `RemoteRuntimeTransport` 六方法、错误码透传与 WS 断线回放测试 |
| `web/tests/workbenchPresence.test.ts` | 前端 presence 节流上报与清理测试 |

