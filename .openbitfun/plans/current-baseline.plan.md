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

- 「全站字号/排版和谐 + 前端性能优化」专项与两轮系统级动效专项已完成本地实现与同尺实机复验（见 5、6 节）；「表情包系统重构（混合检索 + 在线梗图缓存飞轮 + 0 Token 开关）」专项亦已完成本地实现与实机验证（见第 7 节）。均按规范分代码/文档本地提交在 `perf/frontend-scale-bundle` 分支，未 push、未合 main；为表情改动重打便携版待爸爸明确指示。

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

## 7. 第三轮：表情包系统重构（混合检索 + memecub 在线飞轮 + 0 Token 开关）（2026-12-26）

> 用户痛点：原表情系统「回复单一、老旧、和语境不相符、图源不丰富」，要求调研热门开源项目「不行就抄」，在线与离线结合、更像真人；随后追加硬约束「做成可开关的，或者浪费极少数 token 的，否则用户觉得浪费钱」。要求「必须要有实际证据」。本轮起点 HEAD `e8f992a3`（分支 `perf/frontend-scale-bundle`），全部改动仅本地提交、不 push、不合 main、未重打便携 zip。

### 7.1 开源调研与选型（均实测可达性）

- **检索基座 `yyh-001/dsh-meme`（MIT）**：`https://github.com/yyh-001/dsh-meme`。原有 Maxma 检索只做固定 caption/哈希映射（同词永远同一张图），上游 L1–L3 检索与曝光衰减已在 `D:\Temp\upstream-dsh-meme\search\` 拉源码研读后 TS 移植到 `bun-shared/dsh-meme/`（`search-hybrid.ts`、`synonyms.ts`、`denoise.ts`）。
- **在线梗图源 `liyupi/memecub`（代码 MIT）**：`https://github.com/liyupi/memecub`。REST `https://memecub.com/api/v1/search` 免 Key 实测可用（README 免 Key 约 20 次/天/IP，Maxma 保守默认 18/天；填 Key 走 Bearer，默认预算 150/天），CDN `gpic.code-nav.cn` 国内可达。Tenor/Giphy 因强制 API Key 排除。memecub 返回顶层键是 `data` 数组（不是 `items`）。
- **图库市场 `yyh-001/dsh-meme-packs`**：`https://github.com/yyh-001/dsh-meme-packs`。`catalog.json` 实测 24 个包；本机 `raw.githubusercontent.com` 曾返回 `503 Backend.max_conn`，故市场 preview 与目录源优先 `cdn.jsdelivr.net/gh/...` 并保留原 URL 回退（jsDelivr 实测 206 `image/jpeg`）。

### 7.2 已落地架构与契约

