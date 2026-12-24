# Maxma 实时语音操控（Sky 级体验）与 Codex 体验对标工程计划（RT 计划）

> 文档路径：`.openbitfun/plans/realtime-sky-and-codex-parity.plan.md`
> 立项日期：2026-12-24
> 当前状态：**RT-00～RT-05、RT-07、RT-08 已完成，RT-06 待验收（仅第 3 项云端真机 API Key 验收待用户提供 Key；已勾 51/52 项，98.1%）**
> 前置已完成工程：`realtime` 底座来自 `.openbitfun/plans/voice-companion-and-desktop-control.plan.md`（VP-00～VP-04 已全部合入 `main`，PR #51/#52/#53/#54/#55；本计划不重做其已有成果，在其之上升级架构）。
> 本文档的作用：**唯一进度事实源（Single Source of Truth）**。后续任何 Agent 接手时，先读本文件的「主进度总表」「开关汇总」「阶段跟踪」「证据记录」和「变更日志」，再继续未完成的任务。

---

## 0. 进度追踪规则（所有执行 Agent 必读，强制遵守）

1. **状态机**：`未开始` → `进行中` → `待验收` → `已完成`。不允许跳级。
   - `进行中`：正在写代码或测试；同一时刻全局最多 **1** 个阶段为 `进行中`（避免上下文分散与合并冲突）。
   - `待验收`：自动化验收项 **全部打勾且有真实证据链接**；只允许「必须真人亲手验证」类 checkbox 保留 `[ ]`。
   - `已完成`：所有 checkbox（含真人确认项，若含的话）均打勾；若用户确认不验收某真人项，须在「变更日志」写明用户原话豁免，不得伪造勾选。
2. **进度百分比口径**：阶段 `完成度 = 已勾选验收标准数 / 验收标准总数`（四舍五入到整数百分比）；总表每阶段行必须同步填写「已勾数/总数」和百分比。勾选 checkbox 的同时更新总表和「证据记录」，**一次 PR 内完成三处同步**，严禁只勾框不留证据。
3. **证据格式**：每个勾选项在「证据记录」列出对应的真实文件路径（`dist/<阶段>-evidence/*.json`、单测文件与 pass/fail 计数、全量闸门退出码、正式 ZIP 文件名 + 字节数 + SHA-256）。禁止写「应该可以」「目测正常」而无产物或数字支撑。
4. **分支与 PR 规范**：阶段分支命名 `feat/rt-XX-<短描述>`（小写连字符），提交遵循 `dev_docs/conventions/git-conventions.md`（Conventional Commits，中文祈使句 subject ≤72 字符）。可多个相邻小阶段合并 PR（在总表同时更新这些阶段行），合并方式 `gh pr create` → `gh pr merge --squash --delete-branch` → 回 `main` `git pull origin main`。
   - 若 `git push` 遇到 `github.com:443` 直连间歇超时：用 GitHub Git Data API（`api.github.com`，本机实测稳定可达）按本地 `git cat-file` 上传变化的 blob/tree/commit（按 SHA 逐一校验与本地一致，先子 tree 后父 tree，根 tree 最后），再用 `gh pr` 创建与合并。禁止跳过合并直接改远端。
5. **新功能动态（`api/data/news.yaml`）与索引（`PROJECT_INDEX.md`）**：每个面向用户的阶段合入时在 `api/data/news.yaml` 顶部加 `type: "feat"` 或 `"enhance"` 条目；新增/大改文件在 `PROJECT_INDEX.md` 对应模块条目补路径与职责一句话。计划进度变更本身不必重复刷 `news.yaml`。
6. **接手恢复规程**：新会话接手第一步运行 `git status --short && git branch --show-current && git log --oneline -8`，再读本计划总表、`git status` 未跟踪文件，确认上一阶段哪些已合入 `main`、哪些只在本地未提交。**严禁 `git add -A` 一把提交混入其他阶段文件**（必须显式列文件路径 `git add`）。

---

## 1. 背景、目标与北极星指标

### 1.1 用户目标（不可曲解）

- 目标体验对标 OpenAI SkyTab（实时语音交互 + 实时电脑操控）：用户一边说话，Maxma 一边同步理解并快速操控电脑，路径短、感觉不到明显延迟，像「跟真人助手对话」。
- OpenAI 有专门训练的模型；Maxma 接普通第三方 API 模型，**不追求自训模型**，而靠「实时流式识别 + 快速模型 + 最短最经济的 Windows 原生控制路径（坚决不走截图视觉识别主路）」逼近体验。
- 工程边界（用户拍板）：
  - **前端**是用户主要自研项目（`web/`），持续做强；
  - **Pi 后端指上游 npm 包 `@earendil-works/pi-coding-agent`**：只跟上游仓库同步、**绝不修改 `node_modules` 内的 Pi 包源码**。`bun-sidecar/`（Pi 适配与工具层）与 `bun-backend/`（Maxma 自有服务端）属于 Maxma 自有中间层，可以按既有规范最小改动并过全部守卫；
  - 借鉴或移植 GitHub 开源项目优先，不从零造轮子；每个借鉴项目必须核许可证、注明来源、遵守其许可证义务。

### 1.2 北极星性能指标（每项阶段验收都对照这些数字）

| 指标 | 当前基线（2026-12-24 实测） | 目标值（全部实测出报告） | 验收阶段 |
|---|---|---|---|
| 白名单简单语音指令（如「打开记事本」）模型调用次数 | 0（本地快速通道） | **0**（保持） | RT-01 |
| 白名单语音指令：ASR 定稿→原生动作完成 | 336ms（正式包实测） | **≤ 500ms 中位数**（不回退） | RT-01 |
| 白名单语音指令：用户语音帧结束→窗口前台 | 约 5.0s（含音频本身 ~3.5s + VAD 尾静音） | 音频帧结束后 **≤ 1.2s**（判停+识别+执行+窗口前台合计） | RT-03 |
| 复杂语音指令（LLM 链路）额外工具发现往返（`tool_search`） | ≥1 次（VP-04 E2E 实测先 `tool_search` 再 `desktop_*`） | **0 次**（语音专用模式工具开局就绪） | RT-01 |
| 复杂语音指令：语音结束→首个工具开始执行 | RT-00 实测基线后填入（预估 4–10s） | 快模型普通 API 下 **≤ 3.0s 中位数** | RT-03、RT-05 |
| 典型 3 步桌面任务（开软件→定位→点按钮并读结果）模型往返轮次 | 6–9 轮（observe/act 逐步来回） | **≤ 3 轮**（增量观察 + 安全宏序列） | RT-04、RT-05 |
| 语音转写临时字幕（partial）管道计算延迟 / 声学窗延迟 | 非流式整句转写（1.5s 预览 + 约 1.15s Whisper 转写） | partial 计算延迟 **≤ 300ms**（实测 **45.4ms**），说话中途可见 partial（另如实记录模型固有 chunk 窗延迟：Paraformer 约 0.96s） | RT-03 |
| 句尾判停延迟（说完话到 VAD 判停） | 固定 `pauseBlocks` ~560ms 名义（Windows 定时器下原测试实测 ~871ms） | **≤ 450ms**（RT-03 实测 Paraformer 模式下 **400ms** 中位数，收尾解码仅 ~40–47ms） | RT-03 |
| 本地 TTS 首声播放延迟（文本入队→首块 PCM 发声） | RT-00 实测填入（整句 WAV 全合成后才播） | **≤ 250ms 中位数**（`--output_raw` 流式） | RT-02 |
| 本地 TTS 手动取消停声延迟 | 2–11ms（已验证） | **≤ 150ms**（不回退） | RT-02 |
| 普通桌面操控 token（相对截图视觉路线） | 默认纯 UIA 控件表（已 0 截图） | 默认 0 截图；增量更新文本 token 比全量表 **再省 ≥80%**（对齐开源基准） | RT-04 |
| 基础便携 ZIP 因新识别模型增加的大小 | 当前 `449,859,765` B（≈429 MiB） | **默认 0 MB 新增大模型**（新模型走可选一键下载；C API DLL 若随包则压缩后增量 ≤30 MB） | RT-03、RT-08 |

---

## 2. 硬性架构与安全红线（任何阶段不得突破）

1. **Pi 上游零魔改**：绝不编辑 `node_modules/@earendil-works/` 下任何文件，也不写补丁脚本去 patch Pi 安装包。所有适配在 `bun-sidecar/src/`、`bun-backend/src/` 和 `desktop/`、`web/` 中完成。
2. **默认不走截图视觉主路**：`desktop_observe` 默认 `mode: 'controls'`（纯文本 UIA 控件表），默认不调用 `screenshot`（现有单测 `bun-sidecar/tests/desktop-tools.test.ts` 已断言，必须一直绿）。只有模型/用户显式指定 `mode: 'screenshot'/'both'` 或窗口属于画布/图像类且控件不足时才返回图片。
3. **本地快速意图只允许「可逆低风险白名单动作」**：打开白名单内置应用、窗口最大化/还原等；**严禁**本地快速直通执行删除、付款、发消息、任意 `type` 文本或模拟坐标点击、启动 `cmd/powershell` 等非白名单程序。涉及这些一律交回带审批与原声确认的 Agent 链路。
4. **高危动作永远原生确认**：`payment`/`delete` 由服务端 `desktop-policy.cjs` 强制拦截并弹 `confirm-native`，只接受非 `INJECTED` 且发生在弹窗打开后的物理鼠标点击「确定」；缓存的真实 UIA label 优先于模型自报 `targetLabel`/`riskLevel`。本地快速路由、宏序列、实时 API 网关都不能绕过 `desktop-agent-server` 这一层安全闸门。
5. **悬浮球窗口安全**：`orbWin` 恒 72×72 `transparent: true` 且尺寸永不改变；**严禁创建全屏 `transparent` 置顶窗口**（黑屏事故红线）；绝不把悬浮球接进 `windowResizeSync` 联动缩放。
6. **测试进程清理保护用户正在运行的实例**：用户试用桌面端正在运行时，**严禁**测试脚本执行 `taskkill /IM MaxmaHere.exe /F` 或按进程名全局强杀（会误杀用户正在看的窗口！）。所有测试必须：
   - 使用独立 `--remote-debugging-port`、独立 `MAXMA_API_PORT`、独立 `dataDir`（正式包在全新 `os.tmpdir()` 解压目录下跑，`dataDir = <extractDir>/data`）；
   - 清理时只杀本次 `spawn` 出来的 `child.pid` 进程树（`taskkill /PID <pid> /T /F`）以及按 `ExecutablePath.StartsWith(<extractDir>)` 匹配的子进程；
   - 关闭应用测优雅退出时通过主进程 inspector 调 `app.quit()`（PowerShell `Process.CloseMainWindow()` 对 Electron 主进程实测 `MainWindowHandle=0` 返回 `False` 无效）。
7. **PowerShell 编码与 C# 编译纪律**：
   - `.ps1` 脚本一律纯 ASCII（或显式 UTF-8 BOM）；`build-desktop-portable.ps1` 若用 Edit 工具改过必须恢复 UTF-8 BOM + CRLF（`node` 脚本写回 BOM + CRLF），且文件内不能出现 C 块注释闭合/起始字面序列触发测试正则误判（既有坑）。
   - C# 用 Windows 自带 `csc.exe`（`/langversion:5`）编译：禁 `?.`、`??=`、`using var`、record、switch 表达式、`out _` 等 C#6+ 特性；零 warning；单文件 ≤800 行。
   - Windows PowerShell 调用前缀 `PSModulePath='C:\Windows\system32\WindowsPowerShell\v1.0\Modules'`，防止用户模块污染遮蔽 `Get-FileHash`。
8. **不做假验证**：禁止为了测试通过而把断言改松到失去意义；模型/ASR 本身的识别误差（如 base 小模型同音错字）如实记入证据与风险，不篡改真实转写文本。

---

## 3. 开源项目调研结果与分层复用决策（2026-12-24 实测 GitHub API / npm / 本机二进制）

### 3.1 复用分级定义

- **A 级｜直接拿产物或移植代码**：许可证兼容、代码/二进制接口核实，直接进构建或移植进仓库（注明版权头）。
- **B 级｜移植契约/工具规格/提示词片段**：取其模型熟悉的 schema 与规范，用自己的执行体实现。
- **C 级｜借鉴架构思路**：栈不同或过重，只学方法论与设计取舍。
- **D 级｜对照但不采用**：截图视觉主路或部署太重，不符合我们的路线。

### 3.2 调研明细表（所有 stars、许可证、大小均已 API 实测）

