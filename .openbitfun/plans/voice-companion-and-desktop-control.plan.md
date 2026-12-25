---
name: 语音输入、豆包式液态悬浮球与桌面语音控制工程计划（VP）
overview: 在现有 Electron 桌面壳、Bun Sidecar ReAct 工具循环与权限审批体系之上，用本地 whisper.cpp 离线听写彻底替换失效的 Web Speech 图标；实现豆包式「悬浮球→简洁小窗→全屏完整应用」三态窗口与用户指定的液态蠕动、“咚”放大、双抖动加全屏液态波浪动效；借鉴 MIT 项目 saadkamal/opensky 的本地语音与 Windows UIA 控件零件，接入实时可打断语音对话和带安全护栏的电脑控制。零新增 npm 依赖、不依赖 Python、不嵌第二个独立应用。
---

# 语音输入、豆包式液态悬浮球与桌面语音控制工程计划（VP）

## 文档定位与使用规则

本文件是「语音听写修复、液态悬浮球三态、实时语音对话与桌面控制」的**唯一设计基线与进度台账**。方案主体（目标、模块边界、接口、窗口状态机、动效时间轴、审批安全矩阵、预算上限）经用户确认后保持稳定；推进过程中只更新状态字段、勾选有证据的复选框、登记预算审批与证据、追加变更记录。