- **L1–L3 本地混合检索**：多字段加权（`caption:3.0, ocrText:2.6, fileName:2.5, useWhen:2.2, keywords:1.5, tag:0.8`）+ dis_max + IDF + 同义词（权重 0.55）+ 中文黑话桥（`SCENE_BRIDGES`：如「蚌埠住了」→ 笑梗/无语梗）+ 模板词 `denoise` + 2-gram 软回退 + 温度 0.28 softmax 无放回采样与跨库多样性 + `ExposureTracker` 曝光衰减。`MemesStore.search` 委托该引擎。
- **在线缓存飞轮与额度**：`bun-shared/dsh-meme/online.ts` → 下载落盘进 `<data>/stickers/packs/maxma_online_cache`，`noteOnlinePackIndexed()` 失效 store 缓存并把该库加入 `enabledPacks`（越用越懂口味、离线可用）。额度：24h 正缓存/15min 负缓存不扣额度；未命中先原子预扣 `usage.searches` 防并发超扣。安全：白名单域 `code-nav.cn`/`.code-nav.cn`/`memecub.com`/`.memecub.com`、仅 HTTPS 无 userinfo、手动重定向 ≤2 跳、`dns.lookup` 全公网 IP 校验、8MB 上限、魔数与 ≤4096 尺寸校验、过滤 `profane`；写 `ATTRIBUTION.md` 记录 `license`（`web` 授权 `commercial_use:false`）。
- **统一解析 `/api/stickers/resolve`（`bun-backend/src/stickers/resolve.ts`）**：`packId/rel` 精确 → `online` 模式非纯情绪词在线优先 → 候选账本消歧 → caption 精确（避近期）→ 本地混合检索（质量门 `directHits>0 || synonymHits>0 || bestPerToken>=1.5`）→ `allowOnline` 在线兜底落盘 → 纯情绪词同桶兜底；未知词 `found:false` 不乱塞图。
- **前端**：选择器插精确标记 `[表情: packId/rel]`（消除「点 A 发 B」），统一 `stickerImageSrc`（`/api/stickers/file/<pack>/<rel>`）；`utils/stickerTurnSync.ts` 150ms 节流原位替换流式 `turn.finalAnswer` 表情标记；`StickerRichText` 按独占行（96px `large`）/句内（32px `inline`，`verticalAlign:-0.35em`）分流不拆句；选择器紧凑中文三行 chrome + 自动上下翻转定位；管理面板顶部「AI 主动发表情」开关卡 + 一键「0 Token 纯手动」/「恢复极省混合模式」预设（底部去掉重复 Switch）。

### 7.3 用户关心的 Token 开销：0 Token 开关 vs 极省模式（实测）

- **旧实现问题**：三个工具里 `send_meme` 常驻（每次 LLM 请求注入 schema 约 431–449 字符、description 77 字符），且旧 `promptEnabled:false` **只关提示词段、不关工具**，`meme_list,meme_manage` 也仍留在能力清单 deferred 名单；提示词还教模型「先调 send_meme 抄描述」，每次发表情多一次完整 LLM 工具往返（输入上下文重发 + 工具结果 + 输出，远比提示词本身烧钱）。
- **新实现（已实测 A/B 与同预算探针）**：
  - 开启（默认极省档）：`send_meme` schema 压至 **261 字符**（description 27 字），`meme_list`/`meme_manage` 仅 `exposure:'deferred'`（按需 `tool_search`，非常驻）；`stickerPrompt` 为约 **47 字**单段文本（教模型直写内联 `[表情: 短语]` 本地解析，免工具往返），`promptEnabled:true` 预算探针下 `tool.totalChars` **4876→4738**、`systemPrompt.chars` **4205→4116**（基线已 `--write` 收紧并复核 exit 0）。
  - 关闭（`promptEnabled:false`）：`buildPiCustomTools` **零注册**三个表情工具（连 `tool_search`/`getToolDefinition` 目录也不含），`stickerPrompt` **0 注入**，`capabilitiesBlock` deferred 名单剔除 `meme_list,meme_manage`，`runSendMeme` 拒绝返回 `disabled:true`，后端 `/resolve` `allowOnline=false`（**0 外部流量/下载**）。同环境 A/B 实测开→关系统提示词少 **70 字符**、常驻工具 schema 少 **261 字符**，合计每轮少 **331 字符** 表情专属注入。
  - 诚实边界（已写进 UI 文案与 `sticker-system.md`）：工具表与系统提示词在 `createMaxmaSession` 建会话时组装一次，刻意不做每轮动态改（避免打穿 KV 前缀缓存导致全价重算），故**开关在新开会话后生效**；人格文件 `SOUL.饱饱.md` 自带的表情台词属用户人格设定不篡改；手动选择器发图、手动在线搜图与气泡显示**永不消耗模型 Token**，`onlineMode` 只是图片来源策略不增加模型 Token。

### 7.4 实机/测试揪出并已修复的真实 bug（防退化依据）

