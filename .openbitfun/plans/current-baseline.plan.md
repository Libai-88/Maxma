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
- 可读字号底线（用户实测拍板）：`--text-micro` 12px、`--text-caption`/`--text-meta` 13px、`--text-ui` 14px、`--text-body` 16px、`--text-code` 13px；任何页面禁止再出现 `<12px` 的蚂蚁字。
- 首页空态内容宽度 `--empty-content-max: clamp(680px, 48vw, 980px)`，宽屏起步卡 3 列；防退化契约在 `web/tests/empty-state-layout.test.ts`。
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
2. `dist/` 只用于构建输入、缓存和当前基线成品（`electron-portable/`），不在其中堆积历史截图目录或跨版本构建日志。
3. `artifacts/` 为临时产物目录，用完可整体清空；像素基线需要时用 `scripts/verify-ui-visual.mjs --update-baseline` 重建。
4. `dev_docs/` 只保留现行规范、ADR、模板源资产与守卫基线 JSON；不提交一次性阶段验收流水账和过期变更清单。
5. 提交与交付：代码与文档分开规范 commit；推送前跑 lint/类型检查/测试/体积与 token 预算守卫；涉及 GUI 改动必须实测窗口排版并留防退化单测。

## 4. 后续待办与决策池

- 当前无未闭环阻塞项，v2.8.32 为新起点。
- 下一轮方向以爸爸最新明确指令为准；若涉及 GUI 视觉/动效改动，先拿真实运行窗口的改前改后证据，再决定保留或推翻方案。
