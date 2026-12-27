# MaxmaHere 项目索引

> 本文件是项目唯一索引，记录现行结构、入口、契约与命令，不记录历史验收或发布流水。
> 改动触及目录结构、入口、契约、命令、版本或文档清单时，同步更新本文。
> 当前版本：`v2.8.32`（`version.py`）。架构总览见 [docs/00-当前架构.md](docs/00-当前架构.md)，构建与产物位置见 [dev_docs/build-and-artifacts.md](dev_docs/build-and-artifacts.md)。

## 入口

- [CONTEXT.md](CONTEXT.md) — 已拍板的领域词汇（资料/本会话/已收藏、工作区、项目任务）
- [当前基线与后续计划](.openbitfun/plans/current-baseline.plan.md) — 唯一活跃规划文档（原地更新，历史流水见 Git 历史）
- [README.md](README.md) — 安装、启动与使用入口
- [docs/00-当前架构.md](docs/00-当前架构.md) — 当前架构与数据流
- [docs/security-contract.md](docs/security-contract.md) — 安全边界
- [docs/plugin-development.md](docs/plugin-development.md) — 扩展、插件与技能开发
- [docs/brand-guidelines.md](docs/brand-guidelines.md) — 品牌与视觉身份
- [docs/cowork-passport.md](docs/cowork-passport.md) — 任务护照
- [docs/extension-market.md](docs/extension-market.md) — 扩展市场与签名索引
- [docs/contracts/agent-rpc.md](docs/contracts/agent-rpc.md) — kernel RPC 方法面
- [docs/contracts/ws-events.md](docs/contracts/ws-events.md) — WS 事件词表

## 工作区布局

`D:/Maxma/` 是工作区根。主项目位于 `MaxmaHere/`，自带独立 `.git`；`QQ-agent/` 与 `data/` 是无关项目或数据，不改动。根目录不堆放一次性脚本、审计产物、探查目录或配置备份；可复用验证脚本放在 `scripts/`。

| 路径 | 入口 | 责任 |
| --- | --- | --- |
| `web/` | `src/main.tsx`、`src/quick-chat/main.tsx` | React 19 + Vite 6 + Tailwind 4 + shadcn/ui（Base UI）前端；react-router、zustand、REST/WS、主题与材质、生成式 UI、工作台 |
| `bun-backend/` | `src/server.ts`、`src/app-routes.ts`、`src/http-static.ts` | Bun + Hono 后端：鉴权、限流、CORS、REST、聊天 WS、kernel 装配、静态托管 |
| `bun-sidecar/` | `src/kernel/bridge-pi.ts` | pi 引擎桥：会话、模型、工具、MCP、审批、计划、目标、检查点、事件映射 |
| `bun-shared/` | `dsh-meme/` | 前后端/侧车共享纯 TS 逻辑；表情 vendored 上游 `dsh-meme`（`memes.ts`、`search-hybrid.ts`、`synonyms.ts`、`denoise.ts`、`online.ts`、`candidate-ledger.ts`） |
| `desktop/` | `electron/main.cjs`、`electron/preload.cjs`、`electron-builder.config.cjs` | Electron 桌面壳、内置浏览器、原生 IPC、桌面包配置 |
| `config/` | — | 内置模板、人设、规则、贴纸与默认配置 |
| `build/` | `build-server.bat`、`portable-smoke-test.ps1` | 后端 bundle、便携启动器模板与冒烟脚本 |
| `scripts/` | — | 验证、守卫、升级、打包与维护脚本 |
| `docs/` | — | 现行规范与契约 |
| `dev_docs/` | — | 设计系统、构建、表情、权限、协作、ADR 与基线 |
| `api/data/` | — | 运行时用户数据目录 |
| `resources/` | — | 构建期下载与随包资源（xz、Magpie、默认配置） |
| `artifacts/` | — | 本地验证输出（已被 `.gitignore` 忽略） |
| `version.py` | — | 版本号单一数据源 |

## 运行链路

```text
web/src/main.tsx
  -> web/src/hooks/useChat.ts
  -> bun-backend/src/routes/chat-ws.ts
  -> bun-backend/src/server.ts callKernelRpc（in-process）
  -> bun-sidecar/src/kernel/bridge-pi.ts
  -> pi AgentSession
```

辅入口：`web/src/quick-chat/main.tsx` 是独立挂载的轻量聊天页（根组件在 `web/src/quick-chat/QuickChatApp.tsx`，不经过主路由 `router.tsx`），与主应用共享 store、主题与后端 API。`MediaViewer` 弹窗保持 `React.lazy` 按需挂载，其状态由 `web/src/components/common/mediaViewerStore.ts` 独立持有；画布/演示 Agent 桥在 `sessionConnection.ts` 中改为事件触发时动态 `import()`。