1. **候选账本首次写入 ENOENT 静默失败**：`candidate-ledger.ts` 把读旧账本与写新文件放同一 try，首次读抛错跳过写 → 拆内层 try 只包读、外层原子 tmp+rename。
2. **质量门误杀同义词桥接**：关键词同义词得分 `1.5×0.55≈0.825 < 1.5` → `LexicalHit` 增 `synonymHits` 并计入质量门放行条件。
3. **侧车曝光只传参不记录**：`formatCandidates` 补 `sendExposure.recordShown(...)`（测试与生产一致传 meme 对象给 `recordSent`/`getCount`）。
4. **三段路径图片 404**：旧 `Sticker.tsx` 把 `packId/rel` 当 `category/filename` 两段拼 URL → 统一 `stickerImageSrc`。
5. **选择器「点 A 发 B」**：原插入 caption marker → 改精确 `[表情: packId/rel]` 并加快路径直解。
6. **流式解析吞新 token**：旧快照异步覆盖 `finalAnswer` → 新建 `stickerTurnSync.ts` 原位 map 替换。
7. **选择器向上弹出遮挡顶栏导致真实触控失败**：空会话 hero 居中时向上弹 `top≈-198px`，CDP `elementFromPoint` 证明点击落在顶栏「关闭会话」按钮上 → 改 `useLayoutEffect` 按父容器上下可用空间自动向下/上翻转 + 内部网格滚动。
8. **Electron 键盘 Enter 不插入 + 中文输入法回车误发风险**：原生 button 在 `sendInputEvent keyDown/keyUp` 下未合成 click → 按钮显式 `onKeyDown`（`isComposing || keyCode===229` 忽略，Enter/Space `preventDefault` 并 `choose`）。
9. **管理面板横向撑破（scrollWidth 2468 vs clientWidth 623）**：CSS Grid 默认 auto 轨道采纳 nowrap 最大内容宽 → `grid-cols-[minmax(0,1fr)]` + `min-w-0`，去内层嵌套滚动条只留外层单一滚动，修后官方 `clientWidth===scrollWidth`。
10. **96px 表情拦腰拆断中文句**：`Sticker` 加可选 `size:'large'|'inline'`（默认 `large` 不改旧调用），句中 32px inline 紧贴文字、独占行仍大图。
11. **基线与主色 token 守卫拦截**：本轮新卡片初用 `text-primary/border-primary/35` 被 `check-accent-text.mjs` 拦下（主色只做填充），改 `text-link`/`border-link/40`；后端测试写全局 `RequestInfo` 超类型预算被 `check-type-budget.mjs` 拦下，改 `Parameters<typeof fetch>[0]`；两处均未抬基线。另外 `base-ui` 的 `Switch` 根节点是 `<span role="switch">` 而非 `<button>`，测试脚本初用 `button[role=switch]` 点空，改 `[role="switch"][aria-label=...]` 后真鼠标点击通过。

### 7.5 本轮实测证据汇总

