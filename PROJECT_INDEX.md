# MaxmaHere 项目索引

> **本文件是项目唯一索引**。代码导航，不是历史记录；与代码/测试冲突时以代码为准并回来改本文。
> **维护约定**：改动触及目录结构、入口、契约、命令、版本或文档清单时，须在同一次改动里同步更新本文。
> 更新时间：2026-12-13（`version.py` = v2.8.12）。P0–P7 八轮优化已落地：主题引导/设置交互/审批假阴性/切页杀任务/审计原子写（P0）、流式渲染按帧合并与后端连接缓存（P1）、主题一致性与请求竞态（P2）、日志异步写/markdown 懒加载/文件树窗口化（P3）、首屏懒加载与轮次 memo（P4）、后端扫描缓存与工作台 memo（P5）、渲染收敛与审计异步落盘（P6）、七项缺陷修复与发布工程化（P7：扩展超时/冷会话复活单飞/收藏坏 YAML/kernel 事件诊断/长任务超时/workspace TOCTOU/CI+sha256/审计 JSONL）。2026-12-13 修通 CI 并按 8 条真实用户路径跑 P8，未发现产品 BLOCKER，发布 v2.8.11。随后在 `release/v2.8.12` 完成质量收口：W1 断线重连、W2 四档权限、W3 主题首帧、W4 工具可用性，详见文末 §v2.8.12。此前生成式 UI / 十套撞色主题 / 提示词分层 / 画布多选对齐等成果见 `docs/` 与 `dev_docs/`；发布形态与构建位置见 §打包与 `dev_docs/build-and-artifacts.md`。

## Jet Hub store 结构(stores/jetHub)

`web/src/stores/jetHub.ts` 1333 -> 93 行,按主题拆到 `stores/jetHub/`。

| 模块 | 行数 | 内容 |
| --- | --- | --- |
| `jetHub.ts` | 93 | 门面:类型 re-export + initializer 装配 + `useJetHubStore` |
| `jetHub/types.ts` | 257 | 21 个类型 + `EMPTY_STATUS` + `LOGIN_CAPABLE_PROVIDERS` + `JetHubData` + `Set`/`Get` |
| `jetHub/context.ts` | 184 | `JET_HUB_INITIAL_DATA` + `run` / `refresh` / `loadProviders` / `refreshChatModels` + `JetHubContext` |
| `jetHub/core.ts` | 335 | 渠道/模型/排序/账号,29 个动作 |
| `jetHub/session.ts` | 252 | 登录会话 + 徽标轮询,14 个动作 |
| `jetHub/data.ts` | 355 | 用量/网关/积分/备份/opencode/签到/Cline/新人任务,21 个动作 |

## 为什么不是纯搬家

`jetHubInitializer` 是一个 1037 行的闭包,**无法原样搬**。拆法是把每个主题的动作变成
`create*Actions(ctx)` 工厂,工厂顶部 `const { set, get, run, refresh, refreshChatModels } = ctx`
之后,**动作体与拆分前逐字相同**。所以这次的改动是「每个动作过一道工厂封装」,不是搬家。

装配顺序有依赖:`context` 先建(其余组都用它的 `run` / `refresh`),再 `core` / `session` / `data`(三组互不依赖)。
`createContextActions` 的返回值要同时 spread 进 store 和 `ctx`——只解构进 `ctx` 会丢掉动作。

## 两条纪律

1. **闭包可变状态只允许一份。** `loginSeq` / `settleResolve` / `settlePromise`(登录世代号与终态信号)与
   `badgeTimer`(60 秒轮询定时器)是 store 里唯一持有闭包状态的两组,因此放在同一个 `session.ts`,
   **不导出、不另存副本**。拆成「状态模块 + 动作模块」会让类型系统看不见的缺陷上线:
   取消登录后轮询还在跑、上一个登录会话的信号永远等不到。
2. **`run` / `refresh` 单列在 `context.ts`。** 它们被 70 个动作里的绝大多数调用。放进任何一组
   都会让另两组反向依赖那一组的内部实现。
## MCP 路由结构(routes/mcp)

`bun-backend/src/routes/mcp.ts` 936 -> 58 行,按职责拆到 `routes/mcp/`。

| 模块 | 职责 |
| --- | --- |
| `mcp.ts` | 门面:re-export,`createMcpRoutes` / `loadRaw` 等路径不变 |
| `mcp/store.ts` | yaml 读写 + `findEntry` / `reloadView` |
| `mcp/validate.ts` | 422 字段校验(Pydantic v2 lax)+ transport 级 400 构建 |
| `mcp/probe.ts` | `collectMcpTools` + `fetchRegistry` + `McpDeps` + `SMITHERY_REGISTRY_URL` |
| `mcp/oauth-routes.ts` | OAuth 5 端点;`fail` / `readBody` 由 `routes.ts` 传入 |
| `mcp/routes.ts` | 其余 13 端点 + `fail` / `readBody` 两个共用出口 |

约定:
- `mcp/oauth-routes.ts` 与既有的 `mcp-oauth.ts` 分工:后者是 OAuth 底层(pending state / code 交换 / token 存取),前者只有路由编解码。命名刻意不同。
- `fail` / `readBody` 是全部路由共用的错误出口与请求体读取,**只许有一份**。改动时改 `mcp/routes.ts`,不要在每个域文件里各写一份——两份会各自漂。
- `SMITHERY_REGISTRY_URL` 在 `mcp/probe.ts`:registry 与 oauth 共用同一个上游地址。
## Provider 路由结构(routes/providers)

`bun-backend/src/routes/providers.ts` 918 -> 53 行,按职责拆到 `routes/providers/`。

| 模块 | 职责 |
| --- | --- |
| `providers.ts` | 门面:只做 re-export,14 个导出路径全部不变 |
| `providers/store.ts` | `providersCache`(3s TTL)+ `load/save/find/public` + 凭据加解密 + `migratePlaintextKeysToEncrypted` |
| `providers/url-policy.ts` | `validateProviderBaseUrl`——独立公共契约,`hardware.ts` 也直接用 |
| `providers/validate.ts` | `validateCreate` / `validateUpdate` + 全部 coerce* 与 Pydantic 错误形状 |
| `providers/probe.ts` | `httpGetModels` + `readJsonBody` / `jsonError` / `validateTestBody` |
| `providers/routes.ts` | 13 个 HTTP 端点 + `corruptResponse` |

约定:
- `providersCache` 必须与 `loadProviders`/`saveProviders` 同文件。拆成「缓存模块 + 读写模块」会造出第二份缓存,线上表现为「改完 provider 列表 3 秒内看不到」。只导出函数,不导出缓存变量。
- `validate.ts` 不再往下切:`validateCreate` 与 `validateUpdate` 共用全部 coerce* 与错误构造函数,切开会把「一个字段的校验规则」变成改两个文件。
- 服务层(`services/{opencode-zen,kilo-free,magpie,cowork-model}.ts`)一律从 `routes/providers/store` 取存储函数,**不要**从 `routes/providers` 门面取——后者会重新造出「路由 ↔ 服务」循环依赖。
- 端点注册顺序:`/api/providers/test`、`/discover-models`、`/encrypt-keys` 必须先于 `/:providerId`,否则参数路由抢匹配。
## 引擎桥结构(kernel)

`bun-sidecar/src/kernel/bridge-pi.ts` 1263 -> 571 行,36 个 RPC 按主题拆到 `kernel/bridge/`。
分发器仍是 `handlePiSessionRpc` 里的 if 链,每个分支一行调用 `rpcX(ctx)`——**纯搬家**,没有改成表驱动。

| 模块 | 职责 |
| --- | --- |
| `bridge-pi.ts` | 门面:类型 re-export + `subscribePiSession` + `handlePiCreateSession` + 分发器 |
| `bridge/shared.ts` | `PiSessionRecord` / `PiBridgeIo` / `PiBridgeDeps` / `RpcContext` + `readDottedPath` / `buildNestedOverride` |
| `bridge/permission-write.ts` | `writePermissionMode`——权限档位唯一写入点,`set_auto_approve` 与 `set_permission_mode` 共用 |
| `bridge/session-lifecycle.ts` | prompt / steer / cancel / destroy_session / get_health / get_session_state |
| `bridge/interaction.ts` | user_response / extension_ui_response / set_auto_approve / reload_mcp_for_session |
| `bridge/settings-permission.ts` | get_settings / set_settings / set_permission_mode |
| `bridge/plan-goal.ts` | checkpoint_action / set_plan_mode / plan_action / goal_action / get_goal_state |
| `bridge/session-tree.ts` | undo / get_tree / navigate_tree / fork_session |
| `bridge/context-export.ts` | 压缩/上下文/消息/导出/会话名/模板/统计 |

约定:
- 类型放 `shared.ts` 而不是 `bridge-pi.ts`,是为了打断 `bridge-pi -> bridge/x -> bridge-pi` 类型环。
- 文件名不能叫 `bridge/types.ts`——`scripts/check-core-coverage.sh` 按 basename 分类,会与 `kernel/types.ts`(EXCLUDED 纯类型)撞名。
- 新方法加在对应主题文件里,`handlePiSessionRpc` 里加一行 `if (method === "x") { return rpcX(ctx); }`。
- `RpcContext` 带 `method` 字段:`steer` 与 `follow_up` 共用 `rpcSteer`,靠它区分。
- `permission-mode-contract.test.ts` 与 `slash-passthrough.test.ts` 扫的是整个 bridge 层/chat 层目录,不再钉单个文件。
## 后端对话 WS 结构

`routes/chat-ws.ts` 曾是 1431 行，现已拆为 `routes/chat/` 五个模块。
`chat-ws.ts` 只剩门面：`ChatWsHub` / `WsData` / `KernelRpcResult` 三个契约类型
加 re-export，`server.ts` 与 4 个测试文件的 import 路径不变。

| 模块 | 行数 | 职责 |
| --- | --- | --- |
| `routes/chat-ws.ts` | ~123 | 门面：契约类型 + re-export |
| `routes/chat/kernel-events.ts` | ~622 | `onKernelEvent` → `processKernelEvent` → `finishTurn` |
| `routes/chat/client-messages.ts` | ~594 | 白名单分发 + 16 分支 + chat 起轮 |
| `routes/chat/turn-state.ts` | ~164 | 回合/简报/复核状态 + 事件串行链 |
| `routes/chat/ws-registry.ts` | ~129 | 连接注册表 + 每会话限流 |
| `routes/chat/turn-watchdog.ts` | ~71 | 30 分钟硬超时看门狗 |

与前端的同一套纪律：**状态与操作它的函数同文件**。`turnStates` / `wsBuckets` /
`turnWatchdogTimer` 都不导出 Map 本身，只导出访问器——拆成「状态模块 + 操作模块」
会造出第二份 Map，线上表现为「cancel 收不到正在跑的轮次」，类型系统看不见。

依赖方向单向：`turn-state` ← `kernel-events`/`ws-registry`/`turn-watchdog` ←
`client-messages` ← `chat-ws`。

`forwardLlmUsage`（37 行）没有独立成文件：它只被 `processKernelEvent` 的
`llm_usage` 分支调用，单独成文件只会增加跳转。

## 聊天事件层结构

`hooks/useChat.ts` 曾是 2618 行巨型文件，现已按**事件作用域**拆开：

| 模块 | 行数 | 职责 |
| --- | --- | --- |
| `hooks/useChat.ts` | ~683 | 门面：hook 组装、send 系列、公开 re-export |
| `hooks/chat/eventRegistry.ts` | ~115 | `SERVER_EVENT_HANDLER_TYPES` 编译期登记表 |
| `hooks/chat/turnStore.ts` | ~374 | turns 缓存、800ms 防抖持久化、后端校准 |
| `hooks/chat/sessionConnection.ts` | ~345 | WS 连接、心跳、指数退避重连 |
| `hooks/chat/sessionEvents.ts` | ~542 | 会话级事件（不依赖 currentTurn） |
| `hooks/chat/turnEvents.ts` | ~711 | 回合级事件（作用于 currentTurn） |
| `hooks/chat/recap.ts` | ~96 | 闲置回顾调度 |

三条纪律：