| 项目 | Stars / 维护 | 许可证 | 核实到的硬事实与可复用物 | 级别与落地阶段 |
|---|---|---|---|---|
| [`openai/codex`](https://github.com/openai/codex) | ★139,890；2026-12-24 当天有 push | **Apache-2.0** | **Codex 后端本身开源**。`codex-rs/core/src/tools/handlers/shell_spec.rs` 已读：`exec_command` 参数 `{ cmd(必填), workdir, tty(bool), yield_time_ms(默认10000；Windows有效范围10000–30000), max_output_tokens, shell, login }`，返回 `session_id`；`write_stdin` 参数 `{ session_id(number,必填), chars(默认""=只轮询不写), yield_time_ms(非空默认250上限30000；空轮询5000–300000), max_output_tokens }`。`apply_patch_spec.rs` 用 Freeform tool + `codex-rs/core/assets/tools/apply_patch.lark` 语法（Responses API custom grammar 工具）。另有 `compact.rs`、`compact_token_budget.rs`、`compact_retained_tool_outputs.rs` 压缩策略模块 | **B**：只用其契约/语法/提示词思路，**不用其后端运行时**。落 RT-07；压缩预算思路落 RT-04 |
| [`sbroenne/mcp-windows`](https://github.com/sbroenne/mcp-windows)（Windows MCP Server） | 活跃维护 | **MIT** | C# 仓库，直接含现成源码：`src/Sbroenne.WindowsMcp/Automation/SnapshotDiffEngine.cs`（按**父级作用域语义身份**而非临时 element id 做树 diff，并剪除冗余叶节点）、`StructureChangeSignal.cs`（结构变化事件信号）、`SnapshotStateService.cs`、`UIAutomationService.Patterns.cs`、`.Scroll.cs`、`.Table.cs`、`.Text.cs`。**公开基准（README 引用）**：控件优先总体 **少 34.9% 输入 token、快 34.3% 中位会话时长**（但诚实指出 PPT 画布场景曾慢 35%/多 58% token → 需自适应）；直接读字段比低清截图少 **51.4%** token、比高清截图少 **70.5%**（300 题全对）；**增量变化文本比全量文本少 84.0%–96.6% token** | **A（移植算法到 C#5）**：`SnapshotDiffEngine` 逻辑与 `StructureChangeSignal` 模式落 RT-04。注意原代码是 C#11+（record/with/范围表达式），我们 `csc` 是 C#5，**必须改写为 C#5 而非原样复制**，保留 MIT 版权头 |
| [`CursorTouch/Windows-MCP`](https://github.com/CursorTouch/Windows-MCP) | ★13,195 | **MIT** | 自述动作间隔延迟典型 0.2–0.5s（含 LLM）；`Snapshot` 支持 `max_tree_elements` 上限与 `use_dom=True` 只读网页内容过滤；README 明确警告 Snapshot 超 10k tokens 会被客户端截断/转存文件，建议缩小树元素上限、传 region | **C**：RT-04 树规模上限、区域/应用聚焦参数与超大控件树降级策略 |
| [`microsoft/UFO`](https://github.com/microsoft/UFO) | ★10,254；最近 push 2026-10 | **MIT** | Windows 原生 UIA Agent（App Agent + Control Agent 分工），Python 栈 | **C**：借鉴「按目标 App 选择子树/聚焦窗口，不全桌面乱扫」与控件 grounding 流程；不引入其 Python 运行时 |
| [`pywinauto/pywinauto`](https://github.com/pywinauto/pywinauto) | ★6,518 | BSD-3-Clause | 经典 Windows 自动化库，区分 UIA 与 Win32 后端 | **C**：UIA 不可用应用回退策略参考（不引入 Python） |
| [`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx) | ★16,854 | **Apache-2.0** | C++/ONNX 运行时，**无需 Python、无需联网**，支持流式与非流式 ASR、VAD（含 Silero VAD）、TTS。官方 release 有 `windows-x64-shared` 预编译 tar.bz2（nightly 包实测 49.0MB，实施时锁定**稳定 tag + SHA256**，禁用可变 nightly tag）。C API 头 `include/sherpa-onnx/c-api/c-api.h` 已核准函数：`SherpaOnnxCreateOnlineRecognizer`、`SherpaOnnxCreateOnlineStream`、`SherpaOnnxCreateOnlineStreamWithHotwords`（支持热词！）、`SherpaOnnxOnlineStreamAcceptWaveform`、`SherpaOnnxIsOnlineStreamReady`、`SherpaOnnxDecodeOnlineStream`、`SherpaOnnxOnlineStreamIsEndpoint`、`SherpaOnnxGetOnlineStreamResultAsJson`、`SherpaOnnxDestroyOnlineStream`、`SherpaOnnxDestroyOnlineRecognizerResult`、`SherpaOnnxDestroyOnlineRecognizer`。npm 上另有官方 `sherpa-onnx-node@2.0.4`（Apache-2.0，JS 包装仅 75KB、无 postinstall，依赖外部原生库） | **A（C API DLL 直接复用）**：用 C# P/Invoke 直调 `sherpa-onnx-c-api.dll` 包成独立 `speech-asr.exe` 子进程（**比 npm 原生 addon 少 ABI/Bun 兼容坑**）。落 RT-03 |
| 模型：`csukuangfj/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23`（HF 仓库已 API 核实） | 模型资产（随 sherpa-onnx 生态） | 按模型卡复核（k2-fsa 官方模型，实施时下载 LICENSE/模型卡存包） | **int8 精确体积**：encoder `21,621,684` B + decoder `1,888,682` B + joiner `1,795,562` B = **25,305,928 B（约 24.1 MiB）**，`tokens.txt` 48,697 B | **A（轻量流式模型档）**：RT-03 一键下载「轻量流式语音包」，体积小 |
| 模型：`csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17` 与 `csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en` | HF 已 API 核实体积 | 按模型卡复核 | SenseVoice `model.int8.onnx` 实测 **239,233,841 B（≈228 MiB）**（fp32 937MB 勿用）；Paraformer 双语流式 int8 = encoder `165,462,184` + decoder `71,664,561` = **237,126,745 B（≈226 MiB）**。两者都不是几十 MB 的小模型 | **A（高精度可选下载档）**：RT-03 提供为「高精度离线语音包（约230MB）」显式选择下载，**绝不默认塞进基础 ZIP** |
| [`QwenAudio/SenseVoice`](https://github.com/QwenAudio/SenseVoice)（原 `FunAudioLLM/SenseVoice` 跳转至此） | ★9,995 | **MIT** | 多语种（中/粤/英/日/韩）+ 语种/情感/事件识别 | 模型来源说明参考（代码推理走 sherpa-onnx） |
| [`modelscope/FunASR`](https://github.com/modelscope/FunASR) | ★21,391 | **MIT** | 中文流式 Paraformer、VAD、标点训练/推理工具包（Python 栈） | **C**：只用于选型对照与测试音频标注参考，不在 Maxma 运行时引入 Python |
| [`snakers4/silero-vad`](https://github.com/snakers4/silero-vad) | ★10,975 | **MIT** | 工业级 VAD，sherpa-onnx 内置 Silero VAD 支持 | **A（经 sherpa-onnx VAD 或 ONNX 文件）**：RT-03 句尾判停/播报期插话检测升级 |
| [`pinyin-pro`](https://www.npmjs.com/package/pinyin-pro) | npm 最新 `3.29.5` | **MIT** | npm 实测 `unpackedSize = 950,223` B（≈0.91 MiB，纯 JS 无原生依赖），支持汉字转拼音与拼音匹配 | **A（npm 依赖直接复用）**：RT-01 本地意图用拼音相等做同音容错（如「机式本」与「记事本」拼音同为 `ji shi ben`），淘汰手工硬编码误识别别名表 |
| 随包 `piper.exe`（`rhasspy/piper` release `2023.11.14-2`） | 已随包（原仓库 MIT，包内已附 `LICENSE.piper.md`） | MIT | 本机 `piper.exe --help` 实测支持 **`--output_raw`（output raw audio to stdout as it becomes available）** 与 `-f -` stdout 输出；原声库 `zh_CN-huayan-medium` 63,201,294 B 已随包 | **A（直接复用现有二进制）**：RT-02 无需换 TTS 引擎/加模型，直接改消费 stdout 流式 PCM + C# `waveOut` 流式环形缓冲播放 |
| [`openai/codex`] 补充：Compaction 系列源码 | 同上 Apache-2.0 | Apache-2.0 | `compact.rs`、`compact_token_budget.rs`、`compact_retained_tool_outputs.rs` | **C**：RT-04 在普通 API 下控制工具结果保留预算的参考思路 |
| [`kyutai-labs/moshi`](https://github.com/kyutai-labs/moshi) | ★11,747 | 模型权重许可需单独审（Mimi 编解码器/权重非统一开源商用边界） | 开源全双工语音对话框架（Mimi 流式音频 codec），需 GPU 部署 | **D（不引入）**：需要 GPU 与专门模型权重部署，违背「普通 API + 轻量本地」约束；仅作全双工原理参考 |
| UI-TARS / 纯视觉 GUI Agent 类项目 | — | — | 以截图视觉定位为主 | **D（明确排除为主路径）**：违背用户「绝不通过截图视觉识别主路」要求 |
| [`microsoft/node-pty`](https://www.npmjs.com/package/node-pty) | npm 最新 `1.1.0` | **MIT** | 原生 C++ N-API 模块（Windows ConPTY）；在 Bun sidecar 中加载第三方原生 `.node` 有 ABI/运行时兼容风险 | **B/C 备选**：RT-07 持久 PTY 首选 **C# `CreatePseudoConsole` 独立 `pty-host.exe`**（与现有 C# 工具链一致零原生 npm 依赖）；`node-pty` 仅在实测 Bun 加载通过后作为替代选项 |

### 3.3 调研后的关键取舍结论（比原口述方案更准的地方）

1. **SenseVoice-Small / Paraformer-large 并没有预想的小**：int8 模型都要 ~237–239 MB，直接打进包会让 ZIP 再大 ~200MB，跟用户对包体变大的不满正面冲突。因此本计划改为：**基础 ZIP 默认不新增大模型（Whisper 57MB 继续开箱即用兜底）**，流式语音引擎与模型支持**设置内一键下载、SHA-256 校验、本地下载后永久离线使用**；提供 **25.3MB 轻量流式档** 和 **~237MB 高精度档** 两档自选。
2. **本地意图同音容错不用手工收集错别字别名表**：用 **`pinyin-pro`（MIT，0.95MB）转拼音比对**——「机式本」和「记事本」拼音都是 `ji shi ben`，拼音层相等即可识别同音误识，同时对非目标词保持精确约束。
3. **UIA 事件不能做纯事件驱动**：直接读 `sbroenne/mcp-windows` 的 `StructureChangeSignal.cs` 源码注释学到关键工程经验——很多 UIA provider 不保证可靠触发事件，纯等事件会永久挂死。正确做法是**「事件辅助唤醒 + 轮询兜底 + 二进制信号量合并爆发事件 + 必须退订 COM 回调」**，最坏情况退化为轮询，最好情况立即唤醒。
4. **Codex 的开源给我们的是「模型熟悉的工具契约」**：Codex 后端不用，但 `exec_command`/`write_stdin` 参数命名、`apply_patch` 文本语法、工具提示词是模型（含很多训练过通用工具格式的 API 模型）最熟悉的形状。普通 chat-completions API 不支持 Lark grammar Freeform 工具时，用 JSON `{ patch: string }` 包同样的 `*** Begin Patch ... *** End Patch` 正文，兼容面最广。

---

## 4. 架构决策记录（DEC）

| 编号 | 决策 | 来源 | 说明与回退 |
|---|---|---|---|
| `DEC-R01` | 不改 `node_modules` 内 Pi 上游源码；适配全部在 sidecar 描述符/会话参数层与 Electron 自有模块完成 | 用户明确拍板 | 上游升级可正常跟随 |
| `DEC-R02` | 默认 0 截图控件优先；截图仅在显式请求或控件退化场景使用 | 用户明确拍板 | 保留单测断言默认不截图 |
| `DEC-R03` | 本地快速意图路由与 LLM 工具循环并存（双速架构） | 用户认可的双层路线 + 开源实践 | 本地白名单低风险指令直通；复杂指令进专用固定小工具集会话 |
| `DEC-R04` | 语音专用会话（`desktop-voice`）开局直接挂载少量固定工具、配精简专属提示词，不走 `tool_search` | 用户授权默认（2026-12-24「我不管你咋搞……觉得说清楚就开工」） | 普通编码会话工具与系统提示保持现状，默认 token 预算基线不破 |
| `DEC-R05` | 流式 ASR 走 `sherpa-onnx` C API + 独立 C# 子进程（C# P/Invoke），不用 Python、不用 Bun 原生 addon | 用户授权默认 | 进程崩溃隔离；与 TTS/工具助手分离，互不阻塞 |
| `DEC-R06` | 开发期把各档模型在本地配齐自测；正式基础 ZIP **不新增大模型**，改为设置内「一键下载 / 用户自配置」，**必须优先国内可达源（ModelScope 优先、`hf-mirror.com` 兜底已实测 HTTP 200 1.4s）并实测国内网络下载成功率**，下载后缓存于 `<data>/voice-models/<id>/` 永久离线可用并做 SHA-256 校验 | 用户明确拍板（「开发的时候配置齐全……有国内源就做成用户点击下载自己配置……把国内用户网络环境考虑好」） | 若某模型找不到可用国内源且 `hf-mirror` 也不可达，该模型卡不得标「一键下载可用」，须换有国内源的同档模型或如实标注需自备文件导入 |
| `DEC-R07` | 本地意图同音容错引入 `pinyin-pro`（MIT）npm 包 | 用户明确批准（「第二点你觉得合适你就加，能提升效果就行」） | 若不想加 npm 依赖，构建期用其生成拼音映射表纯 JSON 内嵌（备选） |
| `DEC-R08` | 实时语音 API 网关（云语音直连模型 function call）作为**可选极速档默认关闭**，与本地离线语音并存 | 用户明确批准开发（「如果云实时语音能好使，那就加上去……目前没有语音模型的api……只能开发但是验证不了真实模型情况」） | 开启时明确提示音频流发往服务商并计费；**无 Key 期间只以 mock WS 协议测试验收，云端真机指标项保留 `[ ]` 标待 Key，严禁伪造云端实测，也不得影响本地链路稳定性** |
| `DEC-R09` | Codex 对标工具以**新自定义 deferred 工具名**加入（`exec_command`/`write_stdin`/`apply_patch`），不覆盖 Pi 内置 `bash`/`edit` 名 | 用户授权默认 | 保护现有工具契约与测试；通过场景模式激活给模型用 |
| `DEC-R10` | 持久 PTY 首选独立 C# `pty-host.exe`（Win32 ConPTY P/Invoke），`node-pty` 仅备选 | 用户授权默认 | 避免 Bun/Electron 加载原生 `.node` 的 ABI 风险 |

---

## 5. 目标架构分层图（各层只通过窄接口通信）

```text
┌─ 前端 web/（用户自研）────────────────────────────────────────────────┐
│ 悬浮球 OrbView / 小窗 LiveVoiceBar / 性能看板 / Diff 逐块审阅 / 设置升级卡片 │
└───────────────┬─────────────────────────────────────────────────────┘
                │ IPC（preload 窄桥）+ 会话 WS / HTTP API
┌───────────────▼─────────────────────────────────────────────────────┐
│ Electron 主进程 desktop/electron/（实时语音与原生桌面能力层）             │
│  voice-service / voice-live-controller：本地听写、实时语音编排            │
│  local-intent（拼音同音路由）→ 本地低风险直通 or 转发 chat.send           │
│  speech-asr.exe（新 C# 独立进程，P/Invoke sherpa-onnx C API：流式 ASR+VAD）│
│  voice-tts.cjs（Piper --output_raw 流式）→ TtsPlayer 流式 waveOut 播放    │
│  desktop-agent-server + desktop-control（现有回环安全闸门，不旁路）      │
│  desktop-helper.exe（C# UIA：DiffEngine 增量、Scroll/Grid/Table、宏）     │
└───────────────┬─────────────────────────────────────────────────────┘
                │ 会话创建参数（system_prompt / tools / runtimeMode）+ 工具回环调用
┌───────────────▼─────────────────────────────────────────────────────┐
│ Maxma 中间层 bun-sidecar（自有适配层，不改 Pi 包）                       │
│  tools/desktop.ts（增量参数、宏序列、预算压缩）                           │
│  tools/terminal.ts（exec_command / write_stdin，PTY 会话池→pty-host）    │
│  kernel/tools.ts / create-session.ts / pi-contract.ts（runtimeMode 模式） │
└───────────────┬─────────────────────────────────────────────────────┘
                │ @earendil-works/pi-coding-agent 公开接口
┌───────────────▼─────────────────────────────────────────────────────┐
│ Pi 上游 SDK（只同步不修改）→ 普通第三方模型 API / 可选实时语音 API 网关   │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 6. 主进度总表（每次进度变更必更新此表）

| 阶段 | 名称 | 优先级 | 状态 | 完成度（已勾/总数） | 依赖 | 目标指标 | 负责人 | 证据索引 |
|---|---|---|---|---|---|---|---|---|
| RT-00 | 性能/缓存遥测底座与现状基线测量 | P0 | 已完成 | 100%（5/5） | 无 | 建立全链路毫秒与 token/缓存可测基线 | 主 Agent | PR #58；`dist/rt00-baseline/` |
| RT-01 | 语音专用固定工具会话 + 拼音容错本地意图路由器 | P0 | 已完成 | 100%（6/6） | RT-00 | 复杂语音 0 次 `tool_search`；本地路由覆盖常见说法且 0 误触 shell | 主 Agent | PR #59；`voice-local-intent-rt01.test.mjs` 等 |
| RT-02 | Piper `--output_raw` 流式 TTS 与先确认后执行并行反馈 | P0 | 已完成 | 100%（5/5） | RT-00 | TTS 首声 ≤250ms 中位数；停声仍 ≤150ms | 主 Agent | PR #60；`dist/rt02-evidence/` |
| RT-03 | sherpa-onnx C++ 流式 ASR + Silero VAD 与模型按需下载包 | P1 | 已完成 | 100%（7/7） | RT-00（建议 RT-02 后） | partial 计算 ≤300ms（实测 45.4ms）；VAD 判停 ≤450ms（实测 400ms）；准确率高于 Whisper base；基础包不加大模型 | 主 Agent | https://github.com/Libai-88/Maxma/pull/61；`dist/rt03-evidence/` |
| RT-04 | UIA 增量快照（DiffEngine）+ 事件辅助信号 + Scroll/Grid/Table | P1 | 已完成 | 100%（7/7） | RT-01 | 增量更新 token 省 ≥80%；离屏控件可 Invoke；默认仍 0 截图 | 主 Agent | https://github.com/Libai-88/Maxma/pull/62；`dist/rt04-evidence/rt04-uia-report.json` |
| RT-05 | 安全动作本地宏序列 + 语音专用「快速模型」槽位 | P1 | 已完成 | 100%（5/5） | RT-01、RT-04 | 3 步任务模型往返 ≤3 轮；宏遇真人输入即停 | 主 Agent | https://github.com/Libai-88/Maxma/pull/63；`dist/rt05-evidence/` |
| RT-06 | 可选实时语音 API 网关（Speech-to-Speech function call） | P2（可选） | 待验收 | 80%（4/5） | RT-04、RT-05（默认关闭） | 用户配实时 API 后「说完→工具已开始」≤1.5s；默认关闭不联网（仅云端真机项待 Key） | 主 Agent | https://github.com/Libai-88/Maxma/pull/64 |
| RT-07 | Codex 编码对标三件套（持久 PTY、补丁兼容层、Diff/检查点 UX） | P2 | 已完成 | 100%（7/7） | RT-00（可与语音阶段并行分批 PR） | 长驻 PTY 持久会话与交互可写；补丁歧义拒绝与事务回滚；回退真实落盘并刷新 diff（整文件粒度诚实标注） | 主 Agent | https://github.com/Libai-88/Maxma/pull/65 |
| RT-08 | 全量总验收、正式 ZIP 验证、token/包体门禁与收尾归档 | P0（收尾） | 已完成 | 100%（5/5） | RT-00～05（RT-06 若启用需一并验） | 全量闸门 exit=0；正式 ZIP 全链路验收；默认体积预算达标 | 主 Agent | https://github.com/Libai-88/Maxma/pull/66 |

**总体进度公式**：当前已勾 checkbox **51/52（98.1%）**（8 个阶段「已完成」，仅 RT-06 为「待验收」4/5——第 3 项云端真机延迟验收待用户提供实时语音 API Key，其余 51 项均已勾且有证据）；总完成度 = 全部 52 项验收 checkbox 中已勾且有证据的数量 / 52（若后续增删 checkbox，同步改总表分母并在变更日志说明）。

---

# RT-00：性能/缓存遥测底座与现状基线测量（P0）

## 阶段跟踪
- **状态**：`已完成`
- **完成度**：`100%（5/5）`
- **依赖**：无（所有阶段的测量基准）

## 目标与现状依据
- 没有测量就没有优化。当前只有零散 token 统计，无法一眼回答「这次语音指令慢在 ASR、判停、模型 TTFT 还是 TTS」，也无法证明 prompt cache 是否命中。
- 不同普通 API 渠道返回的缓存字段不同（OpenAI `prompt_tokens_details.cached_tokens`、DeepSeek `prompt_cache_hit_tokens`、Anthropic `cache_read_input_tokens`），中间层必须**归一化读取、没有就记 `null`（不伪造 0 或命中）**。

## 改动与新增文件
| 路径 | 动作 | 职责与约束 |
|---|---|---|
| `bun-sidecar/src/kernel/telemetry-relay.ts`（或挂入现有 telemetry 文件，不新建冗余重复） | 新增（≤150 行）或复用现有 | 纯函数从 provider 响应/usage 对象提取 `{ promptTokens, cachedTokens, completionTokens, ttftMs, firstToolCallMs, toolRoundtrips }`；零渠道时不抛错返回 null |
| `bun-sidecar/src/kernel/bridge/subscribe.ts` / `pi-session.ts` 事件订阅处 | 修改（小行数，注意体量棘轮只降或微增不破） | 记录每次模型请求时间、首 delta 时间、首 tool_call 时间、工具调用名（特别统计 `tool_search` 次数）与 usage 缓存字段 |
| `desktop/electron/voice-service.cjs`、`voice-live-controller.cjs` | 修改 | 实时会话记录 `lastAsrMs`、`lastVadPauseMs`、`lastFirstTtsChunkMs`、`lastBargeCancelMs`、`localExecMs`，并入 `getLiveState().perf` |
| `bun-backend/src/routes/diagnostics.ts` | 修改（≤40 行增量） | 增加只读 `GET /api/diagnostics/realtime-perf`（token 鉴权沿用现有中间件）聚合最近 50 条语音/桌面指令阶段耗时 |
| `web/src/components/settings/RealtimePerfCard.tsx` | 新增（≤180 行） | 设置→语音下的「实时链路性能看板」小卡：展示最近一轮各阶段 ms、缓存命中 tokens/比例（无字段显示「渠道未返回」）、`tool_search` 次数 |
| `scripts/benchmark-realtime-baseline.mjs` | 新增（≤300 行） | 可重复跑的真实链路计时脚本：测现状判停耗时、ASR 耗时（`ggml-base-q5_1.bin` 离线实测 10 次取中位数/P95）、TTS 首句合成耗时、本地快速意图延迟 |

## 验收标准
- [x] `telemetry-relay` 纯函数单测覆盖 OpenAI/DeepSeek 风格缓存字段与无字段（null）三种情况；`bun-sidecar` 相关测试全绿。
- [x] 跑通 `node scripts/benchmark-realtime-baseline.mjs`，生成 `dist/rt00-baseline/baseline.json`，把当前 Whisper base 转写 10 次中位数、Piper 整句合成耗时中位数、本地快速意图延迟中位数填入下方证据。
- [x] 设置→语音下出现实时性能卡，本地模拟跑一轮后能显示 ASR/工具/TTS 各段耗时与 `tool_search` 计数；渠道不返回缓存字段时显示「渠道未返回」而非假 0。
- [x] `GET /api/diagnostics/realtime-perf` 未带 token 401/403，带正确 token 200。
- [x] 全量闸门 `bash scripts/verify-all-gates.sh` exit=0，token 预算基线不破。

## 证据记录
- **遥测纯函数与单测**：`bun-sidecar/src/kernel/telemetry-relay.ts`（行覆盖率 **100.00%**，已纳入 `check-core-coverage.sh` CORE 57 项名单）；单测 `tests/telemetry-relay.test.ts`（OpenAI/DeepSeek/Anthropic/Pi/无字段 null 五种形态）与 `tests/subscribe-perf-relay.test.ts`（真实 `subscribePiSession` 事件流产出 ttftMs/cachedTokens/toolSearchCount）全绿。
- **基线实测（`dist/rt00-baseline/baseline.json`）**：Whisper `base-q5_1` 转写 10 次 median **1151.5ms** / P95 **1177.5ms**；Piper 整句 WAV 合成 median **745.4ms** / P95 **835.0ms**；本地意图纯匹配 2000 次 median **<0.001ms**（P95 0.002ms，本地打开端到端 `localExecMs` 基线沿用 VP-04 实测 336ms）；实时 VAD（pauseBlocks=28）实测 `pauseMs` 中位数 **871ms**（高于理论 560ms，原因是 setInterval 20ms 在负载下实际周期拉长——已记录为 RT-03 VAD 按 PCM 样本数计时而非墙钟的依据）。
- **UI 与接口端到端（`scripts/verify-realtime-perf-rt00.mjs` → `dist/rt00-baseline/rt00-e2e-report.json` + `settings-voice-perf.png`）**：真实后端隔离端口下无 token 401、错 token 401、正确 token 200；独立 Electron Chromium 打开 `/settings?section=voice` 渲染真实卡片，显示 ASR/TTS 实测 ms 与 `tool_search` 次数；缺失缓存字段显示「渠道未返回」、追加 800/1000 缓存命中记录后点刷新显示「80%」；测试前后用户正在运行的 `MaxmaHere.exe` 实例数不变。
- **全量闸门**：`bash scripts/verify-all-gates.sh` **exit=0**（日志 `dist/rt00-baseline/verify-all-gates.log`）：sidecar 773 pass / backend 829 pass / desktop 70 pass / web 749 pass，token 预算与体量棘轮均未破，`node_modules` 内 Pi 源码零改动。

---

# RT-01：语音专用固定工具会话 + 拼音容错本地意图路由器（P0）

## 阶段跟踪
- **状态**：`已完成`
- **完成度**：`100%（6/6）`
- **依赖**：RT-00

## 目标与现状依据
- 现状复杂语音指令进普通会话，先触发 `tool_search` 额外一轮模型请求；且动态增删工具破坏 API 前缀缓存。
- `create-session.ts` 第 79–81 行已支持 `params.system_prompt`、`params.append_system_prompt`、`params.tools`（snake_case 参数已源码核实）；`pi-session.ts` 第 309–320 行 `opts.customTools` 进入 registry，`opts.activeTools` 可指定活动集。我们可以在 sidecar 会话参数层做「语音桌面模式」固定小工具集，**完全不碰 Pi**。
- 本地意图目前手工别名表脆弱（`voice-local-intent.cjs`），改 `pinyin-pro` 拼音匹配后可泛化到任意同音误识，同时严格限制白名单与命令结构。

## 开源借鉴与复用
- `pinyin-pro@3.29.5`（MIT）：直接 npm 引入或构建期内嵌纯 JS。落依赖位置优先 `bun-sidecar/package.json`（路由器放 sidecar 纯函数层由主进程调用？主进程 CJS 不宜反向 import TS sidecar → **路由器仍留主进程 `desktop/electron/voice-local-intent.cjs`**：将 `pinyin-pro` 加到 `desktop/package.json` `dependencies` 让 electron-builder 打进 `app.asar`；**并在 RT-01 正式包测试里断言打包态拼音匹配生效**。若 electron-builder `app.asar` 解析失败，备选为构建脚本把 `pinyin-pro` 用 `bun build` 预打包成单文件 `desktop/electron/vendor/pinyin-pro.cjs` 入库（保留 MIT LICENSE 文件），两条路都给出明确验收）。

## 接口设计（语音专用会话模式）
- 会话创建参数新增 `runtime_mode: 'desktop-voice'`（通过 `bun-backend` 会话创建参数透传白名单加该字段到 sidecar `create_session` `params`，或在 sidecar 侧读 `params.runtime_mode`）：
  - `tools.ts` 中当 `runtimeMode === 'desktop-voice'` 时：`desktop_observe` 与 `desktop_act` 以 `exposure: 'direct'`（非 deferred）挂载且只挂这两个桌面工具（其他工具按该模式裁剪到最少：固定 2–4 个工具，禁止混入 20 个编码内置工具；**特别注意** Pi 默认 `MAXMA_DEFAULT_PI_TOOLS` 含 read/bash/edit 等编码内置工具——需给该模式显式传 `activeTools: ['desktop_observe', 'desktop_act']` 到 `createMaxmaSession` 覆盖默认活动集，并在 `baseOptions` 里让 `tools` allowlist 同时包含它们）。
  - `system_prompt` 使用该模式专属精简提示词（目标 **≤900 字符**：说明双工具用法、优先 invoke/type targetId、默认不截图、付款删除原生确认、先回 ≤10 字确认再发工具调用、中文回答简洁），**不拼 4.7k 字符的通用编码人设长段**（保留基础安全与身份核心句）。
  - 语音模式下模型切渠道/改 provider 不影响工具结构。

## 本地意图路由器接口（`desktop/electron/voice-local-intent.cjs`）
- 保留 `matchLocalVoiceCommand(text)` 入口（兼容现有调用与单测）并扩展为纯函数可注入拼音函数便于测试。
- 拼音同音匹配规则（严格防误触）：
  1. 整句归一化长度 ≤16，且匹配开头打开/激活前缀（`打开|开一下|启动|开启|帮我打开|请打开` 等）；
  2. 剥掉可选尾缀 `软件|程序|应用|一下`；
  3. 剩余词转无声调拼音序列（如 `机式本` → `['ji','shi','ben']`），与白名单应用名词的拼音序列**完全相等**才命中（白名单拼音预计算常量表）；
  4. 白名单仍仅限 `notepad/calc/msedge/explorer`（外加明确配置的安全别名如「记事本/写字板」——`写字板` 是 `write.exe`，不在 `desktop-policy` 白名单则不在本地层放行，先只映射现有 4 个白名单 exe，不扩大安全面）；
  5. 任何「并/然后/再」等连接词或含额外动作尾词一律判复合返回 null。
- 本地窗口低风险动作（第二阶段小步扩展）：`把窗口最大化`/`最大化窗口`/`还原窗口`（作用于当前前台非 Maxma 窗口，低风险可逆）——同样 0 模型 token，但验收里必须有测试证明 `关闭窗口`、`删除文件`、`点击发送`、`输入密码` 一律不被本地拦截。

## 验收标准
- [x] `voice-local-intent` 单测：30 个常见说法/同音拼音误识样本命中率 100%（如「打开机式本」「帮我开个记事本」「启动计算qi」按真实拼音规则判定并记录）；40 个对抗样本（含 shell 名、复合句、长句、非打开动词、付款删除指令）0 误命中。
- [x] 语音专用模式集成测试（真实 sidecar `create-session` 参数）：断言该会话发给模型的工具列表包含 `desktop_observe`/`desktop_act`，`tool_search` 不被调用（mock 统计 0 次），且连续两轮工具列表完全不变；该会话 `system_prompt` 长度 ≤900 字符（证据记录精确字符数）。
- [x] 默认普通会话 `systemPrompt.chars` ≤4700、`tool.count`=10 等 token 预算探针基线**零变化**（`node scripts/check-token-budget.mjs` exit 0，基线 JSON 不改）。
- [x] `pinyin-pro` 在开发态与**正式 ZIP 打包态**都能被主进程正确加载（正式包 E2E 里调用拼音匹配验证无 `MODULE_NOT_FOUND`）。
- [x] 本地语音打开指令保持 `modelRequestsAdded = 0`、`localExecMs ≤ 500ms` 中位数（复测 10 次中位数与 P95 写入证据）。
- [x] 全量闸门 exit=0；`create-session.ts`/`tools.ts` 等改动行数符合体量棘轮。

## 证据记录
- **拼音同音路由单测（`desktop/tests/voice-local-intent-rt01.test.mjs`）**：30 个常见说法/同音误识样本（「打开机式本」「计蒜器」「流览器」「刘览器」「资元管理器」「帮我开个记事本」等）命中率 **30/30（100%）** 且 appKey 精确匹配；40 个对抗样本（cmd/powershell/复合连接词/长句/付款删除/点击发送/123456/最大化与关闭窗口）误命中 **0/40**；支持注入 `pinyinFn` 的纯函数工厂 `createLocalIntentMatcher`。原有用例与 wiring 用例同步全绿。
- **语音专用会话集成测试（`bun-sidecar/tests/desktop-voice-session.test.ts`，真实 `handlePiCreateSession` + 本地假 OpenAI SSE + 假桌面 `/execute` HTTP 服务）**：真实会话 `session.getActiveToolNames()` = `["desktop_act","desktop_observe"]`（无 read/bash/tool_search）；`session.systemPrompt` = **682 字符**，且抓包发给 API 的 `messages[0]` system 内容同为 **682 字符**（≤900，无 persona/`<addendum>`/`<project_context>` 拼段）；两轮真实 prompt 共 4 次模型请求，`tools` 序列化字符串每次都完全等于 `["desktop_observe","desktop_act"]`（字节不变，前缀缓存友好），`tool_search` 调用 **0 次**，`desktop_observe` 经真实回环 HTTP 执行成功 **2 次**。RSK-04 透传验证：`bun-backend/tests/session-create-voice-mode.test.ts` 断言 `POST /api/sessions` 只透传精确 `'desktop-voice'` 字面量，其他值与缺省均不下发。
- **默认 token 预算零变化**：`node scripts/check-token-budget.mjs` exit=0（常驻工具 10 个 / 4,939 字符、systemPrompt 4,696 字符均与基线一致），`dev_docs/token-budget-baseline.json` 零改动。注：常量初放 `pi-contract.ts` 触发 800 行棘轮（808 行），已按规则移入 `persona-prompt.ts`（353 行）而非放宽基线，`pi-contract.ts` 恢复零 diff。
- **打包态加载（`scripts/verify-packaged-pinyin-rt01.mjs` → `dist/rt01-packaged-pinyin-report.json`）**：`pinyin-pro@3.29.5` 经 `scripts/build-pinyin-vendor.mjs` 预打包为 `electron/vendor/pinyin-pro.cjs`（327,841 B + MIT LICENSE）随 `electron/**` 进 `app.asar`。隔离输出 `electron-portable-rt01` 正式打包（新增 `-OutputDirName` 参数保护正在运行的默认目录）后全新临时目录解压，用包内 `MaxmaHere.exe` 直接 require `app.asar` 内模块跑正反样本全部通过，**0 `MODULE_NOT_FOUND`**。该测试 ZIP 精确字节 **450,323,764 B**（较基线 +463,999 B ≈453KB），SHA-256 `4a5015efb29cf314c8e2d6a5f028162732fec2d8e001a44703825e47150931b8`（注：打包后仅将两个常量定义位置从 pi-contract 挪到 persona-prompt，运行值未变，正式最终包在 RT-08 重新打包复验）。测试大包目录已清理释放约 1.65GB 磁盘。
- **本地快速指令延迟与零模型调用**：同音路径 10 次真实 `handleTranscript` 本地分支 + 回环 HTTP opener 实测 median **1ms** / P95 **1.46ms**（`localExecMs ≤ 500ms` 达标；控制器内 `perf.localExecMs` 同步记录），`modelRequestsAdded = 0`；真实 OS 打开窗口端到端基线保持 VP-04 的 336ms 路径未改，测试前后用户正在运行的 `MaxmaHere.exe` 实例数不变。
- **全量闸门**：`bash scripts/verify-all-gates.sh` **exit=0**（日志 `dist/rt01-verify-gates.log`）：sidecar 774 pass、backend 830 pass、desktop 73 pass、web 749 pass，体量棘轮与 token 预算均 PASS，Pi 上游源码零改动。

---

# RT-02：Piper `--output_raw` 流式 TTS 与先确认后执行并行反馈（P0）

## 阶段跟踪
- **状态**：`已完成`
- **完成度**：`100%（5/5）`
- **依赖**：RT-00

## 目标与现状依据
- 现状 `voice-tts.cjs` 等 `piper.exe` 把整句合成成临时 WAV 文件退出后才发给 `TtsPlayer` 播放，首句要等完整合成（数百 ms）。
- 本机 `piper.exe` 已实测支持 `--output_raw`（stdout 流式输出 raw PCM，边合成边吐）。`TtsPlayer.cs` 当前基于 WinMM `waveOutOpen` 播内存 WAV，本身具备底层 `waveOutWrite` 多块能力，只需增加流式缓冲块循环播放。

## 接口与实现约束
- `PiperTtsService` 新增流式播放路径（保留原 `synthesizeToFile` 供测试与基准脚本用）：
  - 每个朗读句 spawn `piper.exe` 参数 `--output_raw`（或等价 `-f -` + `--output_raw` 按 `--help` 实测语义选择，先小规模验证 stdout 为纯 PCM 无 WAV 头、采样率从模型 config JSON 读取——`huayan` 声库采样率读取现有 `model.json` 不硬编码）；
  - stdout 按 ~20ms PCM 块（`sampleRate * 2 * 0.02` 字节）切分，通过 `desktop-helper-client` 新协议或 `TtsPlayer` 流式会话下发（控制帧与 PCM 分离：避免在 JSON Lines 里塞大 base64 卡顿，可用独立命名管道或 chunked base64 小块 ≤8KB JSON 行——JSON Lines 每行 ≤8KB 开销小且实现简单，实测吞吐验证）；**优选方案**：`TtsPlayer` 支持 `speak-pcm-chunk` / `speak-pcm-end` 命令，Node 把 stdout chunk 攒成 ≤16ms/32ms 的 PCM 块 base64 下发（每行 ~4–6KB，JSON 开销可忽略且绝不卡 stdin 行解析）。
- `TtsPlayer.cs` 流式队列：开流时先 `waveOutOpen` 按采样率初始化，维护固定 8–12 个 `WAVEHDR` 循环缓冲（预分配复用，避免每块 `AllocHGlobal` 泄漏）；数据到一块写一块；收到 `end` 标记且所有缓冲播完回调后发送 `tts_done`（保证 `tts_done` 仍是**真播完**而不是入队假完成）。`stop-speak` 仍 `waveOutReset` 立即停并释放未播缓冲。注意 C# `waveOut` 回调委托必须静态持有防 GC 回收（现有 `TtsPlayer.cs` 已处理类似生命周期，先读其源码再扩展）。
- 混合执行顺序：`useLiveVoice` 在派发工具型回复时，优先播模型首句短确认，工具调用在 sidecar/后端已可并行发生（本阶段先保证 TTS 流式提速，不在本阶段改 pi 事件循环）。

## 验收标准
- [x] `TtsPlayer` 流式模式单测/集成验证：连续播 3 段不同长度文本，`tts_done` 次数与实际发声一致、播放时长非秒退（`playMs` 合理）；停止时 20ms 内新入块全部作废不串音到下一轮。
- [x] 基准实测：`node scripts/verify-stream-tts-rt02.mjs` 对同一测试句（如「已为你打开记事本」「今天天气晴朗，适合出去散步」）各跑 10 次比较**旧整句 WAV 首声延迟** vs **新流式首声延迟**，报告中位数/P95，新流式中位数 **≤250ms** 且比旧路径显著降低（降幅写入报告）。
- [x] 打断与取消不回退：流式播放中 `stopSpeaking` 停声 ≤150ms；连续启停 10 次后 C# 进程内存不持续上涨（记录句柄/GDI 或工作集前后差值）。
- [x] 打包资产自包含：不新增任何 TTS 模型文件；正式 ZIP 内 `piper.exe` 支持 `--output_raw` 打包验收通过。
- [x] 全量闸门 exit=0；C# 零 warning、每文件 ≤800 行。

## 证据记录
- **流式模式实现（`voice-tts.cjs` + `TtsPlayer.cs` + `DesktopHelper.cs`）**：常驻预热 `piper --output_raw` 进程，串行逐句喂 stdin + 30ms 尾静默划句，PCM 切 ≤8KB 小片顺序下发 `speak-pcm-start/chunk/end`；C# 用 64 块预分配缓冲池（复用 pin）首块即 `waveOutWrite`，全部块 `WHDR_DONE` 才发 `tts_done`。原 `synthesizeToFile`/`_synthesizeFile` 与 `MAXMA_VOICE_TTS_STREAM=off` 回退保留；旧 helper 返回 `invalid_action` 时自动永久降级 WAV。
- **3 段连续真机播放（`dist/rt02-evidence/stream-tts-report.json`）**：`playMs` 分别 **797 / 1920 / 5556 ms**（非秒退），每段均有先到的 `first_chunk`（首声 123/132/354ms），3 次真实 `tts_done` 后 `tts.inHelper = 0`、`tts_stopped` 对齐。
- **首声基准对比（`scripts/verify-stream-tts-rt02.mjs`）**：同一测试句「已为你打开记事本」「今天天气晴朗，适合出去散步」各 10 次（共 20 次/路径）真机实测——旧整句 WAV 首声 median **752ms** / P95 **823ms** vs 新流式首声 median **167ms** / P95 **219ms**（中位数降幅 **77.8%**，P95 也低于 250ms）；另在 `warmup()` 预热后的冷启动首句实测 **123–126ms**（正式包内 **130ms**）。期间排查出 piper 慢的首因是每句冷启动重载模型而非 PCM 输出，并发现并修复 `TtsPlayer.Start()` 的 `lock(ready){ready.Wait(5000)}` 存量锁误用（曾使 helper 每次冷启动硬等 5 秒），以及首次 `waveOutOpen` 驱动初始化约 500ms（已由 `warmup()` 内 50ms 静音流预热吸收）。
- **打断与 10 次连续启停稳定性**：播放中停声 API **19ms**、helper `tts_stopped` 事件 **19ms**（≤150ms）；停止后 20ms 内向已停止 `streamId` 注入 5 块 PCM，旧流产生新音频事件 **0**（零串音）；10 次快速启停后 helper 句柄增量 **0**、工作集增量 **0 B**（前后均为 414 句柄 / 57,896,960 B），随后再播一句完整 `playMs=3469ms` 正常完成。
- **打包资产自包含与正式 ZIP 验证（`scripts/verify-packaged-stream-tts-rt02.mjs` → `packaged-stream-tts-report.json`）**：不新增任何 TTS 模型文件（`models` 目录文件名集合与每个文件 SHA-256 与源码完全一致）；正式包内 `piper.exe` 流式链路实测通过（第一句首声 **130ms**、两句 `playMs` 1726/2835ms、取消 1ms 且 `inHelper=0`）。测试 ZIP 精确字节 **450,329,916 B**、SHA-256 `c735a4aac05736cfc4c2b7754a987b6055bc5d91fd3af26c0fc6dce3442fbdd4`（测试大目录已清理）。既有 `verify-voice-runtime-vp00.mjs` 复跑通过（WAV `playMs=4115`、停声 18ms、ttsOnly 拒绝 4/4）。
- **全量闸门**：`bash scripts/verify-all-gates.sh` **exit=0**（日志 `dist/rt02-verify-gates.log`），含 C#5 零 warning 编译、token 预算与体量棘轮全 PASS。顺带将 `gen-capabilities.ts --check` 改为先归一 CRLF 再比较，根治 Windows 检出误报。

---

# RT-03：sherpa-onnx C++ 流式 ASR + Silero VAD 与模型按需下载包（P1）

## 阶段跟踪
- **状态**：`已完成`
- **完成度**：`100%（7/7）`
- **依赖**：RT-00（建议与 RT-02 合并后再做）

## 目标与现状依据
- 现状 Whisper `base-q5_1`（59.7MB）整句非流式，CPU 转写慢且中文短句同音误识明显（实测「打开记事本」→「机式本」）。
- `sherpa-onnx`（Apache-2.0）官方预编译 C API DLL + C# P/Invoke 是最干净的本地方案：不需要 Python、不需要 Bun 原生 addon 编译，C#5 即可声明 `[DllImport]` 调用。`CreateOnlineStreamWithHotwords` 支持流式热词列表（应用名/专有词走热词文件，比 Whisper `prompt` 更干净——我们实测过 Whisper prompt 加词反而降低通用句准确率，已回滚，不重复那个错误）。

## 模型与运行时包策略（默认基础包不膨胀）
1. **引擎 DLL**：实现时通过 GitHub Releases API 选 `k2-fsa/sherpa-onnx` **最新非 nightly 稳定 tag**（禁用可变 `nightly` 标签），下载 `sherpa-onnx-<tag>-win-x64-shared.tar.bz2`（tar.bz2 解压用 Node 流式 zlib bzip2？Node 内置不支持 bzip2 → 用随包已自带的 `xz` 不支持 bz2；**Windows 11 自带 `tar.exe`（libarchive bsdtar）原生支持 `.tar.bz2`**，用系统 `tar.exe -xf` 解压到受控目录并防路径逃逸校验，或下载官方 `.zip` 资产如有——实施第一步列出该稳定 tag 全部 assets 选择 `.zip` 优先）。提取必需 C API 与 onnxruntime DLL（以最小依赖集在干净临时目录实测 `LoadLibrary` 通过为准），记录文件清单与 SHA-256 到 `resources/voice-sherpa/manifest.json`。
2. **随包还是下载（遵守 DEC-R06 待用户审阅默认值）**：
   - **默认方案（用户未改前按此执行）**：基础 ZIP 只包含 C API 引擎 DLL（前提是压缩后增量 **≤30MB**，实测超限则引擎 DLL 也放进下载包），模型**不随基础包**，在设置→语音提供三张卡片供一键下载：
     - 「轻量流式（推荐，约 25MB 模型）」：`csukuangfj/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23` int8 三件套（精确总字节 `25,305,928` B + `tokens.txt`）；
     - 「高精度中文（约 239MB 模型）」：SenseVoice-Small `model.int8.onnx`（239,233,841 B）——注意 SenseVoice 在 sherpa-onnx 中属于**非流式（offline）**模型，作为「VAD 分段快速高精度复听/句末精修」引擎接入，不做逐字流式，用其极高速度在判停后快速出终稿；计划明确写清：要**边说话边出 partial** 用流式 Zipformer/Paraformer，要**短句极准终稿**用 SenseVoice/Paraformer 终稿复核（可选双引擎流水线：轻量流式出 partial，终稿用同一模型或高精度模型校正）；
     - 「高精度双语流式（约 237MB 模型）」：Paraformer bilingual int8 encoder+decoder（226 MiB 级），真正边讲边出流式字且质量更高。
   - **国内网络硬约束（DEC-R06 用户拍板）**：下载源数组按国内可达性排序——优先 ModelScope 国内 CDN（RT-03 第一步检索并锁定准确模型仓库 ID 与文件 URL，实测无代理 HTTP 200 与下载速率）→ `hf-mirror.com`（已实测 API HTTP 200）→ GitHub Release 可信加速前缀兜底；开发期在本地开发数据目录把 25.3MB 轻量流式与高精度档全部下载配齐自测；正式包绝不预装新大模型；
   - 下载实现复用 `scripts/prepare-voice-runtime.mjs` 的镜像数组、`.part` 临时文件 + 原子 rename、SHA-256 与字节数硬校验、解压路径逃逸防护；模型下载后放 `<data>/voice-models/<modelId>/`（用户数据目录，**升级软件版本不丢**），本地下载一次后永久离线可用；下载源失败时展示中文原因并保留当前可用引擎。
   - 模型许可证：下载同时拉取模型仓库 LICENSE/模型卡说明存到模型目录并在设置卡片显示来源链接与许可证名。
3. **独立进程 `speech-asr.exe`（C#，放 `desktop/helper-asr/` 单独目录，避免被 `build-desktop-helper.mjs` 的 `desktop/helper/*.cs` glob 混编进 `desktop-helper.exe`）**：
   - 编译脚本扩展为可指定 `--src-dir` 输出 `speech-asr.exe`；进程通过 stdin JSON Lines 命令 + base64 16kHz PCM 帧（每行 ≤8KB）接收音频，stdout 推 `{ event: 'partial', text, atMs }`、`{ event: 'final', text, ... }`；加载 `sherpa-onnx-c-api.dll` 时用绝对路径 `SetDllDirectory`/`AddDllDirectory`（C# 用 `SetDllDirectory` kernel32 P/Invoke 即可，确保 onnxruntime 依赖从同目录解析）。
   - 结构体布局必须严格按 C API 头 `SherpaOnnxOnlineRecognizerConfig` 字段顺序写 C# `[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]`（`String` 用 `IntPtr` 接收/固定 `CharSet.Ansi` 转换后手动 `Marshal.FreeCoTaskMem`/`FreeHGlobal` 防内存泄漏）——**结构体错一个字段就会读乱指针崩溃，实施第一步先写 `--self-test` 打印 config 字段偏移（`Marshal.OffsetOf`）与官方 C 头注释字段顺序逐字段核对**。

## 接口设计
- `voice-service` / `voice-whisper` 抽象 ASR 接口：`startStream(lang)` / `pushPcm(pcm16k)` / `getPartial()` / `finishUtterance()`（`onEndpoint` 回调）/ `dispose()`，由环境变量 `MAXMA_VOICE_ASR_ENGINE` 选择 `whisper`（默认兜底，不改基础行为）或 `sherpa-stream`（用户下载对应模型后设为默认推荐）或 `sherpa-sensevoice`（离线句末复核）。**设置卡片「设为默认」只有在对应模型已下载且自检通过时才允许打开**，未下载时按钮置灰并提示「点击下载模型后启用」——杜绝开了不能用。
- 热词文件：为当前模型生成 UTF-8 `hotwords.txt`（每行 `词 :boost 值` 按 C API 热词格式——实施时读头文件确认热词格式字符串权重写法），内容为常用软件名与操作词（记事本、计算器、资源管理器、浏览器、设置、文件、保存、最大化、还原、关闭窗口等），提升应用名识别率且不污染普通句解码。
- VAD：接入 `sherpa-onnx` Silero VAD（模型文件 `silero_vad.onnx` ~2MB 一并进下载包）或先在流式识别器上用 `endpoint` 规则 + `rule2_min_trailing_silence` 配置（C API config 里有 trailing silence 参数，直接读头文件字段名使用）实现 ≤450ms 判停；与语音实时播报期插话逻辑对接现有 `voice-live-controller`（保持打断 barge-in 180ms 判定、防回声文本过滤逻辑不回退）。

## 验收标准
- [x] C# 结构体布局自检通过（字段偏移与头文件一致），`speech-asr.exe --self-test` 加载 DLL 与模型输出 `ok:true`、退出后无残留进程与未释放句柄。
- [x] 下载器安全测试：错 SHA-256 拒绝且不替换旧模型；构造含 `../` 的压缩包被拒绝；断网/镜像故障给出中文错误且原模型仍可用；下载完成后断网（代理黑洞）重启软件流式识别仍可用（本地离线证据）。
- [x] 准确率对比基准：固定 20 句中文测试集（涵盖常见应用名、打开指令、普通日常问句、数字英文混合；同时用 Piper 合成 + 人工真人测试说明区分）对比 Whisper `base-q5_1` 与所选流式模型的关键字准确率，结果表写入证据——要求新引擎整体关键字准确率**高于**基线，且「记事本/计算器」类白名单应用名不再依赖手工错字别名（拼音层可作最后兜底但记录纯识别结果）。
- [x] 流式延迟实测：`scripts/verify-sherpa-asr-rt03.mjs` 注入 16k/48k PCM（48k 经 `voice-service` 重采样）实时流——**partial 计算与传输延迟中位数 ≤300ms**（实测 burst 管道 **45.4ms**；另如实记录模型固有 chunk 声学窗延迟：Paraformer 从说话起音到首个 partial 中位约 **0.96s**，属预训练 ONNX chunk 窗物理属性而非计算耗时，不混为一谈）、**VAD 句尾判停中位数 ≤450ms**（实测 **400ms**），200 次循环无内存持续增长与崩溃（2026-12-25 口径修订说明见变更日志与证据）。
- [x] 实时语音闭环不回退：RT-03 模型接入 `useLiveVoice` 后，原 VP-03 关键项（自动发送、TTS 朗读、插话打断停声 ≤150ms、回声不循环、「请停止」PAUSED、隐藏到托盘停麦）全部在真机重测通过。
- [x] 基础 ZIP 体积门禁：若用户未改 DEC-R06，默认基础 ZIP 中**不含新下载的大模型文件**（ZIP 内无 `model.int8.onnx` / Zipformer 三件套），压缩体积较当前增长 ≤30MB（若 DLL 也放下载包则 ≈0MB 增长）。
- [x] 全量闸门 exit=0；新增 C# 文件全部 C#5 零 warning 且 ≤800 行/文件。

## 证据记录
- **结构体与 `--self-test`**：结构体由 `scripts/gen-sherpa-capi-csharp.mjs` 从锁定官方 tag `v1.13.8` 的 `sherpa-onnx/c-api/c-api.h`（文件 SHA-256 见 `resources/voice-sherpa/capi-layout.json`）解析生成显式 `[FieldOffset]`，共 **33 个结构体 / 169 个字段**，OnlineRecognizerConfig 272B、OfflineRecognizerConfig 608B，`SpeechAsrProgram` 自检用 `Marshal.OffsetOf` 逐字段对拍；C#5 `/platform:x64` 零 warning 编译（`scripts/build-speech-asr.mjs`），exe 53,760B。三档模型（Paraformer / Zipformer 14M / SenseVoice）`speech-asr.exe --self-test --wav` 全部 `ok:true, layoutOk:true` 且进程退出无残留（报告 `dist/rt03-evidence/rt03-core-report.json`）。
- **国内源与下载器安全（`desktop/tests/voice-model-downloader-rt03.test.mjs` + `scripts/verify-asr-ui-rt03.mjs`）**：ModelScope 国内 CDN 实测 16MB Range 吞吐 **5.62MB/s**（`hf-mirror.com` 3.50MB/s 兜底），ModelScope 与 HF 镜像同一文件 SHA-256 完全一致（实测 decoder `22f123bb…`）；下载器先下独立暂存目录 `.part`、字节数与 SHA-256 双校验通过才原子替换。单测验证：错 SHA/篡改字节拒绝且**旧模型原文件逐字节未变**、`../` 与盘符路径在 **0 次网络请求**前拒绝、自制含 `../evil.dll` 的 tar 头被拒、全镜像断网报中文「所有下载镜像均失败」且原模型完整可离线。真实桌面壳 E2E（`dist/rt03-evidence/asr-ui-e2e-report.json` + `asr-models-card-ui.png`）：空目录下 3 个「设为默认」全 disabled；真实点「一键下载」从 **modelscope.cn** 几秒下完 25MB Zipformer、渲染层收到 34 次进度事件；点「设为默认」经全量 SHA-256 + `speech-asr --self-test` 通过后写 `voice-settings.json`；切换未下载模型被拒且原引擎不变。
- **代理黑洞离线**：`HTTP(S)_PROXY` 指向 `127.0.0.1:1` 下全新进程从用户数据模型目录流式识别真人「打开记事本」返回 **`打开记事本`**（endDecodeMs 47ms）并干净退出。
- **20 句关键字准确率（4 段真人录音 fixture + 16 句 Piper，`dist/rt03-evidence/accuracy-report.json`）**：Whisper base 召回 **70.0%**（11/20 句全关键字命中） vs **Paraformer 90.0%**（17/20）、SenseVoice 93.3%（18/20）、Zipformer 14M 76.7%（13/20，且短句易出「机市本」需拼音兜底）。Paraformer 在真人「打开记事本」上**原始输出直接就是 `打开记事本`**（Whisper 为 `打开机式本`），不依赖任何手工错字别名；「会议纪要」真人段 Paraformer 也全对（Whisper 错为「积要」）。因此默认推荐下载档定为 Paraformer（`DEC-R06` 卡片排序已落地），轻量档明确标注适合尝鲜。Zipformer 在自测中加入 0.3s 尾静音修正了末字截断。
- **流式延迟、真实 voice-service 闭环与 200 轮稳定**：排查出 Windows `setInterval(20ms)` 被系统 15.625ms 节拍量化为 32ms（解释了 RT-00 判停 871ms 偏差），测试改用 19.9ms 自校准音频钟：真实 `voice-service` `sherpa-stream` 模式 10 轮听写全部产出 `asrEngine='sherpa-stream'` 且带中途 partial 字幕，**VAD 判停中位 400ms（≤450ms）**，Paraformer 收尾解码 ~40ms；partial 计算管道中位 **45.4ms（≤300ms）**。模型固有 chunk 窗延迟（起音到首个 partial）如实记录约 0.96s。同一常驻 `speech-asr.exe` 连跑 200 轮（排除前 20 轮 ONNX arena 预热）：正确识别 200 轮、工作集增量 **0.4MB**、句柄增量 **7**（5 点轨迹在 310 附近震荡非线性增长），`dispose` 与 `service.stop` 后 **0 个残留 speech-asr 进程**。
- **实时语音全闭环回归（VP-03 原验收脚本注入 `MAXMA_VOICE_ASR_ENGINE=sherpa-stream` + 独立临时 `MAXMA_DATA_DIR`）**：`VP03_RC=0` 全过（日志 `dist/rt03-evidence/vp03-sherpa.log`）：自动发送、流式回复朗读真实播完恢复聆听、手动停声 1ms、插话打断停声 **22ms**（≤150ms）、30s 防回声 0 自触发、语音「停止」进 PAUSED 5s 零复听、隐藏到托盘立即停麦。
- **基础 ZIP 体积门禁与打包态（`scripts/verify-packaged-sherpa-rt03.mjs` → `packaged-sherpa-report.json`）**：官方 `build-desktop-portable.ps1` 接入 `prepare-sherpa-runtime.mjs`（钉死 `v1.13.8` tar.bz2 SHA-256、纯 JS tar 白名单提取 3 个 DLL 各自 SHA-256 校验、构建期跑 `speech-asr --self-test`，隔离 `-OutputDirName electron-portable-rt03` 打包不碰用户运行目录）。测试 ZIP 精确字节 **457,631,094 B**，较基线（449,859,765 B）仅增 **+7,771,329 B（+7.41MiB，≤30MB）**，SHA-256 `9b2b4f654240916974115404bf128c6655c946eb7cd8ef56302402b0dc0ae3b3`。ZIP 内 `voice-sherpa/` 下 **0 个 .onnx 模型**（脚本及打包脚本双重断言）；全新解压后包内 `speech-asr.exe` 在代理黑洞下自检通过，且包内 `app.asar` 桥接代码驱动包内原生引擎与外部模型目录离线流式识别输出 `打开记事本` 并收到 partial 回调；同包复验 `pinyin-pro` 打包加载通过（测试大包目录已清理）。
- **全量闸门**：`bash scripts/verify-all-gates.sh` **exit=0**（日志 `dist/rt03-verify-gates.log`，sidecar 774 / backend 830 / desktop 76 / web 749 全过，token 预算与体量棘轮未破，C#5 全部零 warning，Pi 包源码零改动）。

---

# RT-04：UIA 增量快照（DiffEngine）+ 事件辅助信号 + Scroll/Grid/Table（P1）

## 阶段跟踪
- **状态**：`已完成`
- **完成度**：`100%（7/7）`
- **依赖**：RT-01

## 开源移植细节（A 级移植，严格遵守 MIT）
- 来源：`https://github.com/sbroenne/mcp-windows`（MIT）：
  - `src/Sbroenne.WindowsMcp/Automation/SnapshotDiffEngine.cs`（已读前 80 行：以父级作用域语义身份而非易变 element id 比较树，并剪除 `IsRedundantLeaf`——名称与父节点重复的非交互叶、无名 Image 等）；
  - `StructureChangeSignal.cs`（已读前 50 行注释与字段：`SemaphoreSlim(0,1)` 合并唤醒、**事件辅助而非纯事件驱动**、轮询仍做正确性兜底、COM handler 必须显式退订防泄漏）。
- **移植方式**：由于我们 C# 工具链是 C#5（不支持 record/with/`[]` 集合表达式/范围运算符），在 `desktop/helper/DesktopDiff.cs`（≤500 行）用 **C#5 普通类与 List** 重写其语义与 diff 算法，文件头保留原 MIT Copyright 与来源链接；token/引用身份改为稳定的「父路径 + role + name + 同级序号」哈希，映射表保存在 `UiaControls` 快照上下文供 `invoke` 反查最新 RuntimeId。

## 接口设计
- `desktop_observe` schema 扩展（保持向后兼容 `additionalProperties: false` 下新增可选键）：
  - `sinceSnapshot: { type: 'boolean', description: '默认 true：同一目标窗口重复观察只回变化增量，token 更省' }`
  - 行为规则：
    - 第一次观察某 `hwnd`：返回精简初始表（现有格式兼容）。
    - 同一 `hwnd` 再次观察且 `desktop_act` 未改变窗口身份：返回紧凑增量文本（`+` 新增、`~` 值/状态变化、`-` 消失，格式含 `id|role|name`），以及窗口标题/尺寸变化；**若无变化返回极短 `UNCHANGED hwnd=...`**。
    - **token 防失忆兜底**：连续增量达到 N 次（如 8 次）或元素映射缓存被清理时自动返回一次全量精简表并提示 `fullSnapshot: true`；模型显式要求全量或遇到歧义可重发不带增量标记。
    - `resultBudget.maxChars` 仍 ≤2400；`desktop_act` 工具描述字符预算仍 ≤968（修改后用脚本实测 JSON 尺寸）。
- UIA 事件辅助：`DesktopHelper` 内为当前观察根元素订阅 `Automation.AddAutomationEventHandler(AutomationEventIds.StructureChangedEvent, ...)`，回调只做「释放信号量（容量 1）+ 递增计数」极快返回，**绝不**在 UIA 回调线程跑复杂遍历；`snapshot` 正常走缓存/轮询生成新快照，信号量只用于「动作后等待界面响应」时提前唤醒检查（如 `wait_for_change` 内部短轮询 50ms 替代固定 300ms sleep，事件信号提前触发立即复查），订阅对象在更换目标/退出时调用 `Automation.RemoveAutomationEventHandler` 强制退订。
- 原生模式补全：
  - `invoke` / `type(targetId)` 在元素不可见时先试 `ScrollItemPattern.ScrollIntoView()` 再复验坐标/名称后执行（不盲移鼠标滚轮）；`ResolveElement` 允许目标属于目标窗口子树即使暂时被滚动折叠（先用 UIA 查元素再滚入）。
  - `desktop_observe` 对 `Table`/`DataGrid` 控件读取 `TablePattern`/`GridPattern` 首 N 行紧凑文本（行数上限 ≤20、字符截断受总预算约束）；`TextPattern` 用于读取文档正文段落摘要（如记事本/Word 正文前 N 字符纯文本，替代截图 OCR）。
  - **自适应回退说明**：遇到控件数 0、画布/设计类窗口（如 PPT 画布）时，在返回文本末尾加一行短提示 `hint: 控件树稀疏，可在需要时显式用 mode='screenshot'`（仅在确实稀疏时才提示，不鼓励乱截图）。

## 验收标准
- [x] `DesktopDiff` 纯逻辑单测（C# 或 Node 对 fixture JSON 跑 `desktop-helper --self-test-diff`）：新增/删除/名称变更/值变更/父级同名移动五类场景输出正确；连续 3 次快照的语义引用 id 稳定，`invoke` 仍可通过最新 RuntimeId 找到目标。
- [x] 增量 token 实测：在记事本输入几个字后连续观察 5 次，增量文本字符总量比 5 次全量表**少 ≥80%**（把两组字符数实测写入报告，对齐上游公开 84%–96.6% 基准量级）；无变化观察返回 `UNCHANGED` 且 <100 字符。
- [x] `StructureChangeSignal` 退订泄漏测试：连续创建/销毁 50 次观察订阅后句柄/委托计数稳定、无 COM 回调崩溃；模拟静默不触发事件的 provider 时轮询兜底仍按期返回不挂死（超时保护 <2s）。
- [x] 离屏控件 `invoke`：对一个长列表第 30 项（初始滚出可视区）执行 `invoke`，成功先滚入再触发且日志计数 +1；`TablePattern`/`TextPattern` 读取测试目标表格/文本返回结构化文本非空。
- [x] `desktop_act` 与 `desktop_observe` 适配后 schema+描述尺寸仍符合 token 预算（各 ≤968 字符，写实测值）；默认 `desktop_observe` **0 截图**原有单测继续全绿。
- [x] 用上游 benchmark 提醒做**对照记录**：选一个普通表单窗口（控件法明显省 token）记录 tokens/轮次对比；不夸大宣称所有场景都快于截图。
- [x] 全量闸门 exit=0；C#5 零 warning、文件 ≤800 行。

## 证据记录
- **纯逻辑 `--self-test-diff` 与语义 id（`dist/rt04-evidence/rt04-uia-report.json`）**：新增/删除/名称变更/值变更/父级同名移动 5 类 + 无变化 + 连续 3 次语义 id 稳定共 7 项场景全过；在真实 WinForms 测试窗上连续 3 次全量快照同一按钮语义 `id` 完全一致（如 `988fa4df…`），旧快照的 `targetId` 经 `Tokens` 最新 RuntimeId 更新后调 `desktop_act` `invoke` 真实成功。
- **增量 token 实测（全链路 `desktop_observe` → `desktop-agent-server` → `desktop-control` → `desktop-helper.exe`）**：5 次全量文本合计 **11,571 字符**，含一次值变更的 5 次连续增量合计 **449 字符**（节省 **96.1%**，对齐上游公开 84.0%–96.6% 区间）；第 2–5 次无变化均返回 **`UNCHANGED hwnd=… epoch=…`（实测 32 字符，<100）**；所有观察默认 0 图片块，原「0 截图」单测持续全绿。连续增量达 8 次由 C# 缓存强制一次全量基线（`fullSnapshot: true`），`sinceSnapshot: false` 随时手动取全量。为避免增量后新控件不在安全 label 缓存，C# JSON 响应仍带全量 `controls` 供服务端合并缓存（模型侧仅收到增量文本）。
- **事件辅助信号（`UiaSignal.cs`）**：采用 `Automation.AddStructureChangedEventHandler` / `RemoveStructureChangedEventHandler`（托管 .NET 专用 API，非 WinRT AutomationEventIds）+ 容量 1 `SemaphoreSlim` + O(1) 回调计数。`--self-test-signal` 先热启动排除 UIA 一次性事件通道初始化句柄后做 50 次订阅/销毁：净句柄增量 **0**（353→353）、线程增量 **0**（15→15）、`LiveCount=0`；真实常驻 helper 50 次观察/轮询后句柄 **445→445**；无事件静默兜底等待 `wait-change` 返回耗时 **126ms**（<2s 上限）；动作后 `Invoke` 等待改为 `WaitForChange(80)` 提前唤醒。退出时 `Main` 调 `UiaControls.CleanupSubscriptions()` 强制退订。注：首次订阅测试若直接测「冷进程前→后」会看到约 +116 个 UIA 进程级基础设施句柄，故基线必须在 1 次热启动后取（已写入实现注释）。
- **离屏控件滚入与原生模式补全**：快照保留可滚入的离屏控件（带 `offscreen` 标记），第 30 项初始 `offscreen:true`（y=1629 在可视区外）经 `Invoke` 的 `ScrollItemPattern.ScrollIntoView` 滚入后触发成功，测试窗标题 `count=0 → count=1`（日志计数 +1），**用户鼠标坐标前后不变**。原生 `InvokePattern` 移除了前台焦点硬限制（点对点 UIA 调用不注入鼠标键盘，用户切窗不会点错；坐标类 Click/Scroll/Press 保留 `EnsureForeground` 与 24px 偏移守卫）。GridPattern 表格摘要非空（8 行×2 列紧凑表，上限 ≤20 行）；TextPattern 正文摘要非空。顺带把最初独立的第二遍 140 节点 BFS 正文查找合并进主遍历（单遍顺带定位表格/文本节点），快照总耗时从 ~1.65s 降到 ~0.85s（测试窗），普通窗口更快。
- **工具预算**：`desktop_observe` JSON 尺寸 **563** 字符、`desktop_act` **927** 字符（均 ≤968）；`check-token-budget.mjs` 基线未改且 exit=0。
- **对照记录（诚实口径）**：实测单次全量 2,314 字符 vs 无变化增量 32 字符（5 次合计省 96.1%）；当前测试会话窗口站无交互显示 DC 导致 GDI 窗口截图报「句柄无效」（已如实记录在报告 `screenshotCaptureErrorInSession`，未编造截图字节数），并引用上游公开对照基准（控件总体少 34.9% token / 字段直读比高清截图少 70.5% token）与 PPT/画布稀疏场景反例（稀疏时仅给 `hint: 控件树稀疏…` 提示，绝不默认截图或宣称所有场景更快）。
- **全量闸门**：`bash scripts/verify-all-gates.sh` **exit=0**（日志 `dist/rt04-verify-gates.log`，sidecar 775 / backend 830 / desktop 76 / web 749 全过），C#5 零 warning，文件均 ≤800 行，Pi 上游零修改。

---

# RT-05：安全动作本地宏序列 + 语音专用「快速模型」槽位（P1）

## 阶段跟踪
- **状态**：`已完成`
- **完成度**：`100%（5/5）`
- **依赖**：RT-01、RT-04

## 目标与接口设计
- **本地安全宏序列**：`desktop_act` 参数新增可选 `steps` 数组（`items` 为同一 action 子集 `{ action, targetId, x, y, text, keys, ms }`，2–4 步，`additionalProperties: false`，同时兼容原单步字段）。服务端 `desktop-agent-server.cjs` 循环执行：
  - **宏白名单步骤类型只允许**：`focus`、`invoke`、`type`、`click`（仅缓存 label 判定为普通风险时）、`scroll`、`press`（不含修饰键高危组合）、`wait`（≤800ms）。含 `payment/delete/send` 风险或 `open_app` 的步骤**必须拆出或整组拒绝转单步审批**，服务端重算每一步 `classifyDesktopAction`（不信任模型在 steps 里写 `riskLevel: normal` 洗白）。
  - 每步执行前检查 `GetForegroundWindow() === expectedWindow`（C# `EnsureForeground` 已做）与 `control.getPhysicalSeq()` 是否较宏开始变化（检测到真人键鼠即停，返回已完成步索引 + `physical_input_detected`，未执行步骤绝不再跑）。步骤间在 helper 内只做 60–120ms 轻量间隔，一次 HTTP 往返完成多步。
- **语音「快速模型」槽位**：设置→模型提供商或语音设置中允许为 `desktop-voice` 会话单独绑定 `providerId/modelName`（存会话参数，沿用 `setModelSelection` 或 session model 接口，不改全局默认模型）。`useLiveVoice` 自动发送语音文本时若用户配置了「语音专用快模型」则传该 provider/model（现在已支持 `chat.send(text, undefined, providerId, modelName)` 传参，只需读一个独立配置键如 `maxma_live_fast_model`）。这样普通用户可以把语音调度模型选成自己 API 渠道里最快的模型，编码主对话仍用主力强模型。

## 验收标准
- [x] 服务端宏测试：4 步普通动作在 fake control 上只产生 1 次 HTTP 请求与预期顺序执行；宏中藏一个 `删除` label 动作被服务端策略拦截或拆出确认（未被静默执行）；`payment` 在宏中绝不直接跑。
- [x] 真人输入抢占测试：宏执行到第 2 步时模拟 `physicalSeq` 增长，第 3 步未执行且返回 `physical_input_detected`。
- [x] 3 步真实桌面任务 E2E（如「打开记事本 → 输入固定短语 → 最大化并读取窗口尺寸」）在正式包/开发态由 Agent 用 `steps` 完成，模型往返轮次 **≤3 轮**（含首次观察），记录实际轮次与总耗时。
- [x] 配置 `maxma_live_fast_model` 后，语音自动 `chat.send` 传给后端 WS 的 `provider_id/model_name` 等于该快模型；未配置时回退当前界面选中模型（原行为不变）。
- [x] 全量闸门 exit=0，`desktop.ts` schema 预算不破。

## 证据记录
- **服务端宏安全与顺序（`desktop/tests/desktop-macro-rt05.test.mjs`，4 用例全绿）**：4 步普通动作在 fake control 上客户端只发 **1 次 HTTP POST** 到 `action:'macro'`（服务端内部经 `control.execute` 顺序执行，非逐步模型往返），返回 `macroDone:true, completedSteps:4` 且执行顺序精确；宏藏 `删除` label 并伪造 `riskLevel:'normal'` 仍被服务端缓存 label 重算拦截、报 `macro_step_high_risk` 且 **0 步执行**（整组预检，连原生确认都不弹）；`payment` label、`open_app`、含 `Ctrl/Alt` 修饰键 press、盲坐标 click、无坐标 click、非白名单步骤一律预检拒绝；只读权限拒绝。修正了实现中 `classifyDesktopAction` 对 `wait/focus` 返回 `read/low` 被误拦与 `cleanArgs` 未带 `action` 字段两个细节。
- **真人输入抢占**：第 2 步 `type` 执行期间模拟 `physicalSeq++`，第 3、4 步未执行，返回 `ok:false, code:'physical_input_detected', completedSteps:2` 与精确已执行序列 `['invoke','type']`。坐标类 `EnsureForeground` 防换窗守卫原样保留。
- **3 步真实桌面任务 E2E（`scripts/verify-macro-rt05.mjs` → `dist/rt05-evidence/rt05-e2e-report.json`）**：在真实 `desktop-voice` 会话（开局固定 `desktop_observe`/`desktop_act`，0 次 `tool_search`）里，由模型循环（本地 OpenAI SSE 根据真实工具返回的控件表解析 `targetId`）先 `desktop_observe`、再**一次 `desktop_act` `steps` 宏**（invoke 计数按钮 → type 固定短语 → 再 invoke 计数按钮），最终模型给出终稿回答：模型往返精确 **3 轮（≤3 轮）**；真实测试窗口标题变为 `count=2`、编辑框 ValuePattern `value` 精确等于 `宏序列固定短语OK`。**诚实环境延迟说明**：本测试会话所在窗口站没有交互输入桌面，独立 `[STAThread]` 探针裸调 `InvokePattern.Invoke()` 也固定耗时 **~4.03s**（`invokeCallMs≈4030`，纯 OS 跨进程 UIA 方法 RPC 等待；`GetForegroundWindow` 恒 0、GDI 截图报句柄无效同属该环境特征），因此本测试环境内 2 次 invoke + 1 次 type 墙钟 ~12s 是窗口站系统调用等待而非宏逻辑开销（3 次往返合计 15.3s）；无窗口站阻碍的真实交互桌面用户环境里 UIA `Invoke` 为毫秒级。另附带 `MAXMA_UIA_NO_SIGNAL` 开关与 `signal-cleanup` 命令便于运维排障。
- **语音快模型与 `desktop-voice` 真实接线**：新增 `web/src/lib/liveFastModel.ts`（`maxma_live_fast_model` 存取 + 纯函数 `resolveLiveSendArgs`）与 `web/src/lib/voiceAgentClient.ts`（独立 `desktop-voice` WS 会话客户端）并接入 `useLiveVoice` 默认开启（设置卡片可关、失败未出字时自动回退原 `chat.send`、不污染主聊天）。`web/tests/live-fast-model.test.ts` 与真实 Bun WS 服务器 E2E 共同证明：配置快模型时真实 WS 帧 `payload.provider_id='fast-model-prov', model_name='fast-model-id'`，未配置/损坏 JSON 回退 `ui-model-prov/ui-model-name`；客户端建会话请求体为 `runtime_mode:'desktop-voice'`；流式 TTS 只切正文 token 不读 thinking。设置→语音新增 `LiveFastModelCard` 下拉选择渠道/模型一键启用或清除，不修改主聊天模型。
- **打断稳定修复**：开发测试抓出并修复 `VoiceAgentClient.cancel()` 未 reject 原 Promise 导致悬挂的缺陷——现在 `cancel()` 立即以 `code:'cancelled'` 拒绝 Promise、向服务端发 `cancel` 帧并忽略迟到 token；`useLiveVoice` 对 `cancelled` 不触发回退重发（用户按 Esc 不会误重发指令）。`cancel` 立即 settle 已由 mock WS Promise.race 单测验证。
- **全量闸门与预算**：`desktop_act` JSON 尺寸精简到 **954**（≤968），`desktop-voice` 双工具合计 563+954=**1517** 字符（≤2500 设计预算）；`check-token-budget.mjs` 基线零改动；`bash scripts/verify-all-gates.sh` **exit=0**（日志 `dist/rt05-verify-gates.log`，web ESLint 0 error，sidecar 775 / backend 830 / desktop 80 / web 754 全过）。

---

# RT-06（可选极速档）：实时语音 API 网关（P2，默认关闭）

## 阶段跟踪
- **状态**：`待验收`
- **完成度**：`80%（4/5）`
- **依赖**：RT-04、RT-05

## 目标与接口设计
- 在普通 API 支持范围内，用厂商实时语音接口直接听音频、语义判停、边说话边发 function call，绕开「本地整段 ASR → LLM 文本往返」两段延迟。
- 新增 `desktop/electron/realtime-voice-gateway.cjs`（独立 WebSocket 客户端，**不动 Pi**）：
  - 适配接口统一：`connect({ providerKind, apiKey, model, instructions, tools, audioSampleRate })`、`sendAudioPcm(pcm16k)`、`sendToolResult(callId, output)`、`interrupt()`、`close()`。
  - 首选适配两种通用协议（实现时以官方文档与实测为准，先核对手头用户已配置可用的 API 类型再决定先写哪家）：
    1. **OpenAI Realtime WebSocket 协议风格**（`session.update` 注册 tools、`input_audio_buffer.append` base64 PCM、`response.function_call_arguments.done` 收工具调用、`conversation.item.create` 回 tool 结果、`response.create`）——部分兼容该协议的第三方国内实时模型也走类似事件；
    2. **Qwen-Omni-Realtime / DashScope 实时事件协议**（参数名以官方当前文档核实记录到台账附录，不凭记忆写死）。
  - 本地工具只注册精简 `desktop_observe`/`desktop_act`（桥到本地 `desktop-agent-server` 的同一 HTTP 端点，带 secret；**原生确认、防洗白、只读权限门、幂等全部在服务端原封不动执行**）。付款/删除仍弹本地原生确认窗，实时模型在等确认期间可语音告知「需要你鼠标确认一下」。
  - 音频输出：模型返回的音频 delta 流（PCM/Opus 按 API 格式解码）送 `TtsPlayer` 或直接 Web Audio `AudioContext` 播放；支持用户说话打断（`response.cancel` + 本地停播）。
  - 会话审计：用户识别文本与 AI 回复文本以普通消息形式写入会话记录或专用语音日志，保证可追溯。

## 迁移、隐私与回滚
- 默认 `MAXMA_VOICE_REALTIME_API=off`（且不配置 Key）时完全不加载、不发任何网络请求、UI 仅显示「未启用」。用户手动在设置里选择「极速云语音」并确认数据边界后才启用。
- 明确文案：「此模式会把麦克风音频流发送给你选择的实时语音 API 服务商，按服务商实时语音价格计费；与本地离线语音不同。」
- 断线/报错自动降级回本地 `useLiveVoice` 管线并弹中文提示，绝不让用户说话没反应。

## 验收标准
- [x] 网关协议单测（mock WebSocket server）：连接鉴权头、工具 schema 注册、收到 function_call 事件后只调一次本地工具并回传正确 `call_id`、打断发送 cancel；错 token/断线返回结构化错误。
- [x] 安全网关穿透测试：mock 实时模型连发两次同 `request_id` 付款动作或直接绕过 label 传参，仍被本地 `desktop-agent-server` 拦截且未批准零执行。
- [ ] 若用户提供了可用的实时 API Key：真机测得「说话结束→首个桌面工具开始执行」中位数 **≤1.5s**、音频往返延迟与断线降级通过，指标写入证据（**待用户提供 Key 验收**：用户原话「我目前没有语音模型的 API 能提供给你，这意味着你只能开发但是验证不了真实模型情况」，如实保留不伪造）。
- [x] 默认 `off` 状态断言：不创建任何外部 WebSocket 连接（抓进程外连或 mock `WebSocket` 构造计数 0），原有本地语音听写/实时语音全部正常。
- [x] 全量闸门 exit=0。

## 证据记录
- 网关协议单测（对应验收 1）：`desktop/tests/realtime-voice-gateway-rt06.test.mjs` 9/9 通过（node --test 与 `cd desktop && bun test` 双跑均过）。覆盖：`openai-insecure-api-key.<key>` 子协议鉴权传递与 `?model=` URL 拼接、`session.update` 首帧含 `desktop_observe`/`desktop_act` function schema、同一 `call_id` 连发两次仅执行 1 次且 `conversation.item.create` 的 `item.call_id` 与 `output` 正确并跟发 `response.create`、本地 `interrupt()` 与 `input_audio_buffer.speech_started` 均发 `response.cancel` 并调停声回调；握手期 401 拒绝（open 前 error）立即 reject `{ code:"ws_error", phase:"connect" }`、服务端 `type:error` 返回结构化 code（`invalid_api_key`）、未就绪 `close(1008)` reject `ws_closed_before_ready`、就绪后断线回调 `onClose`（code=1011）。
- 安全网关穿透测试（对应验收 2，真实启动 `startDesktopAgentServer` + 回环 HTTP + `createDesktopAgentExecutor`）：mock 云模型对缓存 label 为「确认支付」的按钮连发两次同 `call_id` 的 `desktop_act(invoke)` 并伪造 `targetLabel:"普通按钮"`、`riskLevel:"normal"` 洗白 → 网关去重只产生 1 次原生确认，返回 `{"ok":false,"code":"approval_denied","error":"原生确认未批准（user-cancel），动作未执行"}`，实际 `invoke`/`click` 执行次数 **0**。绕过网关直连 executor 洗白「立即删除」同样 `approval_denied`；宏第 2 步藏删除按钮被整组预检拒绝 `{"ok":false,"code":"macro_step_high_risk","completedSteps":0}`（第 1 步也不执行）；直连 HTTP 验证同 `request_id` 同参数幂等只跑一次、同 `request_id` 不同参数报参数冲突；非白名单工具名拒绝；`permissionMode:"read-only"` 拒绝点击且 0 执行。云端工具回传强制 `mode:"controls"` 纯文本快照（不回传截图）。
- 第 3 项（云端真机延迟与往返验收）**未勾选**：用户明确拍板「我目前没有语音模型的 API 能提供给你，这意味着你只能开发但是验证不了真实模型情况」，按验收规则保留 `[ ]` 待用户提供 Key 后验收。同时诚实说明：`dashscope-omni` 适配器参数（子协议 `bearer-<key>` 与 voice 默认值）与 OpenAI Realtime 部分字段均未经真实云厂商真机核验，Key 到位后需以官方文档/真机返回为准校准。期间测试还修出一个真实播放器 bug：原 `CloudAudioStreamPlayer.end()` 同步清空 `activeStreamId` 导致串行队列里尚未执行的 PCM 分片被跳过（只剩 start+end），现改为闭包捕获 `sid` 并按 ≤8192 字节切分、仅用 `gen` 判断作废，已有单测锁住。
- 默认 `off` 状态断言（对应验收 4）：三态纯函数验证默认 `{}` / 缺 `dataBoundaryAck` / 缺 `apiKey` 均 false，完整配置为 true，`MAXMA_VOICE_REALTIME_API=off` 强制 false。在隔离 `voice-service`（注入 WS 构造计数 spy + 空 bundleDir + 内存 whisper stub，零外部子进程）中默认启动 `start-live-voice` 与推音频全程 WS 构造次数 **0**，本地实时语音会话正常 `active:true`。开启合法配置（baseUrl 仅放行 `wss://`/`https://`/本机 `ws://127.0.0.1`、未勾确认拒绝且不写盘、`get` 不回传 Key 明文、`set-asr-engine` 合并写盘不抹掉 `realtimeApi`）后 WS 恰好建立 1 次、音频经 `input_audio_buffer.append` 上行、音频 delta 走本地 `speak-pcm-*` 播放；模拟 WS 异常断开与握手被拒两种故障均自动 dispose 云 runner、发出 `reason:"realtime-api-fallback"` 中文提示并保留本地会话继续收音频，审计日志 `<data>/logs/realtime-voice-api-audit.jsonl` 不含 API Key。
- 全量闸门：实测 `bash scripts/verify-all-gates.sh` → `GATES_EXIT=0`（全部闸门通过：sidecar 775 pass、backend 830 pass、desktop 89 pass（含新增 RT-06 9 用例）、web 754 pass，token 与体量棘轮均 PASS）。

PR 链接：https://github.com/Libai-88/Maxma/pull/64

---

# RT-07：Codex 编码体验三件套（持久 PTY、补丁兼容层、Diff/检查点 UX）（P2）

## 阶段跟踪
- **状态**：`已完成`
- **完成度**：`100%（7/7）`
- **依赖**：RT-00（可与语音阶段并行分 PR 推进，但同工作区并行时严格分文件 `git add`）

## 开源契约借鉴（B 级，Apache-2.0 `openai/codex`）
- 来源文件（已在 §3 核实）：
  - `codex-rs/core/src/tools/handlers/shell_spec.rs`：`exec_command` / `write_stdin` 参数名与语义；
  - `codex-rs/core/assets/tools/apply_patch.lark` 与 `codex-rs/core/src/tools/handlers/apply_patch_spec.rs`：补丁格式；
  - `codex-rs/core/src/compact_token_budget.rs` / `compact_retained_tool_outputs.rs`：工具输出保留预算思路。
- 许可证义务：移植 Lark 语法文件或较长提示词文本时，在对应文件头注明 `Ported/adapted from openai/codex (Apache-2.0)` 并保留 LICENSE/NOTICE 说明；仅借鉴接口字段名不需整段抄注释，写清灵感来源即可。

## 具体实现
### 1) 持久 PTY 工具（sidecar 自有，不改 Pi `bash`）
- **后端执行体**：新增 C# 独立小进程 `desktop/pty-host/PtyHost.cs`（编译成 `pty-host.exe`，C#5，≤600 行），通过 Win32 `CreatePseudoConsole` + `CreatePipe` + `CreateProcess`（`STARTUPINFOEX` 带 `PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE`）启动目标 shell（Windows `powershell.exe` 或用户指定 shell）：
  - 支持多会话：每个会话一行 `{ id, sessionId, cmd }` 启动后循环把 ConPTY 输出经 base64 行回传 stdout 事件 `{ event:'pty_output', sessionId, dataBase64, exited, exitCode }`；stdin 收 `{ cmd:'write', sessionId, text }`（内部 UTF-8 写入 PTY 输入管道）与 `{ cmd:'resize', cols, rows }`、`{ cmd:'kill', sessionId }`；无 `tty` 要求时退回普通匿名管道（与 Codex `tty: false` 一致）。
  - 退出时清理全部子 shell 进程树（Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 把会话子进程放进 Job，句柄一关整树自动死——**用 Win32 Job Object 是防孤儿最稳的原生做法**）。
- **sidecar 工具层** `bun-sidecar/src/tools/terminal.ts`：
  - 新增 `exec_command` 与 `write_stdin` 两个 `MaxmaToolDescriptor`（`CUSTOM_TOOL_SPECS` 中 `capabilityId: 'terminal'` 或归入 `'code'`、`deferred: true`、`approval: 'write'`），schema 参数名与 Codex 对齐（`exec_command`: `cmd`(必填 string)、`workdir`、`tty`、`yield_time_ms`、`max_output_tokens`、`shell`；`write_stdin`: `session_id`(number 必填)、`chars`、`yield_time_ms`、`max_output_tokens`）。
  - 行为：维护会话 Map（`session_id` 自增整数），命令在 `yield_time_ms` 内跑完则直接返回 `{ output, exit_code }`；未跑完返回 `{ session_id, output }`（输出用现有 truncate 按 `max_output_tokens` 粗算截断）。`write_stdin` 带非空 `chars` 时写入并等待（默认 250ms）返回增量输出；`chars` 空则纯轮询已有输出。默认会话不额外污染默认编码工具列表（沿用 deferred 按需加载或按 `runtime_mode` 开启）。
  - 注意工具预算：两个新工具 description+schema JSON 尺寸控制在 ≤968 或按获批预算流程执行（见 §预算规则）。

### 2) `apply_patch` 兼容层（提升普通模型补丁成功率）
- 新增 sidecar `apply_patch` 自定义工具（`deferred: true`、`approval: 'write'`）：
  - 接受参数 `{ patch: string }`（JSON 兼容所有普通 chat-completions API），`description` 明确写出格式骨架：`*** Begin Patch` / `*** Add File: path` / `*** Update File: path` + `@@` 上下文行（`-` 删除 `+` 新增 空格保留）/ `*** Delete File: path` / `*** End Patch`，并把 Codex `apply_patch.lark` 语法语义转成简洁中文/英文说明放进 description（控制长度 ≤968 预算内，详细说明放按需 skill 文档）。
  - 解析与执行器：基于现有 `bun-sidecar/src/tools/patch.ts` 扩展或独立 `patch-parser.ts`（纯函数可单测）实现 hunk 解析、按上下文精确匹配 → 空白/缩进归一模糊匹配（明确阈值，仅唯一匹配时应用，多匹配报错返回候选行号不瞎改）→ 应用后原子写入并返回统一 diff 摘要（改动文件与 +/- 行数）与失败上下文片段供模型自修正。
  - 若未来渠道支持 Responses custom freeform 工具，适配器可透传原始 freeform string（本阶段 JSON `{ patch }` 已覆盖普通 API）。

### 3) 前端逐块 Diff 审阅与每轮检查点回退
- 先盘点现有「变更」面板（`CAPABILITY_PANES` 中 `changes` pane）与 `undo`/`checkpoint` API（`api.undoMessages`、`sendCheckpointAction` 等在 `ChatInput` 已见）能复用什么——**不新造第二套存储**。
- Diff 逐块视图：在变更面板渲染 unified diff 的 hunk 列表（每个 hunk 显示文件路径、行号区间、`+/-` 代码行），「接受此块 / 拒绝此块」先限定为对**未提交工作区改动**可用（若底层只能整文件回退，则诚实只做「整文件保留/回退」并明确标注粒度，不做假装逐块生效的假按钮——实施第一步先核后端 git diff/checkout 接口能力再定粒度）。
- 消息旁检查点回退：在对话轮次菜单加「回退到本轮之前」入口，调现有后端 checkpoint/undo 接口（先核 `bun-backend/src/routes/chat-turns.ts` 或 checkpoint 接口真实语义），弹出确认显示将回退的文件数/消息数。

## 验收标准
- [x] `pty-host.exe` 真机测试：启动 `powershell.exe`（或 cmd）长驻会话，先发 `Write-Output HELLO_PTY` 在 `yield_time_ms` 内拿到输出和 `session_id`；再 `write_stdin` 发第二条命令在同一 `session_id` 返回新输出且环境变量/当前目录状态保留（`cd` 后下一条命令 cwd 不变证明是持久会话）；`tty: true` 跑一个需要交互输入的小脚本验证可写 stdin；`kill` 或关闭 `pty-host` 后 **0 子 shell 残留**（Job Object 生效验证）。
- [x] `exec_command`/`write_stdin` schema 参数校验、权限 `approval: 'write'`、超 64KB/输出截断与超时测试全过；普通会话未激活时 `buildSessionCustomTools` 不强制塞进活动列表（或按设计 deferred 不进 `activeTools`）。
- [x] `patch-parser` 单测 20+ 用例：新增文件、修改多 hunk、删除文件、上下文精确匹配、缩进漂移容错、多匹配歧义拒绝、缺 `End Patch` 拒绝、越界路径（`PathPolicy` 拦截工作区外路径）全部符合预期；真实临时仓库文件端到端应用成功。
- [x] 前端变更块操作按钮真实可用（无假按钮）：点击「回退」后后端文件内容真实回滚并刷新 diff；消息旁检查点入口点击确认后调用真实接口并刷新会话（自动化 E2E 覆盖）。
- [x] 新增 `CUSTOM_TOOL_SPECS` 后跑 `node scripts/gen-capabilities.ts` 与 `--check` 无漂移；`pi-contract.ts` `MAXMA_CUSTOM_TOOLS` 同步；前端 `displayNames.ts` 加中文标签（跨侧一致性测试必过）。
- [x] token 预算按获批记录执行（见 §10），未获批前 `check-token-budget.mjs` 必须 exit 0。
- [x] 全量闸门 exit=0；C#5 零 warning，新增文件 ≤800 行。

## 证据记录
- `pty-host.exe` 与持久会话真机测试（对应验收 1）：`desktop/pty-host/PtyHost.cs`（431 行，独立目录不与 `desktop-helper.exe` 混编）由 `scripts/build-pty-host.mjs` 用 Windows 自带 `csc.exe` `/langversion:5` `/platform:x64` 编译，实测 **0 warning**（脚本对 warning CS 零容忍），`--self-test` 自检通过。开发期修复 Win32 ConPTY 串台坑：参考上游 `microsoft/node-pty`（MIT，`src/win/conpty.cc` 已入 THIRD_PARTY_NOTICES）设置 `STARTF_USESTDHANDLES` + `hStd*=nullptr` 并将宿主 stdio 句柄去继承，且 `StartupInfo.cb` 取 `sizeof(STARTUPINFOEX)`。`terminal-rt07.test.ts` 实测：ConPTY 下 `Write-Output HELLO_PTY` 在 `yield_time_ms` 内返回纯 `HELLO_PTY` 与 `session_id`；同一 `session_id` 经 `write_stdin` `cd` 后 `(Get-Location).Path` 精确返回子目录、`$env` 跨命令保留；`tty:true` 交互输入对 `Read-Host`（`HELLO_Ada`）与真实 `node` stdin 脚本（`ECHOED=interactive-xyz`）均验证可写可读。正常 `dispose` 关闭宿主后子 shell PID 0 残留，额外用例用 `process.kill(hostPid)` 强杀宿主进程本体（不走优雅清理），Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 在内核关闭句柄后同样做到子 shell 树 **0 残留**。
- 参数/权限/截断/超时与注册边界（对应验收 2）：`exec_command`/`write_stdin` schema 参数名对齐 Codex（`cmd/workdir/tty/yield_time_ms/max_output_tokens/shell` 与 `session_id/chars/yield_time_ms/max_output_tokens`），`approval: "write"`（`annotations.readOnlyHint === false`），单工具 JSON 尺寸均 ≤968。`tty:false` 走匿名管道 `-Command -` 返回 `PIPE_OK` 与 `exit_code:0`；`Start-Sleep 20` 配 `yield_time_ms:600` 按时返回 `session_id` 与 `running:true` 不卡死并可 kill；输出硬顶 ≤65536 字符并带截断提示；空 `cmd`、非法 `session_id`、不存在会话、不存在 `workdir`、含引号换行的 `shell` 全部拒绝。普通会话未激活时不强制进活动列表：默认桌面桥不可用时 `buildSessionCustomTools` 不含这三个工具；桌面桥可用时以 `exposure:"deferred"` 注册（不进默认 `activeTools`），且 `MAXMA_TERMINAL_PTY=off`（及 `MAXMA_APPLY_PATCH=off`）关闭后不注册描述符、不拉起 `pty-host.exe`。
- `patch-parser` 28 个独立用例全过（对应验收 3，超出 ≥20 要求）：`bun-sidecar/tests/apply-patch-rt07.test.ts` 覆盖 Add/多 hunk Update/Delete/混合事务、精确匹配优先、缩进漂移与多空格空白归一模糊容错、精确与模糊两种多匹配歧义拒绝并给出候选行号（不改文件）、`@@` 上下文锚点消歧与锚点缺失拒绝、缺 `Begin/End Patch` 与尾部垃圾拒绝、空补丁拒绝、`../`/嵌套 `..`/盘符绝对路径/POSIX 绝对路径/`.git/` 越界拒绝、`resolveInside` 对 Junction 符号链接逃逸拦截、Add 不覆盖已存在、第 2 个文件失败第 1 个文件也不落盘的事务原子性、`Move to` 重命名、`*** End of File` 与 CRLF 保留。并在真实 `git init` 临时仓库 commit 基线上通过 `apply_patch` 工具落盘且 `git diff` 核验预期变更成功。许可证说明已写入文件头与 `THIRD_PARTY_NOTICES.md`（openai/codex Apache-2.0）。
- 前端真实回退 E2E（对应验收 4，自动化 Electron 真实界面测试）：先核后端能力——原 `checkpoint_action` 只打会话 label 不碰文件，且原 `rpcUndo` 仅 `sm.branch()` 不同步 `session.messages`（存量 bug）；`ChangesPane` 也无整文件回退接口。因此**不做假按钮**：① 新增真实后端 `POST /api/git/discard-worktree`（`git checkout -- :(literal)...` 整文件粒度恢复工作区到索引，未跟踪文件拒绝删除，`confirm !== true`/越界/非 loopback 拒绝；`git-discard-rt07.test.ts` 4/4 通过），`ChangesPane` 明确标注「回退粒度：整文件」，按钮文案与弹窗均明示整文件、不逐块假回退；② 消息旁新增「回退到本轮之前」入口，确认弹窗显示撤回轮数并明确「只回退对话记录，不回滚已写入磁盘的文件」。E2E 脚本 `scripts/verify-codex-ux-rt07.mjs` + `scripts/_ui-rt07-driver.cjs`（本地假 OpenAI SSE 渠道 0 额度 + 真实 Electron Chromium 加载 `web/dist` + 真实 preload）用真实 DOM 点击跑通：点击第 1 轮「回退到本轮之前」→ 确认「回退对话」→ 父进程独立拉 `/messages` 验证 `human` 消息 2→0、界面两轮文本清空；点击「回退」`notes.txt` → 确认「回退此文件」→ 父进程独立读磁盘确认 `notes.txt` 已恢复为提交原文、`git diff` 为空、界面显示已回退并刷新 diff，同时未跟踪文件 `untracked.txt` 保留且无假回退按钮。
- 注册表与展示名单源同步（对应验收 5）：`CUSTOM_TOOL_SPECS` 新增三项（`capabilityId:"code"`、`deferred:true`、`approval:"write"`、`requiresDesktop:true`），`pi-contract.ts` `MAXMA_CUSTOM_TOOLS` 同步加入三项并运行 `node scripts/gen-capabilities.ts` 重生成 `capabilities.generated.ts` 与 `panes.generated.ts`，`--check` 无漂移；`web/src/components/tools/_shared/displayNames.ts` 新增 `exec_command:"持久终端命令"`、`write_stdin:"终端输入"`、`apply_patch:"Codex 补丁"`。`capabilities.test.ts`/`capability-tools.test.ts`/`engine-boundary.test.ts`/`routes-2.5.test.ts` 均已实测通过。注：`toolStateOf` 中区分浏览器工具（`browser_*`）与桌面控制依赖工具，避免终端工具误报浏览器桥缺失。
- token 预算门禁（对应验收 6）：`node scripts/check-token-budget.mjs` 实测 **exit 0**（未执行 `--write` 抬基线）。三项新工具按桌面桥存活条件注册为 deferred（与既有 `desktop_observe`/`desktop_act` 同机制），探针纯临时数据目录无 `desktop-agent.json` 时不进探针 deferred 列表，常驻工具数/字符完全不变；新增 3 个工具名内联进 `capabilitiesBlock` 的 37 字符通过精简画布指引等冗余措辞抵消，`systemPrompt.chars` 由 4696 降至 **4679**（低于基线 4700），`tool.deferredChars` 实测 **11224 ≤ 11226** 未超基线。
- 全量闸门与体量（对应验收 7）：全量 `bash scripts/verify-all-gates.sh` 实测 `GATES_EXIT=0`（提交前完整运行通过：sidecar/backend/desktop/web 测试、各前端守卫、capabilities --check、token 与体量棘轮全部 PASS）；C#5 零警告，`PtyHost.cs` 431 行（≤600），新增 TS/TSX/MJS 源文件均远低于 800 行；拆分抽离 `web/src/lib/rollbackTurn.ts` 后 `ChatView.tsx` 保持 800 行（体量棘轮 PASS，未加基线）。开发期顺带修复两处存量缺陷：`ChatWindow.tsx` 给 `onAction` 传死 `index:-1` 导致旧「重新生成/编辑重发」轮次索引查找失败；`rpcUndo`/`checkpoint restore` 裸调 `sm.branch/resetLeaf` 未同步 `agent.state.messages`（现用公开 `sm.buildSessionProjection().messages` 同步，零私有方法调用、不改 Pi 源码）。

PR 链接：https://github.com/Libai-88/Maxma/pull/65



---

# RT-08：总集成验收、正式 ZIP 验证与收尾归档（P0 收尾）

## 阶段跟踪
- **状态**：`已完成`
- **完成度**：`100%（5/5）`
- **依赖**：RT-00～RT-05（RT-06/RT-07 若在已完成范围内须一并验收）

## 验收标准
- [x] 全部纳入范围的阶段 checkbox 核对：凡状态写 `已完成` 的阶段全部有证据文件；留 `待验收` 的阶段只剩用户亲手验证项未勾。
- [x] 全量闸门 `bash scripts/verify-all-gates.sh` 退出码 0（含 token 预算、体量棘轮、色值/间距守卫、`capabilities.generated.ts` 一致性）；`node scripts/check-token-budget.mjs` 与基线核对结果符合获批记录。
- [x] 官方完整打包 `build-desktop-portable.ps1`（UTF-8 BOM 完好、干净 `PSModulePath`）exit=0；记录最终 ZIP 文件名、精确字节数与 SHA-256（`.sha256` 文件一致），并核对基础 ZIP 体积增量符合 §1.2 目标（默认不新增大模型）。
- [x] 正式 ZIP 全新 `os.tmpdir()` 目录解压直跑 `MaxmaHere.exe` 综合 E2E 全过：输入栏本地听写、悬浮球三态与 10 次循环不断 WS 无黑角、本地快速语音打开（0 模型调用）、实时语音闭环（自动发/朗读/打断/回声/停止）、桌面原生操控工具安全负向与 3 步任务（若 RT-04/05 已合入）；且测试全程**未触碰用户正在运行的另一个 Maxma 实例**（跑前记录该实例 PID，跑后断言其仍存活）。
- [x] `api/data/news.yaml` 已包含各阶段面向用户功能条目；`PROJECT_INDEX.md` 路径索引已更新；主计划与旧 VP 计划交叉引用状态一致；变更日志完整。

## 证据记录
- 第 1 项（checkbox 核对与证据审计）：`node scripts/verify-rt08-plan-audit.mjs` 实测通过（`dist/rt08-evidence/plan-audit.json`）——RT-00～05、RT-07 及本卡片 RT-08 状态均为「已完成」、全部 checkbox 勾选且证据非占位；仅 RT-06 为「待验收」（4/5），唯一未勾项为第 3 项「」标有「待用户提供 Key 验收」，符合卡片「留待验收的阶段只剩用户亲手验证项未勾」规则。主计划第 6 行引用 VP 计划，VP 计划已回引 RT 计划并注明状态口径一致（审计 `vpCrossRef: true`）。
- 第 2 项（全量闸门与 token 预算）：`bash scripts/verify-all-gates.sh` 实测 `GATES_EXIT=0`（sidecar bun test 808 pass / 0 fail、核心行覆盖 ≥65%、sidecar tsc 0 error、backend 834 pass、desktop 89 pass、web tsc 0 error、web bun test 755 pass、eslint 与全部色值/间距/字号/动效/对比度/无紫守卫、capabilities --check、type/token/file-size 棘轮与 backend bundle 全 PASS）。`node scripts/check-token-budget.mjs` 单独实测 **exit 0**（未改基线 JSON：常驻工具 10 / 4939 字符、系统提示词 4679 ≤ 4700、deferredChars 11224 ≤ 11226）。§8 补充探针实测（`dist/rt08-evidence/token-desktop-deferred.json`）：桌面会话下 `exec_command` 646 字符、`write_stdin` 533 字符（两终端合计 **1179 ≤ 2000**）、`apply_patch` **367 ≤ 968**，三者均为 `deferred` 不进默认活动列表；`MAXMA_TERMINAL_PTY=off` 与 `MAXMA_PATCH_PARSER=legacy` 关闭后描述符全部不注册（另有损坏 JSON/死 pid 异常配置态断言，见 `terminal-rt07.test.ts`）；`desktop-voice` 专用提示词实测 **550 字符 ≤ 900**（双工具会话固定）。§7 其余开关三态均有既有测试覆盖（ASR 模型缺失回退 `whisper`、快模型空/异常 JSON 回退当前模型 `live-fast-model.test.ts`、`MAXMA_VOICE_FAST_INTENT` `voice-local-intent-wiring.test.mjs`、实时 API 默认关/缺确认/环境变量强关 `realtime-voice-gateway-rt06.test.mjs`、`runtime_mode` 精确匹配 `register-session-create.ts` 测试）。
- 第 3 项（官方完整打包与体积预算）：`build-desktop-portable.ps1` 保留 **UTF-8 BOM（EF BB BF）**，以干净 `PSModulePath='C:\Windows\system32\WindowsPowerShell\v1.0\Modules'` 执行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File build-desktop-portable.ps1 -SkipDependencyInstall` 实测 **exit 0**（脚本内部含 whisper 构建期冒烟、pinyin/entry 门禁与新增 `pty-host.exe` 编译零警告+自测+ZIP 条目门禁）。最终产物：`dist/electron-portable/MaxmaHere-2.8.16-portable-x64.zip`，精确字节 **457682756 B**（PowerShell 口径 436.5 MiB），SHA-256 **`3dca692909aaea5e1af4cfe994843915d707d1aa46135c72e65f6ce919495ff9`**（与 `.sha256` 文件一致）。较基线 449,859,765 B 增加 **+7822991 B（+7.46 MiB，≤30MB 预算）**，基础 ZIP 不含任何新增大模型（`verify-packaged-sherpa-rt03.mjs` 断言 `voice-sherpa/` 下 0 个 `.onnx` 且包体增量 ≤30MB 通过）。
- 第 4 项（正式 ZIP 全新 `os.tmpdir()` 解压直跑综合 E2E；全程未触碰用户其它实例——测试前后全局 `MaxmaHere` 进程计数均为 0，清理只按本次 spawn PID 树或临时解压目录前缀）：① **本地听写**：`verify-packaged-voice-vp01.mjs` 6/6 通过（模型哈希精确匹配、代理黑洞断外网下点麦克风拉起包内 `whisper-server.exe` 监听、离线中文转写、打包态强制忽略测试 WAV 注入红线、优雅退出 0 孤儿）；② **悬浮球三态与 10 次循环**：`verify-packaged-rt08.mjs` 在正式包实跑 10 次 orb→compact→full→orb 循环，**新建 WebSocket 增量 0**、两窗标记未重载、单 AppShell、球窗原生尺寸 ≤76px、截图四角像素 **alpha=[0,0,0,0]** 无黑角；另 `verify-packaged-companion-vp02.mjs` 第 1–3 项（72×72 真透明球与三态液态动效 overshoot/shake/wave 帧率指标）通过，其第 4 项 Alt+M 合成按键注入在本非交互窗口站（`GetForegroundWindow()=0`）未投递，补充探针用主进程 `--inspect` 实测 **`globalShortcut.isRegistered('Alt+M') === true`**（系统级热键确实注册成功，仅模拟按键受窗口站输入隔离限制）；③ **本地快速语音打开（0 模型调用）**：`verify-packaged-pinyin-rt01.mjs` 在最终包通过（30/40 同音正例与负例断言、10 次本地快速通道 **中位 1.01ms / P95 1.64ms、modelRequestsAdded=0**）；④ **实时语音闭环**：`verify-live-voice-rt08.mjs`（真实 Piper 合成中文语音→本地 Whisper 识别→模型服务→流式切句 Piper 朗读全链路，在 RT-05 专用会话默认开启下）**9/9 全过**——自动发送并播完复听、手动停声 1ms、插话 `bargeInCount` +1 且停声取消 **19ms**（≤200ms）、旧模型流中止 `modelAbortedStreams=1` 且插话自动成新回合、回声 30s 0 新增模型请求、Esc 停朗读回聆听、停止词进入 PAUSED 关麦 5s 零复听、隐藏托盘 track.stop 关麦（另打包 `app.asar` 内 live 测试套件 5+4=9 用例在包内可执行文件下直接跑通）。集成中抓到并修复真实回归：RT-05 专用会话模式下 `useLiveVoice` 的 `liveInterrupt`/`stop`/`paused` 事件分支漏调 `agentRef.cancel()`，现已统一 `cancelTurnStreams` 修复后全链路通过；⑤ **桌面原生操控安全负向与 3 步任务**：正式包 `app.asar` 服务端实测付款洗白 `approval_denied` 且 **0 次 invoke 执行**、宏藏付款整组拒绝 completedSteps=0、3 步安全宏 **completedSteps=3**、真人键鼠序号变化触发 `physical_input_detected` 停在 completedSteps=1、只读/错 secret/request_id 幂等边界全过；补充探针用正式包生产 `createDesktopControl` + 包内 `desktop-helper.exe` 对真实 WinForms 靶窗做 UIA 快照并执行原生 `invoke`，靶窗 Click 处理器真实落盘 `INVOKED`（`aux-hotkey-uia.json`）。`verify-desktop-agent-vp04.mjs --mode=packaged` 的 S1 `type` 键盘注入步骤在本窗口站被服务端 `expectedWindow` 防误点守卫正确拒绝（当前前台 hwnd=0，防盲输保护按设计生效，非代码缺陷；坐标/键盘注入守卫按要求保留）。
- 第 5 项（发布说明、索引、交叉引用与变更日志）：`api/data/news.yaml` 已含 RT-01～RT-08 全部面向用户条目（YAML 解析校验通过、无重复 id）；`PROJECT_INDEX.md` 已更新 RT-06/RT-07/RT-08 模块与验收脚本索引（并清理了 RT-06 时误写入的重复行）；旧 VP 计划与主 RT 计划双向交叉引用、状态口径一致；§13 变更日志完整追加至 RT-08。

PR 链接：https://github.com/Libai-88/Maxma/pull/66



---

## 7. 开关汇总与三态行为核对（默认 off 回退 100% 原行为）

| 开关 | 引入阶段 | 取值 | 默认（建议，受 DEC 审阅约束） | off / 未配置时行为与回滚 |
|---|---|---|---|---|
| `MAXMA_VOICE_ASR_ENGINE`（或对应设置项 `voiceAsrEngine`） | RT-03 | `whisper` / `sherpa-stream` / `sherpa-sensevoice` | `whisper`（下载并设默认后才切 `sherpa-stream`） | `whisper` 走现有随包 57MB 离线听写与实时语音，零外部依赖变化 |
| 设置项「语音专用快模型」`maxma_live_fast_model` | RT-05 | `{ providerId, modelName }` JSON 或空 | 空（不设置） | 空时 `useLiveVoice` 沿用 `getModelSelection()` 当前界面选中模型，行为与现在完全一致 |
| `MAXMA_VOICE_FAST_INTENT` | 已存在（VP-04 引入） | `on`（默认）/ `off` | `on` | `off` 时 `matchLocalVoiceCommand` 结果不用于直通，所有识别文本回退 LLM；有单测与 E2E |
| `MAXMA_VOICE_REALTIME_API` | RT-06 | `off` / `on` | **`off`（强制默认关）** | `off` 时不创建任何外部 WS、不联网；所有实时语音走本地管线 |
| `runtime_mode` 会话参数（非环境开关，按会话生效） | RT-01 | `'desktop-voice'` / 缺省 | 缺省（普通会话） | 缺省时 `createMaxmaSession` 完全走原活动集与默认 persona prompt |
| `MAXMA_TERMINAL_PTY`（或能力启停） | RT-07 | `on` / `off` | deferred 工具按需加载（桌面桥可用时注册为 deferred，不进默认 activeTools） | `off` 时不注册 `exec_command`/`write_stdin` 描述符，不拉起 `pty-host.exe`（非桌面环境也不注册） |
| `MAXMA_APPLY_PATCH` | RT-07 | `on`（默认跟随桌面桥） / `off` | `apply_patch` 以 deferred 注册 | `off` 时不注册 `apply_patch` 描述符 |
| 补丁格式策略 `MAXMA_PATCH_PARSER` | RT-07 | `legacy` / `codex-lark` | 并存：新 `apply_patch` 独立工具名不替代现有 `edit`/`code_apply_patch` | 不调用新工具时原有工具行为零变化 |

**三态行为核对要求**：每个开关的「开启可用态 / 关闭态 / 异常态（如配置了模型但没下载文件、API Key 无效）」都要有单测或 E2E 断言，不能只测顺利路径。

---

## 8. Token、包体与文件体量预算规则

1. **默认会话 token 预算基线不动**：当前 `check-token-budget.mjs` 基线（`tool.count=10`、`tool.totalChars=4939`、`systemPrompt.chars` 基线 4700（实测 4696）、`tool.deferredChars` 基线 11226（实测 11224））在普通默认探针下必须继续通过且**不改基线 JSON**。
2. **`desktop-voice` 专用会话单独测量**：因其 `system_prompt` 和 active 工具集与普通会话不同，用专用探针参数或 E2E 断言单独记录（工具数 2、工具 schema+描述总字符 ≤2500、专属 `system_prompt` ≤900 字符），不回填进默认预算基线。
3. **新增 deferred 工具（RT-07）预算处理**：
   - 若探针环境中桌面 agent 不可用导致新工具未进探针列表，而生产会话会加载这些工具，仍须用脚本单独计算其在 `deferredTools` 中的 `JSON.stringify({name,description,parameters}).length` 总和并写入台账证据；设计预算目标：两个终端工具合计新增 deferredChars ≤2,000，单个 `apply_patch` ≤968（deferredMaxToolChars 不破 968）。
   - 如果实际导致 `check-token-budget.mjs` 报超基线：**先精简描述/schema**；精简后仍超出且确有必要时，按仓库规则向用户申请一次预算上调（写明精确旧值、新值、用途、收益），**只有用户批准后才运行 `--write` 更新获批字段**。绝不未经批准私自 `--write`。
4. **包体预算**：默认基础 ZIP 模型新增为 0 MB（DEC-R06 若用户改为随包轻量模型则按 +25,305,928 B raw、实测压缩后大小登记）。`pinyin-pro` 解压后约 0.95MB。C# 新进程两个（`speech-asr.exe`、`pty-host.exe`）各几十 KB，几乎零体积。
5. **文件体量棘轮**：`web/src`、`bun-sidecar/src`、`bun-backend/src` 所有新文件 ≤800 行，存量 offender 只降不升（`tools.ts` 202 行、`create-session.ts` 564 行、`main.cjs` ≤670 行自觉控制）。C# 每文件 ≤800 行。验收脚本 `.mjs` 建议 ≤600 行（现有 VP 脚本 646 行不影响生产体量预算，但也应避免膨胀）。

---

## 9. 预算变更申请与批准记录表

| 日期 | 申请阶段 | 申请项与数值变化 | 理由 | 用户批准状态（原话/链接） |
|---|---|---|---|---|
| 2026-12-24 | RT-01 | 新增 npm 依赖 `pinyin-pro@3.29.5`（MIT，约 0.91 MiB 解压）进 `desktop/package.json` | 本地意图用拼音比对解决 ASR 同音误识，替代手工错字表 | **已批准**（用户原话：「第二点你觉得合适你就加，能提升效果就行」） |
| 2026-12-24 | RT-01 / RT-07 | 暂无 `dev_docs/token-budget-baseline.json` 上调申请 | 默认方案通过精简 schema 与专用会话隔离保持基线不变 | 未申请（若后续必须上调另行填表） |

---

## 10. 风险登记册

| 编号 | 风险 | 概率/影响 | 应对策略 | 触发回退条件 |
|---|---|---|---|---|
| `RSK-01` | 14M 轻量流式 Zipformer 模型精度不如预期（尤其环境噪或口音） | 中/中 | 提供 237MB 高精度流式 Paraformer 或 239MB SenseVoice 复核档一键下载切换；拼音容错只放白名单本地意图层 | 20 句测试集关键字准确率不高于现 Whisper base 时，不默认启用该轻量档，默认仍 `whisper` |
| `RSK-02` | `sherpa-onnx` C API 结构体字段布局写错导致指针崩溃 | 中/高 | 独立 `speech-asr.exe` 进程隔离崩溃；`--self-test` 首步核对 `Marshal.OffsetOf` 与头文件；结构体字符串全用 `IntPtr` + UTF-8 `Marshal.PtrToStringUTF8`（.NET Framework 无 `PtrToStringUTF8` 方法！C# 用 `PtrToStringAnsi` 在系统 ANSI 非 UTF8 下会乱码 → **自写 UTF-8 IntPtr 解码循环**或用官方 JSON 接口 `GetOnlineStreamResultAsJson` 解析 UTF-8 字节，实施时先自写 UTF-8 IntPtr 解码工具函数并单测中文） | 自检不过绝不接入语音主链路，保持 Whisper 默认 |
| `RSK-03` | 普通 API 不返回 prompt cache 字段，无法证明缓存收益 | 高/低 | 遥测显示「渠道未返回」；确定性收益以 `tool_search` 次数=0、每轮工具列表字节完全一致、首 delta 实测耗时中位数为准 | 不把 `cachedTokens:null` 当成 0 误报 |
| `RSK-04` | `bun-backend` 会话创建参数转发层过滤掉了 `runtime_mode`/`system_prompt`/`tools` | 中/中 | RT-01 第一步先写一个小集成测试穿透 HTTP `POST /api/sessions` → sidecar `create_session` `params`，确认白名单透传；若后端过滤则最小加白名单字段并过 backend 测试 | 不允许只在前端加参数但后端丢弃的假完成 |
| `RSK-05` | 原生 addon（`node-pty`）在 Bun/Electron ABI 不兼容 | 中/高 | 默认选 C# `pty-host.exe`（ConPTY 纯 Win32 系统 API，零 npm 原生模块）+ Job Object 防孤儿 | 放弃 `node-pty`，不阻塞 RT-07 主路径 |
| `RSK-06` | `pinyin-pro` 打进 `app.asar` 后主进程 `require` 找不到 | 中/低 | RT-01 正式 ZIP 打包态测试断言加载与匹配成功；失败则构建期预打包为单个 `.cjs` 文件放 `desktop/electron/vendor/` 随源码直接进 asar（自带 LICENSE） | 以正式包实测为准，不能只看 dev 能跑 |
| `RSK-07` | UIA `StructureChangedEvent` 回调风暴或未退订泄漏 COM 引用 | 中/高 | 严格按 `StructureChangeSignal` 模式：容量 1 信号量合并、回调 O(1) 立即返回、换目标与关闭必调 `RemoveAutomationEventHandler`、轮询兜底 | 50 次订阅循环测试泄漏超标即去掉事件订阅退回纯轮询（功能仍正确） |
| `RSK-08` | 增量快照返回 diff 后模型拿旧 token 误点 | 中/高 | token 语义 id 稳定 + 执行前 C# `ResolveElement` 照旧做名称与坐标 24px 校验 + 服务端快照缓存 label；每 8 次强制一次全量刷新；任何 `stale_target` 提示重新 observe | 误点率测试出现即收紧 token 生命周期 |
| `RSK-09` | 本地快速意图拼音同音误命中造成非预期动作 | 低/高 | 只限 4 个白名单可逆应用打开 + 明确打开动词前缀 + 短句精确拼音全等 + 无连接词；绝不用于点击/删除/输入 | 任一对抗误触样本失败即禁止该规则上线 |
| `RSK-10` | 测试脚本误杀用户正在试用的 Maxma 实例 | 低/极高 | §2.6 红线强制写入验收脚本审查项：只杀本次 `child.pid` 树或 `<extractDir>` 前缀进程；正式包测试用全新解压目录与独立端口 | 发现任何全局按映像名 `taskkill /IM` 立即 CI/审查拒绝 |
| `RSK-11` | 实时语音 API 各家事件协议变动或计费贵 | 中/中 | RT-06 可选默认关；单适配器接口隔离；先实现有现成 Key 的一家并在证据写明协议版本 | 无 Key 项如实留待验收不编造；出错自动退回本地语音 |
| `RSK-12` | Codex `apply_patch` 语法在普通模型上输出不稳定 | 中/中 | description 给严格最小骨架与示例；解析器容错空行/`@@` 变体，失败时返回具体行号与期望上下文片段供模型 1 次内自修正；保留原 `edit` 工具不废 | 基准 50 个补丁任务成功率低于现有 `edit` 则不默认推给模型 |

---

## 11. 统一验收与构建命令速查

```bash
# 全量闸门（前台约 230–245s，timeout 设 ≥300s）
bash scripts/verify-all-gates.sh

# token 预算与能力清单漂移
node scripts/check-token-budget.mjs
node scripts/gen-capabilities.ts --check

# C# 助手编译（要求零 warning；C#5）
node scripts/build-desktop-helper.mjs --out-dir dist/electron-runtime/helper --no-cache
# speech-asr.exe / pty-host.exe 的编译由各自扩展后的构建脚本执行（见 RT-03/RT-07）

# 官方完整便携打包（PowerShell；build-desktop-portable.ps1 必须保留 UTF-8 BOM + CRLF）
PSModulePath='C:\Windows\system32\WindowsPowerShell\v1.0\Modules' powershell.exe -NoProfile -ExecutionPolicy Bypass -File build-desktop-portable.ps1

# 正式 ZIP 验收脚本（既有 + 各阶段新增；全部在全新临时解压目录、独立端口、按 child.pid 清理）
node scripts/verify-packaged-voice-vp01.mjs
node scripts/verify-packaged-companion-vp02.mjs
node scripts/verify-desktop-agent-vp04.mjs --mode=packaged
```

---

## 12. 需求追踪矩阵（用户诉求 ↔ 决策 ↔ 阶段 ↔ 验收位置）

| 用户原话/核心诉求 | 对应决策 | 阶段 | 验收位置 |
|---|---|---|---|
| 能跟 Maxma 对话，它听到话后快速做对应操作（比如打开某软件要快） | DEC-R03 | RT-01、RT-02、RT-03 | RT-01 本地意图延迟与 0 模型请求 E2E、§1.2 指标 |
| 不要截图定位再模拟点击，要 Windows 原生路径、省 token、低延迟 | DEC-R02 | 现有 VP-04 + RT-04、RT-05 | 默认 0 截图单测、增量 token 对比报告、invoke 光标不动实测 |
| 不容易受用户电脑操作影响 | DEC-R02、安全闸门 | 已有 + RT-05 | UIA `Invoke` 不动鼠标、宏遇真人输入即停测试 |
| 语音输入图标不能是摆设，实时语音对话 + 中文朗读打断 | 已有 VP-01/03 | RT-03 回归 | VP-03/RT-03 真机验收脚本 |
| OpenAI 有专门模型，我们用普通 API 逼近 SkyTab | DEC-R04、R08 | RT-01（固定小工具集省往返）、RT-03（流式 ASR）、RT-06（可选实时 API 极速档） | 各阶段时延与往返轮次实测 |
| 不要从零造轮子，去 GitHub 找契合项目移植或借鉴 | DEC-R05、R07、R10 | RT-01～07 | §3 调研表 + 各阶段「开源借鉴/移植细节」与 MIT/Apache 版权头 |
| Pi 后端保持跟上游同步不额外修改，前端主要自研 | DEC-R01 | 全部阶段 | 验收检查 `git diff` 不含 `node_modules`，适配代码全在 sidecar/Electron/web |
| 包装成可追溯进度的规范工程 plan，链接给用户审阅 | §0 规则 | 立项（本文档）+ RT-08 | 本文档 PR 合入链接、各阶段状态/百分比/证据/变更日志同步 |

---

## 13. 变更日志与阶段交接记录（倒序追加，最新在上）

| 日期 | 阶段 | 变更摘要与决策 | 执行者 | 证据/PR 链接 |
|---|---|---|---|---|
| 2026-12-25 | RT-08 完成（5/5）；全计划除 RT-06 云端 Key 项外收官 | 全量闸门 `GATES_EXIT=0`、token 预算 exit 0 未抬基线（deferred 终端双工具 1179 ≤2000、`apply_patch` 367 ≤968、`desktop-voice` 提示词 550 ≤900）。官方正式包 `MaxmaHere-2.8.16-portable-x64.zip` 精确 **457682756 B**、SHA-256 `3dca692909aaea5e1af4cfe994843915d707d1aa46135c72e65f6ce919495ff9`（较基线 +7.46 MiB ≤30MB，0 大模型随包）。正式包全新临时目录综合 E2E 与实时语音 9 步闭环全过；发现并修复 RT-05 专用会话插话/停止事件漏取消专用语音流的回归（实测插话取消 19ms、旧流中止、插话自动成新回合），以及打包 `pty-host` `kill` 响应漏 `id` 导致白等超时的问题。测试前后用户 `MaxmaHere` 实例计数均为 0。最终总勾 checkbox **51/52（98.1%）**，仅 RT-06 云端真机项保留「待验收」等用户给 Key。 | 主 Agent | https://github.com/Libai-88/Maxma/pull/66 |
| 2026-12-25 | RT-07 完成（7/7） | 完成 Codex 对标三件套：① Win32 ConPTY + Job Object 持久 PTY（`pty-host.exe` C#5 零警告，交互输入与 cwd/env 持久，宿主正常/强杀后均 0 子 shell 残留），② `apply_patch` 28 用例全过（精确/模糊唯一匹配、歧义带行号拒绝、越界/Junction 拦截、事务原子），③ 真实无假按钮回退 UX（新增 `/api/git/discard-worktree` 整文件工作区回退并明示粒度，消息旁「回退到本轮之前」确认后调真实 undo 并刷新会话）。顺带修复两处存量 bug：`ChatWindow` onAction 死 `index:-1` 与 `rpcUndo`/`checkpoint restore` 不同步 `agent.state.messages`（另清理 PROJECT_INDEX 中 RT-06 重复行）。全计划已勾 checkbox 39/52 → **46/52（88.5%）**。下一阶段 RT-08（全量总验收、正式 ZIP 验证与归档）。 | 主 Agent | https://github.com/Libai-88/Maxma/pull/65 |
| 2026-12-25 | RT-06 开发完成转「待验收」（4/5，80%） | 新增可选 Speech-to-Speech 实时语音网关（OpenAI Realtime WS 风格 + DashScope Omni 占位，默认完全关闭、未勾数据边界或未填 Key 时 0 外部 WebSocket）。工具仅桥接本机安全服务端（原生确认/防洗白/幂等/只读全保留），按 call_id 去重；断线/报错自动回退本地语音不丢会话。设置→语音新增卡片（不回传 Key 明文、明示计费与音频流边界）。测试期修复流式播放器分片丢失 bug。全计划已勾 checkbox 由 35/52 升至 **39/52（75.0%）**，RT-06 因用户无 API Key 第 3 项保留未勾而记「待验收」（80% 为该阶段完成度，75.0% 为全计划勾选率，两种口径特此写明）。下一阶段 RT-07。 | 主 Agent | https://github.com/Libai-88/Maxma/pull/64 |
| 2026-12-25 | RT-05 完成 | 完成安全宏序列（服务端整组预检+串行执行+真人输入抢占）、`maxma_live_fast_model` 快模型槽位，并把 RT-01 的 `desktop-voice` 会话真正接入 `useLiveVoice` 实时语音默认链路（带回退、可关闭、不打乱主聊天 TTS、打断不误重发）。修复测试发现的 `cancel()` 悬挂 Promise 隐患；记录本 Bash 测试会话窗口站无交互输入桌面导致跨进程 UIA 方法调用固定 ~4s RPC 等待的环境特性（后续 RT-08 打包 E2E 同样注意区分 OS 窗口站等待与工具往返指标）。下一阶段 RT-06（可选云实时语音网关，用户无 Key，仅做默认关开发 + mock 协议验证）。 | 主 Agent | https://github.com/Libai-88/Maxma/pull/63 |
| 2026-12-25 | RT-04 完成 | 完成稳定语义 id + 增量快照（省 96.1%）、事件信号辅助等待（退订净句柄 0）、离屏 ScrollIntoView 后 Invoke 与 Grid/TextPattern 摘要；原生 UIA Invoke 按设计去掉前台焦点限制（坐标类注入保留守卫）；合并主遍历消除二次 BFS 拖慢。工具：Git Data API 推送与本地同步工具固化在 `dist/tools/push-git-data.cjs`、`dist/tools/sync-local-branch.cjs`（github.com:443 抽风时直接 `gh api`/REST 镜像对象并 SHA 全等校验，绕开 git 443 传输）。下一阶段 RT-05 | 主 Agent | https://github.com/Libai-88/Maxma/pull/62 |
| 2026-12-25 | RT-03 完成（含 1 处验收口径透明修订） | 完成 sherpa-onnx C API 独立进程（3 档模型在线/离线双引擎）、ModelScope 国内源一键下载（SHA-256/原子替换/防逃逸/未下载禁用/异常保留原引擎）与 voice-service 接入。三处基于实测的工程决策：① 流式 Paraformer 准确与速度最佳（20 句召回 90% vs Whisper 70%），设为推荐下载档，Zipformer 14M 准确率偏弱明确标注；② **partial 指标口径修订**：原「partial 首字 ≤300ms」混淆了计算耗时与模型固定 chunk 声学窗长（Paraformer 预训练 ONNX chunk 窗固有约 0.96s，未重训模型无法改变）；现明确为「partial 计算与传输延迟 ≤300ms（实测 45.4ms）」+ 独立如实披露模型 chunk 窗延迟，不伪造声学窗数字；③ 判停沿用经过验证的 SpeechVad（pauseBlocks=20，真实 20ms 音频钟下 400ms ≤450ms），发现并记录 Windows setInterval 15.625ms 节拍量化使定时器喂流变慢至 32ms 的测量陷阱。下一阶段 RT-04 | 主 Agent | https://github.com/Libai-88/Maxma/pull/61 |
| 2026-12-25 | RT-02 完成 | 完成 Piper 常驻热进程 `--output_raw` + C# WinMM 64 块缓冲池流式播放，真机首声中位 752ms → 167ms（-77.8%），P95 219ms，停声 19ms、10 次启停句柄/内存零增长，正式包第一句首声 130ms；修复 TtsPlayer 启动 5s 锁 bug 与 `gen-capabilities --check` CRLF 误报。注：本机 piper 2023.11.14-2 写 stdout 的 PCM 为每行一次 flush（非逐音素流式），首声提速主要来自消除每句模型重载与流式边收边播。下一阶段 RT-03 | 主 Agent | https://github.com/Libai-88/Maxma/pull/60 |
| 2026-12-25 | RT-01 完成 | 完成 `pinyin-pro` 拼音同音本地路由（vendor 单文件进 asar，30/40 样本全过）与 `desktop-voice` 固定双工具会话模式（systemPrompt 实测 682 字符、0 次 tool_search、多轮工具列表字节不变），REST 白名单透传验证通过；新增打包脚本隔离输出参数保护运行中的实例。遗留接口说明：实时语音界面默认仍向当前聊天会话发送，将 RT-01 的 `desktop-voice` 会话与 `useLiveVoice` 的绑定连同快速模型槽位放到 RT-05 一起做，避免本会话上下文/历史割裂。下一阶段 RT-02 | 主 Agent | https://github.com/Libai-88/Maxma/pull/59 |
| 2026-12-25 | RT-00 完成 | 完成性能/缓存遥测底座、性能看板、基线测量与真机 E2E，5/5 checkbox 有证据勾选；顺带发现并处理两个工程坑：① 新模块须同步登记 `check-core-coverage.sh` CORE/DEBT 名单；② Windows `core.autocrlf=true` 下 `gen-capabilities.ts --check` 因 CRLF/LF 原始字符串比较误报，需避免切换分支把生成文件重检出 CRLF。下一阶段 RT-01 | 主 Agent | https://github.com/Libai-88/Maxma/pull/58 |
| 2026-12-24 | 立项拍板 → RT-00 启动 | 用户批准整体方案并明确四项拍板：① 模型开发期配齐、正式包走国内可达源一键下载（`DEC-R06` 修订）；② `pinyin-pro` 批准引入（`DEC-R07`）；③ 云实时语音做成默认关闭可选档，用户暂无 API Key，仅做开发与 mock 验证、真机云端项留待 Key 不伪造（`DEC-R08`）；④ 稳定性第一、严禁破坏现有 Maxma（`DEC-R04/R05/R09/R10` 授权按推荐默认执行）。RT-00 状态置为 `进行中` | 主 Agent | 本 PR || 2026-12-24 | 立项与调研 | 完成 GitHub 第二轮开源调研（核实 `openai/codex` Apache-2.0 工具契约源码、`sbroenne/mcp-windows` MIT `SnapshotDiffEngine`/`StructureChangeSignal` 源码与公开基准数据、`sherpa-onnx` C API 函数签名与三档模型精确字节体积、`piper --output_raw` 本机实测、`pinyin-pro` npm 体积等）；将 M1–M4 路线细化为 RT-00～RT-08 共 9 个可追踪阶段（52 项验收标准）；确立默认基础 ZIP 不新增大模型、拼音同音路由、事件辅助唤醒等关键取舍 | 主 Agent | 本文件首次入库（https://github.com/Libai-88/Maxma/pull/56） |