- **三端全量**：侧车 `bun test` **838 pass / 0 fail**（1 skip POSIX 权限用例）、后端 **845 pass / 0 fail**、前端 **813 pass / 0 fail**；三端 `tsc --noEmit` 全 0；前端 ESLint / `lint:colors` / `lint:spacing` 全 0；根守卫 file-size、no-purple、contrast、accent-text、type-budget、token-budget 全部 exit 0。`web/dist` 已用最新代码 `npm run build`（exit 0），`web/dist_old_*` 已清。
- **官方实机驱动 `scripts/verify-ui-stickers.mjs`**：新增管理面板开关卡后 `--update-baseline` 更新本地 gitignored 基线 → 再不带参严格像素回归 **exit 0**（`OFFICIAL_UI_EXIT=0`），覆盖焦点/Tab/Escape、触控、Enter、捏合、IME、明暗/窄屏，`consoleErrors=[]`。
- **真实 memecub 在线端到端**（独立临时 `MAXMA_DATA_DIR`，端口独立）：`online/search?q=摸鱼` HTTP 200 **467ms** 返回 8 条、额度 18→17；Electron 内搜「无语」后显示「今日剩余 16/18 次」；导入 GIF 6599B 与 JPG 9551B 均落盘且 `/api/stickers/file/...` 200（`image/gif`/`image/jpeg`），二次导入 `cachedLocal:true, samePath:true`；`cacheCount:2` 且自动进 `enabledPacks`；`开心` 连抽 6 次 **6 张不同图**；「蚌埠住了」`found:true` 命中「无语：企鹅『申请失败』」；精确在线路径 `found:true`；Electron 气泡 4+ 图全部加载、在线 tab **12/12** 张出图，`consoleErrors:[]`（截图 `artifacts/visual/sticker-online-e2e/bubble-rendered.png`、`picker-online-tab.png`）。
- **开关真鼠标实机验证**（CDP `sendInputEvent` 点 `[role="switch"][aria-label="AI 主动发表情开关"]`）：`true→false` 后端持久化核对为 `false`，徽标变为「0 Token 注入 · 纯手动」；点「一键 0 Token 纯手动」后端落盘 `{promptEnabled:false, onlineMode:'local'}`；关闭态手动选择器仍加载 **114 张**本地表情；再点「恢复极省混合模式」后端恢复 `{promptEnabled:true, onlineMode:'hybrid'}`，`consoleErrors:[]`（截图在 `artifacts/visual/sticker-ai-toggle/`）。


## 8. 第三轮交互丝滑专项（「再丝滑 1.5 倍」，2026-12-26）