- **立项日期**：2026-12-24
- **基线版本**：`v2.8.16`（`version.py`）
- **立项 Git 基线**：`1265ffac2c6b4499fab0f4c35c147477acec7eb3`（`origin/main`，PR #48）
- **后续增量计划交叉引用**：VP-00～VP-04 已全部合入 `main`（PR #51/#52/#53/#54/#55）并保持基线能力；在此之上的「Sky 级实时语音操控 + Codex 体验对标」增量由 `.openbitfun/plans/realtime-sky-and-codex-parity.plan.md`（RT 计划）作为唯一进度事实源跟踪。两份计划对「语音听写、液态悬浮球三态、本地安全桌面控制」的状态认定一致：VP 基线已交付，RT-08 以本 VP 功能的打包验收脚本作为回归基线一并复验。
- **当前工作区前置状态**：「资料面板合一」独立改动已按用户授权经分支 `feat/unified-library-pane`、PR [#49](https://github.com/Libai-88/Maxma/pull/49) squash 合入 `main`（合并提交 `576d761f`，2026-12-24）；本计划文档经 `docs/voice-companion-plan` 单独合入后，各阶段从干净 `main` 切分支开发，不混进同一分支/PR。
- **上游参考**：
  - 主借鉴：[saadkamal/opensky](https://github.com/saadkamal/opensky)（Electron + Node，MIT，Windows 签名发布）。只移植指定纯模块与 C# 助手代码，不嵌装 Opensky 整个应用。
  - 本地语音识别引擎：[ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp)（MIT）。

**状态枚举：**

- `未开始`：尚未进入实现。
- `进行中`：实现已启动，阶段验收未全部通过。
- `阻塞`：存在未解决的外部依赖、决策或安全/兼容性阻断。
- `待验收`：实现完成，待全量闸门或真实 Electron/正式安装包验收。
- `已完成`：验收标准全部满足，且证据（命令、退出码、计数、pid/样本标识、ZIP SHA-256）已登记到本文件对应阶段。
- `延期`：阶段范围或排期经用户明确确认调整。

**进度与追溯规则：**

1. 复选框 `[x]` 只代表可验证结果。未附测试命令、退出码、通过/失败计数（`pass`/`fail`）、样本标识（`sessionId`/`request_id`/进程 `pid`）或安装包哈希的，一律不得勾选。
2. 每个阶段交付前必须通过：
   - 该阶段新增单测与受影响回归测试；
   - `web/` 的 `tsc --noEmit`、`npm run build`、ESLint、颜色/间距/字号/动效守卫；
   - 官方全量闸门 `bash scripts/verify-all-gates.sh`（含 token/类型/文件体量棘轮、CORE 覆盖率 ≥65%）；
   - 涉及桌面窗口、子进程、音频、回环端口或 Agent 工具的阶段，必须额外在**正式 ZIP 全新解压目录**直跑 `MaxmaHere.exe` 复验核心链路。
3. **自动回滚要求**：每个新子系统必须有显式开关和实测回滚路径；开关回退后进程拓扑、工具注册表和主窗口关闭行为必须回到旧行为，且回滚态有自动化测试覆盖。
4. **文件体量棘轮**：新增源码文件一律 ≤800 行（`scripts/check-file-size-budget.mjs`）；基线内存量文件（如 `ChatInput.tsx`、`main.cjs`）行数只降不升。为控制行数，主进程模块拆成职责单一的小模块，不在 `main.cjs` 里堆实现。
5. **CORE 覆盖率**：本计划不新增 `bun-sidecar/src/kernel/` 下的独立模块文件（只在既有 `tools.ts` / `pi-contract.ts` 做最小接线）；若确需新增 `kernel/` 文件，必须在 `scripts/check-core-coverage.sh` 归类到 `CORE` 并达到行覆盖率 ≥65%。
6. **安全前置**：付费/删除物理确认、`request_id` 幂等防重、UIA 进程隔离、物理输入抢占、回环随机密钥鉴权属于「不可因排期删减」的范围。

## 已拍板的用户决策（本计划硬约束）

以下决策由用户在方案评审中逐项确认，不得由实现方单方面更改：

| 编号 | 决策项 | 用户拍板结果 |
|---|---|---|
| `DEC-01` | 语音识别模型打包方式 | **随包自带约 57MB 的 `ggml-base-q5_1.bin` 基础模型**，开箱即用、首次点击无需联网下载；设置中提供可选的一键升级 `small` 模型（默认不自动下载） |
| `DEC-02` | 全屏态窗口做法 | **同一个悬浮球窗口直接切换成完整应用界面**（不新建另一个主窗口来替代、不刷新页面），严格满足「全屏之后就变成正常的应用」 |
| `DEC-03` | 从悬浮球到完整应用的动效 | ~~必须包含用户指定的完整三段视觉与节奏：① 球先像液态一样蠕动变形 → ② “咚”一下变大 → ③ 窗口固定前抖动两下，同时整个屏幕像液态一样起波浪。其余形态切换（球⇄小窗）同样要求液态过渡但可更轻量~~ **（2026-12-25 由 `DEC-03-R1` 取代，旧契约仅存档）** |
| `DEC-03-R1` | 形态切换动效（取代 `DEC-03`） | **窗口一步到位，内容像液体灌进新容器**：圆角膜弹簧展开到贴满、内容 `scale 0.94→1`、一次过冲 ≤5%、透明度前 55% 即满；每档 220/260/180/160ms，reduced-motion 120ms 纯淡入；**零位移、零全屏波浪、零抓屏、零音效、零压暗**。判据：动效解释变化，不表演变化（完整证据见 §7.0） |
| `DEC-04` | 语音与桌面权限默认策略 | 输入栏语音听写**默认手动确认后再发送**；悬浮球/实时语音模式**自动发送语音内容**；桌面控制**普通查看与普通点击自动执行，发消息/删除/付款/改配置先确认**，其中**付款与删除必须真人鼠标亲手点击原生确认窗** |
| `DEC-05` | 实时语音开源替代上游 | 选用 `saadkamal/opensky`（MIT）作为零件级源码上游；借鉴其模块而非运行第二个独立应用 |
| `DEC-06` | 语音「开着却毫无反应」的定性与验收（2026-12-25） | 定性为**采集链路静默断流**，非麦克风、非模型缺失、非云端短路；修复后必须由 `_probe-voice.mjs` 阶段 B 在真机跑出 `partial → final → thinking` 才可交付，并新增采集零帧自检兜底（详见 §8.1.1） |
| `DEC-07` | 语音识别质量与抗噪基线（2026-12-25） | 实时判停 **760ms**（38 块）、起音 **100ms**（5 块）、插话确认 **300ms** 且能量 `max(900², 底噪×3)`、Whisper `beam_size=2` + ≥1s 才挂中文领域 prompt；判据是「整句不被切半、环境噪音不打断」优先于「早 200ms 出字」（详见 §8.1.2） |
| `DEC-08` | 语音模式思考档位（2026-12-25） | **语音通道恒定 `thinking:'off'`**：选了 DeepSeek 等模型时不再等思考链，换最低首字延迟；主聊天档位不受影响（`payload.thinking` 只在语音 WS 帧里下发） |
| `DEC-09` | 悬浮球直达实时语音（2026-12-25） | 长按球 550ms **一步开麦**（取代「球→小窗→点语音」三步）；单击/拖动/右键语义全部不变，长按只在原地不动时生效，已在运行时按不打断（详见 §6.5） |
| `DEC-10` | 形态切换改为窗口原生形变（2026-12-25，取代 `DEC-03-R1` 的遮罩层） | **窗口几何本身即动效**：主进程按 60fps 插值 `setBounds`，球→小窗从球的 72×72 矩形长到 420×680，小窗→全屏长到工作区，收回反向缩回球位；渲染层只做内容淡入（0.35→1、0.985→1，时长与主进程同值），**彻底移除 clip 遮罩**。四向时长 orbToCompact 200 / compactToFull 240 / fullToCompact 200 / compactToOrb 180ms；reduced-motion 立即到位。判据：列出动画中途的窗口宽度必须严格落在两端之间（测试断言，防"先跳满再演"复发） |
| `DEC-11` | 三形态视觉基线（2026-12-25） | 中文随包 **Noto Sans SC Variable**（101 分片 4.29MB，OFL-1.1），不再回落雅黑；悬浮球改为**液态金属球 + 长按环形进度 + 语音态外圈呼吸**（删除 72 面片莫比乌斯与 22s 自转）；小窗做**顶光带 / 会话胶囊 / 三条可发送起手式 / 胶囊式全屏返回**；圆角只在内容内层使用，面板窗保持直角（非透明矩形窗的硬约束） |
| `DEC-12` | 语音控电脑过程可视化（2026-12-25） | `desktop_observe` / `desktop_act` 一律走专用步骤行：动作词（观察/触发/点击/输入/按键/打开/连续操作…）、目标（targetLabel > text/keys/appName > expectedWindow）、耗时、高危标记（`riskLevel ∈ high/danger/critical/payment/destructive` → 行内「需确认」，真实确认仍在原生窗）、失败原因；字段解析为纯函数并有单测，未知 action 不得编造动词 |
| `DEC-13` | 语音输入电平反馈（2026-12-25） | 主进程在 VAD 之前旁路计算归一化 RMS（每 100ms 一条 `kind:'level'`，**不参与判停**），渲染层把麦克风外圈与「听到了，继续说」绑定到电平；目的是让"麦克风没收到"与"识别不对"可区分，不是新判定条件 |

## 总体架构目标与非目标

### 目标拓扑

```text
MaxmaHere Desktop（单个 Electron 应用进程树）
├── mainWindow（主窗口 BrowserWindow，现有完整应用壳）
│     └── ChatInput 语音键 → useVoiceDictation（本计划重写底层）
│           └─ IPC voice:* → VoiceWhisperService → 本地 whisper-server.exe（127.0.0.1 随机口）
│
├── companionWindow（本计划新增：单例悬浮球/小窗/全屏共享的 BrowserWindow）
│     ├── 形态 orb：56×56 圆球（DOM 绘制，固定舞台窗口内 GPU 变换 + 鼠标穿透）
│     ├── 形态 compact：约 420×680 简洁对话窗（共享会话/模型/审批，含实时语音控制）
│     └── 形态 full：铺满工作区的完整 AppShell（同窗口内切 React 视图，不重载、不断 WS）
│     └── 附带：Tray 托盘图标、全局热键（默认 Alt+M）、液态动效舞台与 WebGL 波浪层
│
├── desktop-helper.exe（C# 常驻子进程，Windows 自带 csc.exe 预编译，随包分发）
│     ├── 线程 A（主循环 stdin/stdout JSON Lines）：UIA 控件枚举/InvokePattern、SendInput、窗口操作、截图标注
│     ├── 线程 B（低级键鼠钩子监听）：真人键鼠输入检测（过滤 INJECTED 合成事件），即时暂停回调
│     ├── 线程 C（STA）：System.Speech.Synthesis（Microsoft Huihui Desktop）中文按句朗读与即时取消
│     └── 独立原生确认窗：付款/删除专用，只接受非注入的物理鼠标点击
│
├── voice-whisper.cjs（主进程模块：whisper-server 生命周期与本地 HTTP 推理代理）
├── desktop-control.cjs（主进程模块：desktop-helper.exe 子进程通道、超时与重连）
├── desktop-agent-server.cjs（主进程模块：给 Bun 工具用的回环 HTTP 端点）
│     └── 监听 127.0.0.1 随机端口 + 启动随机 secret → 写 <data>/api/data/desktop-agent.json (0600)
│
└── Bun Sidecar / Agent 层
      ├── src/tools/desktop.ts：desktop_observe / desktop_act 两个 deferred 工具
      ├── 经 loopback HTTP（带 secret 与 request_id）调用 desktop-agent-server.cjs
      └── 复用现有 pi ReAct 循环、会话权限模式与审批卡，不新造 Agent 执行器
```

### 非目标（本计划明确不做）

- 不嵌入第二个完整 Electron 应用或 Opensky 进程，不引入 Opensky 的自动更新器、设置体系、登录体系。
- 不依赖 Python（本机 Python 启动器已实测损坏），不安装 `pyautogui` 等 pip 包。
- **不新增任何 npm 依赖**（明确排除 `koffi`、`tesseract-wasm`、GSAP / framer-motion / html2canvas）。动效用浏览器原生 Web Animations API / rAF + SVG 滤镜 + WebGL 实现。
- 不随包内置 1.9GB 本地视觉大模型、6.8GB MiniCPM Live 或本地全双工 Omni 模型（本机 RTX 3060 Laptop 显存不适合再叠一套本地多模态大模型）。
- 默认不接入必须付费的 OpenAI Realtime / Gemini Live 专用接口（仅列为后续可选扩展位，不属于本计划验收必选项）。
- 不承诺达到云端原生全双工模型的亚秒级端到端延迟：默认级联方案（本地识别 → Maxma 当前模型 → 本地朗读）的设计目标是**稳定可用、可打断、响应预期明确（约 1.5–3.0 秒，视模型速度）**，并在文档和 UI 中如实表达。
- 不支持在纯 Web 浏览器版里做系统级鼠标键盘控制：纯 Web 版隐藏 `desktop_*` 工具；语音听写在纯 Web 版优先使用本地 Whisper（若连本机桌面服务）或回退原 Web Speech（浏览器支持时）。

---

## 一、立项事实核查与现状根因

### 1.1 语音图标为什么是摆设（源码证据）

| 根因编号 | 位置 | 事实描述 | 后果 |
|---|---|---|---|
| `RC-01` | `web/src/components/chat/useDictation.ts:60-63` | 直接使用 `window.SpeechRecognition \|\| window.webkitSpeechRecognition`（Web Speech API）。Chromium 的语音识别依赖外部在线服务，**Electron 内嵌 Chromium 默认没有接入该服务** | 桌面端 `Constructor` 存在或能实例化，但 `start()` 后立即收到 `network` 错误，识别不出任何字 |
| `RC-02` | `web/src/components/chat/useDictation.ts:85-87` | `recognition.onerror = () => { if (mountedRef.current) setListening(false) }`，**没有任何错误回调或原因文本** | 按钮亮一下就熄灭，零提示，用户体感为「摆设」 |
| `RC-03` | `web/src/components/chat/ChatInput.tsx:714` | 回调 `(chunk) => setText((prev) => (prev ? prev + ' ' + chunk : chunk))` 对每次 `onresult` 都往草稿尾部追加；而 Web Speech 的 `interimResults` 事件携带的是累计临时文本 | 即使识别工作，每次部分更新也会把前文重复拼接进输入框 |

### 1.2 本机环境实测事实（2026-12-24 本机只读实测）

| 检查项 | 实测结果 | 对设计的影响 |
|---|---|---|
| `python --version` / `py --version` | `python` 不在 PATH；`py` 指向不存在的 `D:\Users\Libai\AppData\Local\Programs\Python\Python314\python.exe`，报 `Unable to create process` | 禁止方案依赖系统 Python；运行时全用 Electron 自带 Node + C# 可执行文件 |
| 系统中文朗读声库 | `System.Speech` 已安装 `Microsoft Huihui Desktop`（`zh-CN`）和 `Microsoft Zira Desktop`（`en-US`） | 本地中文 TTS **零模型下载**即可实现，直接读系统声库 |
| 显卡 | `NVIDIA GeForce RTX 3060 Laptop GPU`（WMI `AdapterRAM` 因 uint32 上限显示 4GB，实机通常为 6GB 级）+ 虚拟显示器适配器 | 够跑 WebGL 全屏液态波浪 shader 和 whisper.cpp CPU/GPU 识别；不跑本地多 GB 全双工语音模型 |
| C# 编译器 | Windows 自带 `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` 路径（与仓库现有 `compile-launcher.bat` 同源） | `DesktopHelper.cs` 打包期预编译，无需安装 Visual Studio 或 .NET SDK；本机无 `cmake`/`cl` 命令行环境 |
| whisper.cpp Release 资产 | `v1.9.6` 标签 `assets: []`（无预编译包）；滚动标签 `b5907` 含 `whisper-bin-x64.zip`（API 返回 `size=9168428` 字节，`digest=sha256:ecca07b277...`） | 二进制资产从有附件的官方滚动标签拉取并锁 SHA-256；模型权重单独按固定 commit 拉取 |
| GitHub 大文件下载带宽 | 实测 `curl` 下载 release 包出现 `Recv failure: Connection was reset`；`gh release download` 与 API octet-stream 拉 9MB 包 120 秒以上未完成 | **所有外部二进制与模型必须本地持久缓存**（哈希校验命中即零网络）；构建超时与重试必须宽松；支持环境变量指向离线包目录 |

### 1.3 Maxma 现有可直接复用的底座（不重复造轮子）

| 现有模块 | 复用方式 |
|---|---|
| `desktop/electron/browser-agent-server.cjs` | 回环 HTTP 服务模式（`127.0.0.1` 随机端口、随机 secret、`0600` 配置文件、`pid` 标记、`request_id` 60s 幂等缓存、动作白名单、64KB body 上限）原样照搬到 `desktop-agent-server.cjs` |
| `bun-sidecar/src/tools/browser.ts` | 配置读取、`isBrowserAgentAvailable()`（校验 `pid` 存活避免残留配置误判）、`outcome_unknown` 超时禁重试语义、base64 截图落盘路径校验 |
| `bun-sidecar/src/kernel/capability-registry.ts` | `CapabilityToolSpec` 已内建 `deferred: true` 与 `requiresDesktop?: boolean` 字段；`CUSTOM_TOOL_SPECS` 与生成脚本 `scripts/gen-capabilities.ts` 自动同步能力清单 |
| `desktop/electron/preload.cjs` | 现有 `supervisor.onEvent` / `browser.onState` 的事件订阅桥模式可直接套用到 `voice.onEvent` / `companion.onState` |
| `web/quick-chat.html`、`web/src/quick-chat/main.tsx`、`web/src/router.tsx` 的 `QuickChatApp` | 已配置的 Vite 多页入口与独立 zustand 启动流程可作为悬浮球/小窗页面入口参考或复用（见 VP-02 具体选型：优先单页内模式切换以彻底避免多页切换重载） |
| `desktop/electron/window-sync.cjs` | 上一轮落地的多窗口联动缩放。**悬浮球 `companionWindow` 明确不调用 `windowResizeSync.track`**：悬浮球几何由自身状态机管理，绝不能被主窗口缩放拉扯，悬浮球自身过渡也不能去缩放主窗口 |
| `web/src/components/ui/presence.tsx` 与 `web/src/motion.css` | 现有浮层 Presence、焦点归还与全局 `prefers-reduced-motion` 降级规则；本计划动效提供同等降级分支 |

---

## 二、上游开源项目调研与选型结论

数据为 2026-12-24 通过 GitHub API 实测获取（非估算值）：

| 项目 | 实测星数 | 许可证 | Windows 状态 | 运行时/技术栈 | 维护与成熟度事实 | 选型决定 |
|---|---:|---|---|---|---|---|
| `saadkamal/opensky` | 7,952 | MIT | 正式支持；v0.9.12 Windows 安装包与 ZIP **已签名**；含简体中文界面 | Electron + Node（`koffi`、`ws`、`tesseract-wasm`） | 持续发布与 CI；代码含完整 `node --test` 测试；自带本地 whisper.cpp 与 Windows UIA C# 助手 | **主借鉴上游**（锁定 commit `20b21ac1...`） |
| `walidboulanouar/freefall` | 42,012 | MIT | Windows Preview，MSI **未签名**；README 注明 macOS 体验最佳 | Python 3.11+ | 9 天暴涨高星但高 issue 数（2,477 open issues），Win 属预览质量 | 不采用代码，仅参考交互概念 |
| `lymvista/DeskDive` | 5,962 | MIT / Apache-2.0 | 支持 Win 10/11，二进制未签名 | Rust 单二进制（约 11.4MB），MCP/CLI/TUI | 提供 6 个 MCP 工具与 5 角色推理路由；Windows 二进制无签名，且面向外部 MCP 客户端 | 备选未来独立 MCP 插件，不进本期核心包 |
| `MiG-NJU/MiniSkydive` | 1,049 | Apache-2.0 | Preview，官方声明非 Mac 平台为早期测试版 | Python 为主（另有原生壳），研究原型 | 附论文与 13 任务基准；强在全双工模型探索 | 仅作背景阅读，不进工程实现 |
| `pipecat-ai/pipecat` / `livekit/agents` | 18,144 / 16,017 | BSD-2 / Apache-2.0 | 支持 | Python 实时语音管线框架 | 是语音管道框架，**不含桌面 UI 点击定位能力**，需另配 ASR/LLM/TTS 与 Python 运行时 | 不采用，避免引入重型第二运行时 |

---

## 三、上游模块移植映射与裁剪边界

### 3.1 逐文件移植映射

上游仓库：`https://github.com/saadkamal/opensky`，固定 commit `20b21ac1b82d2a05b92a70ff3d1d26b76f81ac3a`（2026-12-23，`v0.9.12` 合并提交）。所有移植文件在文件头注明来源路径、上游 commit 与 MIT 许可，并在 `THIRD_PARTY_NOTICES.md` 增补完整 MIT 许可证文本。

| 上游文件 | Maxma 目标路径（新增或修改） | 移植范围与本地改造 |
|---|---|---|
| `app/audio.js` | `web/public/pcm-worklet.js` | 原逻辑：AudioWorklet 采集 `Float32` → 单声道 `Int16Array`（20ms 块，长度 `sampleRate/50`）。作为静态资源经 `audioWorklet.addModule('/pcm-worklet.js')` 加载；增加测试注入源开关（仅非打包模式生效） |
| `app/speech.js` | `desktop/electron/voice-vad.cjs`（纯逻辑，可单测） | 移植 `wave()` PCM 封装、`Room` 底噪自适应能量阈值类（3 秒窗口、排序第 8 分位底噪）、起音/停顿判定常量与 `Speech` 片段状态机；回调改为无 UI 依赖的 `onPartial(text)` / `onFinal(text)` / `onMissed()`；补取消与超时状态 |
| `app/whisper.js` | `desktop/electron/voice-whisper.cjs` | 移植 `PackagedServer` 的端口随机分配、启动重试（3 次）、`0xc000001d` 切兼容二进制、健康确认、60 秒空闲自动停机、关闭时回收；路径指向随包 `resources/maxma/whisper`，模型放 `resources/maxma/whisper/models/` |
| `app/controls/windows-helper.cs` + `app/controls/windows.js` | `desktop/helper/DesktopHelper.cs` + `desktop/electron/desktop-control.cjs` | 移植 UIA 快照（窗口 token、控件 token 64hex、`button/link/tab/checkbox/radio/menuitem/switch` 角色白名单、坐标/状态校验、去重、512/96 条上限、超时隔离）、`InvokePattern` 调用、`Follow`/`Once` JSON Lines 协议、DPI 感知。在此基础上补 `SendInput` 鼠标/键盘、窗口 focus/maximize/restore、截图标注、TTS STA 线程、物理输入钩子与原生确认窗 |
| `app/speech.js` 的 `Room` 与打断阈值思想 | `desktop/electron/voice-live-session.cjs` | 实时对话的 VAD 门控、播报期门槛提升与最小人声持续时长（180ms）防误打断，供 VP-03 使用 |

### 3.2 明确不搬的内容（防包袱清单）

- 不搬 `app/main.js`（约 149KB 总控脚本）：窗口、模型会话、工具执行全部用 Maxma 自己的。
- 不搬 `app/settings.js`、`setup-*`（向导/设置）、`updates.js`（自动更新）、`codex.js` / `login.js`（ChatGPT OAuth 登录）。
- 不搬 `app/realtime.js`、`gemini.js`、`gemini-wire.js`、`minicpm.js`（付费 Realtime 与本地大模型绑定），仅在未来做可选通道时参考协议。
- 不搬 `tesseract-wasm` 与 `@tesseract.js-data`：UIA 控件已有可读名称与坐标；控件缺失时用屏幕截图 + VLM/编号，不跑本地 OCR。
- 不搬 `app/bar.html` / `bar.js` / `ui.css` 等 DOM UI：Maxma 有纸墨设计规范与 React 组件体系，UI 在 React 内按品牌规范重写。

---

## 四、第三方二进制与模型资产锁定

所有下载在构建期完成并校验哈希，运行期**绝不自动从外网下载可执行文件或默认模型**。

| 资产 | 来源 URL / 仓库与版本 | 校验值（SHA-256） | 已知大小 | 本地缓存与包内落点 | 许可证 |
|---|---|---|---:|---|---|
| Windows CPU 语音识别服务包 | `https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip`（官方滚动标签 `b5907`） | `ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b`（来自 GitHub Releases API `digest` 字段） | 9,168,428 B（压缩包） | 构建缓存：`resources/whisper/cache/whisper-bin-x64-b5907.zip`（gitignore）；解压后包内：`resources/maxma/whisper/` | MIT（随 zip 或上游 LICENSE 一并放置并检查） |
| 默认中文/多语言识别模型 | `https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin`（固定 HF commit） | `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`（上游 `app/whisper.js` 内锁定值） | 约 57 MB（构建时记录精确字节数入清单） | 构建缓存：`resources/whisper/cache/ggml-base-q5_1.bin`（gitignore）；包内：`resources/maxma/whisper/models/ggml-base-q5_1.bin` | MIT（whisper.cpp 模型卡声明） |
| C# 桌面助手可执行文件 | 仓库源码 `desktop/helper/DesktopHelper.cs`，由 Windows 自带 `csc.exe` 编译 | 构建时计算 SHA-256 写入 `resources/maxma/helper/manifest.json` | <200 KB（预计，实测回填） | 包内：`resources/maxma/helper/desktop-helper.exe` | MaxmaHere 自有代码（含 Opensky MIT 派生部分，头部保留声明） |

**二进制压缩包内容安全规则：**
- 解压到**临时空目录**并限制条目路径（拒绝 `..` 越界条目，防 zip slip）；拒绝符号链接/重解析点条目。
- 不手写固定 DLL 文件名清单：从解压根目录收集 `whisper-server.exe` 与**全部根目录 `.dll` 文件**（含 `ggml*.dll`、`whisper.dll` 等），若根目录包含 `bin/` 子目录则同时从 `bin/` 收集（支持官方包目录结构调整）。
- 构建末尾执行一次真实冒烟：`whisper-server.exe` 能启动监听并加载指定 `ggml-base-q5_1.bin`，用一段固定测试 WAV 调 `/inference` 返回 JSON（或最小接口探测）。若包内缺少依赖 DLL 或 CPU 指令不兼容导致冒烟失败，**构建立即失败**并打印原因，不允许产出「能打包不能跑语音」的包。

---

## 五、跨进程接口与契约设计

### 5.1 渲染层 ↔ Electron 主进程（`preload.cjs` 窄接口）

全部通道均校验 `isTrustedSender(event)`（沿用 `main.cjs` 现有校验：仅允许 `appOrigin` 同源页面调用，拒绝第三方 iframe/外链页面）。

```ts
// 挂在 window.maxmaDesktop.voice 下（新增命名空间，不复用 browser.*）
export interface VoiceTranscribeEvent {
  sessionKey: string            // 本次听写/通话会话标识（前端生成 UUID，防止旧会话回调污染新会话）
  kind: 'state' | 'partial' | 'final' | 'error'
  state?: 'idle' | 'starting' | 'listening' | 'transcribing' | 'speaking' | 'paused'
  text?: string                 // partial 为临时预览全文（非增量）；final 为定稿全文
  code?: VoiceErrorCode         // 仅 kind === 'error' 时存在
  message?: string              // 可直接展示给用户的中文原因（已脱敏，不含内部密钥）
}

export type VoiceErrorCode =
  | 'mic_denied'                // Windows 或 Chromium 麦克风权限被拒
  | 'mic_not_found'             // 未检测到麦克风设备
  | 'mic_in_use'                // 设备被独占占用
  | 'model_missing'             // 随包模型文件缺失或哈希不匹配
  | 'whisper_start_failed'      // 本地服务启动失败（含兼容版重试后仍失败）
  | 'asr_failed'                // 推理接口报错
  | 'asr_timeout'               // 推理超时
  | 'tts_unavailable'           // 系统朗读声库不可用

export interface MaxmaDesktopVoiceBridge {
  // 听写模式（手动确认发送）：start 后持续监听至 stop/cancel 或 VAD 判停返回 final
  startDictation: (opts: { sessionKey: string; lang?: string; pushToTalk?: boolean }) => Promise<{ ok: true; sessionKey: string } | { ok: false; code: VoiceErrorCode; message: string }>
  pushAudio: (sessionKey: string, pcmChunk: ArrayBuffer) => void   // 20ms Int16 PCM，Transferable/Uint8 视图；单次 ≤ 8KB
  stopDictation: (sessionKey: string) => Promise<{ ok: true }>     // 立即收尾当前已收音频并给出 final（或空文本取消）
  cancelDictation: (sessionKey: string) => void                     // 丢弃本次全部未确认结果并立即停麦

  // 实时对话模式（自动发送循环）：由渲染层收到 final 后驱动 chat.send，再回报回复流状态
  startLiveVoice: (opts: { sessionKey: string; lang?: string }) => Promise<{ ok: true } | { ok: false; code: VoiceErrorCode; message: string }>
  stopLiveVoice: (sessionKey: string) => void                       // 停监听、停朗读、结束本次实时会话
  setLiveBusy: (sessionKey: string, busy: 'thinking' | 'speaking' | 'idle') => void  // 告知 VAD 当前状态以切播报期门槛

  // 本机 TTS 朗读（文本已经过分句与 markdown 清洗）
  speak: (text: string, opts?: { rate?: number }) => Promise<{ ok: true } | { ok: false; code: VoiceErrorCode; message: string }>
  stopSpeaking: () => Promise<{ ok: true }>

  onEvent: (callback: (event: VoiceTranscribeEvent) => void) => void
  offEvent: () => void
}
```

悬浮球控制桥（挂在 `window.maxmaDesktop.companion` 下）：

```ts
export type CompanionMode = 'orb' | 'compact' | 'full'

export interface CompanionState {
  mode: CompanionMode
  visible: boolean
  pinned: boolean               // 仅 compact 态的「置顶」开关；orb 默认置顶，full 默认不强制置顶
  alwaysOnTopEffective: boolean
  workArea: { x: number; y: number; width: number; height: number }
  orbAnchor: { x: number; y: number }  // 屏幕物理像素或经统一缩放后的坐标（主进程内统一用 DIP，见 §6.3）
}

export interface MaxmaDesktopCompanionBridge {
  getState: () => Promise<CompanionState>
  open: (mode?: CompanionMode) => Promise<CompanionState>          // 显示并切到指定形态（默认 orb）
  setMode: (mode: CompanionMode, opts?: { fromAnchor?: { x: number; y: number } }) => Promise<{ ok: true; state: CompanionState }>
  setPinned: (pinned: boolean) => Promise<CompanionState>
  setOrbAnchor: (anchor: { x: number; y: number }) => Promise<void> // 拖动小球时持久化屏幕位置
  hideToTray: () => Promise<CompanionState>                        // 隐藏舞台窗但保留托盘；等价于「收起悬浮球」
  setInteractiveRegion: (rect: { x: number; y: number; width: number; height: number } | null) => Promise<void>
  // null = 全窗口可交互（full 态）；非 null = 仅该 CSS 像素矩形内可交互（orb/compact/过渡态）
  setTransitionActive: (active: boolean) => Promise<void>          // 动效开始/结束通知主进程配合窗口属性切换
  onState: (callback: (state: CompanionState & { transitionId?: string }) => void) => void
  offState: () => void
}
```

### 5.2 本地 Whisper 推理协议（主进程 ↔ `whisper-server.exe`）

- **二进制来源**：`bundleDir/whisper/`（打包态 `process.resourcesPath/maxma/whisper/`，开发态从 `MAXMA_WHISPER_DEV_DIR` 或 `resources/whisper/staged/` 解析，绝不写死用户机器路径）。
- **启动参数**：`--host 127.0.0.1 --port <空闲端口> -m <modelPath> -t <线程数，默认 min(4, CPU核数)> -l auto`（默认 `-l auto` 由会话传入 `zh` 时传 `-l zh`，混合中英文用 `zh` 比 `en` 稳；具体语言参数在 VP-01 用真实中文与英文短句各测一组后锁定默认值）。
- **就绪判定**：HTTP 探测服务健康端点直至 200（最长 30 秒），启动并发锁保证只启动一个实例；启动后立即用 0.5 秒静音 WAV 做一次空跑预热（预热模型内存映射），首次真实说话时不卡冷启动。
- **推理调用**：主进程 POST `http://127.0.0.1:<port>/inference`（`multipart/form-data`，`file` 为 WAV 字节、`temperature=0`、`response_format=json`、`language` 显式传入）；超时上限 8 秒（超时返回 `asr_timeout`，绝不卡死 UI）。
- **并发限制**：同一时刻最多 1 个正式识别任务在跑；预览任务若前一条未完成则跳过本轮预览，不排队积压。
- **闲置回收**：最后一次请求后空闲 60 秒优雅 `taskkill /PID <pid> /T`（先尝试温和终止，2 秒未退再强杀树），关闭悬浮球实时模式时立即停止空闲计时器；应用 `before-quit` 必定终止该子进程并清理 `pid` 文件。

### 5.3 回环桌面控制服务协议（Sidecar 工具 ↔ `desktop-agent-server.cjs`）

配置文件：`<data>/api/data/desktop-agent.json`，内容结构（权限 `0600`，应用退出删除文件）：

```ts
export interface DesktopAgentConfigFile {
  version: 1
  port: number
  secret: string          // 32 字节 hex（64 字符）
  pid: number             // Electron 主进程 pid
  startedAt: number
}
```

HTTP 请求：`POST http://127.0.0.1:<port>/execute`
- Header：`x-maxma-desktop-secret: <secret>`、`content-type: application/json`（非回环来源、错密钥、非 POST `/execute` 一律拒绝）。
- Body 上限 64KB，JSON 结构：

```ts
export interface DesktopExecuteRequest {
  request_id: string      // ^[A-Za-z0-9_-]{8,128}$；同 id 在 60s 内直接返回缓存结果，绝不重复执行
  action: 'status' | 'snapshot' | 'screenshot' | 'focus' | 'invoke' | 'click' | 'scroll' | 'type' | 'press' | 'wait' | 'stop'
  args: Record<string, unknown>
}

export type DesktopErrorCode =
  | 'desktop_not_running' | 'invalid_action' | 'invalid_args' | 'unauthorized'
  | 'window_not_found' | 'window_changed'      // 前台窗口与 expectedWindow 不符，拒绝点击
  | 'target_not_found' | 'stale_target'        // 控件 id 已失效或状态改变，需重新 snapshot
  | 'physical_input_detected'                  // 用户动了鼠标/键盘，主动中止
  | 'emergency_stopped'                        // 用户按 Esc/停止按钮急停
  | 'approval_required' | 'approval_denied'    // 需要确认或用户拒绝
  | 'outcome_unknown'                          // 超时/子进程断开：动作可能已生效，禁止自动重试
  | 'unsupported_desktop'

export interface DesktopExecuteResponse {
  ok: boolean
  data?: Record<string, unknown>
  error?: string
  code?: DesktopErrorCode
  retryable?: boolean     // outcome_unknown / stale_target 均 retryable:false（需先重新观察而非盲重试）
  hint?: string
}
```

### 5.4 C# 助手子进程协议（主进程 ↔ `desktop-helper.exe`）

**进程模型：**
- 一个常驻子进程由 `desktop-control.cjs` 持有（懒启动：第一次 `status` / `snapshot` / TTS / 悬浮球实时语音启动时拉起）。
- 子进程工作目录为临时隔离目录，stdout 只写 JSON Lines（一行一个 JSON，UTF-8，禁止日志污染 stdout；日志写 stderr），stdin 收命令行 JSON。
- 命令格式：`{ "id": <uint32 单调递增>, "cmd": "<命令>", ...args }`；响应：`{ "id": <同 id>, "ok": true|false, "data"?, "error"?, "code"? }`。事件（异步主动推送，无 `id`）：`{ "event": "physical_input" | "tts_done" | "native_confirm_result", ... }`。
- 主进程按 `id` 匹配 pending Promise；默认命令超时 5 秒（`type` 长文本按长度放宽到 `5s + len*20ms`，上限 20s）；超时后**不自动重发非幂等动作**，将对应动作标记 `outcome_unknown`，若子进程心跳/响应彻底失联则重启子进程并清空控件 id 映射（旧控件 token 一律视为 `stale_target`）。

**命令白名单（C# 端同样硬编码校验）：**

| `cmd` | 参数 | 返回 `data` / 行为说明 |
|---|---|---|
| `ping` | `{}` | `{ pidsafe: true, version: 1 }`，健康检查 |
| `focus` | `{ hwnd?: number, processName?: string, title?: string }` | 激活目标顶层窗口（白名单三选一）；返回新前台窗口 `{ hwnd, pid, title, processName }` |
| `snapshot` | `{ maxControls?: 96, hwnd?: number, excludeSelfPid: true }` | 返回当前（或指定）前台窗口 `{ window: { hwnd, pid, title, processName, bounds }, controls: [...], truncated }`；控件项 `{ id, name, role, x, y, width, height, state? }`（`id` 为本轮有效 token，映射底层 UIA RuntimeId + 坐标校验） |
| `invoke` | `{ targetId: string, expectedWindow: number }` | 校验前台窗口 `hwnd === expectedWindow` 且控件仍存在后执行 `InvokePattern.Invoke()`（不移动鼠标）；失败返回 `stale_target` / `window_changed` |
| `click` | `{ x: number, y: number, button?: 'left'\|'right', expectedWindow?: number }` | 按 DPI 换算后的屏幕物理坐标执行 `SetCursorPos` + `SendInput` 鼠标点击；带 `expectedWindow` 时先校验 |
| `scroll` | `{ x?: number, y?: number, delta: number, expectedWindow?: number }` | `SendInput` 滚轮事件（`MOUSEEVENTF_WHEEL`，单步 delta 120 的倍数，单次上限 ±960） |
| `type` | `{ text: string, expectedWindow?: number }` | 长度上限 4,000 字符；使用 `SendInput` + `KEYEVENTF_UNICODE` 逐字符输入中文/英文（**不改写系统剪贴板**；控制字符过滤 `\r` 转 Enter，禁 `\0`） |
| `press` | `{ keys: string[], expectedWindow?: number }` | 组合键白名单修饰键（`ctrl/alt/shift/win`）+ 单键（如 `enter/esc/tab`）；**默认拒绝 `ctrl+alt+delete` 等系统保留组合** |
| `maximize` / `restore` | `{ hwnd: number }` | 调用 `ShowWindow(SW_MAXIMIZE/SW_RESTORE)` |
| `screenshot` | `{ target?: 'screen' | 'window' | 'allScreens', maxWidth?: 1600, labels?: Array<{id,x,y,w,h}> }` | DPI 感知截屏，可选绘制半透明编号标签，JPEG 质量 80 编码为 base64 返回（单帧解码后 ≤2.5MB） |
| `speak` | `{ text: string, rate?: number }` | 投递到独立 **STA** TTS 线程队列，立即返回 `{ queued: true }`；读完发送 `{event:'tts_done'}` |
| `stop-speak` | `{ }` | 在 TTS 线程立即 `SpeakAsyncCancelAll()` 并清空队列，返回 `{ cancelled: true }` |
| `confirm-native` | `{ title: string, actionSummary: string, kind: 'payment'\|'delete' }` | 在独立原生 WinForms 对话框弹出确认（**显示具体动作文本**），仅接受非 `INJECTED` 的真实鼠标点击 `确定` 按钮；`ESC`/键盘仅可取消不可确认；返回 `{ approved: boolean }` |
| `panic-stop` | `{ }` | 停止钩子内动作序列、取消所有未执行注入输入、释放可能按下的键/鼠标键、取消全部 TTS 朗读，返回 `{ stopped: true }` |

**TTS 并发与 STA 约束：**
- SAPI `System.Speech.Synthesis` 要求在 STA 线程运行。`DesktopHelper.cs` 启动一个专用 `[STAThread]` 工作线程维护一个线程安全队列，主 stdin 读取循环**绝不阻塞等待朗读完成**——这样朗读进行中主循环照样能收 `stop-speak`、`snapshot` 和 UIA `invoke`。
- 编译引用额外加 `System.Speech.dll`、`System.Drawing.dll`、`System.Windows.Forms.dll`（供原生确认窗使用），均位于 .NET Framework 4 自带目录（`csc.exe` 加 `/reference:` 指向框架目录或 WPF 子目录，与现有 `compile-launcher.bat` 同类机制）。

### 5.5 Agent 工具契约（`desktop_observe` / `desktop_act`）

两个工具均实现 `MaxmaToolDescriptor`（`bun-sidecar/src/tools/descriptor.ts`），描述符 `approval` 分别为 `'read'` 与 `'write'`，在 `CUSTOM_TOOL_SPECS` 中均标 `deferred: true`、`requiresDesktop: true`。描述文案压缩精简，控制 `tool.deferredMaxToolChars ≤ 968`（两个工具各申请字符上限 ≤600，详见预算审批表）。

```ts
// desktop_observe 参数 JSON Schema（plain JSON Schema，符合 Maxma 约定）
const DESKTOP_OBSERVE_PARAMS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: { type: 'string', enum: ['controls', 'screenshot', 'both'], description: '默认 controls' },
    maxControls: { type: 'integer', minimum: 1, maximum: 128 },
  },
} as const

// desktop_act 参数 JSON Schema
const DESKTOP_ACT_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'requestKey'],
  properties: {
    action: { type: 'string', enum: ['focus', 'invoke', 'click', 'scroll', 'type', 'press', 'wait', 'stop', 'open_app'] },
    requestKey: { type: 'string', minLength: 6, maxLength: 80, description: '本次动作的稳定唯一键；重试同一意图必须复用同一值' },
    targetId: { type: 'string', description: 'desktop_observe 返回的控件 id；invoke 必填' },
    x: { type: 'number' }, y: { type: 'number' },
    button: { type: 'string', enum: ['left', 'right'] },
    delta: { type: 'number' },
    text: { type: 'string', maxLength: 4000 },
    keys: { type: 'array', items: { type: 'string' }, maxItems: 4 },
    ms: { type: 'integer', minimum: 50, maximum: 3000 },
    appName: { type: 'string', maxLength: 100, description: 'open_app 应用名，仅允许白名单或系统已注册开始菜单应用，拒绝任意命令行拼接' },
    expectedWindow: { type: 'integer', description: '观察时的窗口句柄；若当前前台窗口已变化则拒绝动作' },
    riskLevel: { type: 'string', enum: ['normal', 'send', 'delete', 'payment'], description: '动作语义自评；confirm/高风险动作由执行端二次校验策略' },
  },
} as const
```

**返回与幂等规则：**
- `execute(toolCallId, params, signal)`：
  - `request_id` 由 `<sessionId>-<requestKey>` 规范化哈希生成（模型传入的稳定 `requestKey` 在同一次重试中保持一致；不同工具调用若误传同 `requestKey` 但参数摘要不同，返回 `invalid_input` 拒绝，防误去重把新指令吞掉）。
  - `AbortSignal` 触发时发送 `stop` 并返回 `emergency_stopped`（写操作已发出的返回 `outcome_unknown` 提示先 `desktop_observe` 确认屏幕真实状态）。
  - `resultBudget: { maxChars: 2400 }`：`snapshot` 返回给模型的文本控件表做紧凑单行编码并截断；截图以 `{ type: 'image', data, mimeType: 'image/jpeg' }` 内容块返回（仅当模型/渠道支持图像输入时包含图片块，纯文本模型只回控件表 + 坐标摘要，避免多模态不兼容报错）。
  - `open_app` 白名单与解析在 `DesktopHelper` 或主进程固定实现（如 `notepad.exe`、`calc.exe`、`msedge.exe` 或开始菜单快捷方式解析），**绝不拼接 shell 命令字符串**。

**与既有工具注册/审批机制的接线点：**
1. `bun-sidecar/src/tools/desktop.ts`（新增，≤450 行）：实现 `isDesktopAgentAvailable()`（校验配置 `pid` 进程存在且 secret 有效）、`buildDesktopToolDescriptors(sessionContext)` 返回 `[desktopObserveTool, desktopActTool]`。
2. `bun-sidecar/src/kernel/tools.ts` 中 `buildPiCustomTools`（或对应装配函数）：仿照浏览器工具的可用性条件，把两个描述符按需加入 customTools（纯 Web 不加入）。改动行数通过同文件冗余收敛保持基线行数不增。
3. `bun-sidecar/src/kernel/pi-contract.ts`：`MAXMA_CUSTOM_TOOLS` 增加 `'desktop_observe'`, `'desktop_act'`。
4. `bun-sidecar/src/kernel/capability-registry.ts`：
   - `CUSTOM_TOOL_SPECS` 增加两条（`capabilityId: 'desktop'`、`deferred: true`、`requiresDesktop: true`；`desktop_observe` 的 `approval: 'read'`，`desktop_act` 的 `approval: 'write'`）。
   - 若现有 `requiresDesktop` 分支把不可用原因写死为浏览器文案（`capability-registry.ts:186` 附近），抽一个最小分支：浏览器 capability 保持原文案，`desktop` capability 返回 `desktop_required` / 「桌面助手未运行」文案，同步补 `capability-tools.test.ts` 断言。
5. 运行 `node scripts/gen-capabilities.ts` 同步 `capabilities.generated.ts` 与 `panes.generated.ts`（`panes` 不新增工作台图标——桌面控制能力在工具层和悬浮球里用，不再给工作台图标栏塞新图标，避免拥挤回潮）。

---

## 六、悬浮球三态窗口状态机与生命周期规范

### 6.1 状态与转换

内部模式 `CompanionMode = 'orb' | 'compact' | 'full'`，外加显隐属性 `visible: boolean`（`visible=false` 且隐藏进托盘时不销毁窗口、不卸载页面）。`hidden` 不新增第四种 React 视图。

| 当前态 → 目标态 | 触发源 | 窗口属性/几何动作 | React 视图动作 |
|---|---|---|---|
| 不存在 / hidden → `orb` | 托盘菜单、设置开关、全局热键 `Alt+M` | 创建/显示舞台 BrowserWindow（铺满当前工作区透明舞台） | 挂载 `CompanionApp` 根，显示 `OrbView`（位置 = 持久化 `orbAnchor`） |
| `orb` → `compact` | 单击小球（非拖动） | 保持舞台铺满，开启区域穿透；从球矩形做轻量液态展开到小窗矩形（时长 ≤380ms） | 渲染 `CompactView`，预置焦点到输入框 |
| `compact` → `orb` | 点顶栏「收成球」或双击顶栏 | 计算小窗中心作为新 `orbAnchor`（持久化），反向液态缩回球 | 切回 `OrbView`；若正在实时通话则询问保持通话悬浮或停止（默认停止非用户明确保持的聆听，防后台误听） |
| `compact` → `full` | 点「全屏/展开为完整应用」按钮 | 执行 §7 指定的「液态蠕动 → 咚放大 → 双抖 + 全屏波浪」动画；落地后铺满工作区 | 同页内切到完整 `AppShell` 壳（不 `loadURL`、不 `reload`） |
| `orb` → `full`（用户要求的一键直达） | 右键球菜单「直接全屏」、托盘菜单「展开为完整应用」 | **直接执行 §7 完整指定动画**，不经过 compact 中间停顿 | 同页内切到完整 `AppShell` |
| `full` → `compact` | 顶栏「返回紧凑窗」按钮或全局热键（当已是 full） | 反向液态收拢回上次紧凑小窗矩形 | 切回 `CompactView`，保持会话与消息滚动位置 |
| `full` → `orb` | 「收成悬浮球」按钮 | 反向液态收拢回 `orbAnchor` | 切回 `OrbView` |
| 任意态 → hidden（托盘保留） | `Esc`（非对话输入焦点且非动画中）、托盘「隐藏悬浮球」 | `hide()` 隐藏窗口、停止实时聆听（隐私默认）、关闭穿透无意义 | 组件保活但停止一切麦克风采集 |
| `mainWindow` 点 X 且悬浮球功能开启 | 用户关主窗口 | **拦截 `close` 并 `hide()` 主窗口**（不退出进程），球/托盘仍在 | 主窗口渲染树保活但隐藏；非实时模式不占用麦克风 |
| 托盘「退出 Maxma」 / `app.quit()` | 用户明确退出 | `before-quit` 先置 `isQuitting=true` 允许窗口真关闭，终止 `whisper-server` 与 `desktop-helper`，销毁托盘与热键 | 正常退出，零残留进程 |

**单例与多窗口协同：**
- `companionWindow` 全局最多一个；重复 `open()` 只恢复显示并聚焦/通知切态，不新建第二个窗口。
- `mainWindow` 关闭且未启用悬浮球时：保持现有 `window-all-closed` 行为不变（Windows 上退出应用）。
- `app.on('activate')` 逻辑修正：当 `mainWindow` 被隐藏但进程仍在时，`activate` 应恢复 `mainWindow`（或 last active），而不是新建第二个主窗口。
- **主窗口与悬浮球同会话同步**：`useSessionStore` 与 zustand 单例在各自渲染上下文独立实例；跨窗口会话同步使用现有后端会话列表/WS 事件与 `storage` 事件（`localStorage` `maxma_session_id` 已跨窗口共享——监听 `storage` 同步选中会话，并在主窗口主动切会话时通过主进程 IPC 广播 `companion:session-sync` 带 sessionId 对齐，防止球里显示旧会话）。实现时写一个跨窗口会话切换集成测试验证不串台。

### 6.2 窗口创建参数与穿透规则

- **创建参数（2026-12-24 架构修订：原生非透明定尺寸窗口，废弃全屏透明舞台窗）**：真机联调中用户反馈「任务栏正常、其余全屏黑」——根因正是原方案铺满全屏且 `alwaysOnTop: true` 的 `transparent: true` 舞台窗口在本机显卡/虚拟显示驱动下渲染成不透明纯黑板遮挡桌面。修订后：窗口自身始终为非透明（`transparent: false`）原生窗口，`orb` 尺寸即 `64×64`、`compact` 为 `420×680`、`full` 为 `workArea`；`movable: false, resizable: false`，背景色与主题 `--background` 同步。原「铺满透明舞台 + 区域鼠标穿透」方案及 `setIgnoreMouseEvents(true, { forward: true })` 整体停用（桥接口保留但恒返回非穿透），球外区域本就没有窗口，天然无遮挡且永不黑屏。三段指定动效在同一窗口内部以 GPU `transform` + SVG gooey 液滴 + WebGL 快照波浪执行（原生窗口在 `toFull` 起始一次 `setBounds` 到 `workArea`，内部壳层从旧球屏幕位置映射的 `fromRect` 弹簧放大到铺满，`full → compact/orb` 反向轻量过渡），满足 DEC-02 同窗口不重载与 DEC-03 动效节奏。修订后的参数：
  ```js
  new BrowserWindow({
    title: 'Maxma 悬浮球',
    x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,            // 舞台固定铺满工作区；所有大小变化由内部 DOM 完成
    movable: false,              // 球与小窗位置由 DOM/舞台内拖拽逻辑决定
    minimizable: false,
    maximizable: false,
    fullscreenable: false,       // 全屏态用铺满 workArea 实现，避免 Windows 原生全屏遮挡任务栏逻辑干扰动画
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,   // 隐藏/边缘位置时仍需保证 VAD 与语音定时精度
    },
  })
  ```
  - 页面 URL：`${appOrigin}/?companion=1`（主窗口同一个 `index.html` 单页入口，`main.tsx` 解析 `companion=1` 渲染 `CompanionRoot`；**不使用多 html 页面切换**，保证三种形态之间 React 树顶层只切换视图分支、共享同一个页面 JS 上下文与同一条会话 WS 连接——最多只与同一会话维持一个主 WS 连接由 store 保证）。
  - `full` 态时额外 `setAlwaysOnTop(false)`（除非用户手动开启置顶）和 `setSkipTaskbar(false)`（全屏作为正常应用时应在任务栏可见）；回到 `orb/compact` 时恢复 `setSkipTaskbar(true)`、`setAlwaysOnTop(true)`。

- **鼠标穿透状态表：**

| 状态 | `setIgnoreMouseEvents` 设置 | 用户体感 |
|---|---|---|
| `orb`（非拖动、非动画） | `true` + `{ forward: true }` | 小球圆角矩形外鼠标完全穿透到桌面，桌面图标正常可点 |
| `compact`（非动画） | `true` + `{ forward: true }` | 小窗 DOM 矩形外穿透到桌面；小窗内正常点击滚动 |
| 形变动画期间（orb↔compact / 过渡中间态） | 默认开启穿透或锁定为展开前区域 | 防止 6 个飞散液滴导致交互热区每帧乱跳；动画结束（≤1s）精确落到目标矩形热区 |
| `full`（动画落地后） | `false` | 完整应用全窗口正常交互 |

- 渲染层热区同步：监听 `pointermove`（`forward:true` 保证始终收到）、`scroll`、窗口 `resize` 与 `requestAnimationFrame` 节流，将当前真实交互容器（`data-companion-hitbox` 元素）的 `getBoundingClientRect()` 经 IPC `setInteractiveRegion(rect)` 发送给主进程；主进程在矩形不变时跳过重复原生调用（去抖比较 0.5px 容差），收到 `null` 时 `setIgnoreMouseEvents(false)`。若渲染层 500ms 未回报（异常卡死），主进程自动 `setIgnoreMouseEvents(false)` 兜底防止鼠标「鬼挡」。

### 6.3 坐标与多显示器/DPI 规则

- Electron 渲染层 `getBoundingClientRect()` 与 `BrowserWindow.setBounds` / `getBounds()` 统一使用 **DIP（逻辑像素）**；`screen.getDisplayNearestPoint({x, y})` 与 `screen.getDisplayMatching(bounds)` 同样返回 DIP。
- 只有 C# `DesktopHelper` 注入鼠标时使用**物理像素**：在 C# 内通过 `GetDpiForWindow` / `GetDpiForSystem` 与 `SetThreadDpiAwarenessContext` 获取目标显示器缩放比，将传入的逻辑屏幕坐标乘以缩放比（或由主进程把 `display.scaleFactor` 一并传给 C#，C# 内部断言范围内后换算）。契约统一规定：**IPC 与 loopback 工具参数 `x/y/bounds` 一律为屏幕 DIP 坐标，C# 内部乘 `scaleFactor` 转为物理像素**，避免两套单位混用。
- `orbAnchor` 持久化在 `<data>/api/data/companion-state.json`（主进程原子写临时文件后 rename，含 `version: 1`、显示器指纹/工作区宽高）；启动加载时若保存的 `orbAnchor` 不在当前任何显示器 `workArea` 内（拔了外接显示器），自动回落主显示器右下角默认锚点（右下距边 28px，距任务栏 32px）。
- `orb` 位置改变工作区跨显示器时，调用 `setBounds` 把舞台窗口整体移动到目标显示器 `workArea`（一次性瞬移发生在非动画或松手时刻，不在每帧拖拽中改原生窗口大小）。

### 6.4 托盘与全局热键

- **Tray**：图标复用 `bundleDir/MaxmaHere.png`（或打包 `build/MaxmaHere.ico`）。托盘菜单项：
  - `显示/隐藏悬浮球`（点击切换）
  - `展开为完整应用`（切 `full`）
  - `紧凑小窗`（切 `compact`）
  - `实时语音：开启/停止`（显示当前状态）
  - `设置…`（打开主窗口并跳转外观/语音设置锚点）
  - 分隔线 + `退出 Maxma`（唯一在球开启状态下彻底退出应用的入口，同时允许快捷键 `Ctrl+Shift+Q` 自定义配置）
- **全局热键**：默认 `Alt+M`（避开中文输入法常用的 `Ctrl+Space`）。`globalShortcut.register` 返回 `false` 时**不静默失败**：写日志并在主窗口/球上弹一次轻提示「全局热键被其他应用占用，可在设置中更换」。`before-quit` 调用 `globalShortcut.unregisterAll()`。热键值通过设置项持久化（存后端 `/api/ui-preferences` 既有通道或本地配置文件，优先复用既有 `/api/ui-preferences` 通道，不新建存储服务）。
- 安全权限：仅 `app.isPackaged` 或开发桌面端允许注册全局快捷键；快捷键回调内只切窗口显隐/形态，不直接执行高风险桌面动作。

### 6.5 悬浮球直达链路（2026-12-25，`DEC-09`）

**用户原话**：「悬浮球的操作链路的话，如果路径能再短一点的话，你再优化优化。」

**改动前后**：

| 动作 | 改前 | 改后 |
|---|---|---|
| 说话 | 单击球 → 等小窗展开 → 找到并点语音按钮 → 开口（3 步） | **长按球 550ms → 小窗出现并直接开麦**（1 步，按住的 550ms 期间球会有一圈呼吸光晕作为「蓄力」反馈） |
| 展开小窗 | 单击 | 单击（不变） |
| 换位 | 拖动 | 拖动（不变，移动 >5px 即取消长按，不会误触发语音） |
| 菜单 | 右键 | 右键（不变） |

**实现链路**：`OrbView` 长按 → `companion.startLive()` IPC → 主进程 `manager.open('compact')` + `notifyWindows('maxma:companion-notice', {type:'start-live'})`（窗口首次创建时渲染层还没挂监听，故 1200ms 补发一次）→ `CompanionRoot` 派发 `maxma:companion-start-live` → `useLiveVoice` 仅在 `idle` 时启动（已开着则忽略，误按不会把正在进行的对话关掉）。

---

## 七、液态动效工程规范（用户指定效果）

### 7.0 契约修订 `DEC-03-R1`（2026-12-25，取代 §7.1–§7.5）

> 用户在真机上给出的反馈原话：「从悬浮小球到小窗再最大化的时候，会有一些莫名其妙的动画，给人的感觉是为了加而加上去……我一开始想要的是液态的流畅性以及适当的弹性动画……现在做的就有很多问题。」并明确授权推翻旧方案。以下三条是代码级证据，不是主观感受。

**证据一：时间线错位。** `desktop/electron/companion-window.cjs:254` 在 `setMode` 里先 `panelWin.setBounds(targetBounds, false)` 把窗口瞬间跳到目标尺寸，`:260` 才把 `pendingMorph` 塞进 state 发给渲染层。渲染层随后才按 `fromRect = fromScreen - toScreen` 计算"液体起点"——窗口已经变了，这个起点在新坐标系里往往是负数（例如球在屏幕右下时 `x ≈ +1500`，而新窗口宽 420），于是液体从窗口外面冲进来。用户先看到结果，再看一遍"结果的解释动画"。

**证据二：一段 960ms 内叠了 7 种互不因果的特效。** 蠕动微扰（0–340）+ 6 个液滴（0–380）+ 弹簧过冲（260–560）+ ±18px 双抖（540–960）+ 全屏 WebGL 波纹（560–745 两次冲击）+ 95→42Hz「咚」声（410ms）+ 银白扫光。物理上说不通：变大为什么要抖？为什么整块屏幕要起波？删掉任意一项，用户都看不出区别——这正说明它们不是为表达变化服务的。

**证据三：演出期间界面是废的。** `CompanionRoot.tsx` 把内容层压到 `opacity: 0.5` 陪跑满 960ms，期间点击无效，而这段时长恰好是用户最想操作的时刻。

**新契约（已实现）。**

| 项 | 旧（`DEC-03`） | 新（`DEC-03-R1`） |
|---|---|---|
| 窗口 | 舞台窗铺满工作区 + 内部矩形演算 | 原生窗口一步到位，内容灌进去 |
| 时长 | 960ms 正向 / 720ms 反向 / 360ms 轻量 | 220 / 260 / 180 / 160ms；reduced 120ms |
| 位移 | ±18px 双抖 + 微旋 | **恒为 0** |
| 全屏波浪 | WebGL 快照扭曲 + 每次切换一次 `capturePage` | **删除**，连带删除 `liquid-waves.ts`（262 行） |
| 液滴 | 6 个子液滴 + SVG 黏液滤镜 | **删除** |
| 音效 | 95→42Hz「咚」 | **删除** |
| 内容可交互 | 0.5 透明度陪跑 960ms | 前 55% 进度即满亮，120ms 内可点 |
| 唯一保留的"弹性" | 尺寸过冲 5–7% + 抖动 | `scale 0.94→1` 欠阻尼弹簧，ζ≈0.70，**过冲 4.6%，只回弹一次** |

**实现落点：**

- `web/src/lib/liquid-reveal.ts` — 纯函数时间轴：`LIQUID_REVEAL_SPEC`（spring `{stiffness:900, damping:42, mass:1}` → ωn=30rad/s、ζ≈0.70、峰值 147ms、过冲 4.6%）、`revealDurationMs`、`revealFrameAt`、`revealClipPath`、`springAt`。结束时**强制归一到精确静止态**（弹簧在有限时长处还剩万分之几残差，否则会留下 `scale(0.99997)` 这种永不归位的微错位）。
- `web/src/hooks/useLiquidReveal.ts` — rAF 驱动，每帧只写 `opacity` / `transform` / `clip-path` 三个合成属性；不改布局、不读布局，无抓屏、无 WebGL、无音效。
- `web/src/views/companion/CompanionRoot.tsx` — 删掉 `fromRect` 计算与 0.5 压暗；`kind` 只按"从哪来"判定（`orbToCompact` / `compactToFull` / `fullToCompact`），不再用坐标猜起点。
- 删除 `LiquidMorphStage.tsx`（374 行）、`liquid-waves.ts`（262 行）、`companion-motion.ts`（276 行），共约 912 行退役。

**量化验收（`web/tests/liquidReveal.test.ts`，8 个用例全绿）：** 时长表精确；**缩放曲线局部极大值个数 === 1**（这是"不抖"的可执行定义）；峰值 ∈ (1, 1.05]；帧结构无 x/y/shake；1ms 步长下相邻帧无跳变；结束帧严格等于静止态；reduced 无过冲。

**已知不完美（诚实记录）：** 4.6% 的过冲主要体现在圆角膜展开的收尾，`scale` 上的视觉过冲只有 0.27%，肉眼偏"干脆"而非"活泼"。若实机验证后仍觉得不够灵动，唯一正确的调法是降 `damping`（ζ 0.60 → 过冲 9%），**不允许**再加回抖动或波浪。

---

### 7.1 总体原则（*以下 §7.1–§7.5 为旧 `DEC-03` 存档，已废止，勿按此实现*）

- **不做逐帧原生窗口 resize**：三态切换全程舞台 BrowserWindow 铺满工作区，矩形与波浪均在 GPU（DOM `transform` + SVG 滤镜 + WebGL `<canvas>`）完成，保证 60fps。
- **不新增动画库**（无 GSAP）：使用预计算的弹簧物理关键帧 + Web Animations API（`element.animate`）驱动 DOM，WebGL 用原生 WebGL1 兼容上下文（避免部分环境 WebGL2 驱动差异；使用 WebGL1 即可实现全部所需功能）。
- **统一纯函数时间轴模块**：`web/src/lib/companion-motion.ts`（纯函数、零 DOM 依赖，可单测）导出 `COMPANION_MOTION_SPEC` 常量与曲线求值函数（弹簧位移 `springAt(t)`、双抖动 `shakeOffsetAt(t)`、波浪振幅包络 `waveEnvelopeAt(t)`），组件只消费求值结果。

### 7.2 完整时间轴（`orb` 一键 → `full` 完整应用，总计 `960ms`）

| 拍段 | 时间窗口 (ms) | 视觉动作 | 核心参数与曲线 |
|---|---:|---|---|
| 拍 1：液态蠕动 | `0 – 340` | 6 个黏液子液滴从球心向目标矩形的四角/四边流动并拉出黏丝，主球非等比压扁拉伸 | SVG 黏液滤镜：`feGaussianBlur stdDeviation=10`、`feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -9"`；容器宽 ≥600px 防滤镜边缘裁切（设滤镜 `x="-30%" width="160%"`）。6 液滴位置各自用欠阻尼弹簧 `stiffness=280, damping=17, mass=1` 追踪目标点，期间叠加 ±3px 的相位正弦微扰表现「蠕动」；主球 `scaleX = 1 + 0.28*progress`，`scaleY = 1 - 0.18*progress` 先横拉后收圆角 |
| 拍 2：“咚”变大 | `260 – 560`（与拍 1 重叠 80ms） | 黏液表面张力收拢，圆角矩形迅速弹大到铺满工作区并有一次明显过冲回弹 | 尺寸/位置插值用阻尼弹簧 `stiffness=420, damping=23, mass=1`（阻尼比 ζ≈0.56，峰值过冲约 5–7%），或预采样 32 帧关键帧数组。`borderRadius` 同步从 `50%` 插值到设计 token 圆角再到 `0/小圆角`（full 铺满工作区时 `borderRadius` 收到 `0` 或 `8px` 依外壳设计定，落地完整应用为直角铺满）。**第 410ms**（最大速度穿破瞬间）播放「咚」音效 |
| 「咚」音效 | 触发于 `410ms`，音长 `120ms` | 极轻低频鼓点增强「吨」的落点质感 | Web Audio `OscillatorNode('sine')`：频率 `95Hz → 42Hz` 指数扫频（0.11s），Gain 包络 `0 → 0.12 → 0`（attack 6ms，release 110ms）；总线峰值 ≤0.12（不刺耳）。受 `companionSoundEnabled` 设置控制（默认开启，可一键关；`reduced-motion` 时静音） |
| 拍 3：双抖动 + 全屏液态波浪 | `540 – 960` | 窗口固定前连续抖动两下，同时**整个屏幕的真实画面起液态波浪** | ① `capturePage` 页面像素快照已提前在 `120ms` 抓取并上传为 WebGL 纹理；② 在 `t1=560ms`、`t2=745ms` 两个时刻分别向 shader 注入一次径向冲击波源（波源中心位于窗口中心偏左/偏右交替，模拟晃动惯量）；③ DOM 根容器应用 `shakeOffsetAt(t)` 位移与微旋；④ 最后一帧 `960ms` 所有 `transform` 严格复位为 `none`，隐藏 WebGL canvas 并释放纹理（保留 context 池或彻底 `loseContext` 扩展回收） |

**反向动画（`full` → `compact`/`orb`）：**
- 时长缩短为 `720ms`，同样三段简化版：先捕获当前全屏 DOM 快照做一次小振幅波纹收束（`0–220ms`），液态矩形沿弹簧收缩飞向目标小窗/球矩形（`120–600ms`），落点只做一次轻微回弹（`stiffness=320, damping=24`），**反向不做剧烈全屏双抖**（避免频繁收起时眩晕），对应「球 ⇄ 小窗」默认轻量动效时长 `360ms`（用户可指定增强档）。

### 7.3 双抖动求值函数（可纯函数测试）

定义归一化局部进度 `u = (t - 540) / 420`（`u ∈ [0,1]`，超界夹紧）：

```ts
// 两个脉冲中心分别在 u=0.12 与 u=0.58，振幅随时间指数衰减
export function shakeOffsetAt(tMs: number): { x: number; y: number; rotateDeg: number } {
  if (tMs <= 540 || tMs >= 960) return { x: 0, y: 0, rotateDeg: 0 }
  const u = (tMs - 540) / 420
  const pulse1 = Math.sin((u - 0.12) * Math.PI * 2 * 3.2) * Math.exp(-Math.pow((u - 0.12) / 0.13, 2)) * 14
  const pulse2 = Math.sin((u - 0.58) * Math.PI * 2 * 3.0) * Math.exp(-Math.pow((u - 0.58) / 0.14, 2)) * 10
  const x = pulse1 - pulse2 * 0.85
  return {
    x: Math.abs(x) < 0.05 ? 0 : x,
    y: Math.abs(pulse1) < 0.05 ? 0 : -pulse1 * 0.12,
    rotateDeg: Number((x / 14 * 0.45).toFixed(4)),
  }
}
// 单测断言：shakeOffsetAt(0) / (540) / (960) / (2000) 严格全为 0；
// 在 [560, 880] 内存在至少两个方向相反的局部极值（验证确实是「抖两下」而非只抖一下）。
```

### 7.4 全屏液态波浪（WebGL 快照扭曲）

- **纹理来源**：主进程 IPC `companion:capture-frame`（内部调用 `companionWindow.webContents.capturePage()`，设超时 80ms）返回 PNG buffer/Uint8Array；渲染层 `createImageBitmap(new Blob([buf], {type:'image/png'}))` 后 `gl.texImage2D`。若捕获耗时超过 80ms 或失败：降级为只播 `shakeOffsetAt` 位移，**绝不阻塞或延迟主时间轴**（拍 2 到点照播，拍 3 有纹理才叠波浪）。
- **片元着色器（WebGL1 GLSL ES 1.00）核心公式：**

```glsl
precision mediump float;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform vec2 u_p1;       // 波源 1 归一化坐标（y 翻转修正后）
uniform vec2 u_p2;       // 波源 2 归一化坐标
uniform float u_age1;    // 波源 1 年龄（秒），未激活传 -1
uniform float u_age2;    // 波源 2 年龄（秒）
uniform float u_amp;     // 全局振幅系数（0 关闭）

vec2 ripple(vec2 uv, vec2 center, float age, float aspect) {
  if (age < 0.0 || age > 0.65) return vec2(0.0);
  vec2 d = (uv - center) * vec2(aspect, 1.0);
  float r = length(d);
  float front = age * 1.65;                       // 波前扩散速度（屏高比例/秒）
  float band = exp(-pow((r - front) / 0.13, 2.0)); // 窄环带限制波包
  float decay = exp(-age * 4.2);
  float phase = (r - front) * 52.0;
  return (d / max(r, 0.0001)) * sin(phase) * band * decay * u_amp * 0.028;
}

void main() {
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 offset = ripple(v_uv, u_p1, u_age1, aspect) + ripple(v_uv, u_p2, u_age2, aspect);
  // 采样时做边缘夹紧，防止波浪在屏幕边缘露出黑边（配合 1.02 倍轻微缩放画布遮边）
  vec2 uv = clamp(v_uv - offset, 0.001, 0.999);
  float r = texture2D(u_tex, uv + offset * 0.08).r;   // 极轻色散增强液态折射感
  float g = texture2D(u_tex, uv).g;
  float b = texture2D(u_tex, uv - offset * 0.08).b;
  gl_FragColor = vec4(r, g, b, 1.0);
}
```

- **层叠与交叉淡化顺序**：动画开始时 `companionWindow` 背景透明 → 拍 1/2 显示 SVG 液滴与膨胀壳层 → 拍 3 开始时 WebGL canvas（显示抓拍的旧画面扭曲波）置于顶层，底层真实完整应用 DOM 同时渲染就位 → `850–960ms` 对 canvas `opacity` 做 `1→0` 淡出，露出实时 DOM，完成无缝交接。
- **防边缘露底**：WebGL canvas 的 CSS `width/height` 设 `104%` 并居中 `left/top:-2%`（等价 UV 缩放内收 2%），波浪位移最大幅度约 `2.8%` 屏幕高度，保证 UV 采样永不超出 `[0,1]` 原图有效像素边界。

### 7.5 降级矩阵与性能预算

| 条件 | 行为 |
|---|---|
| `prefers-reduced-motion: reduce` 或设置「减少悬浮球动效」开启 | 仅 160ms `opacity` + 轻微 `scale(0.98→1)`，不播蠕动、不抖、不波、不播「咚」声 |
| `capturePage` 超时 / PNG 解码失败 / WebGL context 创建失败或丢失（`webglcontextlost`） | 自动跳过波浪层，仅执行 CSS 双抖动位移，不抛未捕获异常；记录一条 console warn 并计数 |
| 动画连续触发（用户在 960ms 内连点全屏/缩回） | 设 `transitionSeq` 单调序号锁；新指令递增序号并取消上一帧所有 rAF/WAAPI 动画，从当前屏幕插值状态作为新起点反向或重定向，禁止两个时间轴并发写 DOM |
| 帧率与耗时预算 | 桌面 1080p 下转场 rAF 帧间隔 P95 ≤22ms（无持续 >50ms longtask）；单次完整转场内存增量 <60MB（纹理 PNG 解码后约 8MB RGBA，结束后释放） |

---

## 八、语音链路详细设计

### 8.1 音频采集与 VAD 参数基线

- **采集参数**：`navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`；若 `AudioContext` 原生采样率为 48kHz，则在发送给 whisper 前在主进程用简单多相/线性重采样或封装重采样函数转为 **16kHz mono PCM16 WAV**（whisper.cpp 标准输入为 16kHz；Opensky `wave(data, rate)` 直接按采样率写 WAV 头，我们也按块内实际采样率写 WAV 头，whisper-server 支持服务端重采样时按其实测要求固定——VP-00 用真实测试 WAV 确认默认采样率并锁定）。
- **IPC 频率**：每 20ms 一块（48kHz 时 960 samples = 1920 bytes）；渲染层用 `MessageChannel` 或 `ipcRenderer.send`（单向 `send`，不用 `invoke` 逐块收发避免 Promise 洪峰；`preload.cjs` 对块大小做 ≤8KB 硬校验）。
- **VAD 参数初值**（移植 Opensky `speech.js` 的 `Room` 与块计数思想，VP-01 用中文语音实测微调后锁定在常量表并写测试）：

| 参数 | 初值 | 含义 |
|---|---:|---|
| `blockMs` | 20ms | 单块时长（每块 1 个 VAD tick） |
| `baseLoudPower` | `380^2`（144,400，16bit 功率） | 基础有声门限 |
| `roomFloorWindow` | 150 块（3.0s） | 滑动窗口内排序取第 8 低值作为环境底噪估计 |
| `noiseMultiplier` | `max(1.7x, min(3x, ...))`（沿用上游公式） | 底噪自适应倍率，防风扇底噪误判说话 |
| `onsetBlocks` | 5 块（100ms） | 连续有声 100ms 才判定「开始说话」，防鼠标键盘单声尖峰误触（2026-12-25 由 80ms 上调，见 §8.1.2） |
| `thinkingBlocks` | 60 块（1.2s） | 句中停顿最长容忍（人想词停顿不断句） |
| `endPauseBlocks` | 40 块（0.8s） | 句尾停顿达到 0.8s 且已有有效人声则触发最终识别（听写模式默认；实时模式取 38 块见 §8.1.2） |
| `previewInterval` | 75 块（1.5s） | 说话过程中临时预览识别间隔（前一条预览未完成则跳过，不排队） |
| `maxUtteranceMs` | 30,000ms（30s） | 单句最长录音上限（whisper 30s 窗口上限），到时强制切一段识别 |

### 8.1.1 采集断流事故与修复（2026-12-25，`DEC-06`）

**症状**：实时语音开启后话筒常开、界面停在聆听，说话完全没有反应，也没有任何错误提示。

**根因**：`web/public/pcm-worklet.js` 交出第一块后会用 `new Int16Array(this.chunk.length)` 重新分配缓冲。但 `port.postMessage(this.chunk.buffer, [this.chunk.buffer])` 的 transfer 已把原 `ArrayBuffer` detach，原 view 的 `length` 立刻变 `0`，于是新缓冲长度为 0；此后 `this.offset === this.chunk.length` 永不成立，采集永久静默且不抛异常。主进程侧因此一块 PCM 都收不到，VAD 不起音、无 partial、无 final、无报错。

**证据链（可复跑）**：

| 环节 | 方法与结果 |
|---|---|
| 渲染进程 detach 语义 | `artifacts/_probe-worklet-detach.mjs`：转移前 `length 960 / byteLength 1920`，转移后 `length 0 / byteLength 0`，`new Int16Array(view.length)` 长度 0 |
| 旧 vs 新 worklet | `artifacts/_probe-worklet-regression.mjs`：喂 8×20ms 音频，旧版交 1 块、修复版交 8 块 |
| 主进程链路是否健康 | `artifacts/_probe-voice.mjs` 阶段 A（`injectLiveTestWav` 绕开采集）：`partial:帮我看一下今天的日长。` → `final:帮我看一下今天的日程安排。` → `state:thinking` |
| 真机端到端 | 同探针阶段 B（真实 `AudioWorkletNode('maxma-pcm')` + `decodeAudioData` + 尾部 1.6s 静音）：修复前 `chunks: 1` 且只有 `listening`；修复后 `chunks: 214`（4.377s）并完整产出 `partial → final → thinking` |

**修复**：分块长度改存 `this.chunkSize`（构造时按 `sampleRate/50` 算一次），重分配不再回读已 detach 的 view；新增 `web/tests/pcmWorklet.test.ts`（5 用例，用 `structuredClone` 真实 transfer 语义复现 detach，修复前首条回归用例必失败）。

**加固**：`useLiveVoice.openMicOnCtx` 增加采集自检——开麦后 1.8 秒仍零块（麦克风即使无人说话也应持续产帧）即释放采集、停会话并明示「麦克风已打开但没采集到音频，请检查默认输入设备或被独占」。静默空转不再可能发生。

**边界**：本轮只覆盖采集链路断流；`getUserMedia` 硬件/权限失败原本就有明确文案。轨道中途 `ended`（拔麦/掉线）时 VAD 可能停在「说话中」等不到判停，未在本轮处理，列入后续。

### 8.1.2 识别质量与抗噪调参（2026-12-25，`DEC-07`）

**症状**：2.8.18 便携版验收后用户反馈「跟它说话老是识别不到我要讲什么」，且「很容易被外界噪音干扰打断，导致不能正确执行」。

**归因（按链路分段，全部有代码位置）**：

| 段 | 调整前 | 实测后果 |
|---|---|---|
| 实时判停 `voice-service.cjs` | `pauseBlocks: 28`（560ms） | 中文长句换气常见 500~700ms 静默，被切成两段各自送 ASR → 只见半句 |
| 起音 `voice-vad.cjs` | `onsetBlocks: 4`（80ms） | 一声咳嗽/一次键盘即可起一段空音频 |
| 插话确认 `voice-live-controller.cjs` + `voice-live-session.cjs` | 能量 `max(600², 底噪×2.2)`、连续 **180ms** | 播报期环境噪音/音箱回声连续 180ms 就判「真人插话」，回答被打断成半句 |
| 解码 `voice-whisper.cjs` | 贪心解码（beam 1）、通用 prompt「以下是清晰的普通话简体中文语音输入。」 | base-q5_1 对同音词（日程/日常、发送/发）易走偏，无领域偏置 |

**调整（含取舍理由）**：

1. **判停 560ms → 760ms（38 块）**：多等 200ms，换整句完整。流式引擎（sherpa-stream）仍保持 400ms（20 块）自行出字，不受影响。
2. **起音 80ms → 100ms（5 块）**：仍远短于正常人声音节（≥150ms），但能滤掉大半单点噪声。
3. **插话门槛 180ms → 300ms，能量阈值 `max(900², 底噪×3)`**：真人开口一句至少 300ms 连续能量；音箱回放与键盘多为断续短促，抬高后只认「真的开口」。代价是用户真插话时多等 120ms——比回答被误切半句划算。
4. **Whisper `beam_size=2`**：base-q5_1 单句推理仍在 1s 内，实测多约 20~30% 时间换更少改字。
5. **领域 prompt 只对 ≥1s 音频挂**：短音频（「好」「停止」）挂长 prompt 会诱发幻觉文本，按时长分档。
6. **语音通道恒定 `thinking: 'off'`**（`DEC-08`）：语音是「说完就要听结果」，思考链只把首字推到十几秒。后端 `client-messages` 读 `payload.thinking` → `thinking_level` → pi `setThinkingLevel('off')`，不支持关思考的模型由 sidecar 归一化，前端不必分模型判断。

**回归证据（可复跑）**：

| 环节 | 命令 | 结果 |
|---|---|---|
| 判停/起音契约 | `bun test tests/voice-vad.test.mjs` | 100ms 起音、第 5 块才起音、0.8s 判停全绿 |
| 插话门槛 | `bun test tests/voice-live-session.test.mjs tests/voice-live-controller.test.mjs tests/voice-live-perf.test.mjs` | 280ms 不打断、300ms 打断，主进程即时停 TTS |
| 识别请求体 | `bun test tests/voice-whisper-form.test.mjs` | ≥1s 带中文 prompt + `beam_size=2`；<1s 不挂 prompt |
| 关思考透传 | `bun test tests/voice-agent-client.test.ts` | chat 帧恒带 `thinking:'off'`，provider/model 照常透传 |
| 全量 | `desktop: bun test` / `web: bun test` | 93 pass / 768 pass，0 fail |

**边界**：本轮只调参数与请求体，不更换默认随包模型（`DEC-01` 未变）。如果调参后用户仍觉得「中文长句不准」，下一步是把默认切到 `paraformer-zh-en-stream`（237MB，流式）——但那是改默认捆绑策略，须先取得用户同意；在此之前，设置→语音→「语音识别引擎（本地离线）」里已有「一键下载 → 设为默认」入口，可自行切换。

### 8.2 输入栏听写草稿合成状态机（消灭重复拼接）

听写底层不再对 `ChatInput` 的 `text` 做盲目字符串追加，而是在 hook 内维护三段状态，只暴露一个合成结果给 `ChatInput`：

```ts
export interface DictationDraftState {
  baseText: string          // 开始听写那一刻输入框已有的草稿（包括用户中途手动输入的部分另作处理）
  committedFinals: string[] // 已经 finalized 的句段（多段之间用一个空格或按中文习惯不加空格：含 CJK 字符相邻时不插空格）
  interimText: string       // 当前正在识别中的临时预览（每次整段替换，绝不 append）
}

export function composeDictationText(s: DictationDraftState): string {
  const joinedFinal = s.committedFinals.join('').trim()
  const preview = s.interimText.trim()
  const tail = [joinedFinal, preview].filter(Boolean).join(joinedFinal && preview ? ' ' : '')
  if (!s.baseText) return tail
  if (!tail) return s.baseText
  // 若 baseText 以中文或字母结尾则补一个空格分隔（CJK 之间同样补空格以便阅读，与现行为一致）
  return `${s.baseText.replace(/\s+$/, '')} ${tail}`
}
```

- `onPartial(text)` 只更新 `interimText`；`onFinal(text)` 把 `interimText` 清空并把 `text` push 进 `committedFinals`（去空与去重保护：若 `text` 与最后一条 `committedFinal` 完全相同则忽略重复回调）。
- **用户边听边手动打字**：监听输入框 `onChange`；若新值与上一次 `composeDictationText` 结果不同（说明用户手动改了文本），把最新手动文本设为新的 `baseText` 并清空 `committedFinals`（已落定的句子并入 base），保持用户手动编辑优先。
- **卸载/切会话保护**：`sessionId` 或窗口 `sessionKey` 变化、组件卸载、工作台关闭立即触发 `cancelDictation(sessionKey)` 停止麦克风并释放 `AudioContext`；所有迟到 IPC 事件校验 `sessionKey` 匹配才处理。
- **自动发送规则（DEC-04）**：输入栏听写**只填草稿不发送**；若用户开了设置「听写完成后自动发送」也不作为默认（默认关闭且本计划验收以默认手动发送为准）。听写结束后麦克风关闭，状态回到 idle。
- **纯浏览器后备**：仅当 `!window.maxmaDesktop?.voice`（纯 Web 网页版）时回退到原 Web Speech 实现（并修好临时字替换与 `onerror` 透传提示），桌面 Electron 一律走本地 Whisper，不再调用 `webkitSpeechRecognition`。

### 8.3 朗读前文本清洗与分句器（`lib/speech-tts.ts` 纯函数）

模型输出是 Markdown，直接喂给 SAPI 会念出「井号、星号、反引号、代码符号」等噪音。必须有一个可单测的清洗与切句纯函数层：

- `stripMarkdownForSpeech(text: string): string`：
  - 移除 fenced code block（```` ```...``` ```` 整段替换为口语提示「代码部分略过，请在屏幕上查看」或直接略过，默认略过且只播报非代码正文；表格行列的 `|` 替换为逗号停顿）。
  - 移除行内 `` ` ``、`**`、`__`、标题 `#`、引用 `>`、链接 `[文字](url)` 保留链接文字而丢弃 URL（除非句子只有链接，则保留域名）、图片 `![alt](src)` 转为「图片：alt」。
  - 过滤 emoji/贴纸标记（`[表情:...]`、`<sticker:...>` 等现有贴纸协议标记）与裸控制字符；把多行空白折叠成单个空格。
- `splitSpeechSentences(text: string): string[]`：
  - 优先按强句末标点 `。！？!?；;\n` 切分；切点保留标点以让 SAPI 自然停顿。
  - 防小数点/英文缩写误切：`1.5`、`3.14`、`e.g.` 后面的 `.` 不切（`. ` 后若前字符非数字且后字符为大写或中文才切）。
  - 单句最大长度 `120` 字：超长时退而按逗号/顿号切；仍无逗号则按 120 字硬切并保证切出的片非空。
  - 流式增量切句 `pushDelta(delta)` 缓冲：攒到 ≥8 字且遇到句末标点才 emit 第一句（避免 2 个字一卡一顿碎读）；回复流结束（`done`）时 flush 剩余 ≥2 字的尾巴（1 字语气词如「好」也在结束 flush 时朗读）。

### 8.4 实时对话循环与打断/防自循环状态机

```text
IDLE（未开实时语音）
  └─ startLiveVoice → LISTENING_IDLE（麦克风开，VAD 监听起音）
       ├─ 检测起音 → LISTENING_SPEECH（采集本句 PCM；显示「正在听…」）
       │    └─ VAD 判停 / 达到 maxUtteranceMs → TRANSCRIBING（停本句录音或继续缓冲下一句，首期简单串行：转写时不收新句）
       │         ├─ 空文本/纯噪音 → 回到 LISTENING_IDLE
       │         └─ 文本非空 → 立即调现有 chat.send(text)（自动发送！仅实时模式）→ THINKING（调 setLiveBusy('thinking')）
       │              ├─ 用户按停止 / 按 Esc →  cancelChat() + stopSpeaking() → IDLE（或暂停）
       │              └─ 模型流式输出 delta → 分句器切句 → 调 speak(句) → SPEAKING（setLiveBusy('speaking')）
       │                   ├─ 全部句子 tts_done 且 chat 流结束 → LISTENING_IDLE（继续下一轮！）
       │                   ├─ 打断条件满足 → stopSpeaking() + cancelChat() + 丢弃未读分句队列 → LISTENING_SPEECH（听用户新指令）
       │                   └─ 错误（模型失败） → 朗读一句精简错误原因（可选，默认文字显示+短提示音）→ LISTENING_IDLE
```

**打断（barge-in）判定规则（防误打断与防自循环双保险）：**
- 朗读期间麦克风保持开启但 VAD 使用 `bargeInRoom` 独立阈值：底噪倍率 ×1.5、能量绝对下限提高到基础阈值的 2.2 倍，且要求**连续有声 ≥ 180ms（9 块）** 才确认「真人插话」。
- 若用户说「停止 / 停下来 / stop」（用一次快速 Whisper 短片段识别）→ 直接停止当前朗读与回复并进入 `PAUSED`（保持悬浮球展开但不再自动开麦，直到用户再次点击麦克风，避免说完停止它马上又听）。
- **TTS 播放源排除**：通过扬声器播放的系统声音通常会被扬声器回放到麦克风。`echoCancellation: true` 只能消掉大部分回声；除门槛提高外，在 VP-03 增加一条硬保护：**当前播放句的文本与刚识别出的文本做相似度比对（编辑距离/包含率 >0.75）且时长特征吻合时判为回声丢弃**（自己刚说过的话不会把自己当成新指令再执行一遍！）。
- 所有定时器、音频缓冲和队列在 `stopLiveVoice` 或窗口隐藏时一次性清空；连续快速开关 10 次后 `AudioContext` 数量不增加（每次复用或正确 `close()`）。

### 8.5 自动化测试音频注入（安全限制）

- 自动化测试不可能依赖测试现场有人对着电脑说话，因此设计**确定性音频注入**：开发/测试构建允许通过环境变量 `MAXMA_VOICE_TEST_WAV=<绝对路径>` 指定一个 16kHz WAV 文件，测试 IPC 命令触发时由主进程按 20ms 节奏读取该 WAV 的 PCM 块喂进 `voice-vad` 管线，替代 `getUserMedia` 设备输入。
- **安全红线**：代码中显式判断 `if (app.isPackaged) return null`（正式打包安装包**强制忽略**此环境变量与注入通道），并写单测验证打包态注入返回不可用。这样既不污染生产安全面，又让正式包验收时的「手动现场说话」与开发期确定性回归互不冲突。

---

## 九、桌面控制安全模型与审批矩阵

### 9.1 风险分级与审批动作对照（落实 `DEC-04`）

`desktop_act` 工具执行前，`desktop-agent-server.cjs` 根据**动作类型 + 参数语义 + 当前会话权限模式**做一次本地强制策略判定（模型自报的 `riskLevel` 只作提示，**最终风险由服务端代码判定**，不信任模型自评降级）：

| 动作类别 | 具体判定 | 默认审批规则（会话权限 `auto` 下） | 会话权限 `ask` 下 | 是否允许语音说「允许」通过 |
|---|---|---|---|---|
| 只读观察 | `desktop_observe` 全部、`screenshot` | 自动执行 | 自动执行 | — |
| 低风险操控 | `scroll`、`press` 方向/翻页键、`focus` 切窗口、`maximize`/`restore`、`wait` | 自动执行 | 走现有审批卡确认（可批量记住本次允许） | — |
| 普通点击/打开 | `invoke`、`click`、`open_app`（白名单应用）且 `riskLevel=normal` | **自动执行**（符合 DEC-04 普通查看与点击自动做） | 走现有审批卡确认 | 是（若开启语音审批） |
| 输入文本/快捷键提交 | `type`（非密码字段）、`press` 含 `enter` | **自动执行但要求 UI 活动日志可见**（悬浮球步骤条实时显示输入了什么） | 审批卡确认 | 是 |
| **高危：发消息/提交**（`riskLevel=send` 或按钮文本匹配「发送/提交/发布/下单」，控件名匹配表可配置） | 向聊天框发送、提交订单、发布内容 | 必须弹确认（复用现有工具审批卡或确认条） | 必须确认 | 是（非付款/删除类） |
| **高危：删除**（`riskLevel=delete` 或目标控件名匹配 `删除/移除/清空/格式化/Delete` 且不在白名单） | 删除文件、删除数据、清空内容 | **原生确认窗 + 必须真人鼠标点击「确定」** | 同左 | **否（语音说允许无效）** |
| **高危：付款/交易**（`riskLevel=payment` 或匹配 `付款/支付/购买/充值/确认订单` 等） | 支付、扣款、购买确认 | **原生确认窗 + 必须真人鼠标点击「确定」** | 同左 | **否（语音说允许无效）** |

**原生确认窗防代点机制（安全关键）：**
- `confirm-native` 弹出的对话框由 C# 原生 WinForms 创建（不是网页 DOM，Agent 的浏览器工具无法操作它）。
- 对话框设置 `TopMost=true`、标题与正文明确写出「即将执行：XXX（目标应用：XXX）」，按钮「取消」与「确定」并排放置，默认焦点放「取消」。
- 「确定」按钮的 `Click` 回调中校验最近一次真实鼠标消息来源：结合 `GetMessageExtraInfo()`（或低级钩子记录的物理按键标志）拒绝带 `INJECTED` 标记的合成点击；同时忽略键盘 `Enter`/`Space` 直接触发默认按钮（`AcceptButton = null`），**键盘只能按 Esc 取消，不能按回车批准**。这样 Agent 就算调 `press Enter` 或 `click` 也过不了确认窗。

### 9.2 控件 token 与窗口身份防串点

- `snapshot` 为每个控件生成随机一次性 token（或映射句柄 token）并保存当次快照代次（`snapshotEpoch`）；`invoke` 时检查：
  1. 当前前台窗口 `hwnd === expectedWindow`（不一致直接返回 `window_changed`，提示模型重新观察）。
  2. 通过 UIA 重新按 RuntimeId 定位该元素并比对名称与当前包围盒中心是否仍在原位置附近（移动超过 24 DIP 或元素已消失视为 `stale_target`，拒绝盲点）。
- 桌面控制权限粒度：现有会话权限模式 `read-only` / `ask` / `auto` 全部接入映射：`read-only` 模式下 `desktop_act` 仅放行 `wait` 与读取辅助（`scroll` 在 `read-only` 下也默认拒绝或走询问），绝不允许只读权限执行点击/输入。

### 9.3 物理输入抢占与急停链路

- `DesktopHelper.cs` 启动独立监听线程安装 `SetWindowsHookEx(WH_KEYBOARD_LL / WH_MOUSE_LL)`（线程设独立消息循环，保证钩子回调 ≤15ms 返回，避免 Windows 钩子超时）。
- 回调检查 `LLKHF_INJECTED`（键盘）与 `LLMHF_INJECTED`（鼠标）以及 `LLMHF_LOWER_IL_INJECTED` 标志：**带注入标志的一律视为 Maxma 自己或合法辅助软件发出的输入，不触发暂停**（注意：部分辅助软件注入可能被一并忽略，符合预期）。
- 真人物理输入触发（鼠标移动累计位移超过 24 物理像素 deadband 或任意物理按键）：
  1. C# 立即标记 `pausedByUser=true` 并终止当前正在排队的连续动作序列；
  2. 推送 `{event:'physical_input'}` 给主进程 → 主进程取消在途动作并通知渲染层/会话工具返回 `physical_input_detected`。
- **急停**：用户按 `Esc`（连续按 2 次 `Esc` 在 500ms 内必定急停整个桌面控制会话）、点悬浮球「停止」按钮、或按全局急停热键 → 调 `panic-stop`：释放所有可能卡住的虚拟键（Ctrl/Alt/Shift/Win 及左键 up）+ 取消 TTS + 取消模型生成（`chat.cancel()`）。

### 9.4 隐私与数据落盘边界

- `whisper-server` 监听地址强制 `127.0.0.1`，绑定失败/非回环地址立即退出；本地识别不联网。
- 截图默认只在内存中生成 base64 随当次工具响应返回；若确需落盘（例如用户要把截图存进材料库），必须走 `browser.ts` 同款 `PathPolicy` 路径白名单校验写入用户工作区，**绝不把桌面截图写进临时公开目录后长期留存**。
- 会话删除时若存在本会话创建的临时截图/音频缓存文件，随会话清理钩子一并删除。
- 实时对话的模型如果是云端渠道，悬浮球实时态在界面上常驻一个醒目的「云端处理中：声音转文字后发送给 <Provider 名>，屏幕截图按需共享」状态说明（开启实时模式前首次弹一次简明知情提示，告知「本地识别音频不出电脑；若当前模型在云端，识别后的文字及必要截图会发送给该模型服务商」——准确区分**音频不出本机**与**识别文字/截图会上云**的真实数据边界，不夸大成「全链路纯本地」）。

---

## 十、打包、构建与进程回收规范

### 10.1 构建脚本改动（`build-desktop-portable.ps1` 与 `electron-builder.config.cjs`）

1. **C# 助手预编译**（在 `[4/5] 暂存桌面运行资源` 阶段）：
   - 调用 `Join-Path $env:SystemRoot "Microsoft.NET\Framework64\v4.0.30319\csc.exe"`，参数包含 `/nologo /target:exe /platform:anycpu /optimize+ /utf8output` 与所需 `/reference:`（`WindowsBase.dll`、`UIAutomationTypes.dll`、`UIAutomationClient.dll`（位于 `WPF\` 子目录）、`System.Web.Extensions.dll`、`System.Drawing.dll`、`System.Windows.Forms.dll`、`System.Speech.dll`）。
   - 输出到 `$RuntimeDir\helper\desktop-helper.exe`，同时写 `manifest.json`（源码哈希、编译时间、exe SHA-256）。
2. **Whisper 二进制与模型准备**（同样在 `[4/5]`）：
   - 缓存目录：`$ProjectRoot\resources\whisper\cache\`（在 `.gitignore` 添加 `resources/whisper/cache/` 与解压暂存目录，**严禁把二进制或权重提交进 git**）。
   - 下载策略（针对本机实测大文件慢/易断）：每个文件使用 .NET `HttpClient` 流式下载（或 `Invoke-WebRequest` 重试封装），**单次超时 10 分钟**、最多 3 次尝试（指数退避 15s/45s/120s）、先写 `.part` 临时文件，完成后先比对期望字节数（模型精确字节数由首次构建记录进 `resources/whisper/manifest.json` 提交入库）再比对 SHA-256，全部通过才原子移动到缓存正式文件名。缓存文件已存在且哈希匹配时**零网络请求**。
   - 支持离线构建覆盖：`$env:MAXMA_WHISPER_OFFLINE_DIR` 指定本地目录直接取这两个文件（仍强制 SHA-256 校验）。
   - 解压 zip 到 `$RuntimeDir\whisper` 前校验无 `..` 路径条目，复制 `whisper-server.exe` 及全部同目录/子目录 `.dll`（保持相对目录扁平化到 `$RuntimeDir\whisper\` 使 Windows DLL 搜索命中同一目录）与许可证文件；模型复制到 `$RuntimeDir\whisper\models\ggml-base-q5_1.bin`。
   - 构建自检：在打包机后台临时启动 `$RuntimeDir\whisper\whisper-server.exe --host 127.0.0.1 --port <空闲端口> -m <模型路径>`，就绪后 POST 一段仓库内随测试存放的短 WAV（或生成带固定频率/语音测试素材）调 `/inference` 验证 HTTP 200 且返回合法 JSON，结束后 `taskkill` 该临时进程树并确认退出。
3. **`electron-builder.config.cjs` `extraResources` 显式映射**：
   - 新增 `{ from: path.join(runtimeDir, "helper"), to: "maxma/helper", filter: ["**/*"] }` 与 `{ from: path.join(runtimeDir, "whisper"), to: "maxma/whisper", filter: ["**/*"] }`。
   - **严禁放进 asar**：可执行文件、DLL、模型必须走 `extraResources` 落到 `resources/maxma/...` 物理磁盘目录（asar 内文件不能被 `child_process.spawn` 直接执行，DLL 也不能被加载器读取）。主进程解析路径使用 `path.join(process.resourcesPath, "maxma", ...)`（开发模式回落仓库 `dist/electron-runtime/...`）。
   - `files` 仅保留现有 `["electron/**", "package.json"]` 不动，保证 `main.cjs` 仍打进 asar。
4. **ZIP 内容验收断言**：在脚本末尾 ZIP entry 校验循环中加入必需条目检查：`resources/maxma/helper/desktop-helper.exe`、`resources/maxma/whisper/whisper-server.exe`、`resources/maxma/whisper/models/ggml-base-q5_1.bin`（以及至少一个 `ggml*.dll` 存在检查）；`forbidden` 禁止项增加 `resources/whisper` 不得混入 `.part`、测试缓存与任何用户数据文件。
5. **运行时目录与退出清理**：
   - 用户运行产生的配置写 `<data>/api/data/companion-state.json`、`desktop-agent.json`（与 `browser-agent.json` 同级，统一 `dataDir` 体系，不写 `resources` 只读目录）。
   - `before-quit`：调用 `windowResizeSync` 清理（现有模块自带 closed 清理）、停止 `voice-whisper`（杀子进程树并清空闲计时器）、关闭 `desktop-agent-server` HTTP server、停 `desktop-control`（发 `panic-stop` 后优雅退出，1.5 秒未退强杀子进程树）、销毁 Tray、`globalShortcut.unregisterAll()`。
   - 打包后验收脚本检查退出后系统中无 `desktop-helper.exe` 孤儿进程、无该包路径下的 `whisper-server.exe` 残留进程，且不残留 `data/api/data/desktop-agent.json` 使下次启动误判。

### 10.2 下载慢/失败的开发期兜底

- 提供单独可重复执行的准备脚本 `scripts/prepare-voice-runtime.mjs`（Node 脚本，Windows 下跑），`build-desktop-portable.ps1` 只调用它完成下载/缓存/校验/解压（而不是把 150 行下载逻辑塞进 PowerShell），方便开发者单独重跑、单独看进度与失败日志，并支持 `--offline-only`（只许用缓存，CI 或弱网机器预置后使用）。

---

## 十一、全局基线与预算棘轮

| 预算项 | 立项基线（来源：`dev_docs/token-budget-baseline.json` 与立项实测） | 本计划硬约束 | 核验脚本 |
|---|---:|---|---|
| 常驻默认工具数 `tool.count` | 10 | **≤10（保持 10，一个不多加）**：新增两个桌面工具必须只作 deferred 按需加载 | `node scripts/check-token-budget.mjs` |
| 常驻工具描述总字符 `tool.totalChars` | 4,939 | ≤4,939 | 同上 |
| 单 deferred 最大字符 `tool.deferredMaxToolChars` | 968 | ≤968（两个新工具描述各 ≤600 字符含参数 schema） | 同上 |
| deferred 工具总字符 `tool.deferredChars` | 11,226 | **需申请预算审批**（见下方审批记录表）：申请上限 ≤12,226（增量 ≤1,000 字符）；在批准前测试不得标绿 | `node scripts/check-token-budget.mjs` |
| 系统提示词字符 `systemPrompt.chars` | 4,700 | ≤4,700 | 同上 |
| 类型债（Web / Sidecar / Backend `tsc`） | Web 0；其余以 `check-type-budget.mjs` 为准 | 只降不升，新增代码自身 0 类型错误 | `node scripts/check-type-budget.mjs` |
| 文件体量棘轮 | 基线内存量文件行数只降不升 | 新增文件全部 ≤800 行；存量文件行数不增 | `node scripts/check-file-size-budget.mjs` |
| 单测基线 | Web 立项实测 `731 pass / 0 fail`（2026-12-24）；Sidecar/Backend/Desktop 精确计数在 VP-00 全量闸门实测登记 | 全部 0 fail，新增非平凡逻辑均配单测 | `bash scripts/verify-all-gates.sh` |
| 包体增量 | 当前便携 ZIP 实测 `300.5 MB`（SHA-256 `542a...`） | 新增 ZIP 增量目标 **≤80 MB**（预计 55–70MB），超 80MB 必须说明原因并获用户确认 | ZIP 构建产物实测 |

## 总进度看板

> 完成度计算口径：该阶段「验收标准」复选框中已附有效证据并勾选 `[x]` 的项数 / 总项数 ×100%。未勾选项不计进度。

| 阶段 | 主题 | 对应用户诉求 | 状态 | 依赖 | 完成度 | 目标完成日期 | 负责人 | 验收证据摘要 |
|---|---|---|---|---|---:|---|---|---|
| VP-00 | 前置基线收拢与第三方运行时最小跑通 | 开工前安全基线、57MB 模型可用性验证 | 已完成 | 用户确认前置 git 提交（已批准） | 100%（5/5 验收项） | 2026-12-24 完成实现 | 主 Agent | PR #49 `576d761f`；最小验收 exit=0（停声 6ms、零孤儿进程）；TTS 改 Piper（见变更记录） |
| VP-01 | 输入栏语音听写修复与随包 Whisper 打包（P0） | 语音输入图标真正能用；随包 57MB 模型开箱即用 | 待验收 | VP-00 | 6/7（86%） | 2026-12-24 实现完成 | 主 Agent | dev E2E 5/5（20 次真麦启停 track 全 ended）；正式 ZIP 解压验收 6/6；全量闸门 exit=0；真人说话 5 句待用户亲试 |
| VP-02 | 豆包式液态悬浮球三态、动画与托盘/热键（P1） | 悬浮球展开简洁小窗、全屏变正常应用、指定液态放大双抖波浪动效 | 已完成 | VP-01（PR #52 已合入） | 100% | 2026-12-24 | 主 Agent | 开发态 E2E 13/13 PASS；正式 ZIP 全新解压验收 5/5 PASS；全量闸门 exit=0 |
| VP-03 | 实时语音对话、本机中文朗读与打断（P2） | 实时语音交互体验 | 待验收 | VP-01、VP-02 | 7/8（87.5%，自动化全过；正式 ZIP 合并终验与真人 3 轮待做） | 2026-12-24 自动化完成 | 主 Agent | dev 真机 E2E 8/8 PASS（插话 11ms 停声、Esc 打断、30s 回声零自循环、停止词 PAUSED、托盘隐藏真麦停止）；真人 3 轮问答与正式 ZIP 现场复验待用户亲试 |
| VP-04 | 桌面观察/操作工具、安全护栏与语音控电脑（P3） | 语音操作电脑、像 Skydive 一样干活 | 待验收 | VP-00、VP-02（与 VP-03 可并行工具层） | 自动化全过（真人物理批准/物理抢占 2 项待亲试） | 2026-12-24 | 主 Agent | 正式 ZIP 全新解压 Agent 真实工具闭环 7/7 PASS（含语音→工具→中文朗读与本地快速打开通道）；底层助手 9/9 PASS；全量闸门 exit=0；真人物理确认/物理抢占/现场人声指令待用户亲试 |

## 跨阶段交付清单

- [ ] 桌面端输入栏麦克风点击后能稳定把中文语音转成文字填入输入框，不重复拼字、不静默失败、断网可用，且默认手动确认再发送。
- [ ] 正式便携 ZIP 自带 `whisper-server`（含全部依赖 DLL）、57MB 基础模型与编译好的 `desktop-helper.exe`，全新目录解压直跑 `MaxmaHere.exe` 无需下载模型即可听写，包内不含任何开发者私有数据。
- [ ] 悬浮球支持 `orb → compact → full` 三态以及 `orb → full` 一键直达；切换过程不刷新页面、不断会话 WS、不丢当前会话，且全屏后就是正常完整应用界面。
- [ ] 从球一键到完整应用具备完整三段动效：液态蠕动 → “咚”放大（含可选轻音效）→ 窗口抖两下且整个屏幕真实画面起液态波浪；`reduced-motion` 下自动退化为淡入缩放。
- [ ] 悬浮球周围空白区域鼠标可穿透点击桌面；托盘与全局热键 `Alt+M` 能稳定找回或隐藏球；启用悬浮球时主窗口点 X 缩到托盘而非误退进程。
- [ ] 实时语音模式下可不打字连续对话、听到本机中文朗读（`Microsoft Huihui Desktop`），开口/说「停止」/按 Esc 能在 200ms 内打断，且不会把自己朗读的声音当成新指令循环执行。
- [ ] Agent 能通过 `desktop_observe` / `desktop_act` 在桌面执行观察与操作；普通查看/点击按 `DEC-04` 自动执行，发消息/删除/付款有对应确认，付款与删除只能真人鼠标物理确认；超时返回 `outcome_unknown` 不重复执行。
- [ ] 所有新子进程（`whisper-server.exe`、`desktop-helper.exe`）在关闭应用后全部退出无孤儿；回环端口全部绑定 `127.0.0.1` 且需随机密钥，不暴露未鉴权接口。
- [ ] 全程新增 npm 依赖为 0，未修改 `dev_docs/token-budget-baseline.json` 除获批项外的任何预算。

---

# VP-00：前置基线收拢与第三方运行时最小跑通

## 阶段跟踪

**状态：** `待验收`（实现与最小验收全过，待随 VP 阶段合入 PR 复验全量闸门）  
**完成度：** `100%`  
**依赖：** 用户对前置工作区 git 提交的确认（已批准，PR #49 已合入）  
**目标完成日期：** 2026-12-24（已完成实现与最小验收）  
**负责人：** 主 Agent

## 目标与现状依据

在动 Maxma 业务代码前，先把「未提交的资料合一工作区」与「本计划」隔离，并用最小独立脚本验证两件最核心的事能在本机跑通：① 固定版本的 Windows `whisper-server` 二进制加载随包 57MB 模型能识别中文；② C# UIA/TTS 助手源码用 Windows 自带 `csc.exe` 编译通过并能枚举记事本控件、朗读及取消中文。

现状依据：
- 当前 `main` HEAD 为 `1265ffac`，工作区有 37 个左右的「资料面板合一」未提交改动与 `CONTEXT.md`（上一轮用户只要求落地代码与重打包，未要求提交）。
- 本机无 `cmake`/`cl`，不能现场编译 whisper.cpp C++ 源码；必须使用官方预编译包 `b5907/whisper-bin-x64.zip` 并验证其内部布局。
- 本机 GitHub 大文件下载慢，需要先把离线缓存与重试机制做成可复用脚本，后续打包直接调用它。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| （git 操作，无新文件） | 前置收拢 | 经用户确认后把现有「资料面板合一」改动按 Conventional Commits 独立分支 + PR 合入 `main`（或用户指定方式），本计划代码从干净 `main` 新切分支 |
| `scripts/prepare-voice-runtime.mjs` | 新增（≤350 行） | 下载/读取离线缓存 zip 与模型 → 字节数与 SHA-256 校验 → 安全解压收集 `whisper-server.exe` 与全部 `.dll` → 生成 `resources/whisper/manifest.json`；支持 `--offline-only`、`--stage-dir <dir>` |
| `resources/whisper/manifest.json` | 新增（仅元数据，≤60 行） | 记录固定版本、期望 SHA-256、期望精确字节数、许可证文件清单（不含任何二进制本体；二进制由 `.gitignore` 忽略） |
| `desktop/helper/DesktopHelper.cs`（初版骨架） | 新增（≤600 行） | 先实现 `ping`、`snapshot`、`focus`、`speak`、`stop-speak`、`panic-stop` 与 stdin/stdout JSON Lines 主循环 + STA TTS 线程；其余命令在 VP-04 扩展 |
| `scripts/build-desktop-helper.mjs` | 新增（≤150 行） | 用 `csc.exe` 编译 `DesktopHelper.cs` 到指定输出目录，计算源码与 exe 哈希并写构建 stamp，命中缓存跳过重复编译 |
| `scripts/verify-voice-runtime-vp00.mjs` | 新增（≤300 行） | 一次性最小验收：准备运行时 → 启动 `whisper-server` 识别固定测试中文 WAV → 拉起 `desktop-helper.exe` 验证 `ping` 与 TTS 启动/取消，并确认退出后无残留子进程 |
| `.gitignore` | 修改（少量行） | 忽略 `resources/whisper/cache/`、下载暂存 `.part` 与构建解压缓存（具体 glob 实施时写入） |

## 接口设计

- 测试 WAV 生成规则：测试语音样本用固定短 WAV 放在 `scripts/fixtures/voice-zh-short.wav`（体积 <300KB，16kHz mono 16bit；获取方式优先在验收时由真人朗读录制一次入库，或开源可商用 CC0 语音样本并记录来源）。单测不依赖现场麦克风。
- `prepare-voice-runtime.mjs` CLI 契约：
  - `node scripts/prepare-voice-runtime.mjs [--offline-only] [--stage-dir <path>]` → stdout 最后一行输出 JSON `{ ok: true, whisperDir, modelPath, binarySha256, modelSha256, cached }`，失败退出码非 0 并输出人类可读中文原因。
  - `DesktopHelper.cs` 命令行参数：无参默认进入 stdin/stdout 常驻模式；`--self-test` 单次自检退出（输出 UIA 与 SAPI 声库枚举 JSON，供构建脚本 smoke 调用）。

## 迁移策略与预算影响

- 不接入 `main.cjs`、不改任何现有运行路径，只准备资源和独立验证脚本。
- 预算影响：不触及 token、类型与文件体量基线（新文件均 ≤800 行）。

## 验收标准

- [x] 前置「资料面板合一」工作区已独立合入 `main`（附 commit SHA / PR 链接；用户明确批准记录），本计划分支从干净 `main` 切出（附分支名）。
- [x] `prepare-voice-runtime.mjs` 首次下载/或离线缓存导入成功，模型字节数与 SHA-256（`422f1ae4...`）、zip SHA-256（`ecca07b2...`）全部匹配；故意改坏一个字节的副本测试校验拒绝退出码非 0。
- [x] 断网（`--offline-only`）再次运行直接使用缓存成功，无网络请求。
- [x] `DesktopHelper.cs` 用 `csc.exe` 预编译零警告零错误通过（`status=0`），`--self-test` 输出包含 `Microsoft Huihui Desktop`（zh-CN）声库与 UIA 可用状态（同时如实报告 `sapiDesktopReady:false`，见变更记录 TTS 引擎调整）。
- [x] 最小验收脚本成功用本地 `whisper-server` 转写出中文测试 WAV 的关键文本（记录实际返回 `text` 与耗时 ms），TTS `speak` 能启动并在 `stop-speak` 后 200ms 内取消；脚本退出后 `tasklist` 确认无残留 `whisper-server.exe` 或 `desktop-helper.exe`。

## 证据记录

执行日期：2026-12-24，分支 `feat/voice-vp00-runtime`（从含 PR #49 的 `main` 切出）。

1. **前置 git 收拢**（用户开工批准原话已登记预算审批表）：
   - 分支 `feat/unified-library-pane` → PR https://github.com/Libai-88/Maxma/pull/49 → squash 合入 `main`，提交 `576d761f`（38 文件，「资料合一」独立提交，与 VP 代码隔离）。
   - 计划文档与预算批准记录 → 分支 `docs/voice-companion-plan` → PR https://github.com/Libai-88/Maxma/pull/50 → squash 合入 `main`，提交 `012cb011`。
2. **`node scripts/verify-voice-runtime-vp00.mjs`**（退出码 `0`，6/6 PASS）：
   - `--offline-only` 子进程退出码 `0`、`cached: true`（模型 `59,707,625 B`，SHA-256 `422f1ae4…a8898`；whisper zip SHA-256 `ecca07b2…582b`；15 个依赖/后端 DLL 全部就位）。
   - 篡改副本（偏移 100 处改 1 字节）：`verifyFile` 返回 `ok:false (sha256)`，`ensureAsset` 拒绝抛错；伪装成缓存文件后 CLI `--offline-only` 退出码 **`1`**（非 0 拒绝生效）。
   - `scripts/build-desktop-helper.mjs`：`csc.exe`（.NET Framework 4.8，C# 5 `/langversion:5`）退出码 `0`、**0 warning / 0 error**，产物 `desktop-helper.exe` 25,600 B，SHA-256 `73cb28d2f62844e4054c30e6f6da12dd7fb3425c293ebcf22567246532e0b4db`（注：VP-03 后续微调 TtsPlayer 后会重算更新）。
   - `--self-test`：`uiaAvailable: true`、`foreground` 真实窗口（hwnd=198020, pid=9744, title="magpie"）、`systemSpeechTokens` 含 `Microsoft Huihui Desktop - Chinese (Simplified)`；如实报告 `systemSpeechEngineDirExists: false`、`sapiDesktopReady: false`、`activeTtsEngine: "piper-wav-winmm"`。
   - `whisper-server`（pid `16060`）加载 `ggml-base-q5_1.bin`（`-l zh` + 简体中文 `prompt`）：
     - `voice-zh-short.wav` → `你好这是语音输入测是今天天气震,不错。`（1084ms，命中 `语音输入`/`天气`/`不错`）
     - `voice-zh-second.wav` → `请帮我把今天的会议积要整理成三条重点。`（1064ms，命中 `三条重点`/`整理`/`会议`）
   - Piper TTS（`zh_CN-huayan-medium`）真实合成并播放：`tts_done` 实测 `playMs=4132`（完整音频真实播放，非秒退假完成）；播放中 `stop-speak` 到 `tts_stopped` 实测停声延迟 **6ms**（<200ms）；`--tts-only` 实例对 `click/type/invoke/press` 4 个命令全部返回 `unauthorized`。
   - 退出后 `tasklist` 实测 `whisper-server.exe = 0`、`desktop-helper.exe = 0`、`piper.exe = 0`。
3. **桌面单测**：`cd desktop && bun test tests/` → `35 pass / 0 fail`（退出码 0，含 `voice-vad.test.mjs` 6 项、`voice-runtime-assets.test.mjs` 3 项：ZIP 防穿越/防符号链接、1 字节篡改拒绝、Whisper 单飞/预览跳过/硬超时 `asr_timeout`）。
   **全量闸门**：`bash scripts/verify-all-gates.sh` 干净复跑退出码 **`0`**（日志末行 `全部闸门通过`）：sidecar 763 pass/0 fail、core coverage ≥65%、backend 827 pass/0 fail、desktop 35 pass/0 fail、web tsc 0 error、web 731 pass/0 fail、web build、color/spacing/type-scale/motion/glass/contrast/no-purple/chroma/accent/file-size/capabilities/token/type 守卫全部 PASS。备注：全量闸门两次执行中分别遇到仓库预存测试遗留的子进程未回收（`worker-bridge.js` pid 17508 与后端 `R11_READY` server pid 18792）继承 stdout 管道导致命令替换挂起，手动结束该两个测试遗留子进程后各自测试套件均 0 fail 通过；非本次改动引入（本分支未改动 sidecar/backend 代码）。
4. **重大环境事实与 TTS 引擎变更（必要偏离说明）**：
   - 实测 `System.Speech` 与 WinRT `Windows.Media.SpeechSynthesis` **在本机均无法发声**：声库令牌虽在注册表且 `Enabled=True`，但 `C:\Windows\Speech` 与 `C:\Windows\Speech_OneCore` 两个引擎目录在磁盘上**完全不存在**（WinRT 报 `0x80070002` 文件找不到，SAPI 报「当前安全设置不可用」），`HKLM\SOFTWARE\Microsoft\Speech\Engines` 也不存在。原立项假设「Huihui SAPI 可直接发声」不成立。
   - 决策：改用随包离线自带 **Piper TTS**（`rhasspy/piper` `2023.11.14-2`，MIT，零 Python/零 npm，CPU 推理）+ `zh_CN-huayan-medium` 声库（16kHz→22.05kHz 模型自带 22.05kHz WAV，经 WinMM `waveOut` 直接播放）。`DesktopHelper` 负责低延迟播放与取消（`speak` 参数扩展支持 `wavPath`，文本→WAV 由 `voice-tts.cjs` 完成），外部 `voice.speak(text)` 桥契约不变。外发下载使用 `--http1.1` + Range 分块与 SHA-256 强校验。此偏离替换的是损坏系统组件，用户核心目标（本地中文朗读可用、可打断）完全保留并实测通过。
   - csc 版本约束：Windows 自带 `csc.exe` 仅支持 **C# 5**，所有 `desktop/helper/*.cs` 不得使用 `?.`/`??=`/模式匹配等 C#6+ 语法；Node 调用 csc 必须使用反斜杠路径或 `path.join`（避免 MSYS 与 `/` 参数混淆）。

---

# VP-01：输入栏语音听写修复与随包 Whisper 打包（P0）

## 阶段跟踪

**状态：** `未开始`  
**完成度：** `0%`  
**依赖：** VP-00  
**目标完成日期：** 待定  
**负责人：** 主 Agent

## 目标与现状依据

替换 `useDictation.ts` 在 Electron 下失效且吞错的 Web Speech 实现，让输入栏麦克风在桌面端使用本地离线 Whisper 听写；彻底修复 `onerror` 静默与临时结果重复追加；同时把 57MB 模型与 `whisper-server` 集成进正式便携 ZIP，做到**开箱即用、首次点语音无需联网下载**。

现状依据：
- [ChatInput.tsx:714](../../web/src/components/chat/ChatInput.tsx) 使用 `(chunk) => setText(prev => prev + ' ' + chunk)` 拼接回调。
- [useDictation.ts](../../web/src/components/chat/useDictation.ts) 共约 99 行，接口只有 `listening`、`supported`、`toggle(onTranscript)`；本阶段可整体重写为返回更明确的控制器接口（或新增 `useVoiceDictation.ts`，`useDictation` 改为兼容转发/纯 Web 后备）。
- `desktop/electron/preload.cjs` 已有 `invoke` 与事件订阅模式；`main.cjs` 有 `isTrustedSender` 与 `before-quit` 清理链。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `web/public/pcm-worklet.js` | 新增（≤60 行） | AudioWorklet 20ms PCM16 块发送（来源参考 Opensky `app/audio.js`，附 MIT 头） |
| `web/src/lib/dictation-draft.ts` | 新增（≤150 行） | 纯函数草稿状态机：`composeDictationText`、partial 替换、final 去重、用户手动编辑合并（§8.2） |
| `web/src/components/chat/useVoiceDictation.ts` | 新增（≤260 行） | 桌面端听写 hook：开 `AudioContext`、挂 worklet、按 `sessionKey` 收事件、精确错误码提示、卸载/切会话自动取消；纯 Web 时保留修复后的 Web Speech 后备 |
| `web/src/components/chat/useDictation.ts` | 删除或收缩为兼容导出（净删行） | 若直接由 `ChatInput` 换用 `useVoiceDictation`，删除本文件；如有外部测试引用则保留 ≤30 行兼容转发 |
| `web/src/components/chat/ChatInput.tsx` | 修改（**总行数只降不升**） | 换用 `useVoiceDictation`，把 interim 预览渲染或草稿合成逻辑下沉到 hook/`dictation-draft.ts`；修正按钮 `title`（去掉「Web Speech」字样改为「语音输入（本地离线识别）」）、增加错误提示展示与听写状态视觉反馈 |
| `desktop/electron/voice-vad.cjs` | 新增（≤300 行） | 移植 `Room` 底噪与 `Speech` 停顿/片段判定，PCM 分块累积 WAV 生成（§8.1 参数表） |
| `desktop/electron/voice-whisper.cjs` | 新增（≤350 行） | `whisper-server` 生命周期、端口分配、并发单飞推理队列、预览/正式区分、闲置 60s 回收、`isTrustedSender` 校验后的 IPC handlers 注册 |
| `desktop/electron/preload.cjs` | 修改（少量行） | 暴露 `window.maxmaDesktop.voice` 的听写子集（`startDictation`/`pushAudio`/`stopDictation`/`cancelDictation`/`onEvent`/`offEvent`）与实时/TTS 预留命名空间方法骨架（未实现阶段返回明确 `unsupported` 或仅先加听写所需接口，VP-03 再扩） |
| `desktop/electron/main.cjs` | 修改（**行数只降不升**：逻辑全部放子模块，main 仅 `require` + 调用一行注册 + `before-quit` 一行清理） | 初始化并注册 `voice-whisper` IPC；关闭主进程前调用其 `stop()` |
| `build-desktop-portable.ps1` | 修改（尽量将准备逻辑外置 Node 脚本，PowerShell 仅调用与校验） | 调用 `prepare-voice-runtime.mjs` 准备运行时，把 whisper 二进制与模型拷入 `$RuntimeDir\whisper`；执行启动 smoke；ZIP 校验新增 whisper 与模型必需条目 |
| `desktop/electron-builder.config.cjs` | 修改（≤10 行） | `extraResources` 增加 `whisper` → `maxma/whisper` 映射 |
| `THIRD_PARTY_NOTICES.md` | 修改（追加） | Opensky MIT 声明（含上游 commit）与 whisper.cpp MIT 声明 |
| `web/tests/dictationDraft.test.ts` | 新增（≤150 行） | 草稿拼接状态机单测：连续 partial 不重复、final 清空 interim、多句衔接、用户中途手动打字不丢字、相同 final 重复回调去重、切会话丢弃旧 key 事件 |
| `desktop/tests/voice-vad.test.cjs` | 新增（≤200 行，用 `bun test` 可跑的测试格式参照 `desktop/tests/` 现有惯例） | `Room` 底噪适应（风扇底噪不误判起音）、80ms 起音门槛、0.8s 停顿判停、30s 最大句长切分、取消后无回调 |

## 接口设计

除 §5.1 `voice` 接口外，渲染层 hook 控制器契约定为：

```ts
export interface VoiceDictationController {
  listening: boolean
  transcribing: boolean
  supported: boolean            // 桌面有 voice bridge 或浏览器支持 Web Speech 即 true
  displayText: string           // 建议输入框实时显示的合成草稿（base + final + interim）
  errorMessage: string          // 空串表示无错误；非空为可直接展示的中文提示
  toggle: () => void            // 开始/停止（停止会 finalize 当前已收音频进草稿）
  cancel: () => void            // 立即取消并恢复原 baseText
}
```

`ChatInput` 集成方式：听写未激活时 `text` 与 `dictationDraft` 无冲突；听写激活期间输入框 `value` 显示 `displayText`（interim 部分可用样式区分或直接文字显示，优先直接文字显示保证可读性与简单），用户手动改输入框时走 hook 的 `syncManualText(next)` 合并；听写结束 `final` 落定后一次性写回 `setText(finalComposed)`，用户点击发送照旧发 `text`。

## 迁移策略与预算影响

- 默认行为切换：Electron 桌面端 `voice` bridge 存在时 100% 走本地 Whisper；纯 Web 回退原 Web Speech。提供环境变量/开关 `MAXMA_VOICE_ENGINE`（`local` 默认 / `webspeech` 仅非打包调试回退），回滚时置 `webspeech` 即恢复旧路径（仅供排障，不解决 Electron 无 Web Speech 的旧问题）。
- 预算影响：token 预算零影响（纯 UI 功能不加工具）；`ChatInput.tsx` 行数必须不增；`main.cjs` 行数必须不增。

## 验收标准

- [x] 单测 `bun test tests/dictationDraft.test.ts` 及受影响 `ChatInput`/草稿测试通过（附 `pass`/`fail` 数字，退出码 0）。
- [x] 桌面端听写不再出现「Web Speech」字样，连续点击开始/停止/取消 20 次无报错、麦克风指示灯正确随停止熄灭（`track.stop()` 全部调用，可用 `navigator.mediaDevices` 设备状态断言）。
- [x] 开发态确定性测试：注入中文测试 WAV 走完整 VAD→本地 whisper→输入框链路，识别结果包含测试语句关键中文词，且三次 partial 更新后输入框文本长度与最终文本符合预期（无重复堆字）。
- [x] 负向测试：模拟 `VoiceErrorCode`（`mic_denied`、`model_missing`、`asr_timeout`）时输入框上方出现对应人话提示（附 DOM `role="status"`/`notice` 文本截图或 E2E 断言），按钮状态回到未监听。
- [x] 类型检查 `npm run typecheck`、构建 `npm run build`、ESLint、颜色/间距/字号/动效守卫、`check-file-size-budget.mjs`、`check-token-budget.mjs`、`bash scripts/verify-all-gates.sh` 全部退出码 0。
- [x] 官方 `build-desktop-portable.ps1` 完整执行退出码 0（`PSModulePath` 仅在构建进程内使用干净系统模块路径，不改用户系统环境），生成新 ZIP 与 `.sha256`；ZIP 内存在 `resources/maxma/whisper/whisper-server.exe`、模型 `ggml-base-q5_1.bin`（大小与哈希一致）及全部依赖 DLL。
- [ ] 全新临时目录解压正式 ZIP 直跑 `MaxmaHere.exe`：**断开外网或阻断外网域名解析**条件下，完成本地引导后点输入栏语音图标（现场真人中文说话至少 5 句）能准确填入输入框、默认不自动发送；关闭应用后 `whisper-server.exe` 无孤儿残留，删除临时解压目录。

## 证据记录

暂无（阶段未开始）。

---

# VP-02：豆包式液态悬浮球三态、动画与托盘/热键（P1）

## 阶段跟踪

**状态：** `已完成`  
**完成度：** `100%`  
**依赖：** VP-01（也可先在独立分支并行搭窗口骨架，合并顺序在 VP-01 后）  
**目标完成日期：** 2026-12-24  
**负责人：** 主 Agent

## 目标与现状依据

实现豆包式「球 → 简洁小窗（功能与主应用一致、界面简洁）→ 全屏正常完整应用」三态，以及用户指定的一键从球到完整应用的完整液态动画（蠕动 → “咚”变大 → 抖两下且全屏液态波浪），并配齐托盘、全局热键、防鼠标鬼挡、主窗口关闭到托盘与位置记忆。

现状依据：
- 当前 `desktop/electron/main.cjs` 没有 `Tray`、`globalShortcut`、`alwaysOnTop` 窗口或悬浮球概念，`window-all-closed` 在非 macOS 直接 `app.quit()`。
- `web/src/main.tsx` 已通过 URL 参数（如 `popout=1`）分流到 `PopoutView`（`web/src/views/PopoutView.tsx`），可同样以 `companion=1` 分流到 `CompanionRoot`；`router.tsx` 内 `AppShell` 包裹完整应用视图，复用它切完整视图。
- 动效守卫 `web/scripts/check-motion-guard.mjs` 为静态断言（要求保留既有 Presence/FLIP 机制与全局 `prefers-reduced-motion` 兜底），我们的新文件不破坏任何旧断言，并自带降级分支。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `desktop/electron/companion-window.cjs` | 新增（≤450 行） | 单例舞台 BrowserWindow 创建、三态几何与 flags 切换、穿透矩形同步与 500ms 失联自动恢复、位置持久化（原子写）、与 `window-sync` 隔离（**绝不 track 进联动缩放**）、多显示器锚点越界回落 |
| `desktop/electron/companion-tray.cjs` | 新增（≤220 行） | Tray 图标与菜单、全局热键注册/冲突回报与注销、主窗口 `close` 拦截隐藏到托盘逻辑（仅悬浮球开启时）、`before-quit` 清理 |
| `web/src/lib/companion-motion.ts` | 新增（≤300 行） | 纯函数动效规格：时间轴常量、弹簧关键帧生成、`shakeOffsetAt` 双脉冲函数、液滴路径插值与动画帧规划（§7） |
| `web/src/components/companion/liquid-waves.ts` | 新增（≤280 行） | WebGL1 画布管理：`capturePage` 纹理上传、两个波源 uniform、片元折射 shader 渲染循环、`webglcontextlost` 降级与资源释放（≤200 行 TS + shader 字符串） |
| `web/src/components/companion/LiquidMorphStage.tsx` | 新增（≤350 行） | 渲染 SVG gooey 滤镜与 6 个液滴、膨胀壳层与 WebGL 波浪叠层；驱动三拍时间轴与「咚」Web Audio 音效；处理 `transitionSeq` 取消/反向与 reduced-motion |
| `web/src/views/companion/CompanionRoot.tsx` | 新增（≤300 行） | 解析窗口状态，按 `mode` 在 `OrbView` / `CompactView` / 完整应用壳之间同页切换（不 `reload`）；处理全局热键 IPC、状态同步与错误横幅 |
| `web/src/views/companion/OrbView.tsx` | 新增（≤150 行） | 56×56 液态呼吸球：拖拽移动（移动超 5px 才判拖拽，单击判展开）、右键上下文菜单、状态色环（听/想/说/操作） |
| `web/src/views/companion/CompactView.tsx` | 新增（≤300 行） | 简洁小窗：顶栏（会话名/切换、实时语音大按钮、置顶图钉、展开全屏、收回成球）+ 复用现有消息渲染的精简列表 + 审批/待答卡片投影 + 底部复用 `ChatInput`（精简模式） |
| `web/src/main.tsx` | 修改（少量行，≤20 行增量需同文件压缩） | 检测 `?companion=1` 渲染 `CompanionRoot`（懒加载 chunk，不进主窗口首屏包） |
| `web/src/lib/companion-visibility.ts`（或复用现有偏好接口） | 新增（≤120 行） | 与后端 `/api/ui-preferences` 既有偏好读写衔接悬浮球开关、置顶、音效、动效强度、关闭到托盘选项，不建第二套配置存储 |
| `web/src/components/settings/SettingsWorkSections.tsx` 或外观设置对应分区（实施时按现有归属选**一个**位置） | 修改（≤40 行增量，超限抽子组件） | 新增「桌面悬浮球」开关、热键设置显示与「快捷键被占用」提示、音效与夸张动效开关 |
| `desktop/electron/preload.cjs` | 修改（≤60 行增量） | 暴露 `companion` 窄桥（§5.1）与 `captureFrame` 测试桥（仅主进程内部 handler 调 `capturePage`，不直接给任意渲染层跨页截屏——handler 内固定捕获 `companionWindow` 自身，禁止传任意 webContents id） |
| `desktop/electron/main.cjs` | 修改（**行数只降不升**） | 一行 `require` + 初始化调用 + 主窗口 close 钩子接入 |
| `web/tests/companionMotion.test.ts` | 新增（≤180 行） | `shakeOffsetAt` 端点严格归零、存在两波反向极值；弹簧关键帧单调逼近收敛终点无 NaN；reduced-motion 规格输出不含抖动/波参数 |
| `desktop/tests/companion-state.test.mjs` | 新增（≤200 行） | 锚点跨显示器越界回落、穿透矩形去抖比较、500ms 失联兜底复位 `ignoreMouseEvents`、退出清理标志行为（用 fake BrowserWindow 注入，参照 `window-sync.test.mjs` 测试风格） |
| `scripts/verify-companion-vp02.mjs`（配 Electron driver `.cjs`） | 新增（各 ≤350 行） | 真实 Electron 自动化验收脚本：三态切换、WS 不断线、穿透测试、热键/托盘断言、动画帧采样与正式 ZIP 复验 |

## 接口设计

除 §5.1 `companion` 桥与 §6 全部窗口参数外，前端视图状态规则：

- `CompanionRoot` 顶层通过 `useState<CompanionMode>` 保存 `mode`，切换时若处于液态转场中由 `LiquidMorphStage` 接收 `targetMode` 与 `onTransitionDone` 回调，在动画落地那一帧（`960ms`）或拍 2 末尾（DOM 已覆盖全屏）挂载 `FullAppSurface`（复用 `router.tsx` 完整壳的懒加载组件，保证代码分割不进首屏）。
- 全屏后要保证会话与主窗口一致：`CompanionRoot` 初始化读取 `localStorage.getItem('maxma_session_id')` 并订阅主进程 `session-sync` 广播；在球里切会话时同样写回共享会话键并广播给主窗口（双向同步有防回声标记，防 A 通知 B、B 又通知 A 无限循环）。
- `CompactView` 不复制粘贴一套聊天逻辑：通过 `useChat(activeSessionId)` 与 `ChatWindow`（或抽出其可复用的 `CompactMessageList` 子组件）共享 `send`/`cancel`/`turns`/审批回调。若 `ChatInput` 已支持紧凑样式开关则加一个可选 `density="compact"` prop（不允许在 `ChatInput.tsx` 内塞超过 15 行增量，必要时把 props 默认值在 hook 内归一）。

## 迁移策略与预算影响

- 默认开启策略：代码合入后「桌面悬浮球」功能默认**开启可点击入口**（主窗口工具栏/托盘提供入口按钮，但应用启动时默认**不自动弹出球**——用户主动开启「开机/启动时显示悬浮球」后才会启动即出球；首次使用通过入口一键打开，避免更新后一打开屏幕多出个球惊吓用户）。
- 设置项 `closeMainWindowToTrayWhenOrbEnabled` 默认 `true`（仅在用户已经开启悬浮球时生效）；用户关闭悬浮球功能后点 X 立即恢复原行为。
- 回滚开关：环境变量 `MAXMA_COMPANION=off`（主进程完全不创建悬浮球窗口、不注册热键与 Tray）或设置里关闭悬浮球，关闭后行为与现状 100% 一致。
- 预算影响：新增懒加载 chunk 不进主首屏（用构建后 chunk 体积对比确认首屏 `ChatView` chunk 大小不增加）；文件体量全 ≤800 行；token 预算零影响。

## 验收标准

- [x] 纯函数与状态机单测通过：`companionMotion.test.ts`、`companion-state.test.mjs` 全绿，断言 `shakeOffsetAt` 首尾严格为 0 且有两个方向相反波峰（证明是「抖两下」）。
- [x] 真实 Electron 自动化：从 `orb` 单击进 `compact`，发一条真实消息收到回复（或 mock 流式回复）并在小窗看到审批卡渲染；从 `compact` 进 `full` 渲染出完整 AppShell 与工作台；再缩回 `compact` 和 `orb`。
- [x] **不断线验证**：`orb → compact → full → orb` 循环 10 次后，主窗口与球窗口合计的该会话活跃主 WS 连接数不变（各窗口各自保持原有连接数，不因形态切换重复新建/重连；记录切换前后 WS `readyState` 与连接实例标记未变）；当前 `sessionId` 未变、滚动位置未丢。
- [x] **一键直达动效验收**：从 `orb` 触发一键 `full`，逐帧截图或 PerformanceObserver 采样确认依次出现：① 拍 1 滤镜黏液容器激活且液滴位移变化；② 拍 2 壳层宽度/高度出现超过最终尺寸的过冲（`overshoot > 1.02`）后回落；③ 拍 3 的 540–960ms 内检测到 WebGL 波浪 canvas 激活（有纹理或降级标记）且根节点发生两次反向位移；④ 第 960ms 后 `getComputedStyle` 的 `transform` 为 `none`、无残留遮挡 canvas，完整应用按钮可正常点击。
- [x] 球外无遮挡与球内可点实测：球态窗口本身即 72×72 小球（圆球外无窗口覆盖，从不开启 `ignoreMouseEvents` 故不存在失联卡穿透）；向球外发送 Windows 原生鼠标点击落到下层 Notepad 且球未误触，向球心原生点击正常展开小窗。
- [x] 托盘与热键实测：`Alt+M` 能在球显示与隐藏间切换（若测试环境 `Alt+M` 被占则换测试专用热键并在日志记录）；开启悬浮球后主窗口点 X 只是隐藏（进程仍在、球仍在），点托盘「退出 Maxma」后进程与所有子进程干净退出。
- [x] 悬浮球窗口**不参与**上一轮多窗口联动：打开球与主窗口并排时，拖动主窗口缩放，球的 `orbAnchor` 与尺寸保持不变（回归测试断言，防 `windowResizeSync` 误伤球）。
- [x] `reduced-motion` 模拟开启后切换 `orb → full`：无液滴蠕动、无位移抖动、无 WebGL 波浪、无音效，仅 ≤200ms 淡入缩放。
- [x] 全量闸门、ESLint、设计守卫、文件体量、类型检查全过；正式便携 ZIP 全新目录直跑验收上述核心链路通过（附 ZIP 名与 SHA-256）。

## 证据记录

暂无（阶段未开始）。

---

# VP-03：实时语音对话、本机中文朗读与打断（P2）

## 阶段跟踪

**状态：** `待验收`  
**完成度：** `7/8（87.5%，自动化验收全部通过）`  
**依赖：** VP-01、VP-02  
**目标完成日期：** 2026-12-24（自动化）  
**负责人：** 主 Agent

## 目标与现状依据

让用户在悬浮球小窗（或主窗口同一控制组件）开启实时语音后，全程不用打字即可完成多轮对话并听到本机中文语音回复；支持说「停止」、开口说话或按 Esc 打断；严格防止把自己朗读的声音当成新指令形成自问自答死循环。

现状依据：
- VP-01 已有本地 Whisper 推理、VAD 和 PCM 采集；`ChatInput`/对话流已有 `chat.send`、`chat.cancel` 与 `isStreaming` 状态。
- 本机已实测安装 `Microsoft Huihui Desktop`（zh-CN）SAPI 声库；`DesktopHelper.cs` 骨架在 VP-00 已具备 STA TTS 线程与 `stop-speak`。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `web/src/lib/speech-tts.ts` | 新增（≤220 行） | 纯函数 `stripMarkdownForSpeech`（去代码块/链接 URL/emoji 贴纸/HTML 标签）、`splitSpeechSentences` 与流式增量 `SpeechSentenceBuffer`（最小首句长度、最大 120 字、小数点保护、结束 flush） |
| `desktop/electron/voice-live-session.cjs` | 新增（≤300 行） | 实时语音状态机（§8.4）：聆听/说话/转写/思考/朗读状态切换、barge-in 人声持续 ≥180ms 判定、「停止」词识别、播报期文本相似度回声过滤 |
| `desktop/helper/DesktopHelper.cs` | 修改（**总行数保持 ≤800 行**，超则拆 partial class 到 `DesktopHelper.Tts.cs` 并分别 ≤800 行） | 完善 `System.Speech` 流式队列、`SpeakAsync` 完成事件映射 `tts_done`、`SpeakAsyncCancelAll()` 与队列清空的并发安全锁、速率配置 |
| `web/src/hooks/useLiveVoice.ts` | 新增（≤280 行） | 连接 voice bridge 事件与 `useChat`（发送识别文本、消费流式 delta 进 `SpeechSentenceBuffer`、调用 `speak`/`stopSpeaking`、打断时 `chat.cancel`、清理会话切换） |
| `web/src/views/companion/LiveVoiceBar.tsx` | 新增（≤180 行） | 实时语音控制条/状态环：大麦克风按钮、当前阶段文字（正在听 / 正在想 / 正在朗读，点击可打断）、实时字幕（用户说的话 + 当前回复句）、显眼的云端数据共享提示、暂停/继续按钮 |
| `desktop/electron/voice-whisper.cjs` | 修改（保持 ≤800 行） | 接入 `voice-live-session` 共用本地识别通道；实时模式文本非空时返回 final 并推送 `onEvent` `kind:'final'`；保证 `setLiveBusy` 切换播报期门槛 |
| `desktop/electron/preload.cjs` | 修改（≤30 行增量，保持简洁） | 补全 `startLiveVoice`/`stopLiveVoice`/`setLiveBusy`/`speak`/`stopSpeaking` 桥方法 |
| `web/tests/speechTts.test.ts` | 新增（≤200 行） | Markdown 清洗测试（代码块不念符号、URL 只读文字、贴纸标记移除、表格竖线转停顿）；分句测试（小数点 3.14 不切、`e.g.` 不误切、长句按逗号再切、流式短句缓冲与结束 flush） |
| `desktop/tests/voice-live-session.test.mjs` | 新增（≤220 行） | 状态机单测：播报期短噪声 <180ms 不打断、≥180ms 真人声打断并停 TTS、高相似度文本判为回声忽略、「停止」词进入 PAUSED 不自动复听、连续启停 10 次无残留监听 |
| `scripts/verify-live-voice-vp03.mjs` | 新增（≤320 行） | 真实 Electron + 本地 TTS 输出录制回环或确定性音频注入的实时对话自动化验收 |

## 接口设计

在 `window.maxmaDesktop.voice` 补齐以下实时相关事件（复用 §5.1 `VoiceTranscribeEvent`，`state` 枚举已含 `speaking`）：

- `state: 'listening'`：当前处于可起音状态；`partial` 在用户说话尚未判停时携带临时识别文本（实时模式也显示字幕预览，让用户确认机器听懂了）。
- `kind: 'final'`：本句转写定稿，`text` 为识别句子，`sessionKey` 用于 `useLiveVoice` 直接调 `chat.send(text)`（DEC-04：实时模式自动发送）。
- TTS 生命周期：主进程收到 `speak` 后把句加入队列，全部队列播完且收到 `tts_done` 后推送 `{ kind: 'state', state: 'idle' }`；`stopSpeaking` 或打断时推送 `{ kind: 'state', state: 'listening' }`。

`LiveVoiceBar` 数据契约：`{ phase: 'idle'|'listening'|'transcribing'|'thinking'|'speaking'|'paused', lastUserText: string, currentReplyText: string, errorMessage: string }`。小窗里同时保留文字输入框（用户随时打字优先级最高：用户开始打字或手动发消息时自动暂停自动聆听一轮，发送完后若实时模式仍开启则恢复聆听）。

## 迁移策略与预算影响

- 实时语音默认**关闭**，仅由用户在悬浮球（或主窗口语音弹层）显式点击「实时语音对话」开启；开启前首次弹出一句数据边界说明（本地识别音频不出电脑；若使用云端模型，识别后的文字与模型主动请求的截图会发给对应模型服务商），确认后记住不再每次弹。
- 关闭悬浮球窗口到托盘、锁屏/系统休眠（主进程监听 `powerMonitor` `suspend`/`lock-screen` 事件停止监听）时自动停止实时语音与朗读，防锁屏后后台持续听麦克风。
- 预算影响：不新增 Agent 工具（复用对话本身），token 预算零增量；TTS 与本地识别全在本机，不增加模型 API 费用。

## 验收标准

- [x] `speechTts.test.ts` 与 `voice-live-session.test.mjs` 全过（附 pass/fail 计数与退出码 0）。
- [x] 真实本地朗读冒烟：`speak('你好，我是 Maxma，正在为你朗读测试。')` 返回成功，系统进程可观察到音频活动（或由 C# 报告真实 `tts_done` 完成且耗时合理，非秒退假完成），`stop-speak` 在 200ms 内使队列清空并停止发声。
- [x] 自动化多轮测试：用两段不同的预录中文问答语音 WAV 注入实时模式，确认它们被依次识别并自动作为用户消息发出（会话 `turns` 出现对应两轮 human 文本，且**无需调用发送按钮**）；模型流式回复被正确切句调用 TTS。
- [x] **打断验收**：在模型长回复朗读中注入第二段用户插话 WAV（持续 ≥0.6s）或模拟 180ms 以上人声输入，断言：旧 TTS 在 200ms 内收到取消、未读句子队列清空、新用户话进入新回合；按 Esc 同样立即停朗读与取消流式生成。
- [x] **防自循环验收**：模拟 TTS 播放期间把刚朗读的同一句话文本以高相似度（如完全相同或仅差标点）作为识别结果返回，系统必须判定为回声丢弃，`session` 不新增 human turn，无无限循环；观察 30 秒日志确认无自触发回合。
- [x] 「停止」语音测试：播放含「停止」语音片段后进入 `PAUSED`，此后 5 秒内不再自动触发新一轮识别，直到用户手动点继续。
- [x] 隐私开关验收：实时语音激活时把悬浮球隐藏到托盘或触发系统锁屏模拟事件，麦克风采集立即停止（`track.stop` 或推流停止断言）。
- [x] 全量闸门（ESLint、类型、体量、设计守卫、token 预算等）与构建通过。
- [x] 正式便携 ZIP 全新目录直跑实时语音链路：在 VP-04 正式包验收场景 5b 中，正式包 `MaxmaHere.exe` 内实时语音会话完整完成「中文语音 PCM → 本地 Whisper 识别 → 自动发送 → 模型回复 → Piper 中文朗读至 tts_done → 回到 listening」（`dist/vp04-agent-evidence-packaged/report.json`），且打包态 `injectLiveTestWav` 红线验证拒绝。
- [ ] 现场真人完成至少 3 轮语音问答（含 1 次真人开口打断和 1 次「停止」）——留待用户亲手试用（不伪造勾选）。

## 证据记录

暂无（阶段未开始）。

---

# VP-04：桌面观察/操作工具、安全护栏与语音控电脑（P3）

## 阶段跟踪

**状态：** `待验收`  
**完成度：** `自动化验收全部通过（真人物理项留待亲试）`  
**依赖：** VP-00（可与 VP-03 并行开发工具层，语音联动验收在其后）  
**目标完成日期：** 2026-12-24（自动化）  
**负责人：** 主 Agent

## 目标与现状依据

让 Maxma 现有 Agent（包括悬浮球里用语音发出的指令）能通过两个精简工具安全地观察和操作 Windows 桌面应用，达到类似 Skydive 的「你说它做」能力；同时具备防误点、防重复点、付款/删除真人物理确认、真人抢鼠标立即停等安全底线。

现状依据：
- 内置浏览器工具已通过 `browser-agent-server.cjs` + `tools/browser.ts` 走通「回环 HTTP + secret + `request_id` 幂等 + 纯 Web 不注册 + `outcome_unknown` 不重试」。
- Opensky 的 `windows-helper.cs` 已证明 Windows 自带 `csc.exe` 可编译出带 `InvokePattern` 与独立 UIA 超时隔离的助手；VP-00 已完成最小编译与 UIA/TTS 冒烟。
- 权限体系已有 `useSessionPermissionMode`（`auto`/`ask`/只读等模式）与工具审批通道，桌面高危审批直接挂进去，不造第二套权限存储。

## 改动与新增文件

| 路径（相对仓库根） | 动作 | 职责与约束 |
|---|---|---|
| `desktop/helper/DesktopHelper.cs`（可按功能拆 `partial class` 多文件，**每个文件 ≤800 行**） | 修改/拆分 | 补全 UIA `snapshot`/`invoke` 校验与 token 映射、`SendInput`（click/scroll/type 中文/press）、窗口操作、DPI 截图与编号标注、全局低级键鼠钩子（过滤 INJECTED）、`confirm-native` 原生确认窗（仅物理鼠标可批）、`open_app` 白名单/开始菜单应用解析 |
| `desktop/electron/desktop-control.cjs` | 新增（≤350 行） | `desktop-helper.exe` 常驻管理、按 `id` 匹配 JSON Lines、超时与失联重启（重启后旧 token 全失效）、崩溃自动清理按下键状态、监听 `physical_input` 事件广播给在途请求 |
| `desktop/electron/desktop-agent-server.cjs` | 新增（≤260 行） | 复刻 `browser-agent-server.cjs` 安全结构：回环随机口、随机 secret 写 `desktop-agent.json`（`0600` + `pid`）、`request_id` 60s 幂等、动作白名单、风险策略判定与审批挂接、`outcome_unknown` 语义 |
| `bun-sidecar/src/tools/desktop.ts` | 新增（≤380 行） | `desktop_observe` / `desktop_act` 两个 `MaxmaToolDescriptor`；`isDesktopAgentAvailable()`（核 `pid` 存活）；`request_id` 生成与参数摘要防误去重；`resultBudget` 与图像内容块按模型视觉能力输出；`PathPolicy` 保护截图落盘 |
| `bun-sidecar/src/kernel/tools.ts` | 修改（**行数只降不升**） | 在工具装配处按 `isDesktopAgentAvailable()` 条件加入两个桌面描述符（把重复拼接整理成数组展开抵消行数） |
| `bun-sidecar/src/kernel/pi-contract.ts` | 修改（+2 行字符串项） | `MAXMA_CUSTOM_TOOLS` 增加两个工具名 |
| `bun-sidecar/src/kernel/capability-registry.ts` | 修改（≤15 行增量，超限抽行抵消） | `CUSTOM_TOOL_SPECS` 增加两条 `deferred: true, requiresDesktop: true` 条目；增加 `desktop` capability 声明与 `desktop_required` 专属提示分支（不改 `browser` 提示）；预算文件需经下方审批记录批准后再用 `--write` 更新（仅改获批项） |
| `web/src/components/chat/ChatWindow.tsx` / 工具步骤渲染（确认现有 tool card 渲染器） | 修改（≤20 行增量，优先纯复用零改动） | 若现有工具步骤卡已自动渲染工具 `label` 与结果摘要则零改动复用；仅在为桌面步骤提供友好中文摘要时加一个小映射到纯函数 helper，不膨胀主文件 |
| `web/src/lib/desktop-approval-policy.ts` | 新增（≤150 行，纯函数，前后端同规则副本或主进程单源） | 风险分类规则（`send`/`delete`/`payment` 关键词与参数显式 `riskLevel` 双判定，服务端判定为准）单测用 |
| `bun-sidecar/tests/desktop-tools.test.ts` | 新增（≤250 行） | 工具参数校验、`isDesktopAgentAvailable` pid 校验、`request_id` 幂等复用与参数冲突拒绝、`outcome_unknown` 标记不可盲重试、纯 Web 不注册、权限模式映射测试（mock loopback fetch） |
| `desktop/tests/desktop-agent-server.test.mjs` | 新增（≤250 行） | HTTP 端安全测试：非 secret 403、非白名单 400、超大 body 拒绝、`request_id` 重放只执行一次下游 fake control、超时映射 `outcome_unknown`、窗口切换 `window_changed` |
| `scripts/verify-desktop-control-vp04.mjs` | 新增（≤450 行） | 真实 Windows 桌面集成验收：安全负向 + 5 个真实桌面任务 + 原生确认窗物理/合成点击测试 + 孤儿进程检查 |

## 接口设计

- `desktop_observe` / `desktop_act` 参数与返回契约严格遵循 §5.5 的 `DESKTOP_OBSERVE_PARAMS`、`DESKTOP_ACT_PARAMS` 与 `MaxmaToolResult`。
- 审批挂接接口：主进程 `desktop-agent-server.cjs` 在执行 `write` 动作前，通过后端已有的工具审批通道（如果工具在 sidecar 内通过 pi approval gate 已弹出审批卡，则优先由 **sidecar 工具层 approval 机制**统一拦截普通中危确认，主进程 `desktop-agent-server` 只强制拦截「模型绕过不了的两道底线」：**`payment` / `delete` 原生物理确认窗 + 参数/窗口/超时安全校验**）。
  - 即分工明确：**普通/中危确认走 sidecar 现有工具审批门**（模型调用工具前先弹卡，天然走既有 `permission_mode`）；**付款/删除在 C# helper 原生确认窗二次兜底**（即使工具审批被设为 `auto` 或模型尝试绕过，到了主进程/C# 层仍会弹原生窗且只认真人鼠标）。这样不在主进程和 sidecar 两边重复弹两次普通确认框！
- 风险策略判定优先级：C# `confirm-native` 触发条件（`riskLevel` 为 `payment|delete` 或命中强制关键词）> sidecar 权限模式门 > 默认 `DEC-04` 普通自动规则。sidecar 工具在调用 HTTP 前先把已确认通过的普通 `riskLevel` 写入请求头内部标记？**安全注意**：内部标记不能允许外部伪造——loopback secret 只有本机 sidecar 知道，但 `riskLevel` 必须**同时由 `desktop-agent-server` 自己检查文本/动作类型**，模型直接传 `riskLevel: 'normal'` 不能洗白 `删除` 按钮（服务端关键词规则兜底）。

## 迁移策略与预算影响

- 桌面工具通过 `capabilityId: 'desktop'` 纳入既有能力/插件启停注册表（可单独在插件/能力设置里停用「桌面控制」而不影响「资料」或「浏览器」能力）；默认在桌面端**能力开启**但所有受保护动作仍受会话权限与原生确认约束。
- 回滚开关：`MAXMA_DESKTOP_CONTROL=off`（或能力设置停用 `desktop`）→ 不启动 `desktop-agent-server`、不拉起 `desktop-helper`（除非语音 TTS 单独在用；TTS 进程与工具调用分离管理确保关工具后执行 TTS 无权限调 `click` 等桌面动作——实现方式：`DesktopHelper.cs` 支持以 `--tts-only` 模式启动，该模式下拒绝一切桌面点击/键盘注入命令！这是一个重要的权限最小化设计，写死进验收）。加上 `--tts-only` 隔离后，用户只用实时语音聊天而未允许桌面控制时，助手进程连点击命令都执行不了。
- 预算影响：`tool.count` 保持 10（deferred 按需加载，不进常驻）；`tool.deferredChars` 申请由 11,226 增至 **≤12,226**（审批表见后，未批准前不得改基线文件）；`tool.deferredMaxToolChars` ≤968 不破。

## 验收标准

- [x] 单测 `bun-sidecar/tests/desktop-tools.test.ts`、`desktop/tests/desktop-agent-server.test.mjs` 与受影响 capability/tools 测试全过；`node scripts/gen-capabilities.ts --check` 无漂移。
- [x] **安全负向测试全过**：无 secret/错 secret 403；未知 action 400；超大 body 拒绝；同一 `request_id` 连续发两次只让 C# 执行一次点击（计数=1）；参数不同却复用 `requestKey` 返回拒绝；超时动作返回 `outcome_unknown` 且客户端不自动重试。
- [x] **防误点与防绕过自动化部分**：前台切到别的窗口后带旧 `expectedWindow` 的 `invoke`/`click` 返回 `window_changed` 且零副作用；窗口移动 80px 后旧 token `invoke` 返回 `stale_target`；原生确认窗被 Agent 的 `SendInput` 合成点击直接命中「确定」坐标仍挂起不批准、Enter/Space 也不批准、Esc 可取消（`approved:false`），且 Agent 层尝试 `invoke` 确认支付按钮被拒后 `PAY` 执行计数为 0。
- [ ] **真人物理鼠标批准确认**（无法由软件伪造非 INJECTED 点击）：需用户亲手在弹出付款/删除确认窗时用物理鼠标点一次「确定」，验证 `approved:true` 且动作执行（自动化已附完整拒绝合成点击证据，不代勾）。
- [ ] **物理抢占与急停（需真人物理键鼠触发非 INJECTED 事件）**：`wait` 期间 `physical_input` 序列号变化返回 `physical_input_detected` 已有服务端自动化测试，钩子 `LLMHF_INJECTED` 过滤（Agent 合成点击不误判真人）已真机验证；但物理鼠标移动 ≥24px 与物理双击 Esc 触发钩子急停需用户亲手实测（软件 SendInput 均带 INJECTED 标志，无法替代真人鼠标）。
- [x] **权限最小化（TTS-only）**：当仅启动语音朗读而未开桌面控制时，向 `DesktopHelper` 发送 `click`/`type`/`invoke` 命令返回拒绝（`unauthorized`/`unsupported_desktop`），只有 TTS 与 `stop` 类命令可用。
- [x] **5 个真实桌面场景 + 1 个安全负向场景自动化实测通过**（在正式 ZIP 全新解压直跑的 `MaxmaHere.exe` 内，由 pi Agent 引擎真实调用工具完成，本地 mock 模型只发标准 `tool_calls`，测试脚本不直调 C# 执行动作；详见证据记录）：
  1. 「打开记事本，输入‘今天的语音调研已经完成’，然后把它关掉且不保存」——验证中文 `SendInput` 输入与关闭流程（关闭未保存确认若触发对话框，按审批策略处理并记录实际动作）。
  2. 「把记事本窗口最大化，然后再还原」——验证窗口状态控制（也可选计算器等安全内置应用）。
  3. 「打开内置浏览器访问 example.com，把页面标题读给我听（或告诉我标题）」——验证跨浏览器/现有 browser 工具协同，非仅原生桌面。
  4. 「在当前屏幕窗口里找到名字包含 XX 的按钮并点一下」（选用无害测试目标按钮）——验证 UIA 控件定位与 `InvokePattern` 或坐标点击。
  5. 「在悬浮球里用语音说一句指令，让 Agent 帮我在屏幕上定位一个指定按钮（只指不点）或执行一步安全动作，并用中文语音告诉我做完了」——端到端「语音→理解→工具→执行→中文朗读汇报」闭环。
- [x] 工具 token 预算通过：`tool.count == 10`、`tool.totalChars <= 4939`、`tool.deferredMaxToolChars <= 968`、`systemPrompt.chars <= 4700`；`tool.deferredChars` 不超获批上限，且只在用户批准后才更新基线文件。
- [x] 全量闸门、类型/体量检查全过；优雅退出后无 `desktop-helper.exe` / `whisper-server.exe` 等孤儿进程，`desktop-agent.json` 与 `browser-agent.json` 均已清理；ZIP SHA-256 与大小登记入证据（包体超原 ≤80MB 估算原因见证据与 VP-01 台账）。

## 证据记录

暂无（阶段未开始）。

---

## 开关汇总与三态行为核对

| 开关 | 引入阶段 | 取值与初始默认 | 目标默认（验收通过后） | 回滚动作 |
|---|---|---|---|---|
| `MAXMA_VOICE_ENGINE` | VP-01 | `local`（默认）/ `webspeech`（仅非打包调试） | `local` | 设 `webspeech` 仅影响纯 Web 行为；关闭语音设置项即停用语音 |
| `MAXMA_COMPANION` | VP-02 | `on`（允许功能）/ `off`；启动是否自动出球由设置 `companionStartOnLaunch` 决定（默认 `false`） | 保持功能入口开启、首次启动不自动弹球 | 设 `MAXMA_COMPANION=off` 或在设置中关闭悬浮球（立即停麦、隐藏球、撤热键） |
| `MAXMA_COMPANION_MOTION` | VP-02 | `full`（默认）/ `reduced`；另叠加系统 `prefers-reduced-motion` | `full`（用户可自改为 `reduced`） | 设为 `reduced` 后所有转场只保留 160ms 淡入 |
| `MAXMA_VOICE_AUTOSEND_DICTATION`（设置项而非环境变量优先） | VP-01 | 固定 `false`（DEC-04：听写手动确认发送） | `false` | 无（若未来开放设置项，默认仍 `false`） |
| `MAXMA_LIVE_VOICE` | VP-03 | `on`（允许实时功能，默认不自动开启聆听） | 同左 | 设 `off` 隐藏实时模式按钮并强制停止一切实时聆听 |
| `MAXMA_DESKTOP_CONTROL` | VP-04 | `on`（允许桌面控制能力，受审批约束）/ `off` | `on`（受审批约束；纯 Web 自动隐藏） | 设为 `off` 或停用 `desktop` 能力：不注册工具，助手以 `--tts-only` 受限模式运行或彻底关闭 |

**三态行为核对（每种开关的各取值都要有测试）：**
- `MAXMA_VOICE_ENGINE=local`（桌面）走 Whisper；`=webspeech` 在非打包下走修复后的 Web Speech 并透传错误文本；正式包忽略强制 Web Speech 调试值或明示不可用。
- `MAXMA_COMPANION=off` 时完全不创建悬浮球窗口、不注册 `Alt+M`、不生成 Tray、主窗口点 X 直接退出应用；`=on` 时入口存在但启动默认不出球，设置开启自动出球后才会启动出球。
- `MAXMA_DESKTOP_CONTROL=off` 时 `buildSessionCustomTools` 不返回两个桌面工具，但已开启的语音听写和 TTS 朗读依然正常工作（不受关工具影响）。

## 统一迁移检查项（全部有证据后勾选）

- [ ] 所有新开关的目标值与回滚值都有自动化测试，不只测开启态。
- [ ] 旧用户本地存储不破坏：不会误删用户的会话、资料库或工作台布局；旧的 `activeTab` 与工作台状态原样保留。
- [ ] 主窗口、弹出工作台窗口（popout）与悬浮球窗口三者的单例关系清晰：关闭主窗口到托盘后不会新建重复主窗口；点击托盘「显示主窗口」只恢复已有窗口。
- [ ] 进程孤儿检查：正常退出、强制结束主进程（崩溃模拟，随后由 Supervisor/下次启动清理残留配置与锁）后，`desktop-agent.json` 的 `pid` 校验能识别残留配置（不连已死进程），下次启动覆盖旧文件；`whisper-server` 绑定回环随机口不复用旧死端口。
- [ ] 多显示器热插拔测试：拔掉外接显示器或修改系统缩放比例后，悬浮球位置自动回到主显示器可视区域内，点击坐标落点准确（DPI 换算正确）。
- [ ] 纯 Web（浏览器直接访问后端）回归：`window.maxmaDesktop` 不存在时工作台不崩、不显示桌面专属死工具、语音听写走浏览器后备且不调用不存在的 `maxmaDesktop.voice`。

## 预算变更审批规则与记录

规则：任何阶段若无法在给定 token/类型/体量基线内实现，必须先停止扩大范围并在此表填写申请（旧值、申请新值、原因、等额压缩方案或用户批准记录），**未经用户明确批准不得修改 `dev_docs/token-budget-baseline.json`、类型预算基线或体量基线文件**。

当前已有一项**随方案提交、待用户批准的预算申请**（其余全部指标零变更申请）：

| 日期 | 阶段 | 预算项 | 旧值 | 申请新值 | 原因与压缩方案 | 用户批准记录 | 状态 |
|---|---|---|---:|---:|---|---|---|
| 2026-12-24 | VP-04 | `tool.deferredChars`（deferred 工具总描述字符基线） | 11,226 | ≤12,226（申请上限，增量 ≤1,000） | 新增 `desktop_observe` 与 `desktop_act` 两个 deferred 工具的必要参数 schema 与使用说明；通过精简字段描述、复用公共参数枚举说明、单工具总字符硬控 ≤600（远低于单工具上限 968）压缩总增量在 1,000 字符内；常驻 `tool.count` 保持 10 不变 | 用户于 2026-12-24 下达开工指令原话：「开始按照刚才制定的方案执行。我希望方案执行完毕之后，能得到一个很丝滑的悬浮球功能、比较丝滑的动态效果、正常使用的语音输入，还有性价比很高、堪比GPT原版的Skydev功能。」（批准本计划全部已拍板项与预算申请；同步授权计划内分支/PR 合入与预算基线获批项更新） | **已批准** |

## 需求追踪矩阵（用户原话 / 诉求 ↔ 设计与任务 ↔ 验收位置）

| 用户诉求 / 原话要点 | 对应设计章节 | 负责阶段 | 验收证据位置 |
|---|---|---|---|
| 语音输入图标至少能用，不能是摆设 | §1.1、§8.1–8.2、§8.5 | VP-01 | VP-01「证据记录」（单测 + WAV 注入识别 + 正式 ZIP 断网现场说话 5 句） |
| 随包自带 57MB 基础模型，开箱即用 | `DEC-01`、§4、§10.1 | VP-00、VP-01 | VP-01「证据记录」（模型 SHA-256、ZIP 条目、断网免下载启动实测） |
| 豆包式悬浮球：点开成小窗，功能一样但界面简洁 | §6.1–6.4、`CompactView` | VP-02 | VP-02「证据记录」（三态切换、消息收发、审批卡渲染） |
| 可以全屏，全屏后变正常应用（同窗口推荐做法） | `DEC-02`、§6.1–6.2 | VP-02 | VP-02「证据记录」（同窗口切完整 AppShell、WS 与 session 不变） |
| 球变液态蠕动 → “咚”变大 → 抖两下固定，抖动时全屏像液态波浪 | `DEC-03`、§7.1–7.5 | VP-02 | VP-02「证据记录」（单测双极值 + 逐帧/指标 E2E 拍段断言） |
| 语音操作权限与发送策略按推荐来（听写手动发、实时自动发、高危确认、付删必须鼠标点） | `DEC-04`、§8.2、§8.4、§9.1 | VP-01、VP-03、VP-04 | 各阶段「证据记录」+ VP-04 合成点击被拒与真人物理确认记录 |
| 在 GitHub 找最适合且热门的开源替代项目接入（非纸面照搬） | §二、§3.1–3.2、§5.4 | VP-00、VP-04 | 上游 commit 锁定记录、移植模块 MIT 头部与 `THIRD_PARTY_NOTICES.md`、测试证据 |
| 实时语音交互体验（连续对话、中文回复播报、可打断） | §8.3–8.4 | VP-03 | VP-03「证据记录」（3 轮实测、打断 <200ms、防自循环 30s 无自触发） |

## 风险登记册

| 风险 ID | 风险描述 | 概率 | 影响 | 缓解与兜底方案 | 触发回滚/降级条件 |
|---|---|---|---|---|---|
| `RSK-01` | Whisper `base-q5_1` 对中文短指令、专有名词识别不够准 | 中 | 听写需改字、语音命令误理解 | 已拍板随包 base 保底开箱即用；VP-01 验收明确记录中文测试句识别率；设置里预留 `small`（约 180–488MB）一键升级入口（用户显式点才下载） | 中文测试句关键字准确率低于预期且影响指令执行时，在设置默认推荐引导切换 small（不改变 DEC-01 默认随包事实） |
| `RSK-02` | 官方 `whisper-bin-x64.zip` 内目录布局或 DLL 名称与预期不同 | 中 | 运行时启动缺 DLL 失败 | §4 规则不按死文件名清单，收集全部同级 `.dll`；构建期真实启动 `whisper-server` 加载模型冒烟，失败即终止构建 | 构建 smoke 失败即不出包，绝不交付残缺包 |
| `RSK-03` | 构建机访问 GitHub/HF 下载慢或连接重置（本机已实测发生） | 高 | 打包耗时或失败 | 持久本地缓存 + 哈希命中零网络；10 分钟超时 + 3 次退避重试 + `.part` 原子落盘；支持 `MAXMA_WHISPER_OFFLINE_DIR` 预置包 | 弱网环境使用预下载好的离线目录执行 `--offline-only` 打包 |
| `RSK-04` | Windows 全局鼠标穿透与热区同步延迟导致点击被挡或穿透误触 | 中 | 桌面操作手感差、挡桌面图标 | 500ms 热区心跳失联自动关穿透；动画期间锁死热区不乱跳；顶栏拖拽仅限热区内 | 若实测穿透仍不稳定，`compact` 态退化为固定原生尺寸小窗（不铺满透明舞台），保留 `orb` 小尺寸原生窗口切换；动画退化为 FLIP 变换 |
| `RSK-05` | WebGL 全屏扭曲在特定显卡驱动或远控软件（本机装有 GameViewer 虚拟显示适配器）下掉帧或黑屏 | 中 | 动效卡顿、画面异常 | `capturePage` 80ms 超时降级；`webglcontextlost` 捕获降级为 CSS 位移抖动；帧率采样超预算（连续掉帧）本次自动跳过波纹 | 出现黑屏或 >50ms 连续卡顿立即降级关闭波浪层，仅保留弹簧位移 |
| `RSK-06` | 扬声器回放 TTS 被麦克风再次识别造成自问自答 | 中 | 语音无限循环、乱执行命令 | `echoCancellation` + 播报期阈值提升 + ≥180ms 人声持续 + 文本相似度 >0.75 回声丢弃四重防线（§8.4） | 任一环境实测出现自循环，实时模式默认改为「按一下说一轮 / 按一下打断」（半双工手动模式）作为保底可选档 |
| `RSK-07` | 模型误点鼠标键盘造成不可逆后果（发消息、删除、付款） | 中（高危） | 用户财产或数据损失 | 参数/窗口身份校验、动作风险服务端二次判定、付款/删除独立原生确认窗（拒合成点击与键盘批准）、`request_id` 幂等防重、物理键鼠一动即停 | 无法保证原生确认窗抗合成点击或误点负向测试不过时，**阻塞 VP-04 发布**，或整体桌面写操作强制改为仅「屏幕标注指引（指给用户看，不代点）」模式 |
| `RSK-08` | 纯文本模型不支持图像输入却收到截图块导致报错 | 中 | 工具调用失败 | `desktop_observe` 按当前模型能力（渠道 model capabilities）决定是否附带 image 块；默认 `controls` 模式只回 UIA 控件文本 | 模型视觉能力未知时默认仅返回控件文本列表 |
| `RSK-09` | 两个 Electron 窗口各自维护 store 导致会话切换不一致或 WS 翻倍 | 中 | 球里显示旧会话、重复回复 | 会话切换经主进程 `session-sync` 广播（带防回声标志）；共享同一后端会话 WS 路由；验收专项断言 WS 连接数不变 | 若发现跨窗口重复收流，球内复用主窗口状态订阅桥或收敛为单一会话视图数据源 |
| `RSK-10` | 托盘/全局热键与第三方软件冲突或被用户反感常驻 | 低 | 用户找不到球或快捷键无效 | 热键注册失败显式提示可改键；`Alt+M` 避开输入法 `Ctrl+Space`；托盘常驻有醒目菜单可退出；默认不强制开机自启球 | 热键冲突时自动禁用该热键并在设置提示手动指定，不静默吞掉 |

---

## 统一验收命令

以下命令在仓库根 `MaxmaHere/` 下执行（`bun` 路径按本机安装位置指定，`BUN_BIN` 可传给 `verify-all-gates.sh`）：

```text
node scripts/gen-capabilities.ts --check
node scripts/check-token-budget.mjs
node scripts/check-file-size-budget.mjs
node scripts/check-type-budget.mjs
bash scripts/verify-all-gates.sh

# 前端
cd web && bun test && npm run typecheck && npm run build && npm run lint
cd web && npm run lint:colors && npm run lint:spacing && node scripts/check-type-scale.mjs && node scripts/check-motion-guard.mjs

# 桌面单测（desktop/tests 现有含 bun:test 文件，统一用 bun test 跑）
cd desktop && bun test tests/

# sidecar 与后端定向测试
cd bun-sidecar && bun test tests/capabilities.test.ts tests/capability-tools.test.ts tests/desktop-tools.test.ts
```

阶段专项脚本索引（**落盘前不存在时不得写进证据记录冒充已执行**）：

```text
# VP-00
node scripts/prepare-voice-runtime.mjs
node scripts/build-desktop-helper.mjs
node scripts/verify-voice-runtime-vp00.mjs

# VP-01（正式 ZIP 构建）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File build-desktop-portable.ps1

# VP-02 / VP-03 / VP-04（实现阶段创建后在此回填实际文件名与参数）
bun scripts/verify-companion-vp02.mjs
bun scripts/verify-live-voice-vp03.mjs
bun scripts/verify-desktop-control-vp04.mjs
```

真实面板与安装包验收证据登记格式（每阶段「证据记录」必须包含）：
- 每条测试/验收命令与**退出码**（`0` 才算通过）、测试通过/失败精确计数（`pass`/`fail`）。
- 样本标识：`sessionId`、`turnId`/`runId`、工具调用 `toolCallId` / `request_id`、涉及子进程的真实 `pid`（`whisper-server` / `desktop-helper` / Electron main）。
- 性能数值：转场帧间隔 P95（ms）、打断到停止朗读耗时（ms）、听写端到端延迟（说话结束→文字入框 ms）。
- 打包证据：正式 ZIP 文件名、SHA-256、字节数、ZIP 内关键资产存在性断言结果、全新临时解压目录路径、是否清除测试产生的 `data/`（验收脚本默认清理）。
- 清理证据：退出后 `tasklist` / PowerShell `Get-Process` 检查无残留 `whisper-server.exe` 与 `desktop-helper.exe`（或仅存在用户其他独立安装实例的明确区分说明）。

# 变更记录

| 日期 | 阶段 | 变更 | 记录人 | 证据 |
|---|---|---|---|---|
| 2026-12-24 | VP-01 | 输入栏听写从失效的 Web Speech 切换为本地离线 whisper.cpp（随包 57MB `ggml-base-q5_1.bin`，开箱即用）；新增 `dictation-draft.ts` 纯状态机与 `useVoiceDictation.ts`（AudioWorklet 20ms PCM、预览整段替换、final 去重、手动编辑优先、权限拒绝等人话提示、纯 Web 回退修复后的 Web Speech）；删除旧 `useDictation.ts`；`ChatInput.tsx` 794 行（净减 2 行）与 `main.cjs` 666 行（净减 6 行）均只降不升；打包脚本集成 `build-desktop-helper.mjs`、`prepare-voice-runtime.mjs --smoke --report`（UTF-8 文件报告避免 PowerShell GBK 控制台解码截断 JSON）、构建期 whisper 中文冒烟与模型 SHA-256/条目断言；点击麦克风预热模型与 `stopSync` 退出兜底。包体因随包本地中文 TTS 声库（系统 TTS 引擎被精简缺失所致）+128.5MB 超原 80MB 估算上限，已登记原因 | 主 Agent | VP-01「证据记录」（单测 7/7、dev E2E 5/5、正式 ZIP 解压验收 6/6、打包 exit=0） |
| 2026-12-24 | VP-02 | **重大架构安全修订（用户反馈黑屏）**：用户在开发中反馈「任务栏正常，其余部分黑屏」。定位为初版 VP-02 方案的全屏置顶 `transparent: true` 舞台窗口在本机显卡/虚拟显示驱动下渲染成不透明黑板盖住桌面（任务栏层级更高未受影响）。立即终止全部测试 Electron/MaxmaHere 进程清屏，并彻底废弃全屏透明窗与全局鼠标穿透转发，改为**原生非透明定尺寸窗口**（orb=64×64、compact=420×680、full=workArea）+ 窗口内 GPU 三段动效；`CompactView` 与 `<App />` 首次访问后保活隐藏不卸载以共享同一条会话 WS（实测 10 次循环 WS 新建 0）；补 `BrowserRouter`（小窗消息/审批组件依赖 `useNavigate`）与 `ErrorBoundary`；右键菜单改原生 `Menu.popup`；顶栏加入口圆点、`Alt+M`、托盘、设置→语音悬浮球开关组；开发态真机 E2E 11/11 PASS | 主 Agent | 用户原话「我的电脑屏幕总是黑掉…任务栏正常但是其余部分都是黑屏」；修复后 E2E 11/11 与零残留进程验证 | 开工并收拢基线（PR #49 `576d761f`、PR #50 `012cb011`）；完成 `prepare-voice-runtime.mjs`（含 Piper 资产与 TTS 锁清单、纯 JS 防 zip-slip 解压）、`DesktopHelper.cs`/`TtsPlayer.cs`/`UiaControls.cs`（C#5 零警告编译、WinMM `waveOut` 播放、`--tts-only` 隔离）、`HelperClient`、`WhisperService`、`voice-vad.cjs`、`PiperTtsService` 与最小验收脚本。**重大环境偏离记录**：本机 `C:\Windows\Speech` 与 `Speech_OneCore` 引擎目录缺失（SAPI5 与 WinRT TTS 均实测无法合成，报 0x80070002），TTS 合成由「System.Speech Huihui」改为随包自带离线 **Piper `zh_CN-huayan-medium`**，`DesktopHelper` 改为播放 WAV（`speak { wavPath }`）并由 Node `voice-tts.cjs` 负责文本合成；实测整句播放 `playMs=4132`、停声取消 **6ms**、零孤儿进程。`prepare-voice-runtime` 新增可选环境变量 `MAXMA_VOICE_CACHE_DIR` 供测试隔离缓存；桌面测试增至 35 pass/0 fail | 主 Agent | VP-00「证据记录」与 `node scripts/verify-voice-runtime-vp00.mjs` exit=0 |
| 2026-12-24 | VP-00–VP-04 立项 | 按用户确认的三项决策（随包 57MB base-q5_1 模型、同窗口全屏切完整应用、DEC-04 权限策略）与用户指定液态动效（蠕动→咚放大→双抖+全屏波浪）建立工程计划；锁定上游 `saadkamal/opensky@20b21ac1` 零件级 MIT 移植路线，复用 `browser-agent-server` 回环通信与现有 ReAct 审批，零新增 npm 依赖、零 Python；登记 5 个阶段、接口契约、安全矩阵、打包规范与一项待批准 deferred token 预算申请 | 主 Agent（方案经用户确认后成文） | 本文件；核查来源：GitHub API 仓库元数据与 README、`app/speech.js`/`whisper.js`/`audio.js`/`windows-helper.cs`/`scripts/windows-helper.js` 源码、本机 SAPI 声库/GPU/Python/下载网络实测、`useDictation.ts` 与 `ChatInput.tsx` 根因定位 |
