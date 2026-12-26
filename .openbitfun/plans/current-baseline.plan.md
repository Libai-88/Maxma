# Maxma 当前基线与后续计划（唯一活跃规划文档）

> 本文件是 `.openbitfun/plans/` 下唯一保留的规划文档，原地更新，不为每一轮另建文件。
> 历史阶段计划、R 系列验收报告与成本审计流水已按 2026-12-26 工作区整理要求移除，需要回溯时查 Git 提交历史。
> 代码结构与入口以 [PROJECT_INDEX.md](../../PROJECT_INDEX.md) 为准；视觉与交互红线以 [dev_docs/design-system.md](../../dev_docs/design-system.md) 与 [docs/brand-guidelines.md](../../docs/brand-guidelines.md) 为准。

## 1. 当前基线状态（v2.8.32）

- 仓库：`Libai-88/Maxma`，主分支 `main`。
- 代码基线 commit：`93193787`；文档与升版基线 commit：`86e42012`。
- 版本号：`v2.8.32`（`version.py`、`web/package.json`、`desktop/package.json` 三处一致），`api/data/news.yaml` 共 121 条更新日志。
- 基线验证：Web `bun test` 803 pass；desktop `bun test` 107 pass；`tsc --noEmit` 通过；GitHub Actions 5 项检查在基线 commit 全部通过。
- 便携成品：`dist/electron-portable/MaxmaHere-2.8.32-portable-x64.zip`（SHA-256 见同目录 `.sha256`）与同目录可直接运行的 `win-unpacked/`。本机测试用的 16 个语音模型已放在 `win-unpacked/resources/maxma/data/voice-models/` 与外层 `D:\Maxma\voice-models\`，便携包默认不内置语音模型、支持软件内一键下载与进度显示。

## 2. 现行产品与工程契约摘要

### 架构与后端
- Electron 桌面壳（`desktop/`）+ Bun Sidecar 内核（`bun-sidecar/`，对接 Pi 引擎）+ Bun 后端服务（`bun-backend/`）+ React/Vite 前端（`web/`）。
- Pi 引擎升级遵循成熟上游优先原则：升级后需走依赖闭包（`externals.json`）、内核测试与便携包冒烟流程，详见 `docs/pi-engine-upgrade.md`。

### 前端 UI/UX、主题与动效
- 主界面为 Kanna 风格壳与共享滑动胶囊导航；主题采用成熟开源官方色板骨架（含 Ayu Mirage、Rosé Pine、Catppuccin、Vitesse 等深色/浅色家族，无紫约束），禁止随手调色，颜色落点遵循语义层规则。
- 可读字号底线（用户实测拍板）：`--text-micro` `max(12px, …)` 硬地板 12px、`--text-caption`/`--text-meta` 13px、`--text-ui` 14px、`--text-body` 16px、`--text-code` 13px；任何页面禁止再出现 `<12px` 的蚂蚁字。全站 CSS `font-size` 只用 `var(--text-*)`（`check-type-scale.mjs` 查 px/rem/calc/clamp 字面量），页标题与空态主标题统一 `--text-title` 32px。
- 空态与会话共享几何：`.kanna-shell .chat-column` 定义 `--chat-measure: 960px`、`--chat-gutter: clamp(16px, 4vw, 36px)`（≤900px 为 12px），Hero、起步卡（宽屏 4 列、`max-width:1540px` 退 2×2）、`.chat-thread`、`.chat-input-inner` 共用同一 measure 与 gutter；防退化契约在 `web/tests/empty-state-layout.test.ts`。
- 玻璃模糊 `backdrop-filter` 预算上限 10/10，守护动效流畅度。
- 悬浮球 / 小窗 / 全屏三形态：`orbWin` 固定 72×72 真透明像素球窗与定尺寸 `panelWin`（compact 420×680 / full workArea）双窗口保活切换，全屏控制位避开左上导航与右上安全区；任何形态切换不得打断实时语音或音乐播放。

### 语音与桌面实时操控
- 语音识别支持本地模型一键下载（带真实下载进度）与外部 ASR；全局快捷键走原生钩子（C# Helper，按住说话 PTT）。
- 实时操控电脑**不全局关闭思考**：按指令形态分档，复杂多步指令保留必要推理档位，避免模型变蠢；本地白名单快速意图兜底高频操作延迟。
- 桌面控制走 Windows 原生底层：UIA 控件语义优先（`invoke`/pattern）+ 增量 diff + `SendInput` 兜底；本地回环随机端口 + secret 鉴权、`request_id` 幂等、风险操作原生物理点击确认与急停锁存。

### 成本与提示词预算
- 每轮固定系统提示词与工具 schema 预算采用棘轮基线：只允许降、不允许无理由上涨；与上游 Pi 相比多出的 token 必须能说明买到的体验/能力价值，冗余即删。
- 守卫测试：`bun-sidecar/tests/persona-budget.test.ts`、`bun-sidecar/tests/real-request-budget.test.ts`、`scripts/check-token-budget.mjs`。

## 3. 工作区整洁规范（2026-12-26 整理后生效）

1. 截图、量尺 JSON、探针脚本和验收中间产物**不放进仓库工作区长期留存**：临时验证输出放系统 `%TEMP%` 下独立目录，验证完即清理。
2. `dist/` 只保留构建缓存（`cache/`）和当前基线成品（`electron-portable/`）；桌面打包脚本自动在构建前后清理旧产物与暂存目录。
3. `artifacts/` 为临时产物目录，用完可整体清空；像素基线需要时用 `scripts/verify-ui-visual.mjs --update-baseline` 重建。
4. `dev_docs/` 只保留现行规范、ADR、模板源资产与守卫基线 JSON；不提交一次性阶段验收流水账和过期变更清单。
5. 提交与交付：代码与文档分开规范 commit；推送前跑 lint/类型检查/测试/体积与 token 预算守卫；涉及 GUI 改动必须实测窗口排版并留防退化单测。

## 4. 后续待办与决策池

- 「全站字号/排版和谐 + 前端性能优化」专项已于 2026-12-26 完成本地实现与同尺实机复验（见第 5 节 5.4）；本地按规范分代码/文档提交在 `perf/frontend-scale-bundle` 分支，推送与 PR 合入待爸爸确认。其余方向以爸爸最新明确指令为准。

## 5. 字号/排版和谐与前端性能专项（2026-12-26 立项，本地实现与复验已完成）

### 5.1 改前实测基线（HEAD `082840ad`，干净工作树起步）

测量方法：用临时隔离 `MAXMA_DATA_DIR` 启动 Bun 后端（假 OpenAI 兼容 SSE 模型种入 2 轮富文本会话）+ 本地生产 `web/dist`，在真实 Electron（`sandbox`、禁缓存、对合成器可见窗口）跑 `1440×900`（10 页）、`960×720`（6 页）、`1920×1080`（2 页）、`420×680`（2 页）及 `compact` 字号缩放设置页共 21 个场景，外加 3 轮 SPA 热路由切换与点击起步卡验收。脚本与产物均在 `D:\Temp\maxma-ui-audit\`（`analyze-bundle.mjs`、`run-audit.mjs`、`driver.cjs`、`summarize-audit.mjs`），不入仓库。

- **页面标题尺寸互相打架**：同一窗口里 `.page-title` 与空态主标题并存多种数值——1440 宽：设置页 32px、`PageFrame` 34.4px、空态 Hero 34.56px；960 宽：26.4px（指标/外观/模型）与 32px（设置）、32.4px（空态 Hero）；1920 宽：空态 Hero 飙到 46.08px 而设置仍 32px。
- **突破 12px 底线与非 token 字号**：21 个场景中可见文本 `<12px` 共 24 处（指标页 11px 标签/提示 10 处、扩展页 11px 统计标签 5 处、960 指标 6 处、`compact` 缩放 11.28px 3 处）；非 markdown、非 token 档位文本共 64 处（15/20/20.8/26.4/28/34.4/34.56/46.08 等）。
- **空态与对话态容器跳变**：1440 宽空态输入框 `x=508.4, w=691.2`，发出首条消息后变成 `x=374, w=960`（左移 134.4px、变宽 268.8px）；对话流 `.chat-thread` 又是 `x=369`（与输入框错开 5px）。窄窗 960 下 thread 与输入框宽度/左缘也不一致（610 vs 620）。
- **静态根因**：
  - `index.css` 实际字号 token 已是 `micro 12 / caption 13 / meta 13 / ui 14 / body 16 / code 13 / subtitle 17 / display 22 / section 18 / title 32 / hero 44`，但 `page-shell.css` 仍有 75 处非 token CSS `font-size` 声明（`0.6875rem=11px`、`0.9375rem=15px`、多个 rem `clamp`），`kanna.css` 有 10px，`voice-stage.css` 有 11px，`markdown.css` 有硬编码 rem fallback。
  - `check-type-scale.mjs` 的 `SCALE` 与提示文案停留在旧版（micro 11/body 15，允许 15px 字面量），且 CSS 只查 `px` 不查 `rem`/`calc`/`clamp`，导致上述回归绕过守卫；基线另有 8 处 `border-radius`（9/7/5/8/10px）在 HEAD 已触发守卫失败（预存问题，非本轮新增）。
- **包体与启动链基线**（生产构建输出到 `D:\Temp\maxma-ui-audit\bundle-before`）：
  - 主入口静态闭包 JS **1,506,523 B（gzip 487,845 B）**，入口 CSS **568,657 B（gzip 114,363 B）**；`router-*.js` 单块 **1,206,400 B（gzip 367,981 B）**，被 index.html modulepreload。
  - quick-chat 入口静态闭包与主入口完全相同（1,506,523 B），因为 `quick-chat/main.tsx` 从 `router.tsx` 引 `QuickChatApp`，连带拉入整个 AppShell/侧栏。
  - 模块组成大头：`react-dom/server` 浏览器版 558,540 + 旧版 296,814 渲染字符（由 `deckIcons.ts` 引入）、`deckTemplates.json` 125,127、`canvasAgentOperations` 58,635、`lucide` 95,554 等。
  - 依赖链证据：`useAppInit.ts` 从桶文件 `@/hooks/useChat` 引 `flushAllTurnsOnPageLeave` → `sessionConnection.ts` 静态引 `designCanvasAgentBridge` / `deckAgentBridge` / `designCanvasStorage` / `deckSync` → 全量进首屏；`AppShell.tsx` 与 `MarkdownImpl.tsx` 静态引 `MediaViewer.tsx` 里的 `useMediaViewer` store，使 `MediaViewer` 的 `lazy()` 形同虚设（Dialog/Button 组件被打进首屏）。
  - 运行时 21 场景合计 long task 1233ms（中位 56ms/页），进对话页 JS 解码体积 2184KB，全局 CSS 解码体积恒为 555KB；SPA 热切换中位数：`/metrics` 65.3ms、`/settings` 29.7ms、`/providers` 22.9ms、`/` 52.4ms；点击起步卡只填入不发送（filled 36 字、轮次 0→0）正常。控制台有 2 次假模型回合结束后 WS 重连 error 日志（隔离探针时序相关，改后同口径对照）。

### 5.2 测量纠错记录（防止假证据）

- 首轮隐藏窗口（`show:false`）探针出现三类假阳性，已修正并用 v2 同尺重跑改前基线：① `requestAnimationFrame` 在隐藏窗口被节流至约 1s，导致路由切换虚报 2010ms；② `isVisible` 未按祖先 `overflow` 裁剪，把滚动容器屏外项与 `sr-only` 文本算成重叠；③ 隐藏窗口截图滞后于 DOM，抓到旧骨架屏。v2 改为 `show:true + setOpacity(0)`、累计祖先裁剪矩形、页级就绪选择器，脚本完全复用于改后。

### 5.3 本轮合同与方案

1. **字号档位唯一来源**：清除全部 75 处非 token CSS 字号与 `markdown.css` rem fallback；语义映射为标题 `--text-title`(32)、空态主标题 `--text-title`(32，窄矮屏不再漂)、主章节 `--text-display`(22)、卡片标题 `--text-section`(18)、页说明 `--text-ui`(14)、正文 `--text-body`(16)、辅助说明 `--text-meta`(13)、标签/角标 `--text-micro`(12)、KPI 数字 `--text-title`(32)；`--text-micro` 加 `max(12px, …)` 地板，保证 `compact` 缩放也不跌破 12px。
2. **防退化守卫**：修正 `check-type-scale.mjs` 的 SCALE 与文案使其与 `index.css` 一致，并新增全 CSS `font-size` 检查（只允许 `var(--text-*)`、`inherit`、markdown 相对 `em`），清零后空基线通过；顺手归并 8 处预存半径字面量到 `var(--radius-*)` 使守卫恢复全绿。
3. **对话几何对齐**（目标按实测修订，详见 5.4）：`.chat-column` 定义共享 `--chat-measure: 960px` 与 `--chat-gutter: clamp(16px,4vw,36px)`；Hero、起步卡、`.chat-thread`、`.chat-input-inner` 共用同一最大宽度与 gutter，`.chat-scroll` 加 `scrollbar-gutter: stable both-edges` 抵消滚动条偏移；核心目标定为**空态→会话态输入框与 Hero 左缘/宽度零跳变、对话流与输入框中心线重合**（原稿要求所有场景下 thread 与输入框宽度差 ≤1px，在窄窗非全宽下因滚动条双侧槽位预留不成立，不为了凑宽度差给输入框加 `overflow: hidden` 裁掉弹出层）；修复移动端 `.empty-context` 在 Hero 内重复内缩 12px。
4. **性能落地**：从 `sessionConnection.ts` 移除画布/演示桥、画布存储与冲突提示的静态导入改为事件触发时动态加载（带 catch 与结果回报，保留 `canvasRemotePatch.test.ts` 契约）；`useAppInit.ts` 直接从 `turnStore` 引 `flushAllTurnsOnPageLeave`；把 `QuickChatApp` 移出 `router.tsx` 到 `quick-chat/QuickChatApp.tsx`；拆 `mediaViewerStore.ts` 让 `useMediaViewer` 与弹窗组件解耦；`main.tsx` 调试全局 `window.__maxma` 改为挂载后异步注入不再阻塞首帧；把仅属于设置页/外观页/任务交接/计划审批的 CSS 移回对应懒加载组件并保留原导入顺序，压减全局 CSS。
5. **复验**：同脚本跑 `runtime-after` 对比体积、字号直方图、几何差、FCP/DCL/长任务与路由切换，并用 `analyze-bundle.mjs` 分析正式构建包体；跑 `tsc`、全量 web 单测、ESLint 及前端静态守卫，最后同步 `dev_docs/design-system.md`、`PROJECT_INDEX.md` 与本规划。

### 5.4 改后实测复验与方案偏差修订（2026-12-26）

复测使用与改前**完全同一个 `driver.cjs` 与 `run-audit.mjs`**（先跑正式生产构建更新 `web/dist`，输出到 `D:\Temp\maxma-ui-audit\runtime-after\`，汇总在 `summary-compare.json`）。

**A. 包体（Vite 构建 + manifest 静态 imports 闭包）**

| 指标 | 改前 | 改后 | 变化 |
| --- | --- | --- | --- |
| 主入口 `index.html` 静态闭包 JS | 1,506,523 B（gzip 487,845） | 728,471 B（gzip 242,019） | **-51.7%**（gzip **-50.4%**） |
| `quick-chat.html` 静态闭包 JS | 1,506,523 B（gzip 487,845） | 591,952 B（gzip 193,141） | **-60.7%**（gzip **-60.4%**） |
| 入口静态闭包 CSS | 568,657 B（gzip 114,363） | 474,301 B（gzip 101,684） | **-16.6%**（gzip **-11.1%**） |

首屏彻底甩掉 `react-dom/server`（两版共约 855KB 渲染字符，原由 `deckIcons.ts` 引入）、演示模板 JSON 与画布 Agent 模块；`MediaViewer` 懒加载不再被 store 静态引用击穿。拆出的 `deckAgentBridge`（397KB）与 `pptx-preview` 等均成为真正按需加载的独立 chunk。

**B. 实机排版与几何（21 场景，同一 Electron 探针）**

- **页标题/主标题**：改前 10 个采样主标题在 26.4 / 32 / 32.4 / 34.4 / 34.56 / 46.08px 六种值之间跳动；改后 10 个场景**全部精确 32px**。
- **小字与非 token 字号**：`<12px` 可见文本 **24 → 0**（含 `compact` 缩放 11.28px 被 `max(12px,…)` 托回 12px，compact 最小实测字号 12px）；非 token 档位字号 **64 → 0**。跨页稳定层级为 `32 页标题 / 22 主章节 / 18 卡片小节与诊断句 / 17 空态副标题 / 16 正文与 KPI 说明数值 / 14 UI 与页说明 / 13 辅助 meta / 12 最小标签`（KPI 大数按语义用 `--text-title` 32px；指标诊断句最终选 `--text-section` 18px 而非 5.3 初稿写的 17px，使 22 主章节 → 18 诊断句 → 13 正文的层次更分明，实机截图已核对）。
- **容器几何**：1440 宽空态→会话态输入框从 `(x=508.4, w=691.2) → (x=374, w=960)` 跳变改为**两者恒为 `(x=374, w=960)`**，Hero 文字左缘/起步卡左缘/对话流左缘也全部精确落在 `x=374`；960 窄窗输入框空态与会话态恒为 `(x=304, w=620)`（原来会话输入框比空态右移内缩不一致，thread 610）。1920 空态从 `(633.2, 921.6)` 统一为 `(614, 960)`。
- **如实披露未达成的原 1px 条款**：960 会话态 `.chat-thread` 为 `x=314, w=600`（对话流与输入框**中心线同为 614**，宽度差 20px）。根因是 `.chat-scroll` 的 `scrollbar-gutter: stable both-edges` 在窄容器（可用宽 <960px）预留左右各约 10px 滚动条槽位，而输入框不滚动不预留。按第 3 点修订后目标，该行为保留（不给输入框加 `overflow: hidden`，避免裁掉思考档位/模型选择弹层）。窄窗会话底部预存的内部横向滚动条改前改后完全一致，非本轮引入。
- **重叠与溢出**：21 个场景横向页面溢出 `overflowX` 全为 0；可见文字重叠全为 0。探针原样记录了 3 个设置页各 2 处 `legend.sr-only`（1×1px 无障碍隐藏图例）与分段按钮标签的假重叠——改前同样每页 2 处、同一对元素，属探针未按自身 `overflow` 裁剪的假阳性，非视觉重叠。
- **交互与控制台**：起步卡点击仍只填入 36 字到输入框、不自动发送（轮次 0→0）；控制台日志 2 条（与改前相同的假模型回合 WS 重连 `WS error`，数量未变）。

**C. 运行时性能（21 场景同尺对比；本地回环静态资源下 FCP 已近地板）**

- DCL 中位数 **75.8ms → 58.2ms（-23.2%）**；FCP 中位数 **64ms → 64ms**（持平）；页面就绪 wall 中位数 **521ms → 505ms**。
- 各笔记本页面累计加载 JS 解码体积（含该页懒加载路由 chunk）：空态 1698→1281KB（-24.6%）、会话 2184→1766KB（-19.1%）、设置 1396→877KB（-37.2%）、指标 1273→752KB（-40.9%）、外观 1314→794KB（-39.6%）、模型 1338→818KB（-38.9%）、记忆 1308→787KB（-39.8%）、扩展 1359→839KB（-38.3%）、任务 1497→980KB（-34.5%）、帮助 1265→745KB（-41.1%）。
- 非设置类页面全局 CSS 解码体积 **555KB → 463KB**（-16.6%）；设置/外观/任务页按需加载对应 CSS 后总 CSS 分别为 507 / 475 / 490KB，也均低于原来的 555KB（验证路由 CSS 没有纯转嫁负担）。CSS 从全局移出后，已肉眼核对设置、外观、任务、扩展截图无样式优先级回归。
- JS heap 中位数 **18.9MB → 16.8MB（-11.1%）**。
- SPA 热切换中位数（每条路由仅 3 个样本，波动较大）：`/metrics` 65.3→37.8ms、`/settings` 29.7→21.6ms、`/providers` 22.9→19.8ms、`/` 52.4→65.0ms（`/` 三个原始样本 68.2/65.0/50.1ms，n=3 中位数偏高，不作稳定退化或稳定提升断言）。Long task 合计 1233→1415ms（单页中位 56→57ms、最大 134→189ms）——包含首测冷加载波动，与拆 chunk 后按页拉取懒加载模块的分布变化相符，不声称 long task 下降。画布/演示动态 import 的真实交互触发（打开画布执行指令、接收远程 patch）未在本轮 21 页探针里单独构造 WS 事件触发，由 `canvasRemotePatch.test.ts` 等 22 项连接层测试与 805 项全量单测覆盖，已披露未做实机画布事件回放。

**D. 静态与单测闸门**

- `tsc --noEmit` 0 error；web 全量 `bun test` **805 pass / 0 fail**（124 文件，改前基线 803 pass，新增 2 条净增测试断言组）；`lint-changed.mjs`（14 个改动/新增 TS/TSX）与显式 ESLint 全部 0 error。
- 11 项前端/根目录守卫全部 exit 0：颜色、间距（224 TSX）、排版（修正后 `check-type-scale.mjs` 全 CSS 查 `font-size` token，基线内仅预存 1 条 `tooltip.tsx` 圆角）、动效、玻璃层数（10/10）、对比度、无紫（22 CSS）、饱和度（22 CSS）、主色文字锁（247 文件）、文件体量棘轮、类型预算棘轮。8 处预存 CSS `border-radius`（9/7/5/8/10px）已归并为 `var(--radius-md)` / `var(--radius-sm)`（属预存问题清理，非排版主线），守卫在干净 HEAD 上的历史红灯也随之消除。
- 探针产物、截图与临时分析脚本均留在仓库外的 `D:\Temp\maxma-ui-audit\`（`runtime-before-v2/` 与 `runtime-after/` 截图齐全），仓库 `git status` 不含任何临时截图或 `dist_old_*`/`tsbuildinfo` 中间产物。

## 6. 第二轮：系统级帧预算、打断连续性与首屏外依赖剥离（2026-12-26）

> 目标：以本机 164Hz 屏（单帧预算 6.1ms，Electron 44.5.1 / Chromium 152，1440×900，RTX 3060 Laptop GPU，16 核）为标尺，逼近系统级丝滑动效与极速交互；所有结论以同一 `motion-driver.cjs` 改前基线（`motion-baseline3/`）与最终改后实测（`motion-extreme-final3/`）对比，不承诺脱离硬件的绝对“碾压某 OS”口号。

### 6.1 核心指标同口径对照（改前 `motion-baseline3` vs 最终改后 `motion-extreme-final3`）

| 场景 | 指标（164Hz 满帧间隔约 6.1ms） | 改前基线 | 最终改后 | 结论 |
| --- | --- | --- | --- | --- |
| 启动后 120ms 即点 `/providers`（n=3） | 点击→真实内容双 rAF 绘制 ms | `[157.9, 161.7, 167.3]`（中位 161.7） | `[36, 38, 26]`（中位 **35.9**，最大 38.2） | **中位 -77.8%**，消除看 idle 脸色的 160ms 档 |
| 2.5s 空闲后冷切页（n=12） | 点击→真实内容绘制 ms | 中位 29.4（p95 52.1，max 99.5） | 中位 **19.9**（p95 **30.7**，min 14.3），骨架屏 **0** | 中位 -32%，p95 -41% |
| 冷切页窗口帧间隔 p95（n=12） | 各样本 `p95Ms` | 中位 6.2ms | 中位 **6.2ms**，且 12/12 样本最大 p95 **≤6.2ms** | 切换过程锁定 164Hz 满帧 |
| 冷切页窗口最大帧间隔 | max 中位 / p95 ms | 53.7 / 66.8 | **42.5 / 54.6**（>13.1ms 帧占比中位 1.8%→0.9%） | 有改善但残余单帧仍在（见 6.4） |
| 侧栏折叠/展开含 90ms 反向打断（n=8） | p95 中位 / max 中位 / >10.15ms 帧占比中位 | 6.6ms / 12.2ms / 5.2% | **6.2ms / 8.9ms / 0%**，longTask 全 0 | 明显优于基线 |
| 胶囊高速连切打断（n=3） | p95 中位 / max 中位 / 单步位移中位 px | 6.6ms / 24.3ms / 21.6px | **6.6ms / 18.3ms / 25.3px**，终态 `aligned` 全 true、胶囊数恒 1 | 弹簧轨迹连续（非瞬移），尾帧缩短 |
| 命令面板冷开（300ms Ctrl+K） | `openPaintMs` 中位 ms | 360.8（`[358.6, 360.8, 365.4]`） | 多次实测中位稳定在 **45.2–58.9ms**（`final3` 为 51.5，`[41,89,52]`） | **约 -85%**（含 220ms 空闲预热命中，见注） |
| 命令面板热态连按 burst | p95 中位 / longTask | 6.2ms / 0 | 6.2ms / 0 | 保持满帧；首屏无关键词候选截断前 24 条（实测 DOM `optionCount=24`） |
| 主题切换（真实 Alt+T） | p95 / max 中位 / >10.15ms 帧占比中位 | 12.1ms / 36.4ms / 11.2%（4 次合并中位） | 12.1–12.2ms / 36.4ms（80ms 连按）/ 9.1% | **仅部分改善，未达满帧锁定**（见 6.4） |
| 空闲基准 | p50 / p95 ms | 6.1 / 6.2 | 6.1 / 6.2 | 无节流 |

注：命令面板冷开测试在页面就绪后 sleep(300ms) 触发，而 `AppShell` 在 220ms 定时器 + idle 预热了面板 chunk，因此该收益包含“空闲预热命中”与“首屏闭包变轻、去二次提交”两部分贡献；未单独把“禁用预热的绝对冷开”拆成独立结论。

### 6.2 入口包体实测（`bundle-extreme-before` vs `bundle-extreme-after`，manifest 静态闭包）

- 主入口 `index.html` 静态闭包 JS：**728,471 → 623,147 B**（-14.5%），gzip **242,029 → 204,986 B**（-15.3%）；对比第一轮前的 1,506,523 B 累计下降 **58.6%**。
- `main` chunk 单文件：**232,743 → 127,245 B**（gzip 82.0 → 43.4KB，-47.1%）；其中外部 `motion` / `framer` / `@formkit/auto-animate` 模块从 **228 个（渲染源码 374,301B）降为 0**（正则唯一剩余匹配是自家 `src/lib/motion-springs.ts` 2,055B）。`motion` 与 `auto-animate` 仅随懒加载组件（如命令面板、分段控件）按需加载。

### 6.3 落地改动清单

1. **解析弹簧与速度交接（`lib/motion-springs.ts`、`lib/press-spring.ts`）**：新增欠/临界/过阻尼精确解 `springDecayValue`、导数 `springDecayVelocity`、携带归一化初速度的 `springProgressAt(zeta, omega, tSec, v0Norm)` 与 WAAPI 采样 `sampleSpringProgress`（末点严格锁 1）。按压/松手分段驱动独立 CSS `scale` 属性，打断时从解析时钟直接读取位置和速度交接，不再反复解析 CSS 字符串；保留 `pressReleaseScaleSamples` 旧签名兼容。新增 `web/tests/motionVelocity.test.ts`（7 条单测覆盖三种阻尼比导数、速度连续性误差 `<1e-10`、未按到底松手与回弹中再按、胶囊换向与末端 `<0.05px` 残余）。
2. **自研共享导航胶囊（`lib/nav-pill-spring.ts` + `KannaSidebar.tsx` + `kanna.css`）**：整栏唯一 `.kanna-shared-pill` DOM；`KannaSidebar` 移除 `motion/react`、`LayoutGroup`、`useAutoAnimate`，保留全部原有 props 回调与 store 契约（基于 HEAD 原文精确 Edit，修正了曾凭摘要重写导致的 store/props 偏差）；静止态无 transform 残留；ResizeObserver（仅观察 `<aside>`）/滚动/resize 走 `sync(false)` 差量几何跟随；`MutationObserver`（不监听 `style`）处理“最近对话”异步插行或能力门控插行，弹簧飞行中只排 320ms 落点后校准不打断动画，另用 `document.fonts.ready` 兜底。
3. **路由与浮层预热（`lib/route-preload.ts`、`lib/overlay-preload.ts`、`router.tsx`、`AppShell.tsx`）**：`React.lazy` 与预热共用同一 Promise 缓存 loader（reject 清缓存允许重试）；导航项 `onPointerEnter/onFocus/onTouchStart` 意图预热；首条 `/providers` 首帧提交后立即预载，其余串行 idle（`saveData` 关闭，`/cowork` 不自动预载）；面板与抽屉共享懒加载 loader，`AppShell` 用 `open || everOpened` 派生挂载态（open 当帧挂载，省一次 effect 往返），220ms + idle 预热面板/抽屉。
4. **请求与绘制解耦（`ExtensionView.tsx`、`useProvidersPage.ts`、`GlobalCommandPalette.tsx`）**：`/skills/discovered` 慢扫描从主 `loading` 链拆出并行独立 `loadSkills`（骨架条件保留 skills tab 自身加载态）；提供商 `magpieStatus` 与 `loadAux()` 与 `listProviders` 同拍并行发起，`loading` 仍只由主渠道请求结束解锁；命令面板未输入关键词时候选截断 24 条，`activeIndex` 与键盘/ARIA 全用截断后的 `visibleDisplay`。
5. **合成器属性与非阻塞过渡（`ConversationRoute.tsx`、`index.css`、`PlanApprovalWorkbench.tsx`、`plan-approval.css`、`theme.ts`）**：会话进度条改 `transform: scaleY()`，计划倒计时进度改 `transform: scaleX()`（均保留 reduced-motion 分支）；主题 `::view-transition-old/new(root)` 交叉淡化 200ms→**100ms**，`data-theme-vt="running"` 期间 13 个浮层选择器 `backdrop-filter: none !important` 兜底液态玻璃材质（不计入玻璃层数预算，当前 10/10）。

### 6.4 被证伪的假设、回退与纠错记录（防止以后重蹈）

- **“玻璃模糊导致主题切换掉帧”被证伪**：实测 `data-material=null`（默认纸材质），静止与 `data-theme-vt=running` 期间 `getComputedStyle(el).backdropFilter !== 'none'` 的元素数为 **0**；加全局 `backdrop-filter:none !important` 覆盖仍 p95=12.1ms。真正单变量是交叉淡化时长：200ms p95=12.0ms、100ms 在专项 `trace-first` 口径 p95=6.2ms（over9msPct 2.1%）。模糊休眠规则仅作为液态玻璃兜底保留。
- **侧栏 RO 重启弹簧回退（after1 p95 12.2ms）**：v2 胶囊在 `ResizeObserver` 里对侧栏 160ms 宽度动画每帧调 `sync(true)`，每帧取消动画并重解析 45 个 transform 关键帧；改为 RO 只走 `sync(false)` 后 p95 回落到 6.1–6.2ms。
- **主题 80ms 连按“跳过交叉淡化直接硬切”负优化（after3）**：试验后 `spacing 80` max 帧中位反而从 42.8ms 恶化到 **52.5ms**（整页瞬时硬切重绘比交叉淡化更贵），已按单变量纪律回退到 `skipTransition() + startViewTransition` 语义。
- **胶囊 `MutationObserver` 误打断弹簧造成“瞬移假平滑”（final2）**：初版 MO 在路由 `class` 变化时直接调 `sync(false)`，导致胶囊连切 `maxStepPx` 从 ~25px 变成整跳 **144px**（一帧瞬移、maxMs 看似降到 18.2ms）。通过轨迹步长指标识别后改为弹簧在飞只排落点后校准，final3 `maxStepPx` 回到 25.3px 且首页异步插行对齐保持 0 误差。
- **离屏 canvas `fillText` 字形预热否决**：预热本身耗时 ~1052–1113ms，并把首页 `maxRaf` 推高到 36.5ms，对 `/extensions` 还有负收益，未入库。仅保留 `document.fonts.load` 纯字体子集预载（~27–32ms，实测消除 `/providers` 第二段字体 swap 长帧）。
- **`content-visibility: auto` 禁用**：仓库 `index.css` 已记录其在聊天双层容器内误判视口内轮次离屏导致 `innerText` 为空的问题，不再尝试。
- **测量基础设施坑**：Electron 窗口 `setOpacity(0)` 时 `capturePage` 在本机报 `UnknownVizError`（21 场景截图改为不透明度 1 + `invalidate()` 后新帧，21/21 通过）；rAF 帧率测量必须带齐三个 `disable-*background*` 开关且帧率探针运行期间绝不并发跑构建。

### 6.5 尚未达成 / 残余边界（如实披露）

- **主题切换满帧锁定未达成**：`motion-driver` 主口径下 450ms 间隔 p95 仍为 12.1ms（>10.15ms 半速率帧占比从 9.7–10.6% 降至约 5.8–7.1%，尾部 `over25msPct` 合并中位 11.2%→9.1%），剩余成本与 View Transition 整页快照捕获/GPU 合成有关；`prefers-reduced-motion` 下已实测 `vtCalls=0` 直接换肤。
- **大页面首次重挂载仍有单帧 ~42–55ms 样式布局尾帧**：`/providers` 与 `/extensions` 每次离开再进入会完整重挂载组件树（点击→首屏内容已在 ~15–20ms 上屏、骨架屏 0，但随后一次文字 shaping/样式布局大帧 max 中位 42.5ms）。Arial 诊断覆盖可把该段清零，指向 CJK 可变字体首次 shaping/栅格化，但破坏中文视觉不入库；`content-visibility` 与 canvas 预热均已证伪/否决。切页 `maxMs` 中位在多次运行间有 42.5–54.4ms 环境波动。
- **120ms 即点的残余 26–38ms**：在本地回环下已逼近挂载渲染本身的开销；非本机/慢盘网络下首条预载未完成的极端冷点击仍取决于模块拉取时间。
- 已知非本轮问题保持原边界：960 窄窗 `scrollbar-gutter` 槽位差、窄窗底部预存横向滚动条、设置页 `legend.sr-only` 假重叠（21 场景重叠总数与第一轮一致均为 6，无新增差异）、`/settings` 经 `hideKannaSidebar` 卸载全局侧栏。

### 6.6 静态、单测、守卫与回归证据（最终提交前）

- `tsc --noEmit` exit 0（不生成 `tsbuildinfo`）；`bun test` **812 pass / 0 fail**（125 文件，较第一轮净增 7 条弹簧数学/连续性测试）；`lint-changed.mjs` ESLint 0 error；11 项设计与预算守卫全部 exit 0（玻璃层数 10/10）。
- 21 场景排版审计（`D:\Temp\maxma-ui-audit\runtime-extreme-after`）：`below12Total=0`、`offScaleTotal=0`、`overflowX=0` 全 0；与第一轮 `runtime-after` 逐场景重叠数差异为 `none`（合计均为 6 处设置页 `legend.sr-only` 假阳性）——验证空闲预载 `/settings`、`/appearance` 等路由 CSS 未污染其它页面排版。已肉眼核对首页、模型页胶囊、折叠侧栏、命令面板 4 张实机截图。
- 运行态降级契约（`final-extra3`）：`prefers-reduced-motion: reduce` 下胶囊 `pillAnimCalls=0`、主题 `vtCalls=0`、胶囊落点偏差 0；普通模式首页与 `/providers` 胶囊四边偏差 `[0, 0, 0.01, 0]`、胶囊节点数恒 1。

### 6.7 便携版打包流程与旧产物自动清理收口（2026-12-26 晚）

- **纠错起因**：第二轮提交后首次重打便携版只跑了 `build-desktop-portable.ps1` 默认流程，事后发现 `dist/` 下仍残留 `bun-server`（172.2MB）、`electron-runtime`（522.0MB）、`temp`（3.4MB）与 `electron-portable/builder-debug.yml`，`web/dist_old_*` 也需手动删除——不符合 `build-and-artifacts.md` §9「`dist/` 只留 `cache/` 与 `electron-portable/`」的约定。
- **流程修正（固化进 `build-desktop-portable.ps1`，不靠人工补删）**：
  1. 前端 `npm run build` 前自动清空历史 `web\dist_old_*`（带 `web` 目录边界护栏）；
  2. 保留原有构建前镜像清理（`electron-runtime`、`bun-server`、旧 `win-unpacked`、跨版本旧 zip/sha256、运行日志剔除）与固定输出目录 `dist\electron-portable\`；
  3. 仅在 ZIP 与 `.sha256` 生成且 ZIP 条目校验全部通过后，自动删除 `dist\electron-runtime`、`dist\bun-server`、`dist\temp`（严格等值路径校验）、`builder-debug.yml` 及本轮产生的 `web\dist_old_*`，全程保留 `dist\cache`。
- **实机验证（用修改后的脚本完整重跑一次，构建后零人工清理）**：
  - `dist\` 顶层实测仅剩 `cache`、`electron-portable`；`electron-portable\` 内仅剩 `win-unpacked\`、`MaxmaHere-2.8.32-portable-x64.zip`、`.sha256`；`web\dist_old_*` 数量为 0，`builder-debug.yml` 不存在。
  - 新 ZIP 441.1 MB（462,487,188 B），SHA-256 `1c6961289e76901b2bc4792a54e388f1502ffd08dd9b645d838da88e0ef4d692`（与 `.sha256` 一致）；包内入口 chunk 为 `main-CmXYsHP7.js`（本轮前端优化产物）。
  - 清掉暂存目录后对 `win-unpacked\resources\maxma` 跑官方 `build\portable-smoke-test.ps1`（端口 8020）两次均 `SMOKE_EXIT=0`（PASS），证明便携产物自包含运行不依赖 `dist\` 暂存目录。
  - 边界提醒：`win-unpacked` 每次整目录镜像重建，放在其 `data\` 内的本地语音模型缓存不会保留；外层 `D:\Maxma\voice-models` 不受影响，软件内支持一键下载语音模型。