1. **会话级必须在 `currentTurn` 守卫之前**。心跳/用量/目标/档位/队列/扩展 UI/
   记忆回执在空闲时也要生效，放进回合级 switch 会被提前 return 吞掉
   （R-005 心跳误判就是这么来的）。`handleSessionEvent` 返回 boolean 表达
   「已消费」。
2. **状态与操作它的函数同文件**。`turnsCache`/`_persistTimers` 是模块级单例，
   拆成「状态模块 + 操作模块」会造出两份缓存（表现为切会话丢历史，类型系统看不见）。
3. **依赖方向单向**：`turnStore` ← `sessionEvents`/`turnEvents` ← `useChat` ←
   `sessionConnection`（事件以 `onEvent` 注入，连接层不认识事件语义）。

`done` 事件在两处都有分支，是设计使然：会话级部分（同步 contextUsage、清流式状态）
在 `currentTurn` 为 null 时也要跑；回合级部分负责落库、清失败轮索引、调度回顾。

## 死代码口径

「导出但全仓零引用」即死代码，直接删；不留 `@deprecated` 别名、不留空文件、不留
「将来可能要用」的占位。判断依据是**全仓**（含 tests/scripts/desktop），不是单目录。

两个易漏的引用形态，扫描时必须算作「活」：

| 形态 | 例子 |
| --- | --- |
| 展开 | `[...SUBAGENT_TOOL_NAMES]` |
| 内联类型导入 | `import('./model-fallback').ModelFallbackEvent`（联合类型的一支） |

删导出后要顺手清掉它独占的 import / 常量（`prefer-const` 也会因此报错）。

## 入口

- [README](README.md) — 用户视角的上手
- [docs/00-当前架构.md](docs/00-当前架构.md) — 架构唯一总览
- [docs/security-contract.md](docs/security-contract.md) — 安全边界（改动必读）

## 工作区布局

`D:/Maxma/` 是工作区根；根仓库只跟踪 `.gitignore` / `.gitmodules` / `MaxmaHere`（后者自带独立 `.git`）。2026-11-07 清理后根目录只保留：

| 路径 | 定位 | 与本项目关系 |
| --- | --- | --- |
| `MaxmaHere/` | 主项目，本索引覆盖对象 | — |
| `dist/web-portable/` | Web 便携包构建产物 | `build-portable.bat` 的输出，不进版本控制 |
| `QQ-agent/` | 独立 QQ 机器人项目（自带 `.git`） | 无关，勿改 |
| `data/` | Qzone 运行数据 | 无关，勿改 |

约定：根目录不堆放一次性脚本、审计产物、探查目录或配置备份；可复用验证脚本放 `scripts/`。

## 运行链路

```text
web/src/main.tsx
  -> web/src/hooks/useChat.ts
  -> bun-backend/src/routes/chat-ws.ts（WS 分发 + 回合富化）
  -> bun-backend/src/server.ts callKernelRpc（in-process）
  -> bun-sidecar/src/kernel/bridge-pi.ts
  -> pi AgentSession
```

辅入口：`web/src/quick-chat/main.tsx` — 独立挂载的轻量聊天页，与主应用共享 zustand store、主题（Solid Glass）与后端 API。

生成式 UI 链路：模型回复里的 ` ```openui ` 围栏 → `web/src/genui/ChatGenUiBlock.tsx` 切段 → 文本段走 `StickerRichText`、围栏段走 `<Renderer library={genUiLibrary} toolProvider={genUiToolProvider}>`；`Query(...)` 由运行时直调 Maxma 只读端点（不回到模型），按钮动作经 `actionHandler.ts` 白名单分发。
插件链路：`web/src/views/JetHubView.tsx` → `POST /api/jet-hub` → `plugins/dsh/http-bridge.ts` → 插件 jet-hub-rpc 分派器 → `pi-bridge`/`pi-providers` → `pi ModelRuntime.registerProvider`。

## 目录

| 目录 | 入口 | 责任 |
| --- | --- | --- |
| `web/` | `src/main.tsx`、`src/quick-chat/main.tsx` | React 19 应用（Vite 6 + Tailwind 4 + shadcn/base-nova + Solid Glass）、react-router、zustand、REST/WS、主题、工具结果渲染 |
| `bun-backend/` | `src/server.ts`（539 行，进程骨架）+ `src/app-routes.ts`（226 行，44 个路由挂载）+ `src/http-static.ts`（110 行，静态与 SPA fallback） | Hono 后端：鉴权/限流/CORS、REST 路由、chat WS、kernel 装配、静态托管 |
| `bun-backend/src/plugins/` | `registry.ts`、`dsh/index.ts` | 插件注册表与 DSH 宿主 |
| `bun-sidecar/` | `src/kernel/bridge-pi.ts` | pi 引擎桥：会话、模型、工具、MCP、审批、计划、目标、检查点、事件映射 |
| `desktop/` | `electron/main.cjs`、`electron-builder.config.cjs` | Electron 桌面壳（仅打包形态） |
| `desktop/electron/` | `browser-view.cjs`、`browser-cdp.cjs`、`browser-agent-server.cjs`、`browser-net-policy.cjs`、`browser-downloads.cjs` | 多页签内置 `WebContentsView`（最多 8 个，独立 CDP/共享隔离会话）；Chromium CDP 无障碍快照 + 原生鼠标/键盘/拖拽/文件上传/坐标点击；Agent loopback 端点（secret + 动作白名单 + request_id 去重，含 tabs/close_tab/downloads）；下载固定落盘 `<data>/downloads`（文件名清洗、512 MiB 上限）；可选网络 allowlist（默认 all，域名/子域/IP，主请求+子资源拦截） |
| `config/` | — | 内置模板与人设/规则/贴纸数据 |
| `build/` | `build-server.bat` | 后端 bundle 与便携冒烟 |
| `api/data/` | — | 运行时数据目录（历史路径名保留） |
| `version.py` | — | 版本号单一数据源（后端经 `app-version.ts` 读取） |

## 引擎接缝

`bun-sidecar/src/kernel/pi-contract.ts` = Maxma 向引擎借用名字的单一数据源（导出符号、事件名、工具、ThinkingLevel、provider api、settings 点路径、RPC 方法名、未产出事件登记表）。新增对引擎名字的依赖必须先在此登记。

校验：`tests/pi-contract.test.ts`（对账已安装引擎包）、`tests/engine-boundary.test.ts`（边界纪律 + 事件生产者双向对账 + 两 workspace 版本与两把锁一致）、`tests/contract-snapshot.test.ts`（只锁我方映射不回归，测不到上游改名）。

## 前端

- 路由 `src/router.tsx`（`FeatureGate` 能力守卫 → `FeatureUnavailableView`）
- API `src/api/index.ts`（框架无关，原样沿用）；WS 生命周期 `src/hooks/useChat.ts`；斜杠命令在 `components/chat/ChatInput.tsx`
- zustand `src/stores/`：session / chat / memory / provider / persona / capabilities / plugin / jetHub / activity / metrics / health / onboarding / workbench / sidebar / collab / tools
- 类型 `src/types/`（原样沿用；设计画布模型见 `types/designCanvas.ts`）
- 组件分组：`components/chat/`（对话核心与会话 tab）、`layout/`（AppShell/Sidebar/SessionDrawer；左侧全局路由）、`workbench/`（`WorkbenchHost` + `panes.ts` 注册表（含分组、说明、图标与懒加载器）+ `paneProps.ts` 统一上下文 + `WorkbenchPaneShell` 保活/错误边界 + 推理/任务/画布/文件/变更/命令/浏览器 Pane；工作台顶部只保留单主标签 + `+`，面板库按「对话/设计/工作区/网页」分组展开；`workbench/design/` 为 Konva 设计画布：`DesignCanvasPane`、`CanvasStage`、`CanvasLayers`、`CanvasInspector`、`CanvasCardsDrawer`、`canvasModel`、`designCanvasStorage`、`useDesignCanvas`、`useDesignImages`、`canvasSelection`（多选/分组纯函数）、`CanvasElementNode`、`CanvasSidePanel`、`canvasAgentOperations`、`designCanvasAgentBridge`；文件树纯函数 `fileTreeModel.ts`、文件面板纯函数 `workspaceFiles.ts`（路径拼接/预览构造/冲突识别）+ 受控工具条 `FilesToolbar.tsx`、任务投影 `tasksModel.ts`、CodeMirror `FileEditor.tsx`、截图标注 `ScreenshotAnnotator.tsx`）、`common/`（Markdown/贴纸/错误边界/确认框/媒体查看器）、`ui/`（shadcn + Solid Glass）、`tools/_shared/`（工具中文名）
- 生成式 UI `src/genui/`（详见 §生成式 UI）：`library.tsx`（组件/动作白名单 + `genUiSystemPrompt`）、`ChatGenUiBlock.tsx`（围栏切分 + 渲染）、`actionHandler.ts`（动作白名单与写入确认门）、`dataSources.ts`（Query 工具面）、`ChartView.tsx` + `chartGeometry.ts`（图表与纯几何）
- 页面 `src/views/`：对话（Chat / Share）、记忆角色（Memory / Soul / User）、配置（Providers / Mcp / Settings / Appearance / Privacy / MaxmaBlocker / Capabilities）、扩展（PluginList / PluginDetail / JetHub / Extension / Rules / Collab）、信息（News / Activity / Metrics / Help / Evolution）、流程（Onboarding / FeatureUnavailable / NotFound）；验证页 `GenUiSpikeView`（`/genui-spike`，非产品功能）
- 样式分四层，顺序在 `index.css` 的 `@import` 里，**不可调换**：
  1. `src/solid-glass.css` — 材质基座：颜色、三层玻璃、圆角、动效（light/dark 两态）
  2. `src/theme-palettes.css` — **十套家族** × 浅/深共 20 组语义 token，只覆盖颜色不改材质
  3. `src/night-desk.css` — 无条件覆盖层：把纸面材质盖在玻璃上，只留浮层是玻璃
  4. `src/liquid-glass.css` — 可选材质层，仅在 `<html data-material="liquid">` 时命中
- 材质与主题正交：主题（`lib/theme.ts`）只管颜色，材质（`lib/material.ts`，paper/liquid）管表面怎么画。任何配色可配任意材质。默认 paper **不写 `data-material`**，液态样式一条不命中。
- 动效：只用 Solid Glass 时长/缓动；`prefers-reduced-motion` 全局降级。Inspira 装饰件与页面转场已下线
- CSS 守卫（改动样式必跑）：`web/scripts/check-css-weight.mjs`（玻璃层数上限 10，**当前 10/10 已满**）、`scripts/check-chroma.mjs`（强调色 OKLCH chroma ≤ 0.22，含 `--clash`；2026-12 因用户点名的 #E6397C 0.213 上调）、`scripts/check-no-purple.mjs`（禁 270°–325° 色相；灰阶要 oklch chroma ≥0.02 / HSL 饱和度 ≥10% 才判，藤紫家族块是唯一豁免）、`scripts/check-contrast.mjs`（WCAG **218 项**，主题清单从 CSS 现算；除主/次文字、按钮、链接外，新增 `link vs sidebar`（侧栏当前项吃 `--link`）与 `clash-fill-fg vs fill`（青柠这类只做填充的强调色））
- **主色只做填充（硬分工，有锁）**：`--primary` 是填充色（按钮、选中底、指示点），`--link` 是可读强调色（正文/图标/边框/焦点）。代码层禁止 `text-primary` / `border-primary` / `ring-primary` / `outline-primary`，由 `scripts/check-accent-text.mjs` 拦截（2026-12 把 35 处 `text-primary` 迁到 `text-link` 之后加的锁，已用反例验证会红）。
- **强调色的两处可读性出口**：① 侧栏当前项的**文字**用 `--link`（守卫钉死 ≥4.5:1，含侧栏合成底色），不用 `--primary`——Everforest 浅态的 `--primary` 只有 2.72:1，是按钮色不是文字色；② 空态那句 `.nd-eyebrow-accent` 同样走 `--link`。基础 `.nd-eyebrow` 有 58 处（角色名、分组名），不整体染色。
- **`--clash-fill` / `--clash-fill-foreground`**：给「只能做填充」的高饱和色（当前只有藤紫家族的青柠 `#91C53A`）单独一组 token。判据是压在它上面的字，而不是它跟纸面的对比：青柠在浅纸上做文字 1.8:1，做填充配墨字 8.3:1。使用点：侧栏当前项 2px 竖线、`.nd-badge-clash` 徽章底色；未定义 `--clash-fill` 的主题自动回落 `--clash`。、`scripts/check-hardcoded-colors.mjs`、`scripts/check-accent-text.mjs`（主色只能做填充）。后四个扫 `web/src` 下**全部** CSS，新样式表自动纳入
- **中性阶梯规则（五套家族共用一条）**：每套主题的纸面/面板/卡片/边框/侧栏只用**一个中性色相**——Flexoki 92°、Everforest 95°/227°、Primrose 50°/40°、Sakura 350°、Kanagawa 95°/257°、甜酷 350°、深海 248°、藤紫 140°、蔚蓝 232°、茶花 35°；表面 chroma ≤0.034（Kanagawa 浅态最黄的上限），结构线（`glass-edge`/`hover`/`field-edge`/`mark-*`/`sidebar*`）跟同一色相且 chroma 不超过表面量级。冷色玻璃线配暖纸面是历史上最刺眼的一处（Everforest 浅态曾用 237°、Kanagawa 浅态用 257°），已全部归一。语义色（绿/红/青/橘）不在此列，它们是撞色与状态色，别拿中性规则去压。
  改任一主题的底色时，`--background` 与表面 L 要拉开 ≥0.02（浅态表面更暗、深态更亮），否则卡片和纸面糊成一片。对比度与 chroma 只由守卫兜底，肉眼协调靠这条规则。