> 分支 `perf/frontend-scale-bundle`，基线 HEAD `420ac366`。本轮未 push、未合 main、未重打便携版。
> 测量环境：164Hz 真实 Electron 窗口（1440×900，另含 768×900 窄屏），`refreshMs ≈ 6.1ms`（单帧预算约 6.1ms），`webContents.sendInputEvent` 真鼠标点击/移动与真实键盘事件；临时 Bun 后端 + 独立临时 `MAXMA_DATA_DIR` + OpenAI 兼容假模型 SSE stub（不烧真实 API）。全部探针/汇总脚本在仓库外 `D:\Temp\maxma-ui-audit\`，不入库。

### 8.1 改前根因（均有逐帧 trace 坐实）

1. **全站 5 个基础浮层组件关闭淡出失效（0→0）且留隐形遮挡**：`dialog.tsx`（3 处）、`alert-dialog.tsx`（2 处）、`popover.tsx`（1 处）、`tooltip.tsx`（1 处）、`dropdown-menu.tsx`（2 处）共 **9 处**同时挂了 `data-closed:opacity-0` 与 `data-closed:fade-out-0`。`tw-animate-css` 的 `@keyframes exit` 没有显式 `0%` 帧，隐式起点读元素当前计算样式，而 `data-closed:opacity-0` 已把当前 opacity 设为 0 → 动画变 0→0。实测 `dialogClose` trace：t=0 已 `opacity=0`，之后在 DOM 里以 `opacity:0` 存活约 **165ms**。before2 关闭窗口 `p95` 中位 30.3ms、`max` 39.4ms、掉帧占比中位 16.05%。
2. **`usePresence` 热开进入动画被同帧合并跳过**：`GlobalCommandPalette` 的 `div.motion-presence` 热开 4 次中 3 次 `firstOpacity=1`、`midOpacityFrames=0`（直接瞬开）。原因：初始 `state:'closed'` 挂在 `useEffect` 里又立刻 `update(true,'closed')` 并只排单次 rAF 翻 `'open'`，React 在绘制前把 `open` 合进同一帧。另当组件常驻但 `open=false`（`mounted=false`）时，若先渲染 `null` 再在被动 effect 补挂节点，挂载与 `open` 翻转会落在同一代样式解析里。
3. **表情选择器 / 附件菜单硬开硬关、附件菜单缺层级**：`ChatInput` 直接条件挂载 `StickerPicker`、`AttachMenu`，实测 `pickerOpen` / `attachMenuOpen` `midOpacityFrames=0`；`pickerClose` 改前有效样本 `lifespanMs=0ms`、0 帧过渡（before1 一条 found:true life=0/mid=0；before2 三次录制前已不在 DOM `found:false`）。`AttachMenu`/`AtMentionList`/`SlashCommandList` 无阴影 ring，`onMouseEnter` 未过滤当前 active 重复触发 `onHover`；回形针按钮无 `press-scale`。
4. **表情选择器网格冗余重算与悬停重渲染**：每次 render 对最多 120 项调 `toPickerSticker` 新建对象；`preview` 悬停 state 在根组件，鼠标扫动重渲染全部 120 个未 memo 的 tile。改前桌面 hover 扫动 `max` 中位 11.5ms、掉帧 0.5%。
5. **按压弹簧偏肉、回弹几乎不可感**：`press-spring.ts` press 段 `zeta=0.86, omega=46, target=0.96`，release 段 `zeta=0.62, omega=38`。实测按住 90ms 内 4/4 次 `minScale` 仅到 0.96–0.961、**从未达到 ≤0.96（downTo096Ms 全 null）**，松手回弹峰值 `releasePeakScale` 只有 **1.003**（0.3% 超调）。

### 8.2 本轮证伪与被拦截的错误（诚实记录，未混入成果）

- **REJECT 1：关闭 `.route-enter` 路由淡入**。非交错首轮看似 /providers max 33.4→8.05ms（4×），但预热后 ABBA 交错对照（5 blocks × ABBA × 3 路由）实测 `/providers` maxAvg **9.5 vs 8.61ms**、dropSum 4 vs 4、longTask 均 0，`/` 关掉反而 dropSum **14 vs 18** 更差 → 判定首轮差异为冷缓存混淆，保留 `router.tsx` 的 `route-enter` 与 CSS 原动画。
- **REJECT 2：换肤 View Transition 压到 50ms 自定义普通 alpha 淡变**。早期注入实验曾测得 450ms p95 12.13→9.35ms，但源码落地后在同一构建内用 Electron `insertCSS` 正逆交替 ABBA（4 blocks × [100ms,50ms,50ms,100ms]）实测：100ms 组 p95_450 **11.39ms**、p95_80 **12.99ms**；50ms 组 p95_450 **12.73ms**、p95_80 **15.98ms**、max_450 也更差（45.19 vs 34.89ms）→ **不可复现，果断 REJECT**，`index.css` 已完整还原（`git diff` 中 `index.css` 零改动）。
- **REJECT 3：Switch 滑块改 `ease-spring-snappy`**。无帧率提升且微探针本身带一次预热点击造成两次切换互相打断，无证据支持改变共享组件默认曲线 → `switch.tsx` 已还原为 `ease-out-quint`（`git diff` 零改动）。
- **自我纠错 A（分片位置放错导致 DOM 变更放大 3 倍）**：首版把 `renderLimit` 36→72→120 的重置放在 `[tag, packId]` effect 上，切标签先卸载 84 个旧 tile 再分 3 帧挂回，窄屏心情连击 p95 从基线 6.2–7.2ms 恶化到 11.2–12.1ms → 改为**仅首次挂载分片一次（deps `[]`）**，切标签/图包用 `startTransition` 包裹且不再重置 `renderLimit`。修正后窄屏 p95 回落并优于基线。
- **自我纠错 B（Presence 首帧 null 导致同代样式合并）**：`usePresence` 初版未在 render 阶段派生 `mounted`，`open=false` 常驻的 `Presence` 首次打开先渲染 `null`，被动 effect 补挂与 `open` 翻转同代完成，附件菜单 3/3 次仍瞬开 → 改为 React 官方 render 阶段 `if (open !== prevOpen)` 同步派生 `{ mounted:true, state:'closed' }`，并在 `Presence` 根节点自身 `getComputedStyle(node).opacity` 强制解析后于 `useLayoutEffect` 翻 `open`；保留关闭 `setTimeout(duration)` 延迟卸载、`prefers-reduced-motion` 立即完成与 `{ mounted, state }` 返回契约。修正后附件菜单开 3/3 次完整淡入。
- **自我纠错 C（官方回归揪出的 autoFocus 无障碍 bug）**：给 `Presence` 直接挂 `inert={state === 'closed'}` 时，首挂载帧的 `closed` 态触发 `inert` 禁止聚焦，导致 `StickerPicker` 搜索框 `autoFocus` 失败（官方脚本 `searchFocused=false` → Tab 逃到回形针外 → Escape 失效）。改为仅在「已经打开过之后进入退场 closed」时 `inert`（`openedOnceRef` 记录）→ 官方三组场景 `searchFocused`/`tabFocusInDialog`/`escapeClosed`/`focusRestored` 全部恢复 true。

### 8.3 最终代码改动（13 个文件）

- **浮层原语**：5 个 UI 组件去除全部 9 处 `data-closed:opacity-0`（保留 `animate-out fade-out-0` 与 zoom/slide 类）；`dialog.tsx` 遮罩 `data-closed:duration-120`、内容 `data-closed:duration-140`（保留 `slide-in-from-left-8` 等守卫字符串），动画结束由 Base UI 正常卸载。
- **Presence**：`usePresence` 采用 render 阶段派生挂载 + 节点级 `useLayoutEffect` 强制样式解析同步翻 `open`；`<Presence>` 仅退场期挂 `inert`。
- **composer 浮层**：新增 `.composer-popover-presence` / `.composer-popover-panel`（开 150ms 淡入 + 180ms 从 `translateY(6px) scale(0.96)`、左下 origin 长出；关 110ms 淡出 + 120ms 收回，`closed` 立即 `pointer-events:none`；CSS 出场时长严格小于 `Presence` 卸载时长 attach 160ms / picker 170ms）；`@`/`/` 列表补 `shadow-popover ring-1 ring-foreground/10` 与仅挂载一次的轻动画类 `.composer-list-enter`（置于 `no-preference` media 内）及 active hover 去重；回形针按钮补 `press-scale`。
- **`StickerPicker.tsx`**：首次挂载分片 36→72→120（`LOCAL_RENDER_CAP=120`、`shown` 与页脚文案完全不变；`computePos` 锚点改为 `closest('.chat-input-inner')` 防 wrapper 高度为 0）；`pickerItems` useMemo 缓存 `toPickerSticker` 结果；抽 `memo` 的 `StickerGridTile`（稳定 props + `useCallback` 的 `choose`/`handlePreview`），隔离悬停 `preview` 变化引发的 120 卡重渲染。
- **`press-spring.ts`**：保留 WAAPI 独立 `scale` 属性、`is-press-springing` 与位置/速度连续交接机制不动；press 段 `target=0.95, zeta=0.8, omega=68, duration=190ms`，release 段 `target=1, zeta=0.34, omega=54, duration=280ms`，采样步数 40→64；`pressReleaseScaleSamples` 导出契约未改。新增 2 个参数级单测锁定按压速度与松手超调上限。
- **`check-motion-guard.mjs`**：新增硬断言禁止 5 个基础浮层组件再次包含 `data-closed:opacity-0`。
- **测量公平性**：改后探针对 picker/附件开关优先测外层 `.motion-presence.composer-popover-presence`（无 wrapper 回退原内层选择器），`closedAttr` 补识别 `data-presence-state="closed"`；点击序列、间隔、录制窗口完全未改。

### 8.4 最终定稿同口径实测结果（改前 before2 / before1 / micro-before4 vs 最终构建 polish-final / micro-final）

中位数口径（过滤 null），刷新率 `refreshMs≈6.1ms`：

| 场景 / 指标 | 改前 | 改后最终 | 判定与说明 |
| --- | --- | --- | --- |
| `usePresence` 浮层热开 `firstOpacity` / `midOpacityFrames` 中位 | 1 / **0**（4 次里 3 次瞬开） | 0 / **16**（4/4 次完整淡入） | 结构性修复：热开 0 帧 → 完整 16 帧曲线 |
| 附件菜单打开 `firstOpacity` / `midOpacityFrames` 中位 | 1 / **0** | 0 / **13** | 0 帧瞬开 → 13 帧平滑淡入（p95 6.2→6.2ms） |
| 附件菜单关闭 `midOpacityFrames` / p95 / max / 掉帧占比 | 录制前已不在 DOM（瞬关 0 帧） | **9** 帧 / **6.2ms** / **6.2ms** / **0%** | 恢复完整退场且全程满 164Hz 帧预算 |
| 表情选择器打开 `midOpacityFrames` 中位 | **0**（硬开） | **13**（after1/after2 为 11/11） | 0 帧 → 11–13 帧平滑进入（开启挂载峰见残余项） |
| 表情选择器关闭 | 有效样本 `lifespan=0ms`、0 帧（before1） | `lifespan` 中位 ~181ms、`midOpacityFrames` **9** 帧 | 瞬灭 → 完整淡出；closed 即 `pointer-events:none`+inert 不挡鼠标/Tab |
| Dialog 关闭 `firstOpacity` / `midOpacityFrames` 中位 | **0** / **0**（0→0 硬消失） | **1** / **6.5** | 从完全无淡出恢复为真实 1→0 淡出轨迹 |
| Dialog 关闭不可见残留窗口（opacity≤0.03 到卸载）中位 | **164.95ms** | **48.4ms** | **缩短 3.41×（≥1.5× 目标达成）** |
| Dialog 关闭帧间隔 p95 / max 中位 | **30.3ms** / 39.4ms | **21.25ms** / 36.25ms | **p95 改善 1.43×**（降低 29.8%），三轮改后均优于改前 |
| Dialog 关闭掉帧占比中位 | **16.05%** | **11.6%** | 降低 27.7%（1.38×），三轮改后均优于改前 |
| 桌面表情悬停扫动 `maxMs` / 掉帧占比中位 | **11.5ms** / 0.5% | **6.5ms** / **0%** | **max 帧耗时改善 1.77×（≥1.5×）且掉帧清零**（p95 6.2→6.1ms） |
| 按压到达 0.96 时间 / 按住最深 minScale | 按住 90ms 内 **4/4 次达不到 0.96** / 0.961 | **4/4 次达到，36.3–49.1ms（中位 48.3ms）** / **0.95** | 跟手收紧大幅加快 |
| 松手回弹峰值 `releasePeakScale` 中位 | **1.003（实测）** | **1.02** | 超调幅度约 **0.3% → 2%**（约 6 倍可感回弹）；按压 p95 6.15→6.2ms 满帧 |
| 窄屏 768px 心情连击 p95 / max 中位 | **6.75ms** / **26.35ms** | **6.25ms** / **18.25ms** | **max 峰值帧耗时改善 1.44×**，p95 满预算 |
| 桌面心情连击 p95 / max 中位 | 6.3ms / 24.3ms | 6.2ms / 30.3ms | p95 略好，max 中位偏高（单帧 30ms 级抖动），不宣称提升 |

**「再丝滑 1.5 倍」口径诚实结论**：
- 「丝滑度」无单一物理量，按可核查代理指标分项判定：**已达成 ≥1.5× 的项目**：Dialog 关闭隐形残留窗口缩短 **3.41×**、桌面表情悬停峰值帧耗时改善 **1.77×** 且掉帧清零、按压回弹超调幅度约 **6×**（按压到 0.96 从 >90ms 达不到缩短至 ~48ms）；以及多项 **0 帧 → 完整过渡曲线**的结构性修复。
- **接近但未达到 1.5× 的项目**：Dialog 关闭 p95 改善 1.43×、Dialog 关闭掉帧占比减少 1.38×、窄屏心情峰值 max 改善 1.44×，不包装成全部 1.5×；不声称「绝对碾压 macOS/iOS」这类无法在本机测证的口号。

**残余问题（未掩盖）**：
1. `dialogOpen`（打开「管理图库」弹窗）首样本在改前改后均存在 ~170ms 冷挂载尖峰（管理弹窗自身一次性挂载大量缩略图网格），本轮未处理其网格分片；`p95` 中位波动大（before1 24.2 / before2 9.75 / after2 15.25 / final 16.1ms），不列为提升项。
2. 表情选择器首次打开仍有挂载小峰（改前 max 24.2ms，最终中位 30.3ms、掉帧 2.5%→3.7% 左右），进入淡入已恢复但挂载本身未零峰；picker 关闭尾段有少量帧波动（p95 仍 6.2–6.5ms）。
3. 换肤交叉淡化维持原 100ms（REJECT 50ms），80ms 极限连按仍受 GPU 快照合成限制（同机 p95 ~12ms 级）。

### 8.5 验证与回归证据汇总

- **构建与类型**：`web` 下 `npm run build`（含 clean-dist + `tsc --noEmit` + vite）exit 0（末次 23.4s），`web/dist_old_*` 已清理。
- **静态与守卫**：`check-motion-guard.mjs`（含新增 5 文件禁配断言）、ESLint（0 error）、`lint:colors`、`lint:spacing`、根守卫 file-size / type-budget / no-purple / contrast（216/216）/ accent-text / `check-token-budget.mjs`（工具 4738、提示词 4116 字符持平）**全部 exit 0**。
- **单元测试**：`web` 全量 `bun test` **815 pass / 0 fail**（125 文件，6787 expect，含新增 2 个按压弹簧测试）。
- **官方实机回归 `scripts/verify-ui-stickers.mjs`**（未修改脚本与基线）：
  - **三组场景全部功能断言通过**：`pickerOpened/searchFocused/tabFocusInDialog/escapeClosed/focusRestored/imagesLoaded/searchHit/touchInserted/keyboardInserted/markerInserted/imeCommitted/multiTouchStable/managerOpened` 全 true，`consoleErrors=[]`。
  - 像素回归：6 张中 **5 张达标**（管理 3 张 0.03%/0.03%/0.24%，选择器亮色 0.90%、窄屏 0.42%，均 <2%）；仅 `desktop-dark` 选择器官方口径 2.69% 超 2%。
  - desktop-dark 差异像素区域拆解（Electron `nativeImage` 逐像素，1899×1257）：上半屏 y=126–756 差异像素为 **0**，差异主要来自 (a) 基线 PNG 右下角残留「最多 3 个并行会话」toast（排除该区域后整图差仅 **0.635%**）与 (b) 网格中个别内置表情缩略图顺序差异；选择器位置/尺寸/边框/标签与基线一致。按要求**未擅自覆盖官方基线**。
- **实机截图**（gitignored）：`artifacts/visual/sticker-current/sticker-picker.png`、`sticker-picker-light.png`、`sticker-picker-narrow.png`。
- **原始数据**（仓库外 `D:\Temp\maxma-ui-audit\`）：基线 `polish-before2\`、`micro-before4\`；最终改后 `polish-final\polish-audit.json`、`micro-final\micro-audit.json`；汇总 `final-comparison.json`；换肤同机 AB `theme-inbuild-ab2\theme-inbuild-ab.json`；预热交错 A/B `interleave-ab1\interleave-ab.json`。
- **重跑命令**（需保留 `D:\Temp\maxma-ui-audit` 探针）：在 `web` 构建后执行
  `$env:POLISH_DRIVER='polish-driver.cjs'; & 'D:\Maxma\MaxmaHere\bun-sidecar\bun.exe' 'D:\Temp\maxma-ui-audit\run-micro.mjs' 'check' 'D:\Temp\maxma-ui-audit\polish-check'`（micro 把驱动换为 `micro-driver.cjs`）。