生成式 UI：模型回复中的 ` ```openui ` 围栏由 `web/src/genui/ChatGenUiBlock.tsx` 切分；文本段走 `StickerRichText`，围栏段走 OpenUI `Renderer`；`Query` 直连本机只读端点，按钮动作经 `actionHandler.ts` 白名单分发，写操作经 `@RequestWrite` 回到消息链路与审批门。

插件链路：`web/src/views/JetHubView.tsx` → `POST /api/jet-hub` → `bun-backend/src/plugins/dsh/http-bridge.ts` → 插件 RPC → pi 模型运行时。

## 前端（`web/src/`）

- 路由：`router.tsx` 与 `lib/route-preload.ts`（`ROUTE_LOADERS` 单一缓存加载器注册表）共用懒加载 loader；`preloadRoute(to)` 支持导航项悬停/聚焦/触屏意图预热，`scheduleRoutePreload()` 在首帧提交后立即预载 `/providers`、其余高频路由与常用汉字字体子集走串行 idle 队列（`saveData` 下关闭，不预载 `/cowork`）。`lib/overlay-preload.ts` 统一管理 `GlobalCommandPalette` 与 `SessionDrawer` 的共享懒加载 Promise，配合 `AppShell` 空闲预热（220ms 定时 + `requestIdleCallback`）消除首开 chunk 等待。`FeatureGate` 按 `/api/capabilities` 控制功能入口，不可用时进入 `FeatureUnavailableView`。页面覆盖对话、Cowork、记忆/角色/用户、提供商、设置/外观/隐私/阻止/能力、扩展/插件/Jet Hub/规则/协作、动态/活动/指标/帮助/偏好演化、引导与分享。
- API 与 WS：`api/` 按领域拆分；`hooks/useChat.ts` 为门面，事件层拆为 `hooks/chat/`：
  - `eventRegistry.ts`：`SERVER_EVENT_HANDLER_TYPES` 编译期登记表
  - `turnStore.ts`：轮次缓存与持久化
  - `sessionConnection.ts`：WS 连接、心跳、重连
  - `sessionEvents.ts` / `turnEvents.ts`：会话级与回合级事件处理（正文表情标记经 `utils/stickerTurnSync.ts` 150ms 节流原位替换，避免旧快照覆盖新 token）
  - `chatCommands.ts`：发送、协作、验收、取消与命令
  - `recap.ts`：闲置回顾
- Store：`stores/` 包含 `activity`、`capabilities`、`chat`、`cowork`、`extensionUi`、`frontend`、`health`、`jetHub`、`metrics`、`onboarding`、`plugin`、`provider`、`session`、`sessionTabs`、`workbench`。
- 组件：`components/layout/`（AppShell、KannaSidebar、Sidebar、FrontendPicker、SessionDrawer、命令面板）、`components/chat/`（对话、输入、模型选择、权限、协作、验收建议、会话树、`StickerPicker` 与 `StickerManagerDialog` 混合在线/离线表情选择与管理面板）、`components/common/`（`StickerRichText` 句内 32px `inline` vs 独占行 96px `large` 分流与 `Sticker`、`Markdown` 等）、`components/workbench/`（工作台宿主与各 Pane、Konva 设计画布）、`components/cowork/`、`components/extensions/`、`components/providers/`、`components/mcp/`、`components/jetHub/`、`components/ui/`、`components/tools/_shared/`。
- 模型页：`views/ProvidersView.tsx` 只做拼装；状态与请求在 `hooks/useProvidersPage.ts`；展示组件在 `components/providers/`（Runway 行、添加来源、创建表单、授权、高级设置）；预设与模型范围纯函数在 `lib/providerPresets.ts`、`lib/providerScope.ts`。
- 生成式 UI：`genui/` 包含 `library.tsx`（组件/动作白名单与 schema 提示词）、`segments.ts`（围栏切分与存在性判断）、`ChatGenUiBlock.tsx`、`actionHandler.ts`、`dataSources.ts`、`ChartView.tsx`、`chartGeometry.ts`。
- 样式层顺序在 `index.css` 固定：
  1. `solid-glass.css` — 基础 token、材质、动效（含 `--ease-spring-gentle/snappy/bounce` 弹簧曲线 token）、层级
  2. `theme-palettes.css` — 十套主题家族（4 youth + 6 classic）× 浅/深共 20 组语义 token
  3. `night-desk.css` — 默认纸面材质覆盖，浮层保留玻璃
  4. `kanna.css` — Kanna 壳层（`.kanna-shell`）与共享界面风格选择器
  5. `liquid-glass.css` — 可选液态材质，仅 `<html data-material="liquid">` 命中
  6. `page-shell.css`、`markdown.css` — 页面壳与正文排版
- 界面壳层：`lib/frontend.ts` 管理 `kanna`（默认）/ `classic` 两套壳层，写入 `<html data-frontend>`；`stores/frontend.ts` 同步本地缓存并通过 `/api/ui-preferences` 保存到数据目录。两套壳层共享同一后端、会话与主题 token；外观页 `FrontendPicker`、侧栏底部入口与命令面板均可切换。
- 主题：`lib/theme.ts` 是唯一入口，支持十套家族与浅/深两态（20 组；其中 4 套 youth 家族为 Catppuccin 猫咖奶泡、Rosé Pine 雾玫瑰、Ayu 琥珀暖阳、Vitesse 森屿极简官方开源色板，2.8.30 起替换自研 soda/sunset/peach/tide 并自动迁移旧 ID），默认 `graphite-dark`（2.8.28 起），存储键 `maxma.theme`；`Alt+T` 顺序换肤、命令面板 20 条换肤命令。外观页（`views/AppearanceView.tsx` + `appearance-studio.css` + `lib/themeGallery.ts`）为主题画廊优先：嵌套 `data-theme` 缩略预览、元气新潮/经典纸墨筛选、不落盘试穿模式（Esc/取消/离开页面自动还原）、随机灵感与默认「学习」样张。
- 动效体系：Kanna 侧栏激活胶囊由自研 `lib/nav-pill-spring.ts` 提供（`KannaSidebar` 已移出 `motion/react` 与 `@formkit/auto-animate` 首屏静态链，外部 motion/framer/auto-animate 模块均不进 `main` chunk）；解析弹簧数学（`springProgressAt` / `springDecayValue` / `springDecayVelocity` / `sampleSpringProgress`，支持欠/临界/过阻尼精确解与速度导数）集中在 `lib/motion-springs.ts`；全局按压回弹在 `lib/press-spring.ts`；`motion` 仅保留在按需懒加载的 `components/ui/segmented-control.tsx` 等组件；三形态固定舞台形变数学在 `lib/surface-morph.ts`（与主进程 `desktop/electron/companion-window.cjs` 共用零初速弹簧曲线）与 `views/companion/CompanionRoot.tsx`。主题切换 `lib/theme.ts` 使用 `startViewTransition` 交叉淡化（`index.css` 中 `::view-transition-old/new(root)` 时长 100ms，过渡期间 `data-theme-vt="running"` 下浮层毛玻璃临时休眠兜底）。
- 材质：`lib/material.ts` 管理 `paper`（默认）/ `liquid`，与主题正交。
- 密度：`lib/density.ts` 管理 `comfortable` / `compact`，只影响纵向节奏。
- 字号：`lib/typography.ts` 管理界面与代码各四档缩放，写入 `data-ui-scale` / `data-code-scale`；首帧由 `public/theme-boot.js` 同步。全站 CSS `font-size` 只用 `var(--text-*)`（`--text-micro` 有 12px 硬地板），页标题 `.page-title` 与空态主标题统一 `--text-title`(32px)；空态与会话共用 `--chat-measure`(960px) 与 `--chat-gutter`，防退化契约见 `web/tests/empty-state-layout.test.ts`。
- 对话交互：`lib/turnActivity.ts` 把相邻思考与工具调用归组为可折叠活动；`lib/pendingInteractions.ts` 派生待处理审批、询问与计划，Kanna 壳层在输入器上方停靠并保留历史回执。
- 设计守卫：`web/scripts/check-type-scale.mjs`、`check-css-weight.mjs`、`check-spacing.mjs`、`check-hardcoded-colors.mjs`；根脚本 `scripts/check-contrast.mjs`、`check-no-purple.mjs`、`check-chroma.mjs`、`check-accent-text.mjs`。规则见 [dev_docs/design-system.md](dev_docs/design-system.md)。

### 工作台

- 批量演示由 `deck_compose` 生成候选稿，`deck_compose_finish` 按页返修并保存。工作台与无面板通路共用版式、数据证据和交付检查；PPTX 导出与 Cowork 送审校验同一份文稿。

- `components/workbench/WorkbenchHost.tsx` 负责 Pane 布局、拖拽调宽、最大化与窄窗覆盖，并按侧栏之外的实际可用宽度保留至少 620px 对话空间；`panes.ts` 是 Pane 名称、图标、分组与懒加载器的唯一注册表（`rememberVisitedPane` 去重加入、`closeOpenPane` 移除并选相邻页签）；`paneProps.ts` 提供统一上下文；`WorkbenchPaneShell.tsx` 负责未关闭页签的切换保活与独立错误边界；`PaneOrderStrip.tsx` 只渲染已打开页签并提供逐个关闭入口，关闭页签或工作台立即卸载面板。桌面主窗口与独立弹出窗口由 `desktop/electron/window-sync.cjs` 做联动缩放。
- Pane 共 9 个：推理、任务与决策、设计画布、演示、**资料**（`materials`）、文件、变更、命令与内置浏览器。原「素材」「材料」两个面板已合并为 `MaterialsPane.tsx` 的统一资料列表：按「本会话 / 已收藏」与类型筛选、统一搜索，底层仍分别复用会话材料表与前端素材 IndexedDB（不新增存储、不丢 `materialId` 溯源与 `material_*` 工具）；旧持久化 `activeTab/sessionTabs = 'assets'` 自动映射到 `'materials'`。各来源入库按钮统一为「收藏到资料」（跨会话）与「存到本会话」（AI 可读、带来源）。左侧 Kanna 侧栏分组标题为「导航」，`/cowork` 入口为「项目任务」；工作台的 workspace 分组名为「资料与文件」。文件 Pane 支持工作区根管理、懒加载文件树、预览、CodeMirror 编辑、文档索引、Git 变更与命令运行器。
- `components/workbench/workspaceDraftCache.ts` 按工作区根缓存打开的 tab、编辑状态与未保存草稿，切会话/离开对话页或刷新后恢复，保存、丢弃或切换根时清理；Office 预览中选中的段落/单元格只经显式选区进入对话上下文。
- 命令运行器支持主动停止进程树与按次放行网络命令；长任务请求（`/workspace/run`、`/git/push`、`/git/pr`）使用独立的长超时。
- 文件、变更、命令面板通过 `workspaceRootsBus.ts` 同步工作区根列表变更；`changesModel.ts` 负责变更路径与分批暂存（重命名会同时带上旧路径）。
- `components/workbench/design/` 是 Konva 设计画布，包含画板、图层、检查器、卡片抽屉、选择/分组、导出与 Agent 操作桥。
- `components/workbench/deck/` 是工作台演示文稿：`DeckPane` 按容器宽度切宽/中/窄三档布局，缩略图栏、可编辑舞台与属性检查器共享同一份 `DeckDoc`；`useDeck` 负责撤销栈与 IndexedDB 自动保存，`deckAgentBridge` 让 Agent 的 `deck_*` 工具在当前会话真实面板上执行并跨窗口同步。文档模型与增量操作在 `lib/deck{Themes,Layouts,Operations,Storage}.ts`。
- 演示模板：`dev_docs/deck-template-source/` 存版式结构稿（hugohe3/ppt-master，MIT），`scripts/gen-deck-templates.mjs` 编译出 `lib/deckTemplates/*.json` 与 `bun-sidecar/src/tools/deck-templates.json`。`lib/deckTokens.ts` 解析语义色 token，`lib/deckTemplateRuntime.ts` 把模板页转成 `DeckSlide`，`lib/deckTemplateStore.ts` 存用户自定义模板（独立 IndexedDB），`components/workbench/deck/DeckTemplateGallery.tsx` 是画廊 UI。
- 桌面壳通过 preload bridge 提供文件系统、原生选择器、资源管理器定位与 `WebContentsView` 浏览器能力；纯 Web 形态按能力裁剪 Pane 并明确降级。

### 生成式 UI 约定

- 组件与动作只能来自 `library.tsx` 的白名单，props 受 Zod schema 约束。
- 每个组件的 schema 使用独立工厂函数，不能共享同一 `z.object` 实例。
- 动作参数保持单个位置字符串；`@RequestWrite` 是唯一写入口，缺失 `confirmWrite` 时 fail-closed。
- `library.prompt()` 是 schema 的单一事实源；`persona-prompt.ts` 只负责说明如何包围栏。
- 测试生成式 UI 时把会话权限设为 `auto`，避免技能读取被逐次确认阻塞。
- 相关单测：`web/tests/genuiAction.test.ts`、`genuiChart.test.ts`、`genuiSegments.test.ts`。

## 后端（`bun-backend/src/`）

- 装配：`server.ts`（进程骨架与 RPC 桥）、`app-routes.ts`（路由挂载）、`http-static.ts`（静态托管与 SPA fallback）。
- 对话：`routes/chat-ws.ts` 为门面，`routes/chat/` 拆为 `kernel-events.ts`、`client-messages.ts`、`turn-state.ts`、`ws-registry.ts`、`turn-watchdog.ts`；另有 `chat-turns.ts`、`chat-artifacts.ts`、`chat-evolution.ts`、`chat-model-fallback.ts`。
- 会话：`routes/sessions.ts`、`routes/session-compress.ts`、`const-session-store.ts`、`services/session-rehydrate.ts`。
- 模型提供商：`routes/providers.ts`（凭据信封加密）、`balance.ts`、`services/opencode-zen.ts`、`services/kilo-free.ts`、`routes/hardware.ts`、`routes/model-auth.ts`。
- MCP：`routes/mcp.ts`、`mcp-oauth.ts`、`mcp-auth.ts`、`mcp-test.ts`、`mcp-validation.ts`。
- 设置：`routes/settings.ts`、`settings-panels.ts`、`settings-global.ts`、`config-settings.ts`、`routes/ui-preferences.ts`（界面壳层偏好）。
- 记忆与人设：`routes/memory.ts`、`routes/persona.ts`、`routes/evolution.ts`、`evolution-ledger.ts`。
- 能力与扩展：`routes/capabilities.ts`、`routes/plugins.ts` + `plugins/`、`routes/extensions.ts`、`extensions-config.ts`、`routes/extension-market.ts`。
- 表情：`routes/stickers.ts`、`sticker-upload.ts`、`sticker-favorites.ts`、`stickers/`（服务 `service.ts`、统一解析与在线缓存飞轮 `resolve.ts`、构建、市场、迁移、兼容层）。在线源为 memecub，接口 `POST /api/stickers/resolve` 与 `/api/stickers/online/{status,search,import}`；详见 [dev_docs/sticker-system.md](dev_docs/sticker-system.md)。
- Cowork：`routes/cowork.ts`、`cowork-projects.ts`、`cowork-schedules.ts`、`cowork-connectors.ts` 与 `services/cowork-*`。
- Cowork 通知：`GET /api/cowork/notifications/events` 提供跨任务 SSE，`CoworkNotifications.tsx` 在应用壳订阅并按事件去重，通知进入 `/cowork?task=<id>`。
- 演示验收：工作台通过 `routes/cowork-deck-reviews.ts` 提交已同步的文稿修订，`cowork-deck-review-store.ts` 将送审状态与 PPTX 快照绑定。退回后回原会话共编，交付包引用已验收的产物版本。
- 工作台：`routes/workspace.ts`、`routes/git.ts`、`routes/files.ts`、`routes/decks.ts`、`routes/code-index.ts`、`routes/doc-index.ts` 与 `services/workspace-*`、`services/git-service.ts`、`services/command-runner.ts`。
- 可观测与安全：`routes/activity.ts`、`metrics-route.ts`、`metrics.ts`、`diagnostics.ts`（含只读 `GET /api/diagnostics/realtime-perf` 聚合最近 50 条实时链路性能记录，沿用 token 鉴权）、`error-collector.ts`、`health.ts`、`runtime-status.ts`、`audit-log.ts`、`transcripts.ts`、`auth.ts`、`middleware/{auth,rate-limit,request-log,loopback}.ts`、`security/credential-envelope.ts`。
- 其他：`routes/upload.ts`、`collab.ts`、`deferred-runs.ts`、`restart.ts`、`maxma-blocker.ts`、`rules.ts`、`tools.ts`、`news.ts`、`onboarding.ts`、`genui-spike.ts`、`core.ts`。
- 存储：`db/core.ts`（`SCHEMA_VERSION = 15`，迁移只追加）、`yaml-store.ts`、`app-paths.ts`、`app-version.ts`、`cors-config.ts`。

## 引擎（`bun-sidecar/src/`）

- 桥接入口：`kernel/bridge-pi.ts` 负责会话创建、RPC 分发与事件订阅；`kernel/bridge/` 按主题拆分：
  - `shared.ts`、`permission-write.ts`、`session-lifecycle.ts`、`interaction.ts`、`settings-permission.ts`、`plan-goal.ts`、`session-tree.ts`、`context-export.ts`
  - `create-session.ts`、`subscribe.ts`、`session-rpc.ts`、`runtime-host.ts`、`model-auth.ts`、`model-scope.ts`、`packages.ts`
- Kernel：`pi-session`、`prompt`、`events`、`approval-gate`、`permission-decision`、`plan`、`goal`、`task-graph`、`mcp`、`model`、`tools`、`skills`、`subagent`、`extensions`、`plugin-models`、`opencode-zen`、`kilo-free`、`persona-prompt`、`engine-info`、`shell-availability`、`shell-health`、`path-policy`、`command-policy`、`at-files`、`project-paths`、`project-trust`、`agent-audit`、`session-catalog`、`session-import` 等。
- 工具：`tools/` 包含 `browser`、`canvas`、`canvas-broker`、`deck`、`deck-broker`、`deck-pptx`、`deck-import`、`deck-templates.json`、`code`、`cowork`、`doc`、`memory`、`memory-doc`、`merge-memory`、`remember-memory`、`office`、`office-edit`、`ooxml`、`pptx`、`patch`、`rules`、`stickers`（`send_meme` 极省常驻 schema；`promptEnabled:false` 时三表情工具不注册且 `stickerPrompt` 零注入，契约见 `kernel/persona-prompt.ts` 与 `kernel/tools.ts`）、`web`。
- 引擎契约：`kernel/pi-contract.ts` 是 Maxma 引用 pi 名称的单一来源（导出符号、事件、工具、ThinkingLevel、provider api、settings 路径、RPC 方法、事件登记）。
- 契约校验：`tests/pi-contract.test.ts`（对账已安装引擎）、`tests/engine-boundary.test.ts`（边界与版本/锁一致）、`tests/contract-snapshot.test.ts`（我方映射快照）。
- 权限：四档 `read_only` / `ask` / `operate` / `auto` 在 kernel 内生效，语义见 [dev_docs/permission-modes.md](dev_docs/permission-modes.md)。

### Windows SQLite 句柄约束

Bun 在 Windows 上，`db.prepare(sql)` 会让文件句柄存活到进程结束，`db.close()` 后删除或重命名仍可能 `EBUSY` / `EPERM`；`db.query(sql)` 的缓存语句会在 `close()` 时释放。需要删除或改名所在目录的数据库一律使用 `db.query()`，不要使用 `db.prepare()`。主库 `maxma.db` 只读写、不删除/改名。测试临时目录由 `scripts/reap-test-tmp.mjs` 兜底回收。

## 桌面（`desktop/`）

- 本地备份与迁移：「设置 → 维护」通过 `portable-backup-ipc.cjs` 选择目录，`portable-backup.cjs` 创建或校验带清单的备份。恢复于后端启动前落盘，`portableBackupStorage.ts` 恢复前端本地文档与偏好。备份选项独立控制模型凭据。

- `electron/main.cjs`、`preload.cjs`：窗口生命周期、原生选择器、资源管理器定位、窄接口 bridge（含 `window.maxmaDesktop.voice` 本地离线听写与朗读桥）。
- `electron/browser-view.cjs`：多页签 `WebContentsView`（最多 8 个）、独立 CDP、共享隔离会话、导航历史、下载与网络策略。
- `electron/browser-cdp.cjs`：无障碍快照与原生鼠标/键盘/拖拽/上传。
- `electron/browser-agent-server.cjs`：loopback Agent 控制端点（随机 secret、动作白名单、request_id 去重）。
- `electron/browser-net-policy.cjs`、`browser-downloads.cjs`、`path-actions.cjs`：allowlist、下载文件名与大小边界、路径打开限制。
- 输入栏听写：`web/src/components/chat/useVoiceDictation.ts`（桌面端走本地离线 Whisper + AudioWorklet `/pcm-worklet.js`，纯 Web 回退修复后的 Web Speech）+ 纯函数草稿状态机 `web/src/lib/dictation-draft.ts`（partial 整段替换、final 去重、手动编辑优先，默认只填草稿手动发送）。
- 本地语音与桌面助手：`electron/voice-whisper.cjs`（本地 whisper-server 生命周期、随机 `--request-path` 鉴权、串行单飞与预览跳过、60s 空闲回收）、`electron/voice-vad.cjs`（`Room` 底噪自适应与片段 VAD、16kHz 重采样与 WAV 封装、`pauseMs` 句尾停顿实测）、`electron/voice-tts.cjs`（Piper 常驻热进程 `--output_raw` 流式 PCM 合成 + 整句 WAV 回退、`MAXMA_VOICE_TTS_STREAM` 开关、首声 `first_chunk` 事件）、`electron/desktop-helper-client.cjs`（`desktop-helper.exe` JSON Lines 子进程管理；`ttsOnly` 隔离实例拒绝桌面操控命令）；`desktop/helper/` 下 C# 源码（`DesktopHelper.cs`、`TtsPlayer.cs` WinMM 播放与毫秒级 `waveOutReset`、64 块预分配缓冲池流式 `speak-pcm-start/chunk/end` 与 `tts_first_chunk`、`UiaControls.cs` UIA 快照与窗口激活，均限 C# 5 语法由 Windows 自带 `csc.exe` 预编译）；`electron/speech-asr-client.cjs`（speech-asr.exe 独立进程 JSON Lines 管理、超时与退出清理）、`electron/voice-asr-sherpa.cjs`（引擎选择/设置持久化/流式 begin-push-end 串行桥接/未就绪自动回退 Whisper/异步自检）、`electron/voice-model-downloader.cjs`（多镜像下载、.part 原子替换、SHA-256 与防路径逃逸、已装模型保护）；C# 独立子进程源码在 `desktop/helper-asr/`（`SpeechAsr.cs` 支持 online-transducer / online-paraformer / offline-sensevoice 与 `--self-test` 偏移核验、`SherpaNative.cs` UTF-8 指针解码与 WAV 重采样、`SherpaLayouts.g.cs` 由 `scripts/gen-sherpa-capi-csharp.mjs` 从官方 c-api.h 生成显式 FieldOffset）；构建与验收脚本：`scripts/prepare-sherpa-runtime.mjs`（钉死 v1.13.8 官方 tar.bz2 与 3 个 DLL SHA-256）、`scripts/build-speech-asr.mjs`（C#5 /platform:x64 零警告独立编译）、`scripts/verify-sherpa-asr-rt03.mjs`、`scripts/verify-asr-ui-rt03.mjs`、`scripts/verify-packaged-sherpa-rt03.mjs`，模型清单在 `resources/voice-sherpa/models-catalog.json`；`electron/realtime-perf-log.cjs`（主进程侧实时性能 JSONL 追加落盘）；`bun-sidecar/src/kernel/telemetry-relay.ts`（OpenAI/DeepSeek/Anthropic/Pi 缓存 token 归一化与 TTFT/首工具耗时落盘，`subscribe.ts` 采集）；前端 `web/src/components/settings/VoiceAsrModelsCard.tsx`（语音模型一键下载与默认引擎切换）、`web/src/components/settings/LiveFastModelCard.tsx`（语音快模型槽位与专用会话开关）；`web/src/lib/liveFastModel.ts`（`maxma_live_fast_model` 存储与纯函数回退解析）与 `web/src/lib/voiceAgentClient.ts`（独立 `desktop-voice` 会话 WS 客户端、流式正文帧解析、`cancel` 立即结算并忽略迟到 token）与 `web/src/components/settings/RealtimePerfCard.tsx`（设置→语音性能看板）与脚本 `scripts/benchmark-realtime-baseline.mjs`、`scripts/verify-realtime-perf-rt00.mjs`；RT-02 流式 TTS 验收：`scripts/verify-stream-tts-rt02.mjs`、`scripts/verify-packaged-stream-tts-rt02.mjs`。
- 语音与 TTS 运行时准备：`scripts/prepare-voice-runtime.mjs`（下载/离线缓存 SHA-256 校验、安全解压、暂存 `dist/electron-runtime/whisper` 与 `tts`、`--offline-only` / `--smoke`），`scripts/build-desktop-helper.mjs`（`csc.exe` 零警告编译），`scripts/verify-voice-runtime-vp00.mjs`（端到端最小验收）。锁定清单在 `resources/whisper/manifest.json`（二进制与模型缓存于 gitignore 的 `resources/whisper/cache/`），测试中文 WAV 在 `scripts/fixtures/`。
- 悬浮球三态：`electron/companion-window.cjs`（借鉴 Desktop-Claw **双窗口管理器**：`orbWin` 固定 72×72 `transparent: true` 真像素 alpha 小球窗、尺寸永不改变，绝无全屏透明窗黑屏风险；`panelWin` 非透明定尺寸面板窗 compact=420×680 / full=workArea；只隐藏不销毁保活，绝不接入 `windowResizeSync`）、`electron/companion-desktop.cjs`（主进程 IPC/原生右键菜单/跨窗口会话转发/主窗口 close 拦截到托盘装配）、`electron/companion-tray.cjs`（Tray 菜单与 `Alt+M` 全局热键冲突回报）；前端 `web/src/views/companion/OrbRoot.tsx`（`?companion=orb` 懒加载挂载纯球页）与 `web/src/views/companion/CompanionRoot.tsx`（`?companion=panel` 面板页，顶层单个 `BrowserRouter`，`CompactView` 与 `router.tsx` 导出的无壳 `AppContent` 保活隐藏不卸载以共享同一条会话 WS 与保留滚动）、`LiquidMorphStage.tsx`（空闲完全隐藏覆盖壳；过渡用无模糊滤镜的贝塞尔液团裁剪 + 真实快照拉伸 + 6 液滴贴边蠕动 + 拍 3 WebGL 波浪与“咚”音效 + `reduced-motion` 降级）、`liquid-waves.ts`（WebGL1 BGRA 直传折射着色器与降级）、`web/src/lib/companion-motion.ts`（纯函数弹簧/双抖/波浪/贝塞尔液团时间轴）、`web/src/components/companion/OrbView.tsx`（莫比乌斯带参数方程离线生成的 3D 金属面片，中心 50% 50% 旋转不偏移）、`CompactView.tsx`（复用 `ChatWindow`/`ChatInput`/`PendingInteractionDock` 与本地听写键）。
- Codex 编码对标三件套（RT-07，按需 deferred）：`desktop/pty-host/PtyHost.cs`（独立 `pty-host.exe` 源码目录，Win32 `CreatePseudoConsole` + Job Object `KILL_ON_JOB_CLOSE`，JSON Lines `start/write/resize/kill/list/exit` 协议，C#5 零警告 ≤600 行）与编译脚本 `scripts/build-pty-host.mjs`（已接入 `build-desktop-portable.ps1` 与 ZIP 条目门禁 `resources/maxma/helper/pty-host.exe`）；`bun-sidecar/src/terminal/pty-host-client.ts` 与 `bun-sidecar/src/tools/terminal.ts`（`exec_command`/`write_stdin` 持久会话、单行哨兵完成检测、`yield_time_ms` 超时返回 `session_id`、64KB 截断、会话隔离管理）；`bun-sidecar/src/tools/patch-parser.ts` 与 `apply-patch.ts`（Codex `apply_patch` JSON 兼容工具、精确+缩进/空白模糊唯一匹配、多匹配带候选行号拒绝、`resolveInside` 越界/符号链接拦截与内存预演事务原子落盘）；前端与路由：`bun-backend/src/services/git-service.ts` / `routes/git.ts` `gitDiscardWorktree`（`POST /api/git/discard-worktree` 整文件工作区回退、显式确认、拒绝删除未跟踪文件、`:(literal)` 防 pathspec 注入）、`ChangesPane.tsx` 整文件回退按钮与粒度说明、`ChatWindow.tsx` / `ChatView.tsx` 消息旁「回退到本轮之前」确认入口（并修复消息 `onAction` 硬编码 `index:-1` 导致轮次定位失效的存量 bug）；`bun-sidecar/src/kernel/bridge/session-tree.ts` `switchBranchAndSyncMessages`（公开 API 同步分支叶与 `agent.state.messages`，修复 undo/checkpoint restore 不同步上下文存量 bug）。测试：`bun-sidecar/tests/apply-patch-rt07.test.ts`（28 例）、`terminal-rt07.test.ts`、`bun-backend/tests/git-discard-rt07.test.ts`、`scripts/verify-codex-ux-rt07.mjs` 与 `_ui-rt07-driver.cjs`（Electron 真实界面 E2E）。
- 极速云语音网关（RT-06，可选默认关）：`electron/realtime-voice-gateway.cjs`（OpenAI Realtime 风格 WS 网关 + DashScope Omni 占位适配、子协议鉴权、`session.update` 双工具注册、`call_id` 去重与工具串行回传、`response.cancel` 打断、结构化握手错误、`createDesktopAgentExecutor` 回环桥接本地安全服务端并强制 `mode:controls` 零截图）与 `electron/realtime-voice-session.cjs`（会话编排、24k PCM 流式播放器复用 `speak-pcm-*`、`realtime-voice-api-audit.jsonl` 本地审计不含 Key、失败一次即回退本地）；`voice-service.cjs` 接入 `get/set-realtime-api-config` IPC（默认 off 零外部 WS、baseUrl 与数据边界确认校验、配置查询不回传 Key 明文、与 ASR 设置合并写盘互不覆盖）；前端 `web/src/components/settings/RealtimeVoiceApiCard.tsx`（设置→语音卡片，明示计费与音频上传边界）与测试 `desktop/tests/realtime-voice-gateway-rt06.test.mjs`（9 用例含真实本地安全服务端穿透）。
- RT-08 总集成验收脚本与工具：`scripts/verify-packaged-rt08.mjs`（正式 ZIP 全新 `os.tmpdir()` 解压直跑综合 E2E：SHA/包体、`pty-host.exe` 协议实测、包内 `app.asar` 实时语音套件与桌面安全/3 步宏/抢占探针、悬浮球 10 次循环 WS 0 新建与四角像素 alpha 透明校验、优雅退出孤儿清理）、`scripts/verify-live-voice-rt08.mjs`（适配 RT-05 `desktop-voice` 专用会话默认开启后的实时语音闭环验收，以模型服务真实请求数与 `getLiveState().stats` 判自动发/朗读/插话/回声/停止/物理麦隐私）；`bun-sidecar/src/kernel/tools.ts` 支持 `MAXMA_PATCH_PARSER=legacy` 关闭 Codex `apply_patch` 仅保留旧编辑工具；`web/src/hooks/useLiveVoice.ts` 统一 `cancelTurnStreams` 修复插话/停止/暂停事件漏取消专用 `VoiceAgentClient` 的回归。
- 降本提效与语音会话生命周期（成本审计专项）：`web/src/lib/voiceAgentClient.ts`（`handleFrame` 对含 BUSY 在内的所有错误帧统一拒绝 Promise 并清空 `activeTurn`、BUSY 按 `BUSY_RETRY_DELAYS_MS` 有界退避重试、意外断线结算在途 Promise、`close()` 同步先取 `sessionId` 再关连接并调 `DELETE /api/sessions/:id` 释放后端内存会话）；`bun-backend` 对 `runtime_mode='desktop-voice'` 透传 `in_memory: true`（不写磁盘 JSONL 不进历史）并在 `GET /api/sessions` 过滤 `record.runtimeMode === 'desktop-voice'`（sidecar `create-session.ts` 在记录上打 `runtimeMode` 标记）；`desktop/electron/voice-tts.cjs` Piper worker 空闲 TTL 自动卸载（`opts.workerIdleMs` / `MAXMA_VOICE_TTS_WORKER_IDLE_MS` 默认 5 分钟，`_resetWorkerIdleTimer` 在合成行完成、播放完成与 `speak` 活动时复位，忙碌态 `pumping/queue/inHelper/collect` 保护不误杀）；`bun-sidecar/src/tools/terminal.ts` 终端管理器在会话表清空后空闲 `idleHostMs`（默认 60s，`MAXMA_TERMINAL_IDLE_HOST_MS`）自动 `dispose` 并从 `sessionManagers` 回收、上限 8 个管理器；`persona-prompt.ts` `capabilitiesBlock` 只单列 deferred 场景工具（去掉与系统工具声明重复且混杂 active/deferred 的内联全量 `工具：` 列表）并在 `config/personas/AGENTS.md` 统一口径、去除重复 `设计画布` 段；`bun-sidecar/src/kernel/tools.ts` 单次计算 `isDesktopAgentAvailable()` 复用。测试：`bun-sidecar/tests/real-request-budget.test.ts`（直接截获真实 HTTP 出站请求体锁定完整工具 schema 与提示词预算，补旧探针漏算内置工具与 `tool_search` 的盲区）、`web/tests/voice-agent-client.test.ts`、`desktop/tests/tts-worker-idle.test.mjs`、`bun-backend/tests/voice-session-lifecycle.test.ts`、`bun-sidecar/tests/terminal-idle-host.test.ts`。
- 实时语音对话：`electron/voice-live-controller.cjs`（实时状态编排、barge-in 180ms 人声判定与主进程即停 TTS、多句回声过滤、停止词容错 PAUSED）+ `electron/voice-live-session.cjs`（纯状态机与相似度）；前端 `web/src/hooks/useLiveVoice.ts`（连接 `voice` 桥与现有 `useChat`、流式正文切句朗读）+ `web/src/views/companion/LiveVoiceBar.tsx`（小窗实时语音控制条、首次隐私确认、字幕、暂停/继续/打断）+ `web/src/lib/speech-tts.ts`（Markdown 清洗与流式切句缓冲）；`useTts.ts` 桌面端改走本地 Piper。
- 原生桌面控制：`electron/voice-local-intent.cjs`（本地白名单快速意图 + `pinyin-pro` 拼音同音容错，vendor 包由 `scripts/build-pinyin-vendor.mjs` 生成在 `electron/vendor/` 随 `app.asar` 分发）；`electron/desktop-policy.cjs`（payment/delete/send 风险策略与 open_app 白名单）、`electron/desktop-control.cjs`（非 `ttsOnly` 的 `HelperClient` 封装、UIA label 缓存防伪造洗白、急停锁存与同步停机 `stopSync`）、`electron/desktop-agent-server.cjs`（`127.0.0.1` 回环随机口 + 0600 secret + pid 写 `<data>/api/data/desktop-agent.json` + `request_id` 60s 幂等与参数哈希冲突拒绝 + 原生确认强制拦截，优雅退出删配置并断开连接）；`bun-sidecar/src/tools/desktop.ts`（`desktop_observe` / `desktop_act`，默认 `controls` 纯文本控件表零截图、`invoke`/`ValuePattern` 原生优先、`requestKey` 幂等、`outcome_unknown` 禁盲重试，deferred 按需注册）；C# `desktop/helper/UiaControls.cs`（稳定语义 token id 与最新 RuntimeId 映射、增量缓存 `History`、事件订阅挂载、单遍收集表格/正文节点）、`desktop/helper/DesktopDiff.cs`（C#5 增量 diff 与 `--self-test-diff` fixture，算法借鉴 MIT `sbroenne/mcp-windows` `SnapshotDiffEngine`）、`desktop/helper/UiaSignal.cs`（`StructureChangeSignal` 容量 1 信号量合并、`RemoveStructureChangedEventHandler` 强制退订与 `--self-test-signal` 泄漏自检）、`desktop/helper/UiaPatterns.cs`（`GridPattern` 表格前 ≤20 行摘要与 `TextPattern` 正文摘要）；C# `desktop/helper/DesktopActions.cs`（UIA `Invoke`/`Toggle`/`ValuePattern` + `SendInput` Unicode 兜底、防串点 `window_changed` 与 24px 偏移 `stale_target` 校验、`AttachThreadInput` 可靠前台激活 `open_app`）与 `DesktopSecurity.cs`（过滤 INJECTED 的低级键鼠钩子、`confirm-native` 仅非注入物理鼠标可批确认窗、急停释放修饰键）。测试：`scripts/verify-desktop-helper-vp04.mjs`（底层 9 项）与 `scripts/verify-desktop-agent-vp04.mjs`（真实 Agent 工具闭环 dev/正式 ZIP 双模式）。
- `electron-builder.config.cjs`：桌面包配置；`extraResources` 从 `externals.json` 派生（`runtimeDir/whisper`、`runtimeDir/tts`、`runtimeDir/helper` 自动映射至 `resources/maxma/{whisper,tts,helper}`）。

## 契约与规范

- [dev_docs/build-and-artifacts.md](dev_docs/build-and-artifacts.md) — 构建流程、固定产物位置与验证（唯一事实源）
- [dev_docs/design-system.md](dev_docs/design-system.md) — 材质、字号、动效、主题、守卫与交互约定
- [dev_docs/sticker-system.md](dev_docs/sticker-system.md) — 表情存储、L1–L3 混合检索、memecub 在线缓存飞轮、0 Token 开关、路由、工具、市场与迁移
- [dev_docs/sticker-captions.md](dev_docs/sticker-captions.md) — 内置表情语义标注
- [dev_docs/permission-modes.md](dev_docs/permission-modes.md) — 四档权限模式
- [dev_docs/realtime-human-agent-collaboration.md](dev_docs/realtime-human-agent-collaboration.md) — Brief / Live steering / Review 协作协议
- [dev_docs/cowork-rollback.md](dev_docs/cowork-rollback.md) — Cowork 数据备份与回滚
- [dev_docs/conventions/git-conventions.md](dev_docs/conventions/git-conventions.md) — 提交与分支规范
- [dev_docs/adr/](dev_docs/adr/) — 架构决策记录
- `dev_docs/typecheck-baseline.json` — 类型债基线（`scripts/check-type-budget.mjs` 消费，只准降）
- `dev_docs/file-size-baseline.json` — 文件体量基线（`scripts/check-file-size-budget.mjs` 消费，只准降）
- `web/scripts/type-scale-baseline.json` — 排版守卫基线（只准降）

文档目录约定：`docs/` 只放现行规范与契约；历史决策放在 `dev_docs/adr/` 或 git 历史中。验证截图、日志与临时报告写入被忽略的 `artifacts/`，不进入版本控制。

## 开发命令

```text
install.bat / start.bat
cd bun-backend && bun run src/server.ts       # 后端 :8000
cd web && npm run dev                          # 前端 :5173
cd bun-backend && bun test                     # 后端测试
cd bun-sidecar && bun test                     # 引擎测试
cd bun-sidecar && bun x tsc --noEmit           # 引擎类型
cd web && npx tsc --noEmit                     # 前端类型
cd web && bun test                             # 前端单测
cd web && npm run lint                         # 本次改动 ESLint
cd web && npm run build                        # 前端构建 → web/dist
node scripts/check-file-size-budget.mjs        # 体量棘轮
node scripts/check-type-budget.mjs             # 类型债棘轮
bash scripts/verify-all-gates.sh               # 交付前全部闸门
```

## 工具脚本（`scripts/`）

| 脚本 | 用途 |
| --- | --- |
| `verify-all-gates.sh` | 交付前全量闸门：三端测试/类型、覆盖率、构建、样式守卫、能力生成校验、体量棘轮 |
| `reap-test-tmp.mjs` | 回收测试留在系统临时目录的 `maxma-*` 目录，`--dry-run` 只列不删 |
| `check-core-coverage.sh` | 核心模块行覆盖率门槛 |
| `check-file-size-budget.mjs` | 单文件体量棘轮（>800 行入基线，只准降） |
| `check-type-budget.mjs` | 类型债棘轮 |
| `check-accent-text.mjs` / `check-contrast.mjs` / `check-no-purple.mjs` / `check-chroma.mjs` | 主色填充锁、对比度、无紫、饱和度守卫 |
| `gen-capabilities.ts` | 生成/校验能力清单 `capabilities.generated.ts` |
| `git-pr-flow.sh` | 分支与 PR 流程 |
| `upgrade-pi.mjs` / `swap-engine.mjs` | 仓库内受控升级 pi 引擎 / 已部署产物替换外置引擎并运行便携冒烟 |
| `fetch-magpie-installer.mjs` | 下载官方 Magpie 安装包到 `resources/magpie/` |
| `build-sticker-pack.ts` / `audit-sticker-licenses.ts` | 重建内置表情索引 / 审计市场目录字段 |
| `pack-portable-zip.py` | 把 `dist/web-portable` 打成顶层目录为 `MaxmaHere` 的发布 zip 并生成 `.sha256` |
| `cowork-backup.ps1` / `cowork-rollback.ps1` | 备份与恢复 `api/data`、配置与 Cowork 产物 |
| `smoke-e2e-roundtrip.mjs` | 直连 WS 的回合冒烟（本地假服务，零额度） |
| `verify-free-models.mjs` | 免费模型渠道可用性检查 |
| `verify-portable-user-path.mjs` / `verify-portable-no-bash.mjs` | 便携包用户路径与无 bash 降级验证 |
| `verify-desktop-render.ps1` | 桌面包壳与渲染层验证 |
| `verify-ui-chat-roundtrip.mjs` | 真实前端聊天往返 |
| `verify-ui-capabilities.mjs` / `verify-ui-extension.mjs` / `verify-ui-session-tree.mjs` | 能力页、扩展 UI 往返、会话树界面验证 |
| `verify-ui-settings.mjs` / `verify-ui-thinking-separation.mjs` | 设置页键可见性、思考内容与正文分离 |
| `verify-ui-visual.mjs` | 关键页面宽/窄窗截图与基础探针，输出到 `artifacts/visual/` |
| `verify-ui-workbench.mjs` | 工作台、浏览器、设计画布全流程，截图输出到 `artifacts/visual/` |
| `verify-ui-stickers.mjs` | 表情选择器/管理面板交互与像素回归，基线在 `artifacts/visual/sticker-baseline/` |
| `verify-ui-permission-modes.mjs` | 四档权限界面矩阵，截图目录由 `PERMISSION_SHOT_DIR` 指定 |
| `verify-theme-first-paint.mjs` | 10 个主题首帧一致性，截图目录由 `THEME_SHOT_DIR` 指定 |
| `verify-ws-outage.mjs` | WS 断线重连与在途轮次恢复，截图目录由 `WS_OUTAGE_SHOT_DIR` 指定 |
| `_ui-*-driver.cjs` | 由对应 `verify-*` 脚本启动的 Electron 驱动，不单独运行；选择器使用 `data-slot` / `aria-label` 语义钩子 |

验证脚本的截图与日志统一写入 `artifacts/visual/` 或 `artifacts/validation/`；`artifacts/` 已被 `.gitignore` 忽略。

## 打包

| 形态 | 命令 | 产物位置（固定） |
| --- | --- | --- |
| 前端静态文件 | `cd web && npm run build` | `web\dist\` |
| 后端 bundle | `build\build-server.bat` | `dist\bun-server\` |
| Web 便携包 | `build-portable.bat` | `dist\web-portable\` |
| Electron 桌面包 | `powershell -File build-desktop-portable.ps1` | `dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip` + `.sha256` |

产物不进版本控制，交付通过重建与拷贝完成。`web\dist` 由 `web/scripts/clean-dist.mjs` 在每次构建前清理旧条目，Vite 忽略 `dist` 与 `dist_old_*`；桌面链暂存 `web\dist` 前同样先清后拷。详细结构、依赖顺序、验证命令与编码约束见 [dev_docs/build-and-artifacts.md](dev_docs/build-and-artifacts.md)。

## 版本与发布

- `version.py` 是版本号单一数据源；`web/package.json`、`desktop/package.json` 必须与它一致。
- 发布版本 tag 使用 `v<版本>`，且与对应提交的 `version.py` 一致。非版本锚点使用 `checkpoint-<日期>`、`milestone-<名>`、`stage-<号>-<名>`，不使用版本号形式。
- 发布流程：通过全量闸门 → 重建 Web/桌面便携包 → 运行冒烟与用户路径验证 → 用 `scripts/pack-portable-zip.py` 生成发布 zip 与 `.sha256` → 上传 GitHub Release 并核对资产摘要。