### 液态玻璃材质的三条硬约束（改 `liquid-glass.css` 前必读）

1. **玻璃层数额度已用满（10/10）**。`check-css-weight.mjs` 按**声明条数**计数，看不到层叠、也看不到 `data-material` 是否生效。要让浮层更湿，必须**改已有的 `backdrop-filter` 值**（或改变量 `--glass-blur` / `--glass-blur-control` / `--nd-float-blur` / `--nd-popover-blur`），不能新增声明。再加浮层前先合并既有声明。
2. **极光基底靠覆盖 `--light-1/2/3`，不要新建元素**。`solid-glass.css` 的 `body` 背景光读的就是这三个变量，`night-desk.css` 用 `background-image: none !important` 关掉了它，液态层再打开。曾试过 `body::before` + `z-index: -1`：body 自身有实色背景，负 z-index 的伪元素被整片盖住，完全不可见。
3. **`background-size` / `background-position` 不能与 gradient 的 `at X% Y%` 叠加**。两者相乘会把光团挤出画布——实测只有左上角一个能看见，其余消失（像素差分证实差异只集中在 3 个格子）。让 gradient 自己定位，尺寸用 `vmax`（`background-attachment: fixed` 下按视口解析，写死 `rem` 在大屏上偏小）。

**已知风险**：液态材质的呼吸动画在 `body` 上用了 `filter`，会创建包含块。当前没有 `position: fixed` 子元素挂在 `body` 下，故无影响；若将来有组件直接挂在 `body` 下用 `fixed`，需复查这条。

### 新增五套家族的出身色（用户点名，别随手改）

一对颜色 = 一套家族：一个做强调（`--primary` / `--clash`），一个做地面（`--background` / 深态主色）。

| 家族 | 色对 | 落地方式 |
| --- | --- | --- |
| 甜酷 Sweet Cool | `#E6397C` + `#1A1A1D` | 浅态：粉纸地面 + 墨黑主色 + `#E6397C` 撞位（压到 L0.50，5.56:1）；深态：`#1A1A1D` 地面 + 粉主色（L0.66，上墨字 5.0:1） |
| 深海 Deep Sea | `#122E8A` + `#F5EFEA` | 浅态 `#F5EFEA` 地面 + `#122E8A` 主色（白字 11.8:1）；深态藏青地面 + L0.64 同色相主色 |
| 藤紫 / 钛啡绿 | `#91C53A` + `#5E55A2` | 浅态紫主色 `#5E55A2`（5.6:1）+ 橄榄撞位；深态青柠主色 `#91C53A`（8.3:1）+ 提亮紫撞位 |
| 蔚蓝 Azure | `#91CFD5` + `#113056` | 浅态 `#113056` 主色（白字 13.3:1）+ 深青撞位；深态 `#113056` 地面 + `#91CFD5` 主色（7.7:1） |
| 茶花 Camellia | `#E72D48` + `#F1DDDF` | 浅态 `#F1DDDF` 地面 + 压深红 `#B00727` 主色（原色在粉白上只有 3.3:1）；深态原色 `#E72D48` 做主色 |

注意：**用户给的原色不等于直接写进 token**。凡是对比度不到 4.5:1 的场合，都保留色相、只调 L（甜酷粉 L0.62→0.50、茶花红 →`#B00727`、藤紫浅态撞位用橄榄深色），值都记在上表，别改回原值再把守卫调松。

### 运行环境自适配（2026-12 用户反馈后的三条硬规则）

1. **打包资源根要自己认布局，不能只信环境变量**。`bun-backend/src/app-paths.ts` 与
   `bun-sidecar/src/kernel/project-paths.ts` 都先看 `server.js` 旁边有没有 `portable.flag`
   或 `web/dist/index.html`；有就用自己，没有才退回开发布局。启动器导出的
   `MAXMA_BUNDLE_DIR` 仍优先，但**不再是唯一正确来源**——用户绕过 `MaxmaHere.bat`
   直接跑 `server.js` 时，旧实现会把根指到包的上一层，症状是「技能读不到 / 生成式 UI
   不可用 / 页面 404」。判据有单测：`bun-backend/tests/app-paths-packaged.test.ts`。
2. **没有 bash 的机器必须换工具，不是加工具**。诊断开关 `MAXMA_SHELL_FORCE=none|bash`
   （只改本进程判定，不动系统环境）可在任何机器复现/排除降级路径；真实状态可在
   `/api/capabilities` 的 `shell` 块读到（`forced` / `bash.ok` / `fallbackActive`）。
   缺 bash 时给用户**两条一键路径**（不替用户装，安装器要 UAC）：启动自检打印
   `winget install --id Git.Git -e --source winget` 与官方下载页；设置 → 维护 →「命令执行环境」
   同样给「安装 Git for Windows」与「复制 winget 命令」两个按钮，并显示当前 bash 路径/回退状态。
   注意 `shell-health.probeBash` 与会话装配必须共用同一判定，否则会出现“状态显示无 bash、
   实际会话仍有 bash”的分叉（2026-12-11 实测踩到过）。`bun-sidecar/src/kernel/shell-availability.ts`
   先找 Git for Windows 的常见安装位置并补进 PATH；真没有 bash 且 PowerShell 可用时，
   由 `bridge-pi.ts` 用 `planFallbackTools()` **把 bash 从白名单剔除**再追加 `powershell`
   （只加不删等于没修：模型会一直撞同一个错，每次失败都留一条 tool error）。白名单是
   pi 的精确名匹配，所以必须带上 `customTools` 的名字，否则记忆/办公/画布工具会被静默剔除。
3. **Agent 的工作目录由用户指定**。设置键 `workspace.root`（登记表里 `consumer: "maxma"`）
   由 `services/agent-workspace.ts` 统一并进 `create_session` 的 `cwd` 与 `allowed_roots`；
   空值 = 应用自身目录。UI 在「设置 → 工作 → 工作区」，对**新会话**生效。
   **`create_session` 有三个入口**（REST `/api/sessions`、WS 分发 `server.ts`、路由内 `callRpc`），
   必须在分发器里统一注入（`withAgentWorkspaceDefaults`）——只在 REST 里注入，UI 新建的会话
   仍会在应用 data 目录里干活（2026-12-11 真机实测踩到过）。显式 `cwd` 优先，别覆盖 Cowork 的任务目录。

### 撞色（clash）：二十套主题各自算出的「注意力色」

主色相 + 162° 取撞色相，避开 270°–325° 紫禁区；贴边时退到 ±150 / ±140 / ±120。
chroma 默认 **0.112**（上限 0.22；甜酷取用户给的 #E6397C，实测 0.19–0.21；藤紫/蔚蓝按柔和度收到 0.06–0.12），亮度按背景反推（浅态 L≈0.42–0.50、深态 L≈0.75–0.78）。

| 主题 | 主色相 | 撞色相 | 撞色 |
| --- | --- | --- | --- |
| Flexoki 暖纸 | 187° 青 | 349° | 品红 |
| Everforest 苔原 | 118° 绿 | 358° / 6° | 玫瑰 |
| Primrose 蜜桃 | 8° 粉 | 170° | 青绿 |
| Sakura 樱花 | 1° / 351° 品红 | 163° / 153° | 青绿 |
| Kanagawa 墨浪 | 262° 蓝 | 64° / 66° | 橘 |
| 甜酷 Sweet Cool | 1° 品红 / 350° 墨 | 358° | 深玫瑰（浅态主色是炭黑，粉退到撞位） |
| 深海 Deep Sea | 249° 蓝 | 51° | 琥珀 |
| 藤紫 Wisteria | **296° 紫（唯一豁免）** | 98° | 灰绿；浅态主按钮直接是青柠 `#91C53A` 填充 + 墨字 |
| 蔚蓝 Azure | 250° 蓝 | 212° | 清水蓝（同族双蓝） |
| 茶花 Camellia | 21° 红 | 183° | 青 |

**三条约束（改撞色前必读）**：

1. **只做小面积**。徽章、状态点、当前项竖线、图表第二系列、未读计数——不做大面积主色。理由与 night-desk 文件头那条「玻璃遍铺没有层级」相同：大面积撞色会与主色互相削弱，层级失焦。
2. **`--status-interrupted` 已与 `--clash` 合并**（`var(--clash, <原固定值>)`）。「需要注意」在界面上只有一种颜色，且跟着主题走。**不要**再给某套主题单独定义 status-interrupted——改 `--clash` 一处即可。
3. **渐变只在两个小面积上用**。`solid-glass.css` 的 `--grad-a`（`#74A5FF`→`#CEFF7E`）、`--grad-b`（`#FF768D`→`#AEFFF8`）不随主题变，取用户给的原值（渐变只做 1px 描边/2px 眉线，不做大面积，故不走 chroma 守卫）：`--grad-a` 只给 `.nd-mark`（侧栏品牌标记的 1px 描边，内层铺纸色只填 padding-box），`--grad-b` 只给 `.nd-eyebrow::before`（空态标题前的 18px 眉线）。大面积渐变会与纸面/玻璃抢层级，属于同一条「小面积」约束。
4. **`--syn-number` 必须与撞色无关**。它原本指向 `--status-interrupted`，合并后会让代码数字跟着撞色变（Flexoki 的代码数字变品红）。现已删掉主题层那 10 处覆写，回落到 `solid-glass.css` base 层自己的语法色（浅 `oklch(0.55 0.105 60)`、深 `oklch(0.80 0.12 80)`）。语法色属于代码配色，不属于「注意力」。

**工具类**（`night-desk.css`）：`nd-clash` / `nd-clash-bg` / `nd-badge-clash` / `nd-dot-clash` / `nd-rule-clash` / `nd-progress-clash`。全部带 `var(--clash, var(--primary))` 兜底，未定义撞色时回落主色，不会失效。

**为什么色值是算出来的而不是挑的**：Kanagawa 官方橙色（`#CC6D00` / `#E98A00` / `#FFA066`）chroma 全部 0.135–0.163，超过 0.12 上限，一个都不能用。所有撞色都按「守卫上限内 + WCAG AA 对比度」反推。

- Jet Hub 客户端工具：`src/utils/jetHub/`

## 生成式 UI（`web/src/genui/`）

模型直接生成界面，而不只是文字。**零协议改动**：聊天流照旧把助手回复当纯文本传，约定模型把 OpenUI Lang 写在 ` ```openui ` 围栏里，前端按围栏切分。没有围栏时行为与过去完全一致（整段走 Markdown），回归面为零。

| 模块 | 行数 | 责任 |
| --- | --- | --- |
| `library.tsx` | 511 | 组件/动作白名单 + `library.prompt()` 生成的 `genUiSystemPrompt`。**安全前提**：模型只能从那几个组件里挑，props 落在 Zod schema 内，不存在「写任意 HTML/React 再执行」 |
| `ChatGenUiBlock.tsx` | 138 | 围栏切分（`splitGenUiSegments`）+ 混合渲染；流式未闭合围栏交给 `Renderer.isStreaming` 增量解析 |
| `actionHandler.ts` | 139 | 动作白名单：`CopyText` / `Notify` / `SendToChat` / `RequestWrite` / `@ToAssistant`；`@OpenUrl` **只提示不跳转** |
| `dataSources.ts` | 195 | `Query` 工具面：`activity_stats` / `activity_recent` / `provider_list` / `llm_usage`。**只读、只有这 4 个**，参数逐个 clamp |
| `ChartView.tsx` + `chartGeometry.ts` | 153 + 244 | 柱状/折线图；坐标是纯函数（可单测），组件只负责画 |

组件清单（`components`）：`Stack` / `Title` / `Metric` / `Table` / `BarChart` / `LineChart` / `List` / `ActionButton` / `Button`（同义名）/ `ChoiceGroup`。

**Query 是这套方案真正的卖点**：模型只写连线，刷新/筛选由运行时直连本机端点，**生成一次 UI 之后不再烧 token**（实测刷新 uptime 18.68s→35.31s，OpenUI Lang 源码一个字符没变）。

### 改这里前必读的七条（全部由真机出现的问题沉淀）

1. **组件 props 必须用工厂函数，不能共用一个 `z.object` 实例。** 两个组件传同一个 schema 对象时，运行时 catalog 按**对象身份**建映射，后注册的把先注册的顶掉 —— 报错里 available 列表少一个，而源码看起来完全正常。（`BarChart`/`LineChart`、`ActionButton`/`Button` 都踩过）
2. **动作槽只认位置参数，组件调用才支持 `名字=值`。** 模型写 `@RequestWrite(summary: "...")` 时，解析器把 `summary` 当第一个实参、把 `":"` 塞进 `danger`。所以动作的参数形状要尽量压到**一个**位置字符串。
3. **数据形状贴合模型先验，别指望提示词纠正。** 图表第一版设计成 `Chart(labels, values)`，真机模型一律写 recharts 形状（`data` 对象数组 + `xKey` + `series`）。提示词打不过先验：模型见过的 API 比 prompt 里那两行长得多。
4. **组件名要收常见同义名。** `Button` 是 `ActionButton` 的同义名；`Title` 是模型自己会写的小节标题。缺名字不是模型写错，是让人猜。
5. **子数组可嵌套的类型必须显式进 `Stack` 的 `z.union`**，否则该组件无法放进容器。
6. **`library.prompt()` 是 schema 的单一事实源**；`bun-sidecar/src/kernel/persona-prompt.ts` 的 `genUiPrompt()` 只教「怎么包围栏」，不复述组件清单（否则加一个组件就要改两个 workspace）。
7. **规则必须放在人设能接受的位置。** 「必须用界面」写在短句人设后面等于要求模型违背自己；把短句限定在语气层、给数据场景开口子才生效。详见下节「提示词与人格的关系」。

### 写入：`@RequestWrite`（唯一写入口）

```
点按钮 → 本地确认框（不可关闭）→ 作为用户消息发出 → agent 执行 → 后端审批门按权限模式再判
```

**不直连写 API**：前端直接 `PUT /api/workspace/file` 会跳过 PathPolicy、命令守卫、MaxmaBlocker、审计快照。改成走消息链路后，那四层全部自动生效，一行安全代码都不必重写；代价是写入要花一轮模型 token，换来不新增攻击面。

- 参数只有一个位置字符串 `instruction`，它**同时**是确认文案与执行指令 → 不存在「确认 A、执行 B」
- `confirmWrite` 在 `GenUiActionDeps` 上是**可选**字段，**缺失即拒绝**（fail-closed），避免新增渲染宿主悄悄开一条无确认的写通道
- `instruction` 短于 8 字符、或整串等于参数名（位置参数写错时的垃圾实参）一律拒绝
- 安全契约见 [docs/security-contract.md](docs/security-contract.md) §1「生成式 UI 写入」

### 渲染组件与提示词

**生成式 UI 的失败面几乎全在运行时解析层**：`tsc` / build / 单测全绿，界面也可能一句都画不出来（四轮真机里三轮如此，且全部是上文第 2、4 条那类形状问题）。改完必须真机跑一轮，并读 browser console 里 `[openui] Rendered with N errors` 那一条。

### 流式渲染是增量长出来的（实测，不是推断）

用页面内 `requestAnimationFrame` 逐帧采样 `.nd-prose` 与 UI 区高度，跑一次真实流式回复：

| t (ms) | 答案块高 | UI 区高 | 柱数 | 单帧增量 |
| --- | ---: | ---: | ---: | ---: |
| 11211 | 33.5 | 0 | 0 | — |
| 11314 | 64.7 | 23.2 | 0 | +31 |
| 11420 | 197.8 | 156.4 | 0 | +133 |
| 11503 | 260.2 | 218.7 | 0 | +62 |
| 11607 | 320.1 | 278.7 | 0 | +60 |
| 11816 | 392.0 | 350.6 | 0 | +72 |
| 11841 | 558.6 | 517.1 | **5** | **+167** |
| 12470 | 660.5 | 517.1 | 5 | 文字生长，UI 不动 |
| 12552 | 739.0 | 517.1 | 5 | 文字生长，UI 不动 |

结论：`Renderer.isStreaming` 的增量解析确实生效（UI 区分 6 帧长起来，最大单帧 167px 是表格 0→4 行 + 柱状图同时入驻）；UI 定型后文字继续生长而 UI 高度不变，说明文本区与界面区各自独立计算。

**别把「会话切换」当成流式样本**：从无内容切到有内容时，答案是**单帧**从 163.5 跳到 570.3（431px）。那是用户主动切会话的预期行为，不是流式过程中的重排，采样时必须区分这两种路径。

### 提示词与人格的关系（改规则前必读）

**规则写在哪，决定它有没有用。** 会话的系统提示按
preamble → 人设（SOUL）→ 工具/规则 → 生成式界面（最末尾）排列。
把「必须用界面」放在最末尾，而前面刚说过「每条消息 7-8 个字」，等于要求模型
违背人设——模型每次都选人设，这是正确行为，错的是规则。

修法是把两者分工，而不是把规则写硬（把「可以」改成「必须」实测仍是 0/3）：

- **人设管语气**，不管信息怎么给：`SOUL.饱饱.md` 的「短句轰炸」注明
  「这只管说话的语气」，并新增「什么时候不拆句」一节
- **规则管结构**，并给数据场景开口子：给出数据/对照/清单时用结构化形式一次给完
  （表格或界面），铁律 1/6 对数据场景豁免
- 判据写进人设：**读者要拿这些数据去比较或核对时，拆开就没法用了**

真机（`SOUL.饱饱.md` + `auto/deepseek-v4.1-flash`）：

| 任务 | 结果 |
| --- | --- |
| 5 项体积对比（数量级差异） | `BarChart` + `Table` + `Title`，自读技能 |
| 要用户点选 | `Metric` + `Table` + `ChoiceGroup`，自读技能 |
| 「在吗，有点累」 | 纯短句，人设未受污染 |

### 测生成式 UI 时必须设 `permission_mode: auto`

`auto_approve: true` **不免除 `read` 的审批**——它只管命令类调用。模型每次出界面前
都会 `read` 技能 `genui`，在「逐次确认」模式下这会把会话挂死在 `ask_user`，
脚本超时后看起来就像「模型没出界面」。

踩过四次：连续把 `timeout` 当成「0/3 主动使用」的证据，全部作废。正确做法是先
`PUT /api/sessions/{id}/permission-mode` 设 `auto`，再发任务；`auto_approve` 只影响写类调用。

### 测试

`web/tests/genuiAction.test.ts`（9，动作白名单与写入确认门）、`genuiChart.test.ts`（21，几何与两种配置形状归一）、`genuiSegments.test.ts`（5，围栏切分）。三家都是纯函数层，不拉 React。

## 后端（`bun-backend/src/`）

- 装配 `server.ts`（骨架）/ `app-routes.ts`（路由表）/ `http-static.ts`（静态托管）；聊天 `routes/chat-ws.ts`、`chat-turns.ts`、`chat-artifacts.ts`
- 会话 `routes/sessions.ts`、`session-compress.ts`、`const-session-store.ts`
- Provider `routes/providers.ts`（凭据信封加密）、`balance.ts`、`services/opencode-zen.ts`、`services/kilo-free.ts`（第二免费车道）
- MCP `routes/mcp.ts`、`mcp-oauth.ts`、`mcp-test.ts`、`mcp-validation.ts`
- Settings `routes/settings.ts`、`settings-panels.ts`、`settings-global.ts`
- 记忆 `routes/memory.ts`；能力 `routes/capabilities.ts`；插件 `routes/plugins.ts` + `plugins/`
- 扩展 `routes/extensions.ts` + `extensions-config.ts`（扩展清单/错误可见、用户扩展启停与禁用清单落盘）
- 贴纸 `routes/stickers.ts`、`sticker-upload.ts`、`sticker-favorites.ts`；人设 `persona.ts`；引导 `onboarding.ts`；动态 `news.ts`；规则 `rules.ts`；工具清单 `tools.ts`
- 可观测 `routes/activity.ts`（SSE）、`metrics-route.ts`、`metrics.ts`、`diagnostics.ts`、`error-collector.ts`、`health.ts`、`runtime-status.ts`、`audit-log.ts`、`transcripts.ts`
- 生成式 UI 验证 `routes/genui-spike.ts`（`POST /api/genui-spike/stream`：本机 Magpie 不回 CORS 头，spike 页改由后端转发；非产品功能）
- 其他 `files.ts`、`upload.ts`、`collab.ts`、`deferred-runs.ts`、`restart.ts`、`maxma-blocker.ts`、`core.ts`

**协作分享（`routes/collab.ts`，2026-12-10 补全）**——此前三道闸全没上锁：`password_protected` 只存布尔、`max_access` 只存不判，实测「设了密码照样能读、limit:1 连读三次全 200」。现在 `GET /api/shares/:shareId` 依次判**过期 → 密码（scrypt，`?password=`）→ 次数（先判后计数）**，都过才自增。`share_url` 已改为前端的真实路由 `/share/:id`（旧值是 `/collab/shares/<id>`，没有对应路由，复制出去 404）。
快照不再写死空 `content`：改为记录会话树 `leaf_id`，`POST /api/snapshots/:id/restore` 走引擎 `navigate_tree`（与 `/checkpoint restore` 同机制，append-only）。v14 迁移（`SCHEMA_VERSION = 14`）加 `collab_shares.password_hash` 与 `collab_snapshots.leaf_id`，对缺表的旧库容错。
测试 `tests/collab.test.ts`（19 条，此前该路由零覆盖）。
`/soul` 与 `/collab` 之前只在路由表里存在、无任何入口：分别从记忆页页头与命令面板接入。

- Workbench `workspace.ts` + `services/{workspace-store,workspace-fs}.ts`：工作区 roots/tree/file/blob/search + `PUT file`（`base_hash` 冲突保护）+ `POST run`（命令运行器）；`git.ts` + `services/git-service.ts`（status/diff/stage/unstage/commit，异步 Git，不 push）；`files.ts` 的 `select-file` 在无桌面壳时返回 501 `desktop_required`，不再静默 `{path:null}`
  （`workflows.ts` 已于 2026-11-02 作为死代码删除：空 deps 挂载 → sidecar 分支永不可达）
- 安全 `auth.ts`、`middleware/{auth,rate-limit,request-log,loopback}.ts`、`security/credential-envelope.ts`（`loopback.ts` 是六条路由共用的本机来源判定）
- 路径与存储 `app-paths.ts`、`config-settings.ts`、`cors-config.ts`、`app-version.ts`、`db/core.ts`（bun:sqlite，v1–v10 迁移）、`yaml-store.ts`

## 引擎（`bun-sidecar/src/`）

- `kernel/bridge-pi.ts`：`handlePiCreateSession` / `handlePiSessionRpc`（后端 in-process 直调）
- 支撑：`kernel/{pi-session,prompt,events,approval-gate,plan,goal,mcp,model,tools,skills,subagent,extensions,plugin-models,opencode-zen,kilo-free,persona-prompt,engine-info}.ts`、`kernel/extensions/`（maxma-approval / maxma-blocker）
- `kernel/extensions.ts`：扩展身份归一（inline/builtin/user/other）、加载结果快照、禁用过滤（只丢 `scope=user`）
- `kernel/subagent.ts`：子 Agent 编排（并发上限 / 超时 abort / 父会话取消），已进 CORE 覆盖率名单
- 自定义工具：`tools/`；RPC 类型：`rpc-types.ts`；拒止锚纯函数：`blocker.ts`
- `session-bridge.ts` 是旧 stdio 入口，**无运行时调用方**，仅契约测试引用
- 测试：`bun-sidecar/tests/`

## 契约与规范

**Windows 上的 SQLite 句柄（2026-12-10 实测，改测试或安装/删除代码前必读）**
Bun 1.3.14 在 Windows 上，`db.prepare(sql)` 执行过的语句会让文件句柄活到**进程结束**
——`db.close()` 之后 `rm` 仍 `EBUSY`、`rename` 仍 `EPERM`，与 `readonly` 与否无关；
而 `db.query(sql)` 的缓存语句会在 `close()` 时一并释放。由此：**凡是要删除或改名
所在目录的库访问，一律用 `db.query()`，不要用 `db.prepare()`**（表情包索引
`dsh-meme/memes.ts`、`stickers/build.ts`、`stickers/market.ts` 已全部如此）。
主库 `maxma.db` 只被读写、从不删除/改名，用哪个都不会出问题。
测试清理残留由 `scripts/reap-test-tmp.mjs` 在进程退出后兜底回收（闸门已接）。

- [docs/security-contract.md](docs/security-contract.md) — 安全边界
- [docs/plugin-development.md](docs/plugin-development.md) — 扩展与技能开发（用户扩展 / 内联扩展 / Skill 的分工与生成器）
- [docs/contracts/agent-rpc.md](docs/contracts/agent-rpc.md) — kernel RPC 方法面
- [docs/contracts/ws-events.md](docs/contracts/ws-events.md) — WS 事件词表
- [dev_docs/build-and-artifacts.md](dev_docs/build-and-artifacts.md) — 构建与产物（唯一事实源）
- [dev_docs/conventions/git-conventions.md](dev_docs/conventions/git-conventions.md) — 提交与分支规范
- [dev_docs/permission-modes.md](dev_docs/permission-modes.md) — 权限模式
- [docs/brand-guidelines.md](docs/brand-guidelines.md) — 品牌唯一事实源
- [dev_docs/adr/](dev_docs/adr/) — 决策记录（0001 运行时状态、0003 子任务、0004 权限模式、0005 远程与沙箱、0006 Artifact）
- [dev_docs/realtime-human-agent-collaboration.md](dev_docs/realtime-human-agent-collaboration.md)
- [dev_docs/pi-shell-capability-plan.md](dev_docs/pi-shell-capability-plan.md) — pi 能力完整保留计划（扩展 UI / 会话树 / 设置可见性，含实测证据与执行顺序）
- [dev_docs/workbench-2.md](dev_docs/workbench-2.md) — Workbench 2.0 P0–P3：文件/编辑器/变更/命令/浏览器/任务、并行会话、截图标注、IPC 与 Agent 安全边界、验证证据与已知边界；浏览器 P1 多页签/下载落盘/allowlist 见 §3.10，画布纠偏为 Konva 设计画板见 §3.12，Agent 工具接管画布见 §3.13，画布渐变/投影渲染见 §3.14，画布主动调用（技能 canvas + 触发索引）见 §3.15，画布多选与分组见 §3.16，对齐与等距分布见 §3.17；后端入口按变更节奏拆成 server/app-routes/http-static 见 §6；文件面板拆成 FilesPane/FilesToolbar/workspaceFiles 见 §7；Cowork 运行器拆成 orchestrator / events / types 见 §8；输入框拆成 ChatInput / composerPickers / useComposerAttachments / useDictation 见 §9；表情服务拆成 service / migration 见 §10；画布入口拆成 Pane / Header / export / shortcuts 见 §11，验证见 §4
- `dev_docs/typecheck-baseline.json` — 类型债基线（`scripts/check-type-budget.mjs` 消费，只准降）
- `dev_docs/file-size-baseline.json` — 巨型文件体量基线（`scripts/check-file-size-budget.mjs` 消费，只准降）
- [dev_docs/adr/0007-dependency-pinning-and-prereleases.md](dev_docs/adr/0007-dependency-pinning-and-prereleases.md) — 依赖口径：`@deepseek-ai/dsh-*` 预发布钉死、`@types/bun` 对齐运行时、未用依赖清零

## 开发命令

```text
install.bat / start.bat
cd bun-backend && bun run src/server.ts     # :8000
cd web && npm run dev                        # :5173（React + Vite）
cd bun-backend && bun test                   # 后端
cd bun-sidecar && bun test                   # 引擎
cd web && npx tsc --noEmit             # 前端类型（含 tests/）
cd web && bun test    # 前端单测（web/tests：chatTurns 纯函数层 + genui 动作/几何/切分）
cd web && npm run lint    # ESLint，只查本次改动触及的 .ts/.tsx（存量不开闸）
node scripts/check-file-size-budget.mjs      # 体量棘轮
bash scripts/verify-all-gates.sh             # 交付前全部闸门
```

## 工具脚本（`scripts/`）

| 脚本 | 用途 |
| --- | --- |
| `verify-all-gates.sh` | 交付前全部闸门，按退出码判定（含核心模块覆盖率、上文两条棘轮、主色填充锁 `check-accent-text`、前端单测与 ESLint） |
| `reap-test-tmp.mjs` | 回收测试留在系统临时目录的 `maxma-*` 目录；由 `verify-all-gates.sh` 在测试进程退出后调用，`--dry-run` 只列不删 |
| `check-type-budget.mjs` | 类型债棘轮，`--write` 下调基线；工具链缺失时报红而不是记 0 |
| `check-core-coverage.sh` | 核心模块行覆盖率门槛（≥65%），CI 与本地闸门共用同一实现 |
| `check-file-size-budget.mjs` | 巨型文件体量棘轮（>800 行入基线，只准降），`--write` 收紧 |
| `git-pr-flow.sh` | 分支 + PR squash 合并流程（Trunk-Based） |
| `upgrade-pi.mjs` | 引擎升级：`--check` / `<version>`，两 workspace 同步 + 失败回滚 |
| `swap-engine.mjs` | 已部署产物原地换引擎：pi 外置后不必重打 `server.js`（备份 + 版本校验 + 失败回滚） |
| `smoke-e2e-roundtrip.mjs` | 端到端回合冒烟（本地假服务，零额度，需后端在跑） |
| `smoke-compaction-reason.mjs` | 手动压缩 reason 不被钳成 `threshold` |
| `verify-free-models.mjs` | 免费渠道模型可用性实测（白名单该不该扩的判据） |
| `verify-portable-user-path.mjs` | 便携包首启人格/免费渠道 |
| `verify-ui-chat-roundtrip.mjs` | 真实前端打字→收到回复（零额度） |
| `verify-ui-capabilities.mjs` | 真实前端能力页：配置来源只列真实读取方、逐条带路径与读取点、零 console 错误 |
| `verify-ui-extension.mjs` | 真实扩展的 `ctx.ui` 往返（扩展弹窗 → 点「是」→ 收到 true）+ 扩展页「扩展」tab 可见性 + `/api/extensions` 可见/禁用/恢复 |
| `verify-ui-session-tree.mjs` | 真实界面的会话树：菜单入口 → 树渲染 → 节点可操作 |
| `verify-ui-visual.mjs` | `bun` 运行（用到 `import.meta.dir`）。真机截图存证：**21 个页面 × 宽/窄两档 = 42 张**，落 `dev_docs/visual/<日期>/`；每页只做通用检查（落点路由、宽高比、平均亮度、高等级 console error），chat/metrics/extensions 另有专属探针（空会话、命令面板键盘路径、MCP 表单）。2026-12-10 前只覆盖 6 页，其余 18 页从未在真机跑过 |
| `verify-ui-settings.mjs` | 设置页三个面板的 pi 真实键可见，零 console 错误 |
| `verify-ui-thinking-separation.mjs` | 思考内容不混进回复正文（流式过程中采样） |
| `verify-ui-workbench.mjs` | Workbench P0–P3：文件树/搜索/保存、变更/diff/暂存/提交、命令运行器、任务面板、内置浏览器与 125%/150% bounds、Agent 隐藏 view/snapshot/截图、截图标注与元素拾取、并行会话 tab、调宽/最大化、768 窄窗、浅色、Web 降级；设计画布空板/文字/像素哈希/撤销重做/矩形/拖入图片/图层/A4/导出回对话/刷新持久化、Agent 批量构图/读回/批量撤销/重做/导出进对话；24 张截图 `dev_docs/visual/workbench-*.png` |
| `verify-desktop-render.ps1` | 桌面包渲染层 |
| `_ui-chat-driver.cjs` | Electron 驱动真实界面的主进程，被 `verify-ui-chat-roundtrip.mjs` 启动，**勿单独跑** |
| `_ui-capabilities-driver.cjs` | 同上，被 `verify-ui-capabilities.mjs` 启动 |
| `_ui-extension-driver.cjs` | 同上，被 `verify-ui-extension.mjs` 启动 |
| `_ui-workbench-driver.cjs` | 同上，被 `verify-ui-workbench.mjs` 启动；必须挂 `desktop/electron/preload.cjs` + 测试 IPC handler |
| `_ui-session-tree-driver.cjs` | 同上，被 `verify-ui-session-tree.mjs` 启动 |
| `_ui-settings-driver.cjs` | 同上，被 `verify-ui-settings.mjs` 启动 |
| `_ui-thinking-driver.cjs` | 同上，被 `verify-ui-thinking-separation.mjs` 启动 |

界面驱动脚本用**语义钩子**（`data-slot` / `aria-label`）找元素，不用样式类名。
`bun-backend/tests/script-encoding.test.ts` 的「界面验证脚本的钩子契约」组会校验
脚本引用的钩子在 `web/src` 里真实存在——2026-11-11 前端重写后，
`_ui-chat-driver.cjs` 曾因沿用 Vue 时代的 `.input-area` / `.btn-send` 静默失效两周。

## 打包

| 形态 | 命令 | 产物 |
| --- | --- | --- |
| 后端 bundle | `build\build-server.bat` | `dist\bun-server\`（两条链的共同输入） |
| Web 便携包 | `build-portable.bat` | `dist\web-portable\` |
| Electron 桌面包 | `powershell -File build-desktop-portable.ps1` | `dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip` + `.sha256` |

产物结构、`externals.json` 契约、插件栈为何不进 bundle、踩坑与验证脚本见
[dev_docs/build-and-artifacts.md](dev_docs/build-and-artifacts.md)。
**构建产物不进版本控制**，交付靠"重建 + 拷走"。

### 便携包构建与体积基线

**细节全部在 [dev_docs/build-and-artifacts.md](dev_docs/build-and-artifacts.md)**（唯一事实源），本节只留要点：

- 入口 `build-portable.bat`，三步：build-server → 组装 `dist\web-portable\` → 打 Magpie 包。
  组装阶段**全量重建**（先删旧产物），并先重建表情索引再拷贝。
- **调用方式必须是 `cmd.exe /c`**：Git-Bash 下 `cmd //c` 会吞参数、只回显版本号就返回 0。
- 实测体积：`dist\web-portable\` **181 MB**（2026-12-10：magpie xz 37 + node_modules 84 + bun.exe.xz 25 + 表情 24 + server.js 7.4 + web 5.2；上一版 269 MB）。
  两处压缩：`build/prune-runtime-node-modules.ps1` 把 node_modules 从 147 裁到 89 MB；
  `bun.exe` 用 xz 压到 25 MB，首启解压（UPX 会打坏 JSC，见 §7.1.1）。
- **确认便携包是最新的**（样式/前端改动只进 web 产物，`server.js` 不变，所以看后端版本号会误判）：
  `sha256sum web/dist/index.html web/dist/assets/index-*.js web/dist/assets/*.css` 与
  `dist/web-portable/web/dist/` 下同名文件逐一对哈希；再比 `dist/bun-server/server.js` 与
  `dist/web-portable/server.js`。两处全同才算包跟得上源码。
- **发布 zip 的顶层目录必须是 `MaxmaHere`**，不是构建内部名 `web-portable`。
  `python scripts/pack-portable-zip.py dist/MaxmaHere-v<版本>-Portable.zip` 负责改名打包，
  用户解压后看到的就是 `MaxmaHere\MaxmaHere.bat`。
- **两条打包链产出的东西不一样**（用户会混）：
  | 链 | 命令 | 产物 | 形态 |
  | --- | --- | --- | --- |
  | Web 便携包 | `build-portable.bat` | `dist\web-portable\` → `MaxmaHere-v<版本>-Portable.zip` | Bun 后端 + 静态前端 + `MaxmaHere.exe` 启动器，界面在**浏览器**里 |
  | Electron 桌面包 | `build-desktop-portable.ps1` | `dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip` | 同一个后端，界面在 **Electron 窗口**里，体积更大 |
  **`build-desktop-portable.ps1` 会先清空 `dist\`**（clean-dist），跑它之前先确认 Web 包已打好或可重建。
- **主入口是 `MaxmaHere.exe`（WinForms，构建时用 Windows 自带 csc 编译，源码 `build/templates/launcher/MaxmaHere.cs`）**：
  首次解压运行时（**字节级进度**）；自检逐项打勾：必需文件 / 目录可写 / 磁盘 ≥200MB / 运行时 SHA-256 / 端口归属 / 模型渠道；
  隐藏启动后端，日志同时写 `data\logs\server.log` 并滚进窗口；就绪后打开界面，失败弹出中文原因（含日志尾部）。
  **退出兜底**：`FormClosing` 停后端，`Application.ApplicationExit` 与 `ProcessExit` 再按端口收一次
  （只杀监听该端口且进程名为 `bun` 的进程）；启动器自己的步骤写 `data\logs\launcher.log`。
  托盘常驻（打开界面 / 日志 / 停止并退出）；图标 `MaxmaHere.png`（窗口/托盘）与 `MaxmaHere.ico`（exe 文件图标，csc `/win32icon` 写入）。
  `MaxmaHere.bat` 保留作 .NET 缺失时的退路。
- **Electron 桌面包的 exe 图标**需要 `win.signAndEditExecutable: true`（走 rcedit）；没有证书时 electron-builder 仍会跳过签名，只应用图标与元数据。`win.icon` 指向 `desktop\build\MaxmaHere.ico`，窗口图标用运行时的 `MaxmaHere.png`。
  两条入口的必需文件清单共用 `tools\required-files.txt`（构建时生成），不要再各自硬编码。
- **启动器契约（`build/templates/MaxmaHere.bat` + `build/templates/tools/precheck.ps1`，改它前必读）**：
  - 首启把 `bun.exe.xz` 解到 `data\runtime\bun.exe`，`data\runtime\.xz-stamp` 存的是 `.xz` 的**字节数**（cmd 里比时间戳会变成字符串比较，不可靠）；解压器是随包的 `tools\xz.exe`。
  - **单实例**：先 `curl /api/health`，通了就只开浏览器并 `exit /b 0`，不起第二个后端。
  - 后端跑在**同一个控制台的前台子进程**里，关窗口即停。旧版用 `start "MaxmaHere"` detach 会每次启动都留孤儿 `bun.exe`，别改回去。
  - `Stop MaxmaHere.bat` 只杀「监听该端口且进程名是 `bun`」的进程；8000 被别的程序占着时不动它。
  - 便携模式的四条路径全由启动器导出：`MAXMA_BUNDLE_DIR` / `MAXMA_EXE_DIR` / `MAXMA_DATA_DIR` / `PI_CODING_AGENT_DIR`。绕过启动器直接跑 `server.js`，前端 404（`bundleDir()` 落到上层目录）、数据还会写进开发目录。
  - **启动前自检（`tools/precheck.ps1`，中文提示）**：包内必需文件是否齐全、磁盘剩余 ≥200 MB、
    `data` 是否可写、`data\runtime\bun.exe` 的 SHA-256 是否等于 `tools\runtime-manifest.txt`、
    端口是否被别的程序占用（被占用就报出进程名，**绝不强杀**；健康实例则直接开浏览器）。
    返回码：0 可启动 / 2 已在运行 / 1 失败（原因打印并写 `data\logs\precheck.log`）。
  - **包内必须同时带 `README.txt`**（UTF-8 BOM）：解压位置、启动方式、失败对照表、数据位置。
    启动器与自检脚本都把它列为必需文件，缺了会明确报「解压不完整」。
  - 冒烟基线（v2.8.1 公开发布包实测）：缺文件 / 运行时被改 / 端口被 python 占用 / 缺 `tools\xz.exe`
    四种情况都会打印中文原因并停在窗口里；正常包首次启动解压运行时后 `/api/health` 报版本号。
首启解压出 97.7 MB `bun.exe`、`/` 200、`/api/health` 报 `v2.8.0`、二次启动走单实例、`Stop` 后端口释放。
- **只改主题/样式也必须重建便携版**：前端不打进 `server.js`，`web/dist` 是独立拷贝，漏拷就是旧皮肤。
- **内置表情保持本地，不做线上化**（2026-12-07 否决）：只占 6%，线上化是功能倒退，
  且 `stickers/market.ts` 本就支持远程包。减重优先级 magpie ≫ node_modules ≫ 表情；
  **magpie 113 MB 明确暂不动**，由负责人另行安排。

详见 [§2.1 构建三步](dev_docs/build-and-artifacts.md#21-build-portablebat-内部三步)、
[§2.2 调用方式](dev_docs/build-and-artifacts.md#22-调用方式cmdexe-c不是-cmd-c)、
[§7.1 体积构成](dev_docs/build-and-artifacts.md#71-distweb-portable-实测构成2026-12-07395-mb)、
[§7.2 表情决策](dev_docs/build-and-artifacts.md#72-决策记录内置表情保持本地不做线上化2026-12-07-否决)。

## 真机验收清单（2026-12-11，便携包 `dist/web-portable`）

| 项目 | 实测结果与证据 |
| --- | --- |
| 生成式 UI | 模型 `read` 随包 `genui/SKILL.md` 成功（`dist/**/SKILL.md` 出现在工具调用里，无 PATH_OUTSIDE_ROOT），渲染按钮「发送测试」，点击后消息进入会话流。 |
| 设计画布 | 让模型画 240×160 蓝色矩形并标 `LIVE_TEST`：会话 JSONL 中 `add_shape` ×6、`LIVE_TEST` ×17，无路径拒绝。 |
| Cowork 全流程 | 任务 `draft → planning → awaiting_plan → 单条批准计划 → running → review`，事件链含 `cowork.answer` / `cowork.run.completed`，批量接口正确拒绝批准计划（只允许低风险只读操作）。 |
| 技能市场安装 | `POST /api/skills/market/install` 从 SkillHub 下载并原子落盘到 `~/.agents/skills/<slug>`，返回 `installed`。插件市场 `plugins.marketplace=false` 是设计决定（无签名分发通道）；扩展市场为 ed25519 签名索引。 |
| WS 重连 / 会话恢复 | 杀后端进程 → 同数据目录重启：WS 自动重连，REST `/messages`、`/state`、`/thinking-levels` 由 404 恢复 200，旧会话下一轮正常收到回答（42、2）；见 `services/session-rehydrate.ts` 与 `bridge-pi.ts` 的 io 换绑。 |

回归覆盖：`bun test tests/{bridge-pi-rpc,kernel-bridge,path-policy,session-catalog-rpc,session-catalog,session-io-rebind,session-tree,shipped-skills-packaging,skills-read-policy,skills}.test.ts`（115 pass）与后端 `session-resume`、`sessions-2.2e`（13 pass）。

### P0 交互修复（同日追加，已真机验证）

`theme-boot.js` 白名单补齐 10 套家族并同步 `data-boot-tone`（`themeBoot.test.ts` 由红转绿，6 pass）；
`SettingsView` 的 `Row`/`Slider` 提到模块顶层，数字输入连打 5 位不失焦（实测 `24680`）；
`CoworkApprovalCenter` 拆成加载/失败/空/列表四态，API 失败不再谎报「没有待批准的操作」（实测返回 500 后显示错误+重试）；
审计写入统一走 `appendAuditRecord()` 的 tmp+rename（7 pass）；
`useChat` 卸载改为按 `isStreaming/isAwaitingUser` 延迟 60s 断 WS、`pagehide` 立即 flush，实测切到设置页 3.5s 再回来长任务完整输出 1–30 且无「回复未完成」。

### P1 性能与连接复用（同日追加）

流式写入：`turnEvents.ts` 的 token 期 `contextUsage` 节流 100ms、`done` 强制补写；`turnStore.touch()` 浏览器内按 rAF 合并；`diff-view.patchStats` / `ChatWindow.stepLabel` 各有界缓存；`ConnectionNoticeBar` 自持断线秒表；`allSessionStatuses` 逐字段浅比较复用旧引用、`SessionTabs` 标题建 Map；`ActivityView` 按字段订阅、时间预格式化、读屏播报只挂最新一条；SkillHub 市场 60s 正向 / 30s 负缓存。
连接：DDL 指标表进 v15 迁移，指标与 LLM 记账改用带 WAL/busy_timeout 的连接（记账共享连接由 `gracefulShutdown` checkpoint+close，测试用 `resetDbInitForTest` 释放）；code/doc 索引连接按 dbPath 缓存，`closeCodeIndexDb/closeDocIndexDb` 为共享连接的空操作；系统提示词按文件 mtime + 贴纸图库签名缓存（`persona-prompt-cache.test.ts` 验证人设切换立即生效）。
回归：三端 `tsc --noEmit` 干净；web **298 pass**、后端定向 **36 pass**、sidecar 定向 **128 pass**。真机长回复 1–40 完整输出（6.2s），首轮 **0 个 long task**；120 次合成输入事件 153ms（空闲）/ 92ms（流式），无回归。

### P2 主题、交互与守卫（同日追加）

主题：`text-status-warn` 补进 `@theme`（实测解析为 `oklch(0.52 0.125 75)`）；camellia-light 的 `--clash-muted/--clash-rule` 恢复 12%/45% 透明（徽章实测文字 `rgb(31,111,104)`、底 `rgba(31,111,104,0.12)`）；Toaster 跟随 `<html>.dark` 切换并补 hover/圆角；Quick Chat 接入 `theme-boot.js` + `restoreTheme()`（camellia-light 下首帧 `tone=light`、背景 `rgb(241,221,223)`）。
交互：设置保存 400ms 防抖 + 每键序号 + 失败回滚（真机连打 `24680` 只发 1 次 PUT、焦点保留）；Esc 检查 `defaultPrevented` 与 dialog 归属；草稿卸载同步落盘；市场请求加代数守卫；滚动跟随改 `ResizeObserver` + rAF 节流。
一致性：新增 `StatusMark` / `surfaceCard` / `LoadingState`，迁移 cowork 任务列表、TasksPane、ProjectTasksPane、Appearance、Capabilities、FilePreview、CommandPane、PluginListView；`EmptyState` 增 `guided` 变体并接管 MCP 空态；合并 `privacy-empty`/`evolution-empty` 重复规则；外观页「四套」改动态数量，注释同步十套。
守卫：`check-type-scale.mjs` 扩到 `.css`，新增 CSS 字号与圆角字面量检查（pill 999/9999 豁免），基线由 0 条增至 20 条存量；色彩守卫仍只扫 `.tsx`（CSS 调色板是 token 源，不适用硬编码色规则）。

### P3 请求卫生与渲染窗口化（同日追加）

后端：限流桶表加淘汰（`pruneBuckets` 纯函数，空闲 60s 清理 + 超 1 万按最旧淘汰一半，`rate-limit-eviction.test.ts` 覆盖）；日志落盘改异步批量（`log-sink.ts` 50ms/批 200 行，`error-collector` 与前端诊断共用，`gracefulShutdown` flush、`process.on('exit')` 同步兜底——真机实测：上报后文件不立即出现、200ms 后落盘 1 行）；会话历史目录扫描加 TTL 缓存（5s、最多 4 目录，`session-catalog-scan.test.ts` 覆盖删除/新增的缓存语义）。
前端：Activity SSE 事件合并 100ms 一批（`mergeActivityRecords` 纯函数 + 测试；`stopStream`/`fetchRecent`/`clear` 前先 flush）；markdown-vendor（623K）从首屏 `modulepreload` 移除，改 `Markdown` 门面 + `React.lazy` 按需加载（构建后 `index.html` 不再引用，真机首屏 Network 无该请求，渲染时按 `MarkdownImpl` chunk 拉取）；FileTree 超过 200 行启用窗口化（`windowRange` 纯函数 + 测试，ResizeObserver 测视口、rAF 节流滚动、焦点移出窗口自动滚入，有行错误时回退全量渲染）。
回归：三端 `tsc --noEmit` 干净；web **306 pass**、后端定向 **48 pass**、sidecar 定向 **49 pass**。
局限：纯 Web 形态无桌面桥时文件 Pane 不挂载（`availableWorkbenchTabs` 按能力裁剪），FileTree 窗口化只做到纯函数与逻辑覆盖，未做真机 DOM 计数。

### P4 首屏、渲染与扫描（同日追加）

首屏：`GlobalCommandPalette` / `SessionDrawer` / `MediaViewer` 改 `React.lazy` + `Suspense`（命令面板只在 Ctrl+K 时挂载）。实测首屏 JS **205 KB → 200 KB gz**；真机 Ctrl+K 前不请求 `GlobalCommandPalette` chunk，按下后加载且面板可见。结论：首屏大头的 `theme-*.js`（540 KB raw）是 App/`@base-ui`/lucide 的共享图，拆 vendor 反而让总量升到 239–345 KB（实测），不再做体积手术。
渲染：`ChatGenUiBlock`、`StepGroup` 加 `React.memo`；`TurnBlock` 的 `steps` 按签名 memo（token 期数组引用不变），`STEP_LABELS` 提到模块级；`onSendToChat` 用 ref + `useCallback` 稳定。聊天流历史轮次的 Markdown 解析与步骤折叠在 token 期间不再重算。
后端：`listSnapshots` 加目录签名 + 2s TTL 缓存（`resetSnapshotCacheForTest`，`audit-snapshot-cache.test.ts` 覆盖复用/新增失效/不返回内容本体）。
可访问性方面，`ScreenshotAnnotator` 和 `OnboardingView` 通过 `hooks/useDialogFocus.ts` 管理焦点移入、Tab 循环和关闭归还。`ChatInput` 内的 `CollaborationControls` 与消息输入框共用草稿，支持立即调整、稍后处理和排队内容回填。`TaskReviewWindow` 是非模态浮层，`StickerPicker` 和 `GlobalCommandPalette` 各自管理焦点。

**推送通道（2026-12-12 修正）**：本机 `github.com` 443 直连被重置，`git push` 走 HTTPS 必失败。`gh api` 可用，但**不要用 API 逐文件建树推提交**——工具读取文件时会对密钥做替换，上传的 blob 内容被污染（`.github/workflows/*.yml` 里出现 `{{SECRET_...}}` 占位符，GitHub 校验工作流失败，ref 更新返回 404；且树会混入未跟踪文件）。正确做法：用仓库 deploy key 走 SSH 直推：

```bash
git -c core.sshCommand="ssh -i <key> -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new" \
  push --force ssh://git@github.com/<owner>/<repo>.git main
```

`--force-with-lease` 在本机 remote-tracking ref 陈旧时会报 stale info，先 `fetch` + `update-ref refs/remotes/origin/main FETCH_HEAD` 或直接 `--force`（仅在确认要覆盖污染主干时）。

## 版本事实

`version.py` 为单一数据源；发布前核对 `version.py`、`web/package.json`、`desktop/package.json`、`portable.flag` 与 Git tag。

**当前版本 `v2.8.12`**（`version.py` / `web/package.json` / `web/package-lock.json` / `desktop/package.json` 一致；W1–W4 验收与全量回归后的发布构建）。发布流程：

1. `cmd.exe /c "build-portable.bat"` → `dist\web-portable\`（181 MB，体积构成见上节）
2. 打包 `dist\MaxmaHere-v<版本>-Portable.zip`（v2.8.0 实测 114 MB；资产名固定这个格式，用户下载后解压即用）
3. `gh release create v<版本> <zip> --verify-tag --title ... --notes-file ...`
   上传后核对完整性别只看上传成功的回显：GitHub 会给资产一个 sha256 digest，
   `gh api repos/Libai-88/Maxma/releases/tags/v<版本> --jq '.assets[].digest'` 与本地 `sha256sum <zip>` 必须一致。
   发布前至少对一个解压副本做一次启动冒烟（解压 → `cmd.exe /c MaxmaHere.bat` → `/api/health` 有版本号），
   因为便携模式的前端靠启动器设置 `MAXMA_BUNDLE_DIR`，直接跑 `server.js` 会 404。
   若 `github.com` 直连不可达只能走 REST API 推提交：必须先用 `POST /git/blobs` 建 blob、再在 tree 里按 sha 引用；
   直接把 base64 文本塞进 `tree[].content` 会把源码文件写成 base64（曾损坏 14 个文件，已修复并重建 tag）。

**产物不进 git**（`dist/` 在 `.gitignore` 里）。发布走 GitHub Releases，与 v2.6.x 的历史做法一致——仓库 `size-pack` 已 159 MB，再塞 165 MB 的 zip 会让每次 clone 都付这个代价。

### Tag 命名规范（2026-12-07 整理）

三类 tag，**名字必须能看出语义**：

| 前缀 | 语义 | 例子 |
| --- | --- | --- |
| `v<版本>` | 发布版本，**必须**与该提交的 `version.py` 一致 | `v2.7.0`、`v2.6.13` |
| `checkpoint-<日期>` | 回滚锚点，不是版本 | `checkpoint-audit-2026-07-23` |
| `milestone-<名>` | 里程碑完成 | `milestone-v3-plan-complete` |
| `stage-<号>-<名>` | 迁移阶段 | `stage-2.5-backend-migration` |

**禁止**用版本号形式命名非版本 tag。这次修掉的历史错位：

- `v2.7.1` → `checkpoint-audit-2026-07-23`（原 tag 是 2026-07-23 审计修复的回滚锚点，那时 `version.py` 还是 v2.6.6）
- `v3-stable` → `milestone-v3-plan-complete`（名为 v3，实际指向 v2.6.0）
- `stage-2.5` / `stage-2.6` → 加后缀说明是迁移阶段（名字里的数字撞了版本号）
- `release-v2.6.6` → 删除（与 `v2.6.6` 指向同一提交 `6f23a916`，纯重复）

全部 `v2.6.x` / `v2.7.0` 版本 tag 经核对与各自提交的 `version.py` **一致**，未动。

### P5 后端扫描、列表渲染与面板 memo（2026-12-12）

- 能力清单：existsSync+statSync 收敛为单次 statKind，清单按 5s TTL + 路径签名缓存（`capabilities-sources-cache.test.ts` 3 pass）。
- 人设列表：SOUL*.md 按 mtime+size 缓存解析结果，active 状态仍每次实时算（`persona-list-cache.test.ts` 3 pass）。
- 表情推荐：每分类首个 webp 按目录 mtime 缓存（`sticker-select-cache.test.ts` 3 pass）。
- 调试日志：api 模块两处 console.log 改 createLogger('api').debug，生产静默；其余 8 处是请求日志/启动日志/CLI 输出，保留。
- 会话抽屉：>200 行启用 windowRange 窗口（32px 固定行高、ResizeObserver、滚动 rAF、键盘光标滚入），小列表走原路径。
- 工作台：Pane 组件 memo(lazy(...))，paneProps useMemo；ChatView 的 artifact action 用 ref + useCallback 稳定。
- 回归：web 306 pass；后端**全量 624 pass / 0 fail**；三端 tsc 干净。真机：抽屉渲染正常，/api/personas、/api/capabilities、/api/stickers/recommendations 均 200，聊天「42」完整回复。
- 顺带修掉 P1/P3 遗留的测试环境回归：共享 DB 连接与 code/doc 索引缓存未在测试清理时关闭（Windows EBUSY），相应 afterEach 补 reset；log-sink 并发 append 丢批改每文件串行写；权限模式 PUT 未知会话先判存在性再 RPC（不再靠错误文案）；便携包契约断言跟随 precheck.ps1 的实际位置。

### P6 前端渲染、异步审计与大文件（2026-12-12）

- ChatView 顶层订阅收敛：version / workbench / provider 改细粒度 selector，通道状态订阅下沉到子组件；流式 token 期间整页根组件不再每帧重渲染。
- FilePreview：>200 行启用 windowRange（20px 行高，可视区 ±24 行），搜索命中与滚动位置保留。
- 审计异步化：agent-audit 与 hooks/audit 统一走 `bun-shared/log-sink.ts`，50ms 批量异步写 + shutdown/exit 同步兜底，同步 appendFileSync 退出热路径。
- 工作区目录扫描：Dirent 自带类型，普通文件不再逐个 lstat，符号链接保留一次 stat。
- diff 视图窗口化：行高实测 20.8px（不内联高度），windowRange ±24 行，万行 patch DOM < 100。
- 启动期轮次改按需解析：TurnsCache 存原始字符串，get 时才 JSON.parse + migrateLegacyTurn；storage 事件增量更新。
- 微优化：cowork / ProjectSettings 渲染期 JSON.parse 有界缓存；turnStore 持久化用 length×2 估算替代每次分配 Blob。
- 回归：web 306 pass、三端 tsc 干净。真机最终便携包（launcher 环境变量）：流式 1–20 完整输出 4.0s；会话抽屉打开并显示会话条目；工具调用后 `data/api/data/agent_audit.jsonl` 异步落盘（read / ls 记录）。
- 踩坑：手动 `bun run server.js` 时 `MAXMA_DATA_DIR` 必须传 Windows 路径（`D:\...`），MSYS 的 `/d/...` 会被 Bun 解析成 `D:\d\...`，审计写到错误目录。launcher `MaxmaHere.bat` 传的是正确格式。

### v2.8.9 发布与全新环境仿真（2026-12-12）

- 版本：`version.py` / `web/package.json` / `desktop/package.json` = v2.8.9；tag `v2.8.9` 指向 `70facd8e`。
- 产物：`MaxmaHere-v2.8.9-Portable.zip`（114 MB，Web）+ `MaxmaHere-2.8.9-portable-x64.zip`（276 MB，Electron）+ `.sha256`。本地哈希与 GitHub 资产 digest 逐字节一致。
- 发布：[v2.8.9](https://github.com/Libai-88/Maxma/releases/tag/v2.8.9)，正式发布（非 Draft / 非预发布）。
- 全新环境仿真：zip 解压到独立目录（181 MB）→ 启动器自检 → `/api/health` 200 + v2.8.9；`MAXMA_SHELL_FORCE=none` 验无 bash 降级（shell.forced=none、bash.ok=false）；人格列表、19 个随包技能、magpie/opencode/kilo 渠道、审计异步落盘均正常；浏览器真机聊天流式完整、工具调用 5 步、审计有记录；设 `workspace.root` 后新建会话，工具 target 指向用户目录（`D:\Temp\maxma-fresh-workspace`），工作区读写注入生效。
- 仿真清理：解压副本 280 MB + 用户工作区 + 误写 `/d/d` 目录 + 启动日志全部删除，端口 8161 释放。
- 工作区指针：主仓 master 更新到 `70facd8e`；HTTPS 推送被重置时改走 GitHub API 建 tree+commit 更新 ref（只改 gitlink，不上传文件 blob，避开密钥替换污染）。

### P7 缺陷修复、渲染收敛与发布工程化（2026-12-12）

- A 组真 bug：扩展对话框超时倒计时不再被每帧重渲染重置（回调入 ref、deadline 存 ref、依赖收敛）；冷会话复活加单飞 + 20s 超时（`session-rehydrate.ts`）；收藏坏 YAML 不再降级空集合、写入被拒（默认引擎走 `stickers/legacy.ts`，legacy 开关走 `sticker-favorites.ts`，两条路径同语义）；kernel 事件异常写 error-collector 不再静默丢帧；前端请求按 URL 区分长任务超时（recap/compact/run 130s），字符串错误码映射为可读文案。
- workspace-fs：`resolveWorkspacePath` 返回校验过的 canonical realpath，消除「校验 realpath、打开词法路径」的 TOCTOU；符号链接仍拒绝。
- B 组性能：artifact 提取词表兜底限前 200 词、预览只读前 16KB（原整文件 readFileSync）；ChatView 的 taskBrief/taskReview stamp 不再每帧 JSON.stringify 大对象；useChat 稳定 turns 引用（长度/末尾轮次变化才重建）避免击穿 WorkbenchHost 的 paneProps memo；SessionDrawer 订阅去重后的 allSessionStatuses；AppShell 的抽屉/媒体预览改为首次打开才挂载 lazy；FilePreview 高亮正则按 ext 模块级缓存；ChangesPane 变更行加 `content-visibility:auto`。
- C 组假阴性：PrivacyView / ProvidersView 读取失败给错误态 + 重试；collab 分享在会话不驻留内存时返回 `live:false + live_reason`，不再用空数组冒充空会话；`/api/sessions` 三处 `created_at` 改用 JSONL header 的真实时间戳。
- D 组发布工程化：CI 新增 web-portable job（`build-portable.bat` + smoke + 产物条目断言）；`pack-portable-zip.py` 从 version.py 推导带版本号输出名、生成二进制模式 `.sha256`、清理旧包；Electron 端口优先读 `MAXMA_API_PORT`，桌面包随附 README/precheck/Stop。
- E 组清理：审计追加写改 JSONL（走 log-sink，列表兼容旧 JSON）、快照列表只读元数据不读 base64 正文、审批过期扫描改单条 UPDATE+事务批量 INSERT；新增 `lib/datetime.ts`（zh-CN/h23）统一日期格式化，两处重复 formatBytes 收口到 `lib/fileMeta.ts`；两处 tablist 补 roving tabindex 与方向键导航。
- 回归：web 309 pass、后端全量 636 pass、sidecar 定向 21 pass、打包契约 20 pass；三端 tsc 干净。真机：流式 1–20 完整输出、会话抽屉可用、会话 created_at 为真实时间。

### CI 全绿与 P8 真机回归（2026-12-13）

本轮先修 CI，再按 8 条真实用户路径跑 P8；结论：**未发现产品 BLOCKER**，v2.8.11 可进入发布步骤。

**CI 根因与修复**
- `web/package-lock.json` 停在 12-07，`@openuidev/react-lang`、`zod` 等只进了 `bun.lock`，`npm ci` 必失败并连带 Frontend / Bun Backend / Sidecar / Build Verify 三个构建 job。`npm install --package-lock-only` 同步（93 增 16 删），干净 `npm ci` 297 包通过。
- `bun-sidecar/src/kernel/shell-availability.ts` 的 Windows 候选路径原用 `path.join`，Linux CI 拼出 `C:\...\Local/Programs/...` 混合分隔符，`resolveBash` 的用户级 Git 用例在 Ubuntu 必挂。改 `path.win32.join`，补“Windows 候选路径始终用反斜杠”用例。
- 后端测试隔离：`extension-market.test.ts` 的未知 id 用例会真请求 GitHub 索引（15s vs 测试 5s），加 `globalThis.fetch` 抛错桩 + `clearMarketCache()`；`local-model-setup.test.ts` / `settings-contract.test.ts` afterEach 先 `resetDbInitForTest()` 再删临时目录，消除 Windows EBUSY；`extension-auto-update.test.ts` 补进程级临时 `MAXMA_DATA_DIR`，不再写脏 `api/data/extension-auto-update-last.json`。
- CI 工作流：Node 20→22（frontend + build-verify 三处），frontend/bun-backend/sidecar 补 `workflow_dispatch`，`build-verify.yml` 的 PowerShell 安装步骤检查 `$LASTEXITCODE`，`desktop-portable-build` 的 `npm ci` 失败即停。
- Sidecar 覆盖率漂移守卫：`kernel/shell-availability.ts` 补运行时测试 `tests/shell-availability-runtime.test.ts`，并在 `scripts/check-core-coverage.sh` 归入 DEBT 下限 42（全量实测 43.16%，CORE 44 项全 ≥65%）。
- Build Verify 暴露真实打包缺陷：`xz.exe` 动态链接 `liblzma-5.dll`，仓库只带 exe，干净 Windows runner 上 `xz -d` 以 `0xC0000139` 失败。补同版本 5.8.3 DLL（`resources/xz/liblzma-5.dll`，sha256 `dc9edb9b...`），构建时与 `xz.exe` 同目录 staging；启动器/precheck/required-files/冒烟/打包契约都验这一项。`build-portable.bat` 同时修了 if 块内未转义括号导致的 `. was unexpected at this time.`。
- 结果：分支 `fix/ci-green-2026-12-13` commit `001a7224` 上 Frontend / Bun Backend / Sidecar / Build Verify 3 jobs / Security 全 success；本地 backend 636 pass、sidecar 411 pass、web 309 pass、三端 `tsc` 0 错。

**P8 真机结果**（证据 `dev_docs/validation/2026-12-13/`，详见 `P8-REPORT.md`）
- 首启：便携包冒烟 PASS（health v2.8.10、news 55、plugins 1、externals 139/0 missing、stickers 328）；`verify-portable-user-path` 人格列出/切换全 200；真实 Electron 界面聊天往返 + 验收浮窗 PASS。
- 无 bash：`MAXMA_SHELL_FORCE=none` 下 `/api/capabilities` 返回 `forced=none / bash.ok=false / fallbackActive=true`；sidecar 工具替换 14+3 pass。
- 断线：`session-io-rebind` 1 pass、`stability` 8 pass、`chat-ws-2.3b` 13 pass（最后一连接断开取消在途回合）；浏览器真实网络切换仍为 NEXT。
- 长任务：假模型首 token 后停 35s，真实界面完整收到回复；首次红是假服务 `Bun.serve` 默认 10s idleTimeout，不是产品缺陷。
- 大文件/大目录：600 个文件时文件树 DOM 只渲染 17 行（阈值 200）；2.5 MiB 文本返回 413 并显示“文本文件超过 2097152 字节”，不卡死。
- 设置/主题：三个分区/10 个 pi 键可见；数字框连改 4 次后重载落盘为最后一个值（防抖竞态通过）；五套家族 × 浅/深共 10 个主题 ID 与首帧引导单测通过。
- 四档权限：`permission-mode-contract` 13 pass（字段名双向、档位单源、审批门、实时生效、广播、反副本）。

**P8 修掉的验证工具问题**
- `_ui-settings-driver.cjs` 按 `button.textContent.trim()` 匹配“模型行为”，设置页改版后按钮含序号 span，永远点不到；改读第一个 span。
- `verify-portable-user-path.mjs` 只认 `bun.exe`，发布包只有 `bun.exe.xz`；抽出 `_portable-runtime.mjs`，复刻启动器解压到 `data/runtime/bun.exe` 并保留缓存。
- `verify-ui-workbench.mjs` fixture 加到 600 个文件 + 2.5 MiB 大文件，驱动数 DOM 行数并验截断提示。
- `verify-ui-chat-roundtrip.mjs` 假模型显式 `idleTimeout: 120`，新增 `STUB_DELAY_MS` 复现 35s 空窗。


### v2.8.12 质量收口（2026-12-13）

从 `main@df4ea692`（v2.8.11）切出 `release/v2.8.12`。本轮不新增产品大功能，只把「断线恢复 / 四档权限 / 主题首帧 / 工具可用性」四条真实用户路径变成可重复验收，再按结果发布。

- **W1 断线重连自动化**：新增 `scripts/verify-ws-outage.mjs` + `scripts/_ui-ws-outage-driver.cjs`，复用 `_ws-outage-harness.mjs`（8280 假模型 / 8272 WS 代理 / 8271 后端）。单窗口验「流式中踢断 → 中断提示 → 在途轮次落未完成 → 自动重连 → 第二轮完整回复」；双窗口验 `closeOldest=1` 只踢最老连接，另一窗口不受影响。连续 3 次通过。首跑把 Electron console warning 当 error，已把收集阈值收敛到 level≥3（只收 error）。
- **W2 四档权限 UI 矩阵**：新增 `scripts/verify-ui-permission-modes.mjs` + `scripts/_ui-permission-driver.cjs`，在真实界面逐档验证 `read_only / ask / operate / auto` 的选择器、`aria-checked`、后端 `GET /api/sessions/:id/permission-mode`、第二窗口广播、刷新保持，并用 `remember_memory`（写）与 `bash`（执行）探针验证行为。首跑用整页文本判断 `denied`，被上一档残留文案污染；改为只截取本条 `[probe:<id>]` 标记后的文本。连续 3 次通过。
- **W3 主题首帧验证**：新增 `scripts/verify-theme-first-paint.mjs` + `scripts/_ui-theme-driver.cjs`。实际主题是 10 个家族 × light/dark = **20 个 ID**，不是 10 个 ID；脚本按 20 个跑，输出 20 张 PNG + contact sheet。首跑 `Page.addScriptToEvaluateOnNewDocument` 在 `documentElement` 尚未创建时 `observe(null)`，改为轮询等根节点；三跑起 20 个主题全部通过，首帧 `data-theme` / `data-boot-tone` / `dark` 与 DOMContentLoaded、最终态一致。启动期 `Failed to fetch` 按既有 `verify-ui-visual` 口径过滤。
- **W4 工具可用性（CAP-TOOLS-AVAIL-001）**：`/api/capabilities` 保持 `tools` 全局注册表不变，新增纯附加字段 `tool_availability: Record<name, { status: available|fallback|unavailable, fallback?, reason? }>`。无 bash 时 `bash` 标 `fallback → powershell`；连 powershell 也没有才标 `unavailable`。能力页顶部给出降级/不可用说明，bash chip 带「降级→powershell / 不可用」角标。后端单测覆盖三态 + 路由契约断言键集合与 `tools` 一致；`MAXMA_SHELL_FORCE=none` 下真实 Electron 界面验到「本机没有 bash」与 chip 角标，连续 3 次通过，截图见 `dev_docs/validation/2026-12-13/v2.8.12/capabilities-no-bash.png`。
- **W5 回归与构建**：后端 638 pass / 0 fail、sidecar 417 pass / 0 fail、web 309 pass / 0 fail，三端 `tsc` 0 错；W1/W2/W3 最终各复跑通过。Web 便携包 `MaxmaHere-v2.8.12-Portable.zip`（119,636,449 B，SHA-256 `ac546313…d467`）与桌面包 `MaxmaHere-2.8.12-portable-x64.zip`（289,413,729 B，SHA-256 `1ca21898…1d61a`）构建完成；两包冒烟、便携包用户路径、无 bash 降级（`tool_availability.bash=fallback→powershell`）、Electron 壳拉起后端与渲染层连 WS 均 PASS。完整证据见 `dev_docs/validation/2026-12-13/v2.8.12/REPORT.md`。
- **验证工具修正**：`verify-portable-user-path.mjs` / `verify-portable-no-bash.mjs` 对相对便携包路径先 `path.resolve`，避免拿相对路径 spawn `tools/xz.exe` 报 ENOENT；`verify-ui-capabilities.mjs` 先展开「配置来源」再断言；W1 console 阈值、W2 probe 文本边界、W3 根节点等待均已按首跑失败修正。
