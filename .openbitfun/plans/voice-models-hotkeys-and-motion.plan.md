# Maxma 语音模型 / 快捷键 / 动效体系 方案（v2 · 已含调研与拍板）

> v1 是提案，v2 补了三件事：开源项目调研结果、按住说话的技术定案（有代码证据）、配色定案。
> 爸爸已拍板：**模型不内置（后期下载）**、**按住说话做原生**、**配色我自己定**。
> 取证时间：2026-12-25，基于 main `b186c9c5`（2.8.20）。

---

## 0. 结论（四条，都已经有证据）

1. **按住说话不需要引入任何新的原生依赖。** Maxma 的 C# helper 里**已经有 WH_KEYBOARD_LL 低级键盘钩子**，现在用来做"检测到真人抢键鼠就中止自动化"。只要在同一钩子里判断目标组合键、把 keydown/keyup 作为一条 JSON Lines 事件推出去，就能拿到"按住/松开"。改动量是几十行 C#，复用已有 IPC 与 `--self-test`，不新增 npm 原生模块、不新增进程。
2. **模型不内置**，正式包维持 57MB whisper 随包 + 首次开语音时引导下载（Paraformer 237MB）。开发机三个模型全装，供爸爸 A/B。
3. **云形态与语音全屏有可直接借鉴的开源实现**，但要挑对：`orb-ui` / `assistant-ui Orb` / Wensity `VoiceAuroraWave` 提供的是**状态模型与电平契约**（idle/connecting/listening/thinking/speaking/error 六态），这是最该借的部分；`liquid glass` 那一类**不能用在悬浮球上**——球是透明无背景窗口，没有可折射的内容，硬上只会变糊。
4. **动效库只加一个 `motion`**，用 `m` + `LazyMotion` + `domMax`，gzip 约 +38KB；音频可视化不引库（audiomotion-analyzer 是频谱分析器，LED 柱状正是廉价感来源），自研 Canvas 液滴 + 细环。

---

## 1. 按住说话：技术定案（这条最硬，先看）

### 1.1 现有基础设施（实读代码）

| 位置 | 事实 |
|---|---|
| `desktop/helper/DesktopSecurity.cs` L11-14 | `SetWindowsHookEx` / `UnhookWindowsHookEx` / `CallNextHookEx` 已 P/Invoke |
| 同文件 L32 | `const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;` 已声明低级键盘钩子 |
| 同文件 L85 | 键盘回调里已经 `Emit("{\"event\":\"physical_input\",\"kind\":\"keyboard\"}")`，带 180ms 节流 |
| 同文件 L11/L135-136 | 已有 `LLKHF_INJECTED` / `LLKHF_LOWER_IL_INJECTED` 过滤——能区分"真人按"与"程序模拟按" |
| `desktop/helper/DesktopHelper.cs` L2-3, L81 | JSON Lines 协议（stdin 命令 / stdout 事件），`RegisterEventSink` 已把事件写回父进程 |
| `desktop/electron/desktop-control.cjs` L25 | 已消费 `ev.event === 'physical_input'` 并累加序号 |

**结论：这条链路是通的、已在生产里跑的。** 加"按住说话"不需要发明传输方式。

### 1.2 要加的东西（最小改动）

1. helper 侧：回调里对目标组合键（默认 `Ctrl+Alt+Space`）判断 `vkCode` + 修饰键状态，直接发
   `{"event":"hotkey","combo":"ctrl+alt+space","phase":"down"}` / `"phase":"up"`；
   用与现有 `physical_input` 相同的节流与去重，且**只发组合键命中事件，不发任何其他按键内容**。
2. IPC 侧：`desktop-control.cjs` 增加一个 `hotkey` 分支，转发给主进程 → 语音会话。
3. 主进程侧：`down` 开麦（球进入 listening，小窗/全屏由现有状态机接管），`up` 结束并按 DEC-04 自动发送。
4. 设置侧：可改键、可关闭；关闭时不注册钩子判断（钩子本身仍需存在，因为物理输入检测本来是它的职责，不能为了省事把安全功能关掉）。

### 1.3 为什么不用 uiohook-napi

它是社区标准做法（Fluxer 这类 Electron 客户端在用），但对 Maxma 有三个劣势：新增原生模块（prebuild 要联网下载、AV 误报面、Electron 升级要跟着升）、多一个 N-API 依赖进包、与现有 C# 钩子功能重复。**既然轮子已经在车上了，就不要再加一个轮子。**

### 1.4 崩溃面怎么控制（爸爸问的"你自己修好"）

- 钩子跑在**独立 helper 进程**，它挂了不影响主进程；现有 supervisor 已有重启与自检（`desktop-helper.exe --self-test`）。
- 钩子回调里只做位运算与一次写 stdout，不做 IO、不分配大对象；现有实现已经这样写，沿用。
- 新增自检项：`--self-test` 里加"注册钩子 → 模拟一条注入事件 → 必须被 `LLKHF_INJECTED` 过滤掉"，保证不会把程序模拟的按键当真人。
- 兜底：helper 不可用（非 Windows、钩子注册失败）时，退化为"按一次开、再按一次关"的全局快捷键，功能不消失，只是按住体验降级，并在设置页显示降级原因。

---

## 2. 语音模型（爸爸已拍板：不内置）

| 模型 | 体积 | 定位 | 许可 |
|---|---|---|---|
| whisper base-q5_1（随包） | 57MB | 开箱兜底 | MIT |
| **paraformer-zh-en-stream** | **237MB** | **实时主引擎（流式）** | Apache-2.0 |
| sensevoice-small-int8 | 228MB | 句末高精修 | MIT（模型卡） |
| zipformer-zh-14m | 25MB | 低配/轻量 | Apache-2.0 |

- 正式包：不内置，第一次开实时语音时用一张"增强识别"卡片引导下载（带耗时预估，不默认后台偷跑）。
- 开发机：三个全装到 `data/voice-models/`，默认引擎 `sherpa-stream`，支持 `MAXMA_ASR_ENGINE` 一键 A/B 四引擎。
- 交付时给爸爸一张**同音频四引擎识别对照表**（用 `scripts/fixtures/voice-zh-short.wav` 真跑，不美化）。

**下载中心要补的四件事**（现在只有一条百分比）：连接中 → 下载中（速度/剩余/第 N 个文件）→ 校验中 → 已安装；切页不丢进度（以主进程为准）；断点续传（ModelScope 支持 Range）；失败分五类（dns / 超时 / HTTP / SHA / 磁盘）并给换源重试。

---

## 3. 调研结果：开源项目与库（借什么、不借什么）

### 3.1 语音界面（最相关，优先借）

| 项目 | 形态 | 许可 | 借什么 | 是否引依赖 |
|---|---|---|---|---|
| **orb-ui** | npm 包，React | MIT（npm 公开包） | **六态状态模型** `idle / connecting / listening / thinking / speaking / error` + `signal={state,inputVolume,outputVolume}` 的入参契约 + controlled mode 思路 | 不引入（我们自己有 WebSocket 语音事件，只需照搬契约） |
| **assistant-ui `Orb`** | shadcn 分发组件 | MIT | props 极简：`state` 五值 + `volume` 0-1 + `variant` 调色；这套"状态少、参数少"的 API 正是大厂感来源 | 不引入 |
| **Wensity `VoiceAuroraWave`** | React+Tailwind，源码入仓 | 站点提供源码分发 | **电平用 spring 平滑再驱动形变**（避免抖动）、"ripples like mercury" 的 SVG 滤波做法 | 不引入（做法照抄，代码自写） |
| **HextaUI voice-mode** | shadcn block | MIT | 快捷键语义：`M` 静音 / `C` 字幕 / `Esc` 结束，以及 captions 双行结构 | 不引入 |

**要点**：这些项目的共同做法是"**状态机驱动视觉，不驱动随机动画**"。我们现在的问题恰恰是动画没有绑状态（为了加而加）。借它们的六态契约，比借皮肤有用得多。

### 3.2 液态/云形（球体形态）

| 技法/项目 | 做法 | 适用性 |
|---|---|---|
| **goo 滤镜**（feGaussianBlur + feColorMatrix alpha 阈值，stdDeviation 9-10、alpha 系数 18~22 / 偏移 -7~-9） | 模糊后把 alpha 拉成硬边，相邻形状自动融合成"表面张力" | ✅ 非常适合"云朵融合/分裂" |
| **feTurbulence + feDisplacementMap**（`type=fractalNoise`，云朵类用 fractalNoise，水波类用 turbulence，scale 可到 170） | 用噪声位移边缘，得到自然不规则的轮廓 | ✅ 云形态主用 |
| **liquid-gooey**（npm，React） | 参数模型很讲究：`springiness 0.5 / wobble 0.5 / stretch 0.36 / trail 0.575`，零 idle 开销、跨浏览器（含 Safari） | ⚠️ 借参数语义，不引依赖（我们球在透明窗里，用它的 layout 融合逻辑收益不大） |
| **liquid glass 系**（bilalgursen 7.1k★ WebGL2 / shuding 1.2k★ SVG 位移 / @vepando Snell 定律估算 + SVG 位移贴图 / react-liquid-glass-effect feTurbulence 零依赖） | 玻璃折射背后内容 | ❌ **悬浮球不可用**（透明窗口背后没有可折射内容）；✅ 可用于主窗口内的浮层、小窗控件条（有背景可折射时才有意义） |

### 3.3 动效库（体积口径，来自官方 reduce-bundle-size 文档）

| 引入方式 | gzip 体积 |
|---|---|
| `motion` 全量组件 | ≈34–43KB |
| `m` + `LazyMotion` 初始 | ≈5KB |
| + `domAnimation`（动画/variants/exit/hover/tap） | +15–24KB |
| + `domMax`（再加 layout / drag / pan） | +25–38KB |
| `useAnimate` mini（纯 WAAPI） | ≈2.3–3.3KB |

**选型：`m` + `LazyMotion` + `domMax`**，因为要 layout 与 spring；预计 gzip +38~43KB。只在三处用：三态形变、语音全屏、列表进出。

### 3.4 音频可视化

| 库 | 体积 | 判断 |
|---|---|---|
| audiomotion-analyzer | 零依赖，~20–30KB min | ❌ 它是"高分辨率频谱分析器"，卖点是 LED 柱、镜像、径向频谱——正是爸爸讨厌的那类观感 |
| wavesurfer.js | 较大 | ❌ 用于播放波形与标注，与我们的"实时说话电平"不是同一问题 |

**结论：自研 Canvas**。我们只需要两样：整体 RMS（已有 `level` 事件）+ 少量频带（AnalyserNode 取 8~12 个重心）。自研能精确控制"细、克制、不发光"。

---

## 4. 设计定案

### 4.1 悬浮球：会呼吸的云（五态）

| 状态 | 视觉 | 参数 |
|---|---|---|
| idle | 一朵三层叠加的柔和云，边缘极慢扰动 | `feTurbulence fractalNoise` baseFrequency 0.006，`feDisplacementMap scale 3`，6s 周期位移 <2px |
| hover | 云体轻微提亮、位移略增 | scale 4，亮度 +3% |
| holding（长按） | 云向中心收拢成环，环走满一圈 | 550ms，与现有 `ORB_HOLD_MS` 一致 |
| listening | 环散成两层声波，半径随 RMS 呼吸 | 复用已有 `level` 事件；弹簧平滑（照 Wensity 的做法，不直接吃原始值） |
| thinking / speaking | 云重新聚拢，聚拢速度随状态；speaking 时脉冲幅度随 TTS 音量 | 0.3deg/s 极慢自转，禁止快速旋转 |

克制原则：idle 不许"一直在动"的观感；所有发光只保留一层柔和外扩（可关）。

### 4.2 实时语音全屏：四层"声场"

- **L0 背景**：底色 + 2% 不透明度噪点，几乎静止。
- **L1 液滴**：中心一个被 `feDisplacementMap` 扰动的圆，音量驱动 `scale 0.94→1.06` 与位移量；不说话时回到 1.0。
- **L2 细环**：1px 弧，弧长 = 平滑后的 RMS，静止 1.2s 后淡到 8%。
- **L3 文字流**：每识别出半句，从句尾"升起"一行（motion spring，位移 8px + 透明度），定稿后转实心并轻微下沉 1px。
- **L4 控件**：底部胶囊（麦克风 / 结束 / 字幕开关），支持 `M` 静音、`Esc` 结束（借 HextaUI 语义）。
- 判停定稿：液滴做一次 0.96→1 的弹性收束，与文字定稿同一帧。

### 4.3 配色（爸爸让我自己定，我定这套）

问题不是"哪个颜色不好看"，是三层结构没拉开 + 高饱和色乱用。定案：

| Token | 值 | 理由 |
|---|---|---|
| 底 `bg` | `#100F0F`（flexoki 纸墨黑，保留） | 已经是对的，不动 |
| 面 `surface-1` / `surface-2` | `#171614` / `#1F1E1C` | 与底色拉开 6%/12% 亮度，替代现在 46% 透明叠层（层次发闷的根因） |
| 描边 `border` | `rgba(255,255,255,0.08)`，聚焦时 `0.18` | 磁贴感靠描边不靠阴影 |
| 主色 `accent` | `#3AA99F` **只用于**状态点、进度、聚焦环 | 现在主色出现频次太高，导致"满屏青绿"的廉价感 |
| 强调 `accent-strong` | `#5BC9BE`，仅用于"正在录音"一处 | 全屏只允许一处高饱和 |
| 文字 | 主 `#EDEAE3` / 次 `#A8A49B` / 弱 `#6F6B63` | 三级足够，不要再加第四级 |
| 圆角 | 卡片 12 / 按钮 10 / 胶囊 999 | 统一，禁止混用 |
| 阴影 | 仅浮层：`0 8px 24px rgba(0,0,0,0.35)` | 卡片不要阴影，改描边 |

另外两条硬规则：**禁止渐变边框与霓虹发光**（廉价感最大来源）；**字号阶梯收成 13/14/16/20/28 五档**，标题 600、正文 400、行高 1.7。

---

## 5. 快捷键

| 键 | 行为 |
|---|---|
| `Ctrl+Alt+Space`（按住） | 按住说话：按下开麦，松开结束并发送（helper 钩子提供 keyup） |
| `Ctrl+Alt+Space`（轻按 <180ms，降级路径） | 作为"按一次开、再按一次关"的等价操作 |
| `Ctrl+Alt+Enter` | 语音听写：填入输入框，不自动发送（DEC-04） |
| `Alt+M`（保持） | 显示/隐藏悬浮球 |

失败与冲突：注册/钩子失败时在设置页显示原因（含"被其他程序占用"与"helper 未就绪"两种），并给改键入口。

---

## 6. 落地顺序

- **P0 开发机模型就位**：三个模型下载 + SHA 校验 + 四引擎同音频对照表。
- **P1 按住说话**：C# 钩子扩展 + 事件转发 + 自检项 + 降级路径。
- **P2 下载中心**：四阶段 + 速度/剩余 + 断点续传 + 失败分类。
- **P3 视觉**：云形态球、语音全屏声场、三态 spring（引入 motion）、配色令牌替换。
- **P4 快捷键设置页**：三个动作可改键、可禁用、冲突提示。

每阶段的验收方式（都可跑）：
- P0：`getAsrConfig()` 返回 `sherpa-stream`，三张卡显示已下载；对照表里四引擎输出并存。
- P1：在浏览器、记事本、游戏窗口三个前台场景按住说话都能录；`--self-test` 通过且注入事件被过滤。
- P2：断网重连能从断点续；改错 SHA 必报 `sha256 不匹配` 且不破坏旧模型。
- P3：录屏对比 2.8.20 与新版三态切换 + 语音全屏；包体 gzip 增量 < 45KB。
- P4：改键后立即生效，冲突键给出明确提示。

---

## 7. 成本账

| 项 | 增量 | 买到什么 |
|---|---|---|
| 三个模型（开发机） | 493MB 磁盘，**不进包** | 可实测的四引擎对比，决定正式包默认引擎 |
| `motion`（m+LazyMotion+domMax） | gzip +38~43KB | 多段编排可控，不再手写补间 |
| 云形态 / 声场 / 波形 | 0KB 依赖 | 可辨识的品牌感，下载量不涨 |
| 按住说话 | 0KB 依赖、几十行 C# | 最低延迟的操作链路 |
| 下载中心 | 0KB 依赖（改造现有 downloader） | 用户不再怀疑"是不是卡死了" |
| 提示词 | **0 增量** | 本轮不碰提示词 |

---

## 8. 执行记录（v2.8.21 落地，含纠错）

### 8.1 四引擎实测（2026-12-25，本机 RTX 5060 / R5 5500X3D）

同一批 fixture，脚本 `scripts/dev-asr-compare.mjs` 实跑（原始数据 `artifacts/asr-compare-*.json`）：

| 音频（时长） | whisper base-q5_1 | zipformer-14m | paraformer-zh-en-stream | sensevoice-small |
|---|---|---|---|---|
| 「打开记事本」(1.35s) | 打开机试本 ❌ 1136ms | 打开机市本 ❌ 1785ms* | **打开记事本** ✅ 2199ms* | **打开记事本。** ✅ 2068ms* |
| 「会议纪要整理成三条重点」(3.85s) | 会议职要…3条重点 ❌ 1207ms | **全对** 96ms | **全对** 243ms | **全对** 135ms |
| 「语音输入测试…天气真不错」(4.10s) | 宇英书入测…天气证 ❌ 1215ms | 语音书入册…天天天气阵 ❌ 105ms | 语音输入册…天气阵 ⚠️ 257ms | 语音输入册…天气正 ⚠️ 128ms |
| 「请立即停止」(1.62s) | ✅ 1111ms | ✅ 44ms | ✅ 116ms | ✅ 63ms |

\* 首句含模型加载（1.7–2.2s 一次性），后续单句 RTF 0.02–0.07。

结论（已落到代码，不是只写在文档里）：
- **默认引擎改为 `sherpa-stream` + paraformer**（`voice-asr-sherpa.cjs:resolveActiveEngine`）。理由是最关键的一类命令「打开记事本/计算器」只有 paraformer 与 sensevoice 全对，而 whisper 与 zipformer 都听错；延迟同时低 4–10 倍；paraformer 还能出 partial。
- 用户没明确选、默认模型又没装时，再看另一个本地引擎（sensevoice）装没装；两个都没有才回退 whisper。这条链路保证「选了增强但模型丢了」也不会开麦没反应。
- 判停参数仍按 whisper 口径（760ms/38 块）。切流式后这部分要重新标定，**本轮未标定**，属已知待办。

### 8.2 本轮纠错（写下来避免下次重犯）

1. 下载器 `onProgress` 的字段是 `bytesDone/totalBytes/fileName/fileIndex/mirrorUrl`，不是 `receivedBytes`；`getModelsStatus` 是 async。按错字段写进度条会永远显示 0%。
2. `speech-asr.exe` 是长驻 JSON-Lines 进程（`begin → pcm → end`），不是「传文件转写」的 CLI；`SpeechAsrClient` 的事件接口是 `onEvent(fn)`，不是 `on('event')`。
3. whisper 模型在 `dist/electron-runtime/whisper/models/ggml-base-q5_1.bin`，`-m` 必须带 `models\` 前缀，否则 server 起不来且 health 检查只会表现为「未就绪」。
4. 渲染层 useEffect 不能写在 `if (!envEnabled) return null` 之后（ESLint rules-of-hooks 会红，且 React 会真的乱序）。
5. 桌面测试目录是 `desktop/tests/`；`magpie-boot.test.mjs`、`worker-supervisor-client.test.mjs` 用 `bun:test`，必须用 `bun-sidecar/bun.exe test` 跑，node 跑必红（不是回归）。

### 8.3 与方案 v2 的偏差（按真实证据修正）

- **没有引入 `motion`**：本轮所有动效用 CSS/Canvas 完成（云呼吸、goo 融合、声带叠加）。原因：先把「窗口形变与内容入场时序」这块取证清楚再决定要不要加依赖；当前 npm/bun 安装在本机不稳，为一个尚未定位的「生疏感」先加 40KB 依赖，属于用工具掩盖问题。若下一轮定位到"需要可中断的布局动画"，再引入。
- **P2 下载中心**：现有 `VoiceAsrModelsCard` 已有百分比、取消、设为默认、SHA 校验；本轮只改文案与默认值，未新增页面。**断点续传仍未实现**（方案里 P2 的验收项之一，未达成，不冒充）。
- **P4 改键**：设置页已能开关「按住说话」并显示当前是原生钩子还是降级通道，但**自定义组合键的输入控件未做**，目前固定 Ctrl+Alt+Space。

### 8.4 实机验收后补的三处修正（2026-12-25 晚）

在干净解压目录里逐屏看设置页时发现三个「功能对、话说不清」的问题，全部修掉后重建：

1. **新用户会看到一句与自己无关的提示**。原来只要 `fallbackReason` 存在就显示「你保存的增强模型未就绪」，可默认引擎已改成 Paraformer，全新安装必然是 `model_not_installed`——用户从没选过，却被暗示「你选的东西丢了」。现在后端多回一个 `savedEngineRaw`，为空时文案改成「增强模型还没下载，当前用随包 Whisper 顶着」。
2. **下载完不自动启用**，还要再点一次「设为默认」，与「一键下载」的承诺不符。改为下载成功即 `setAsrEngine` 并提示「已自动切换启用」，启用失败才保留原引擎并说明原因。
3. **点下载后一段时间没有任何反馈**（237MB 在慢网下几十秒），容易被当成卡死。改为点击即写入 0%，进度条立刻出现「下载中」；失败则清掉这条占位进度。

另外补了一处合规门槛：**按住说话此前会绕过首次隐私确认**直接开麦（`startFresh` 内部无条件写 ack）。现在外部触发（PTT / 长按球）在 `privacyAck` 为假时不开麦，只在语音条上提示先去小窗确认一次。这条不是体验问题，是「不能让麦克风在你没被告知的情况下打开」。

实测结果：把三个模型放进便携目录 `data\voice-models` 后重开，设置页「当前生效」由「Whisper 随包」变为「流式增强引擎」，Paraformer 行显示「当前使用」、三张卡均为「已下载」，回退提示消失——说明「模型就位即自动启用」这条链路在真实打包环境里通。

## 9. 语音操控「关思考就变蠢」：调研结论与改法（v2.8.22，2026-12-25）

### 9.1 问题定性

用户验收结论：语音操控关掉思考后模型太蠢，很多事做不了，功能只算雏形。这不是模型差，是**我们把延迟从「模型能想多少」里省**——方向错了。

v2.8.19 里 `voiceAgentClient` 恒定发 `thinking: 'off'`（注释写着「思考链会把首字延迟推到 5~20s」）。当时解决的是「说完半天不开口」，代价是模型在控件表里选不中目标：跨应用填表、要求核对结果、批量处理这类任务基本做不成。省下的首字延迟还不够它多试错两轮。

### 9.2 同类开源项目怎么做的（这轮实际查到的）

| 项目 | 许可 | 关键机制（与本问题直接相关） |
|---|---|---|
| **MiniSkydive**（南大 MiG） | Apache-2.0 | **fast mode 立刻执行界面动作与口语回复，planning mode 才做成功校验、回看之前屏幕、跑 shell**；本地流式 SenseVoice；声明约 320ms |
| **Opensky**（Saad Kamal） | MIT | **能用本机判定的指令（open calculator / scroll down）根本不调模型**，只把要看屏幕的请求发出去；DeepSeek 那一路默认 thinking off；14 种模型连接；语音滚动实测 266ms |
| **SlimSkydive**（Mosi-AI） | MIT | 分阶段延迟表：**AX + 控件标注在用户说话时就预取（额外等待 0ms）**；流式 JSON 收齐动作即执行（98–175ms）；DeepSeek V4.1 Flash 关思考下 660–930ms/次操作 |
| **localdive**（Eschatia Labs） | Apache-2.0 | 每步「**截屏 + 读无障碍树 → 决策模型一次前向给带标签动作打分 → ≥阈值执行、<阈值问人 → 执行后检查屏幕是否变化**」；Do / Show me 双模式 |
| **open-skydive**（Valen-Team） | Apache-2.0 | 本地 ASR + 规划模型 + **Dexter-1（0.8B VLA）独立找点击位置，与计划模型不一致就取消点击**（双模型交叉校验） |
| **ai-os-desktop**（Windows only） | MIT | 13 个桌面工具（读控件/点/输入/按键/滚动/开应用/截图问视觉模型/等待），**不暴露命令执行工具**；复用本地 SenseVoice；F8 与 Ctrl+Alt+Space 热键 |
| **Skydive-Neo**（arXiv 2612.36607） | 论文 | 27B VLM + slot-selective CrossLink + MTP 投机，470ms，OSWorld-Verified 上逼近 Skydive——说明「快」也可以靠投机解码而不是砍推理 |

共同点只有一句：**延迟从「等待」里省（预取、本地直通、早停、投机），不从「模型能想多少」里省**。没有一家是靠全局关思考做到能用的。

### 9.3 这一版落了什么

1. 新增 `web/src/lib/voice-intent-class.ts`：本地正则按句子形态分三档，零额外模型调用、微秒级，命中依据写进返回值的 `reason` 便于回看。
   - `off`：确定性短指令（打开/关闭/切到/点/输入/滚动…，≤16 字，无并列或顺序词）
   - `minimal`：默认档（普通问答、指代不明）
   - `medium`：连接词（然后/接着/并且…）、核对检查、条件分支、批量遍历、跨应用搬运、整句 >24 字
2. `voiceAgentClient` 的 `thinking` 由 `classifyVoiceTurn(text).thinking` 决定，不再恒定 off。
3. 提示词加两条：允许选控件前想一两句（原提示只强调「简短」，模型会把简短理解成不许推理）；多个相似控件或控件表看不出布局时改用 `screenshot`。实测整段 systemPrompt 730 字符（预算 ≤900），工具列表仍是 `desktop_observe/desktop_act` 两个，前缀缓存不变。
4. 契约测试替换：旧用例断言「恒定 off」已删除，改为断言短指令 `off`、跨应用复合句 `medium`、模型选择照常透传；新增 10 条分档用例。

### 9.4 还没做的（下一轮优先级）

（1、2 已在 §10 落地，此处保留原始排序供回看。）

按收益排序，都是上面那些项目里已验证有效的机制：

1. ~~**动作后验证（verify-after-act）**~~ → §10.1
2. ~~**说话时预取**~~ → §10.1
3. ~~**plan 车道的口语先行确认**~~ → §11.1（P5）
4. **控件标注（SoM/编号）**：`desktop_observe` 给控件编号并在截图模式下画标记，让模型点编号而不是复述控件名——open-skydive 的双模型校验也是建立在「位置可独立定位」之上的。
5. ~~**思考档位可见**~~ → §11.1（P5，声场/小窗显示车道，未上 SkyStep 行）




## 10. 动作后原生校验 + 说话时预取（v2.8.23，2026-12-25）

### 10.1 落地

1. **新增 `desktop/helper/UiaVerify.cs`**（`build-desktop-helper.mjs` 自动编进 desktop-helper.exe，无新依赖）：动作前捕获「前台窗口句柄 / 结构变化计数 / 焦点元素 RuntimeId」，动作后等任一维度变化即返回 `{changed, by: foreground|structure|focus, ms, polls, budgetMs}`，超时兜底。校验白名单：`invoke / click / press / open_app / focus`；**不校验 `type / scroll / maximize`**——它们的生效维度 UIA 未必发事件，宁可不说也不误报失败。等待切成 ≤20ms 的 `UiaSignalHub.SleepSlice`（有订阅走 StructureChanged 信号，无订阅 Sleep 兜底，与 `WaitForChange` 同一套轮询兜底原则）。`--self-test-verify`：0ms 预算 3ms 内返回、60ms 预算实花 69ms（3 次轮询）、预算钳制 800ms。
   - 零额外模型调用：**没有**照搬 MiniSkydive 的 reflector（动作后再发一轮低思考 LLM 判断成败，每次动作多 1 轮，方向反了）。这里只做本地 UIA/User32 观测，把「有没有变化」作为事实交给主循环里的模型。
2. **透传**：`desktop-agent-server.cjs` 不吞动作返回里的 `verify`；`bun-sidecar/src/tools/desktop.ts` 把 `changed` 折进结果 JSON，尾行提示按事实分两支——`changed=true` → 「已确认生效：N ms 内检测到 ×× 变化」；`changed=false` → 「未检测到变化：先 observe 看现状，不要原样重复同一动作（勾选/输入类静默生效可忽略）」。结果仍 ≤1600 字符预算。
3. **说话时预取**：`SpeechVad.onSpeechStart` → `live.prefetchDesktop()` → helper `prefetch`（main.cjs 用同一个 `dcControl` 下发，失败静默）采集一次前台窗口快照入单槽缓存。下一次 `snapshot` 同时满足 ① 同一 hwnd ② 年龄 ≤2500ms ③ 标题与窗口矩形未变 ④ 预取之后结构变化计数没涨 ⑤ 缓存控件上限 ≥ 请求上限 → 直接返回并带 `fromPrefetch:true / prefetchAgeMs`；**单次消费**，取走即清空，绝不复用旧快照。`usePrefetch` 由服务端默认 true，模型不可关。
4. **提示词**（`DESKTOP_VOICE_SYSTEM_PROMPT`）：加一条 Windows 键盘捷径常识（Ctrl+L / Ctrl+T / Alt+Tab / Ctrl+O/S / Esc / Ctrl+A，取自 OpenSkydive 的 Windows 优化提示并压缩）+ 一条 verify 语义说明。整段 systemPrompt 实测 **886** 字符（预算 ≤900；加之前 730），工具仍是 `desktop_observe / desktop_act` 两个、前缀保持稳定。

### 10.2 实机测量（本机 Windows，desktop-helper.exe 直连，Node 往返计时）

| 场景 | 结果 |
|---|---|
| 冷采集前台记事本（15 个控件） | 210ms（helper 内部 195ms） |
| 预取同一窗口 | 20ms（helper 内部 18ms） |
| 命中预取后的 snapshot | **6ms**，`fromPrefetch:true, prefetchAgeMs:6`（比冷采集省 ~200ms，约 35×） |
| 预取单次消费 | 紧接着再 snapshot 未命中，走实时采集 |
| 桌面（explorer，38 控件） | 冷 137ms / 预取 37ms / 命中 6ms |
| `open_app notepad` 的 verify | `changed:true, by:foreground, ms:0` |
| `focus` 已在最前的记事本 | `changed:false, ms:151`（如实：本就在前台；返回体另有 `focused:true`） |
| `click` 状态栏静默区 | `changed:false, ms:156`（如实：点了没反应 → 提示模型 observe 而不是再点一次） |

### 10.3 实机暴露的纠错

- 第一版所有命令统一 150ms 预算：实测 `open_app notepad` 从启动到抢到前台**超过 150ms**（首轮拿到 `changed:false`，但窗口随后确实出现了）。改为按命令给预算：**open_app 700ms / invoke 260ms / 其余 150ms**。有变化就提前返回，预算只决定「什么都没发生」时等多久，正常路径不增延迟（上表 open_app 的 ms=0 即为证）。
- 冒烟脚本会切前台（focus / open_app）。跑第二次时发现爸爸正在用电脑（ego 浏览器在前台），已关闭冒烟留下的两个「无标题 - 记事本」进程、清掉临时脚本，并停止继续抢占桌面的冒烟；后续再补「点菜单→结构变化」的正样本要挑爸爸不用电脑的时段。

### 10.4 还没做（9.4 剩余）

3. plan 车道口语先行确认（medium 时先 TTS 一句「我看一下」，把思考藏进这句话）；
4. 控件标注（SoM/编号），截图模式点编号而非复述控件名；
5. 思考档位在 SkyStep 行可见（区分「没听懂」和「在想」）。

## 11. 延迟从等待里省（v2.8.24，2026-12-25）

原则不变：**不从模型思考里省，从「等」里省**。这一轮五个改动，全部是纯本地、零额外模型调用。

### 11.1 落地

1. **P1 自适应判停**（`voice-vad.cjs` 的 `pauseBlocksFn` + `voice-service.cjs` 的 `pickPauseBlocks`）
   - 读码纠错：原以为 live 判停是 760ms，实际 `pauseBlocks` 在流式引擎下**已经是 20 块 = 400ms**，760ms（38 块）只在回退 whisper 时生效。所以这轮做的是「短句再收紧」而不是「从 760 降下来」。
   - 实测依据（`SpeechAsrClient` paraformer-zh-en-stream，逐 20ms 块喂 `scripts/fixtures/voice-zh-*.wav`）：partial 约每 430ms 更新一次，`end()` 收尾只要 57–80ms；1.35s 的「打开机事本」在 1370ms 已是最终 partial。真正在等的是 VAD 暂停窗。
   - 规则：仅 `s.isLive && useSherpaStream`、句中累计 ≤2s、partial 去标点后 1–12 字、且结尾不是悬垂词/悬垂动词（`的/了/把/然后/…`，以及 `打开/关掉/切换到/…` 这类宾语还没说的动词原形）→ 12 块 = 240ms；其余一律保持 20 块。短指令预计省约 **160ms/句**。`pauseBlocksFn` 返回非法值时回退固定 `pauseBlocks`。
2. **P2 会话预热**（`web/src/lib/voiceAgentClient.ts` 新增 `warmup()`；`useLiveVoice.startFresh` 开麦成功后后台调用）
   - 把首句才付的「`POST /sessions {runtime_mode:'desktop-voice'}` + WS 握手 + sidecar 会话初始化」挪到开麦那一刻，和用户说话并行。预热失败静默，首句 `ensureReady()` 会自行重试（有单测覆盖「预热 503 → sendTurn 仍成功」）。
3. **P3 动作后自动预取**（`DesktopHelper.cs` 的 `MaybePrefetchAfterWindowChange` + `UiaControls.SelfTestPrefetch`）
   - 复用 §10 的 verify：动作的响应**先发出去**，如果 `verify.changed && verify.by === "foreground"`（open_app 起窗口、Alt+Tab 切窗口），立刻在新前台窗口上 `Prefetch(96)`，与模型思考时间重叠。就是「已发出去的包不改、只多做一件后台事」，任何失败吞掉。
   - 新增 `--self-test-prefetch`：`{"ok":true,"hitOnce":true,"singleUseMiss":true,"capMiss":true,"controls":57}`（命中一次 / 单次消费 / 上限不足不命中 三条全过）。
   - 未做：真实前台切换的端到端冒烟——上次冒烟发现爸爸正在用电脑，这轮不再抢前台；等桌面空闲再补 `open_app notepad → snapshot 命中 fromPrefetch:true` 的正样本。
4. **P4 本地按键直通**（`voice-local-intent.cjs` 的 `PRESS_INTENTS`；`voice-live-controller.cjs` 新增 `setDesktopKeyRunner`；`main.cjs` 接 `dcControl.execute("press", {keys}, 10_000)`）
   - 12 条整句锚定说法：往下/往上翻页（PageDown/PageUp）、滚到底部/回到顶部（Ctrl+End/Home）、切换窗口（Alt+Tab）、复制/粘贴/全选/保存/撤销（Ctrl+C/V/A/S/Z）、回到桌面（Win+D）。命中即 0 token 执行并本地朗读确认；执行器没接或抛错就回退 Agent（单测覆盖：缺 runner → `action:'send'`；执行器 `{ok:false}` → 说「这个操作没成功，请再说一次」而不谎报成功）。
   - **被测试拦下的设计**：原本还想收「关闭当前窗口」（Alt+F4），RT-01 对抗样本里它属于明确不得本地直通的高危动作（可能丢未保存内容）→ 已删除，关闭窗口继续走 Agent 审批链。带宾语/去处/连接词的说法（「复制这个文件到桌面」「保存并关闭」「切换到微信」）全部不命中。
5. **P5 plan 车道口语先行 + 档位可见**（`useLiveVoice.ts`、`VoiceStage.tsx`、`voice-stage.css`、`LiveVoiceBar.tsx`）
   - 仅 `lane === 'plan'`（medium 档）时挂 450ms 定时器：到点仍处 thinking 且没有任何 token（`replyStartedRef` 兜底）才 `bridge.speak('我看一下', {live:true})`；450ms 内出字的快模型会被首字取消，**不给快模型加任何延迟**。打断 / 停止 / 错误 / 本地直通都会清掉定时器。
   - 声场顶栏与小窗阶段行显示车道小签「快车道 / 标准 / 规划」（带 title 说明），本地直通标记为「快车道」。用的是语义 token（`bg-secondary` 等），不写死色值，避免明暗主题下对比度翻车。

### 11.2 验证（本机）

| 项 | 结果 |
|---|---|
| Electron 主进程 `node --test desktop\tests\*.test.mjs` | **82 pass / 0 fail**（新增 `voice-adaptive-endpoint.test.mjs` 4 例；VAD 动态窗 2 例；本地按键 2 例；按键接线 1 例） |
| 主进程 bun 专项（magpie-boot、worker-supervisor） | 23 pass / 0 fail |
| `bun-sidecar` `bun test` + `bunx tsc --noEmit` | 813 pass / 1 skip（既有 POSIX 项）/ 0 fail；tsc 0 错 |
| `web` `bun test`（voice-agent-client / voiceIntentClass / live-fast-model） | 22 pass / 0 fail；`bun run typecheck` 0 错 |
| `desktop-helper.exe --self-test-prefetch / --self-test-verify / --self-test-signal` | 全 `ok:true`（57 controls; prefetch hitOnce/singleUseMiss/capMiss；verify zeroBudget 2ms / sixtyMs 73ms；signal 0 句柄泄漏） |

### 11.3 本轮纠错（写下来避免重犯）

- 假设「live 判停 760ms」是错的：760 只在回退 whisper 时生效，流式下已是 400ms。改前先读代码，不要照抄上一轮笔记里的数字。
- 「关闭当前窗口」不该本地直通：现有 RT-01 对抗测试直接拦截，证明安全边界用例是有效的，新增本地意图前先跑它。
- 悬垂词表第一版只有语气/连接词，漏了动词原形（「帮我打开」结尾是 开，不在表里）→ 增加 `HANGING_VERB` 与「个」，并加测试固定这些结尾不得收紧判停窗。
- 小窗车道签一开始写死亮色（`#7FD1C8`），浅色卡片上对比度会很低，改成 `bg-secondary/text-foreground/70` 语义 token。

### 11.4 还没做（顺延）

- 控件标注（SoM/编号，§9.4 第 4 项）；
- 真实前台切换下「open_app → 自动预取 → observe 命中」端到端正样本（需桌面空闲）；
- SkyStep 行内显示车道（目前只在声场与小窗阶段行可见；SkyStep 的入参来自工具调用，车道信息需要前端通道带过去，单独排期）。

## 12. 控件编号（SoM）+ 真实前台预取正样本 + 对照实验（v2.8.26，2026-12-25）

本轮还 §11.4 的两笔 UX/证据债：① 真机「前台切换 → 自动预取 → observe 命中」端到端正样本；② 控件编号（SoM）。顺带补一个 SoM 小样本对照实验回答「编号是不是真的比 16 位 id 好、要不要默认开」。SkyStep 行内车道继续顺延。

### 12.1 真机前台切换 → 自动预取 → observe 命中（还 §11.4 债 2）

- 新增 `scripts/desktop-e2e-form.ps1`：受控 WinForms 窗体（两个同名「发送」+「取消」+ 输入框「草稿框」+ 复选「记住我」+ 状态 Label；脚本自己把控制台 `ShowWindow(0)` 藏掉、到点自关、stdout 打一行窗口句柄）。
- 新增 `scripts/desktop-prefetch-e2e.mjs`：真链路 `desktop-agent-server(HTTP) → desktop-control → desktop-helper.exe`。起两个受控窗体（Park 560,80 / Target 80,80），先 `focus(Target)` 制造一次真实前台切换 → 下一拍 `snapshot {usePrefetch:true}` 必须 `fromPrefetch:true`、`age<2500ms`、含 2 个「发送」→ 再下一拍必须不再命中（单次消费）。
- 实测（PASS，2026-12-25）：
  - `focus`：`focused:true`，`verify:{changed:true,by:"foreground",ms:0,polls:1,budgetMs:150}`，`focusFallback:false`，wallMs 199；
  - `snapshot-hit`：`fromPrefetch:true`，`prefetchAgeMs:5`，`controls:9`，wallMs 523（含等 helper 把预取采完的排队时间，真实场景这段被模型思考覆盖）；
  - `snapshot-live`：`fromPrefetch:false`，`controls:9`，wallMs 195；
  - checks 全 true（formFocused / focusVerifiedForeground / hitAfterSwitch / hitFresh / hasSendButtons / secondMiss）。
- 纠错（写下来避免重犯）：
  1. `desktop-e2e-form.ps1` 必须带 UTF-8 BOM：Windows PowerShell 5.1 按 ANSI 读中文，窗体标题/按钮解析直接失败。改完用 `[IO.File]::ReadAllBytes` 查前 3 字节是 239,187,191。
  2. Node `spawn` 不能开 `windowsHide: true`：STARTUPINFO 带 SW_HIDE 会让 WinForms 首窗被隐藏，UIA 采不到子控件、focus 也失败；必须 `windowsHide:false`，控制台由 ps1 自己藏。
  3. 前台被 `TextInputHost.exe`「Windows 输入体验」占着时，`AttachThreadInput + SetForegroundWindow` 会被前台锁静默拒绝（`focused:false`）→ `UiaControls.Focus` 加兜底：常规路径后 `fg != h` 就 `SwitchToThisWindow(h, true)`，sleep 70ms 重读 `GetForegroundWindow`，返回体加 `focusFallback:true` 如实上报。

### 12.2 控件编号（SoM）

设计原则（写进代码注释）：编号**全局递增、永不复用**（不做每拍 1..N 重排——避免模型手里的旧编号在下一拍指向别的控件；旧编号对应控件消失就走 `stale_target`，不会误点）；编号池上限 9999，用尽退回 16 位 id；id 与编号并存，旧 id 仍可解析（向后兼容 + 回退）。

实现：

- `desktop/helper/UiaControls.cs`：`MaxControlNo=9999`、`NumberFor / TryResolveNumber / TryLookupToken`（先查 id 再数字→id）、`CollectChildren` 行里带 `n`、最近行缓存 `RememberRows/RecentRows`、`Snapshot(..., bool recordHistory=true)`（截图标注内部采集传 false：强制全量且不写增量基线）、`AnnotateScreenshot`、`SelfTestNumbers`（`--self-test-som`）。
- `desktop/helper/DesktopDiff.cs`：`DiffRow.No` + `RefOf`（`+`/`~`/`-` 行首列统一用编号）；自检场景 `numberedRef`。
- `desktop/helper/DesktopActions.cs`：`ResolveElement` 走 `TryLookupToken`；新增 `ClickByTarget`（UIA 取当前 BoundingRectangle 中心再点，返回 `method:"uia-center"`）；`Screenshot(..., annotate)` 先标号再编码，返回 `annotated/marked`。
- `desktop/helper/DesktopHelper.cs`：`--self-test-som`；`click` 只给 `targetId` 走 `ClickByTarget`；`screenshot` 支持 `annotate`。
- `desktop/electron/desktop-control.cjs`：`rememberSnapshot` 给 `labels` 加数字别名（entry 带 id）。`desktop-agent-server.cjs`：`click` 可只给 targetId（`expectedWindow` 默认当前缓存窗口）；`screenshot` 透传 `annotate`。
- `bun-sidecar/src/tools/desktop.ts`：`compactControlTable` 首列 `controlRef`（有 `n` 用编号否则 id）、表头写「targetId 填首列编号」；`desktop_observe` 无论纯文本还是纯截图都先 `snapshot`（注册编号 + 标注复用同一次采集），纯截图文案注明「图上琥珀色数字 = 控件编号（已标 N 个，与文本表同号）」；`ACT_PARAMS.targetId` 说明补「编号或旧 id」。工具 JSON 体积：`desktop_observe` 584（≤968 硬预算）、`desktop_act` 1070。
- `bun-sidecar/src/kernel/persona-prompt.ts` 语音系统提示词：第 3/4 条改成「默认 mode='controls' 读控件表（首列是控件编号）…看不出布局用 screenshot：图上琥珀色数字即编号」「invoke/type(targetId=编号)，不支持才 click」；压缩后常量 768 字符，真实 `session.systemPrompt` 887（≤900 硬预算）。
- 截图标注版式：琥珀底黑字 12px 小牌，**钉在控件左上角**（牌中心=控件左上角，半压边），不挡控件自己的文字。

验证：

| 项 | 结果 |
|---|---|
| `bun-sidecar` `tsc --noEmit` | 0 错 |
| `bun-sidecar` `bun test`（全量） | 814 pass / 1 skip（既有 POSIX 项）/ 0 fail（新增 SoM 用例：编号首列、无编号回退 id、纯截图提示、click 只给编号） |
| `desktop` `node --test`（22 文件） | 84 pass / 0 fail（新增 click-by-number 只下发 targetId、screenshot annotate 透传；新建 `desktop-control-numbers.test.mjs`） |
| 助手自检 6 项 | `--self-test` / `-diff` / `-prefetch` / `-verify` / `-signal` / `-som` 全 `ok:true`（som: stable/unique/resolve/rejectInvalid/unknownMiss） |
| 真机 `scripts/desktop-som-e2e.mjs` | PASS：snapshot 9 控件 maxNo 13 → `invoke-by-number`(8) pattern=toggle state 变 true、编号不变(8)，227ms → `click-by-number`(7) `method:uia-center` clickedAt[438,285] `verify:{changed:true,by:"focus",ms:30}`，173ms → `screenshot-annotated` marked 9、684×539、26658B、108ms |

肉眼复核 `dist/som-annotated-sample.jpg`：第一版把牌子画在控件中心，挡住了「发送」按钮文字（模型要靠读字在两个同名「发送」里二选一）→ 改成左上角挂牌后重编（`desktop-helper.exe` sha256 `78f21b55…`）重跑，文字全部可读。

### 12.3 SoM 小样本对照实验（编号 vs 16 位 id，默认开不开）

方法（`scripts/som-pilot-capture.mjs` 采 fixture → `scripts/som-pilot-tasks.json` 题目 → `scripts/som-pilot.mjs` 跑批）：

- fixture 是真实系统窗口的 UIA 快照：记事本(空白) 15 控件、资源管理器(docs) 64 控件（截断）、设置(显示) 33 控件。本机没有计算器 Appx（点了只弹「选取应用」）所以没采。
- 17 道中文语音式指令，含真实歧义：两个同名「名称」类列单元、12 个同名「名称」edit 里选最上面那行。
- 唯一变量是首列引用写法：`hex` = 现状 16 位 id 表；`num` = 编号表。两套表喂**同一批控件**（按 hex 表在 2320 字真实预算内能放下的行取子集：explorer 前 55 行），脚本断言每题目标必须在这个共有子集里，避免截断偏差。
- system 用语音车道真实提示词 + 「本轮只输出 JSON {\"targetId\":\"...\"}」；每模型每题每格式 3 次（temp 0.6、max_tokens 2048）；走本机网关 `http://127.0.0.1:3425/v1`。

| 模型 | 格式 | 选对 | 选错控件 | 抄错/无效 | 网关错 | 平均 prompt_tokens | 平均表字符 |
|---|---|---|---|---|---|---|---|
| deepseek-v4.1-flash | hex | 48/51（94.1%） | 3 | 0 | 0 | 1283 | 1525 |
| deepseek-v4.1-flash | num | 47/51（92.2%） | 4 | 0 | 0 | **988（−23.0%）** | 1039 |
| glm-5.3-flash | hex | 48/51（94.1%） | 2 | 0 | 1 | 1378 | 1525 |
| glm-5.3-flash | num | 48/51（94.1%） | 3 | 0 | 0 | **1061（−23.0%）** | 1039 |

结论：

1. **准确率没有统计差异**（±1/51 ≈ ±2% 属噪声）；两模型剩下的错题都是 UIA 原生命名反直觉——「把文档往回滚一屏」选成了「小幅度后滚」（真实语义应是前滚），以及一次把资源管理器的「名称」列头（UIA 里 role 是 edit）错选成旁边的「筛选器下拉列表」。都与引用写法无关，列入后续候选。
2. **编号表稳定省 23% 输入 token**（1283→988 / 1378→1061），输出也更短更不容易抄断。
3. **同预算装得下更多控件**：2320 字预算下编号表能放 55 行，hex 表只放得下 34 行（资源管理器 64 个控件 hex 表丢了快一半）。语音场景「表越全、模型越不容易要求二次观察」——这是编号比省 token 更值钱的地方。
4. 决定：**SoM 默认开启，不加开关**；旧 16 位 id 仍能解析，兼容任何旧习惯/旧记录。

纠错（写下来避免重犯）：

- 第一次跑批 `max_tokens=80` 时思考型模型（glm-5.3-flash）回了一堆空内容，差点误判成格式问题；查 `usage.completion_tokens_details.reasoning_tokens`（一次推理就 740 token 才吐 1 行 JSON）→ 提到 2048 重跑，空答清零。评测思考型模型必须给足输出预算，否则把「模型慢/预算不够」算到格式头上。
- `opencode-zen-free/mimo-v2.6-flash-free` 跑到一半 HTTP 429 `insufficient_quota`，免费通道结果不完整，只作旁证、不当主证据。
- 模拟表头时曾用 hex 表预算切了 34 行，导致原题 `ex-sec(n=80)` 在 hex 表外、会造成「hex 没得选」的假偏差 → 换题为 `ex-ext(n=60)` 并在脚本里断言目标必须在共有子集内。
- 一次性跑 102 次调用在前台 2 分钟会超时，改后台任务 + 脚本内单次请求超时重试；网络超时不能让整组跑批崩掉（`callModel` 吞掉并记 `error` 结果）。

### 12.4 收口验证（v2.8.26）

| 项 | 结果 |
|---|---|
| `desktop` `node --test`（22 文件，排除 magpie-boot/worker-supervisor-client） | 84 pass / 0 fail |
| `desktop` `bun test` 专项（magpie-boot、worker-supervisor-client） | 23 pass / 0 fail |
| `bun-sidecar` `bun test` + `tsc --noEmit` | 814 pass / 1 skip（既有 POSIX 项）/ 0 fail；tsc 0 错 |
| `web` `bun test` + `tsc --noEmit` | 782 pass / 0 fail；tsc 0 错 |
| 助手 6 项自检 | 全 `ok:true` |
| `scripts/desktop-prefetch-e2e.mjs` / `scripts/desktop-som-e2e.mjs` | PASS / PASS |

### 12.5 顺延

- SkyStep 行内显示车道（§11.4 第 3 项）；
- UIA 反直觉命名（「小幅度前滚/后滚」）在观察表里补方向提示（如「前滚=内容往上/往回翻」）；
- 「名称」列头 role=edit 的定位加固（资源管理器列表头）；
- 观察表拿到执行编号解析统一（click/invoke/type 已通，scroll/focus 按编号未加）。
### 12.6 收口时顺手修掉的 CI 红

- 推送后 `Frontend` workflow 在「Brand color guard」挂了：`web/src/components/companion/OrbView.tsx` 里云体径向渐变 3 个 `stopColor`（#FFFFFF/#E8E9E4/#B9C6C2）和长按进度环 `stroke="rgba(91, 201, 190, 0.9)"` 是硬编码色（上一轮悬浮球云体上线时漏跑守卫）。修法：`web/src/companion-orb.css` 的 `:root` 新增 `--orb-cloud-hi/mid/low` 与 `--orb-ring`，OrbView 只引用变量；`check-hardcoded-colors.mjs` 222 个 TSX 全过、间距守卫过、web typecheck 0 错。外观不变（同一组色值），只是挪到 CSS 变量。
- CI 最终 5 项全绿（Frontend / Sidecar (Bun) / Bun Backend / Build Verify / Security Checks，HEAD `2e893703`）。
- 重搭 2.8.26 便携版（含该修复）：`MaxmaHere-2.8.26-portable-x64.zip` 462,390,256 字节，sha256 `e025874a…`，19101 条目、0 voice-models；便携冒烟 PASS（v2.8.26 / news 115 条 / externals 139 项 0 缺失）；冒烟后已把 `D:\Maxma\voice-models`（16 文件 502,119,421 字节）重新拷回 `win-unpacked\resources\maxma\data\voice-models` 供开发机直接体验。
---

## 13. 云朵悬浮球 + 控件状态表 + 提示词成本审计（v2.8.27，2026-12-25）

### 13.1 Task#35 悬浮球云朵（声压联动）

- `web/src/components/companion/OrbView.tsx` 重写为云朵 SVG（goo 滤镜 `#companion-cloud-goo`、三层云体 fill、高光外层 `<g>`），新增 `level` prop；`web/src/companion-orb.css` 用 `--orb-level` 驱动鼓起 `scale(1+lvl*0.09)`、波速 `calc(2.1s - lvl*0.7s)`、aura/gloss 透明度；`OrbRoot.tsx` 把语音事件 `rms` 传入。长按 550ms 蓄力环、拖拽、右键菜单、`ORB_HOLD_MS` 导出均不变。
- 验证：无头 Edge 渲染 `dist/orb-preview/orb-states-{dark,light}.png`（idle / listening 0.16 / speaking 0.62 / holding 四态），肉眼确认云体明暗层次、发声点亮与蓄力环；web 守卫（硬编码色/间距/动效）222 TSX 通过，web 782 项全过、tsc 0 错。

### 13.2 Task#36 控件表信息升级（SoM A/B 拉出真实差距）

- `desktop/helper/UiaControls.cs`：补 `HeaderItem→header`、`SplitButton→splitbtn`（Win11 资源管理器列头实测为 SplitButton）；整棵 `ScrollBar` 子树跳过（滚动小按钮名字与方向相反，滚动统一走 `desktop_act scroll`）；采集 `disabled/focus/selected/expanded/readonly`，`DiffRow.State` 固定顺序 `on/off, sel, exp, dis, ro, foc, out`。
- `bun-sidecar/src/tools/desktop.ts`：控件表第 5 列 `|v=`（只读 edit 不输出值），表头补状态图例与滚动方向；`desktop-helper.exe` 重编 sha256 `92250878…`，6 项自检全 ok。
- A/B（`auto/deepseek-v4.1-flash`，17 题真窗口 fixture × 3 次）：旧表 **45/51=88.2%**（6 错全在列头附近）→ 新表 **51/51=100%**；单次 promptTokens ≈ 1057→1168（+10.5%），tableChars 1186→1407；一次错误点击省掉的是一整轮模型调用，净赚。报告 `dist/som-pilot/report-{old,new}.json`。

### 13.3 Task#37 成本审计补盲 + 去冗余（本轮最大发现）

**盲区**：之前 `real-request-budget.test.ts` 抓真实请求时传了 `skills_enabled:false`，而真实桌面会话默认开技能。实测（干净随包 bundle + 空 home，skills 开启）默认请求系统提示词 **12,045 字符**，其中 Pi 原生技能 XML 块 **4,923 字符（41%）**——每个技能 5 行 `<skill>/<name>/<description>/<location>/</skill>`，绝对路径逐条重复。上游 Pi 默认同样渲染技能，但「随包 20 个技能」是 Maxma 自己的增量，这笔钱此前完全没记账。

**修法（零能力删减、上游源码零改动）**：新增 `bun-sidecar/src/kernel/skills-prompt.ts`，用官方 `before_agent_start` 钩子原地改 `systemPromptOptions`：`skills=[]` + 自定义 section `maxma_skill_catalog`（`hidden:true` 内联扩展）。目录按根目录分组、一条技能一行 `- 名字：描述`，路径按 `<根>\<名字>\SKILL.md` 还原（嵌套才单列相对路径），超长描述按从句边界截断到 220 字符；20 个随包技能全部保留、按名排序稳定。

| 口径（系统提示词字符数） | 修前 | 修后 | 变化 |
|---|---|---|---|
| 随包干净环境（20 随包技能） | 12,045 | **8,212** | −3,833（−31.8%）；技能块 4,923→1,409 |
| 本开发机（额外 30 个 `~/.agents/skills`） | 30,359 | **15,088** | −15,271（−50.3%）；技能块 ~21,300→6,397 |
| 干净人格提示词（`buildPersonaSystemPrompt`） | 4,531 | **4,212** | −319（MAXMA/AGENTS/research/genui/canvas/deck 重复句合并） |
| 真实请求工具 | 18 个 / 10,758 | 18 个 / 10,758 | 不变（10 个直挂工具描述逐条审过，已是信息下限，未删） |

- 守卫：`real-request-budget.test.ts` 新增「skills 开启」真实请求用例（系统提示词 ≤8,300；`<available_skills>` 不出现、20 个技能名全在），原用例人格上限 4,545→4,300；新增 `tests/skills-prompt.test.ts` 7 条；`token-budget-baseline.json` 已 `--write` 收紧（systemPrompt 4,700→4,212）。
- 审计口径纠偏：模块级提示词（不含 SOUL 与随包技能目录）约 2,075 字符，与上游 2,714 相比并未更贵；倍数来自 ①用户自选人格 ②随包技能目录（已压到 1,409）③18 个工具中的 14 个新动作。

### 13.4 收口验证（v2.8.27）

| 项 | 结果 |
|---|---|
| `bun-sidecar` `bun test` + `tsc --noEmit` | 823 pass / 1 skip / 0 fail（+8）；tsc 0 错 |
| `bun-backend` `bun test` | 839 pass / 0 fail |
| `web` `bun test` + `tsc --noEmit` + 3 项守卫 | 782 pass / 0 fail；tsc 0 错；守卫全过 |
| `desktop` `node --test`（22 文件）+ `bun test` 专项 | 84 pass / 23 pass / 0 fail |
| 消息抓包复测 | 随包 8,212 字符、开发机 15,088 字符，均无 `<available_skills>` |

### 13.5 纠错（写下来避免重犯）

1. 成本审计只抓「关技能」的请求会漏掉默认请求 41% 的体量——守卫必须按**用户默认设置**抓包，特例（关技能/语音会话）才另测。
2. `buildExtensionFactories(opts, mcpScope)` 的 `projectTrusted` 在 `mcpScope` 参数里，不在函数作用域；直接写 `projectTrusted` 会 ReferenceError，导致所有真实建会话失败（单测立刻红）。
3. Pi 技能跳过判断按根目录做：非标准嵌套路径（`<根>/pack/<name>/SKILL.md`）必须先匹配已知根目录再算相对路径，否则会被拆成两个根。
4. 同名技能跨根目录会各出现一次，目录里需要全局按名字去重。

### 13.6 收口产物

- 提交链：`2142f937`（代码）→ `c316526f`（文档+升版）→ `7d38d171`（单测跨平台）→ `e0d3b467`/`fbaf9d7a`（新增 kernel 模块进 CORE 覆盖率名单，经 REST API 提交，原因见 13.7）。
- CI 五项全绿于 `fbaf9d7a`：Frontend / Sidecar (Bun) / Bun Backend / Build Verify / Security Checks。
- 便携版：`dist/electron-portable/MaxmaHere-2.8.27-portable-x64.zip`，468,764,018 字节，19,101 条目，0 voice-models；sha256 `ef2cde0f925803c549f558d26c6b9696c92b4b02bb8ed99cfe6f8e98988a7347`；便携冒烟 PASS（v2.8.27 / news 116 条 / externals 139 项 0 缺失 / 内置免费模型 5 个 / 贴纸 328）。冒烟后已把 `D:\Maxma\voice-models`（16 文件 502,119,421 字节）拷回 `win-unpacked\resources\maxma\data\voice-models` 供开发机直接体验。

### 13.7 纠错（收口途中的新鲜坑）

1. **Linux CI 路径假设**：新单测里写死 `C:\...` 路径，Linux 上 `path.dirname` 按 POSIX 语义解析，标准路径判定失效、3 条断言误报。测试路径一律用 `path.join(path.resolve(os.tmpdir(), ...))` 构造。
2. **覆盖率闸门要求 kernel 新模块必须分类**：新增 `kernel/skills-prompt.ts` 未进 `scripts/check-core-coverage.sh` 的 CORE/DEBT 名单，CI 直接红（`kernel 下有未分类模块`）。实测该模块行覆盖 100%，已加入 CORE（现 58 项）。
3. **github.com:443 临时不通时的替代通道**：本机 `github.com:443` 连接超时/重置（`api.github.com`、`ssh.github.com`、`github.com:22` 可达但无已注册 SSH key），`git push` 连续失败。改用 `gh api -X PUT contents/...` 直接提交；首次把工作区 CRLF 内容原样提交导致 shell 脚本变 CRLF（bash 逐词解析名单会把 `\r` 粘在名字上），随即按仓库 autocrlf 规范化后的 LF 内容重提。远程提交对象在本地按 tree/parent/author(+0800 时区)/committer/message 字节级重建后校验 SHA 完全一致，再 `git update-ref` 对齐，最终 `main` 与 `origin/main` 同为 `fbaf9d7a`、`git status --short` 为空。

---

## 14. 前端视觉、生成式 UI 与抽屉聚焦修复（v2.8.28）

### 14.1 需求与体检（先量，再改）

用户反馈：生成式 UI 显得劣质；前端颜色层次差、有「模糊感」；主题配色老旧，不如主流 agent 桌面端；同时继续抓前端 GUI 稳定性。本轮先用真实 Electron 探针 + 视觉回归取证，避免凭感觉换皮：

| 疑点 | 实测 | 结论 |
|---|---|---|
| 字体回落导致中文发糊？ | `document.fonts` 含 `Noto Sans SC Variable` 且已 loaded；`font-family` 为 `"Geist Variable", "Noto Sans SC Variable", …`；明暗两套实测一致 | **排除**，字体链路正常 |
| 层次为什么糊？ | 旧默认 `flexoki-dark`：页面 `#100F0F` vs 卡片 `#171614` 仅 **1.06:1**、vs 侧栏纸面 1.03:1、vs 浮层 1.15:1；发丝线 = 前景 13% 透明（≈1.55:1），卡片边框还二次衰减到 76% | **主因**：一整块近同色的暖黑，边界靠一条几乎看不见的线 |
| 为什么显得老旧？ | 暖棕黑底 + 全侧栏青绿图标的组合偏终端旧感；主流桌面端多为冷中性灰阶 + 单一清亮强调色 | 色相与明度策略问题，不是单个色值问题 |
| 生成式 UI 为什么劣质？ | `genui/library.tsx`：Metric 是 `border-y` 裸行、Table 只有上下两条线无卡片无悬停、Title 就是一行普通字、List 用默认圆点、ChoiceGroup 是小胶囊；ChartView 无网格无卡片 | **实锤**：组件本身没有设计语言 |
| 稳定性硬伤 | 视觉回归 `focusedOnOpen:false`、窄窗 `focused:false`：会话抽屉打开后键盘进不去搜索框 | 真 bug，见 14.4 |

### 14.2 落地方案

1. **新增并默认「石墨 Graphite」家族**（`theme-palettes.css` 两组、`theme.ts` 入 `THEME_FAMILY_IDS` 首位、`DEFAULT_THEME='graphite-dark'`、`theme-boot.js` 同步白名单与兜底；旧两态值 `light/dark` 迁移到 `graphite-*`；其余五套家族原样保留）。
   - 深色层次：页面 `#0B0D11` → 侧栏 `#0E1116` → 纸面 `#151A22`（1.10:1）→ 浮层 `#1C222D`（1.20:1）。
   - 文字：主文 `#F2F4F8`（17.7:1）、次文 `#9BA6B5`（7.9:1，与卡片 7.2:1）；`--nd-quiet/--nd-faint` 单独定标（76/70%；浅色 70/64%）。
   - 强调色：深 `#4F8FF7`（压字 `#08101E`，6.0:1）/ 浅 `#2563EB`（压白 5.2:1），正文强调走 `--link` `#7FB1FF` / `#1D4ED8`；OKLCH chroma 0.169/0.215 ≤ 0.22，HSL 色相约 220° 不触紫线。
2. **层次与材质收口**：发丝线 13%→15%、强线 22%→26%；`.bg-card/.bg-sidebar/.glass-panel` 边框用完整 `--nd-rule`（不再二次衰减）；侧栏右边线、当前导航项主色淡染 + 主色图标、新对话按钮发丝边、用户气泡主色淡染 + 同色发丝线、输入框内描边 0.5px/18% → 1px/14%；弹层模糊不新增。
3. **生成式 UI 卡片化**（`genui/library.tsx` + `genui/ChartView.tsx`，schema 与提示词零变动）：
   - Metric：纸面 KPI 卡（caption 标签 / `text-display` 等宽粗数字 / 说明）；Title：左侧 3px 主色书签条 + `subtitle` 600；Table：圆角纸面卡 + sunken 表头 + 行悬停 + 数字列等宽右感；List：无序主色圆点、有序数字徽章；ChoiceGroup：纵向选项卡（序号 + 右箭头，悬停箭头轻推）；BarChart：卡片 + 四条参考线 + 双向留白 + 圆角柱 + 峰值摘要；LineChart：卡片 + 虚线网格 + 渐变面积 + 最低/最高注脚；全部卡片 `animate-in fade-in slide-in-bottom`（全局 reduced-motion 已有 `animation:none !important` 兜底）。
   - `GenUiSpikeView` 增加「离线样张」按钮与 `?sample=1`，不连模型就能预览全套组件，也作为视觉验收固定输入。
4. **抽屉聚焦修复**：见 14.4。

### 14.3 验证（实机 + 守卫）

| 项 | 结果 |
|---|---|
| 颜色守卫 | `check-contrast` 136/136（12 组主题）；`check-no-purple` 21 个 CSS 0 命中；`check-chroma` 208 个强调色全 ≤0.22；`check-accent-text` 244 文件 0 命中 |
| 前端守卫 | `check-hardcoded-colors` 222 TSX 0；`check-spacing` 222 TSX 全过；`check-motion-guard` 通过；`check-type-scale` 无新增（仅历史 companion-panel/sky-steps/voice-stage 存量） |
| `web` | `tsc --noEmit` 0 错；`bun test` 782 pass / 0 fail |
| Electron 探针（真实渲染） | `data-theme=graphite-dark` 生效；token 读回 `#0b0d11/#f2f4f8/#151a22/#4f8ff7`；字体栈含 Noto Sans SC Variable；抽屉聚焦探针 `focused:true`、`activeElement=input[aria-label="搜索会话"]`、`state=open` |
| 截图取证 | `dist/probe-new/`：旧 `artifacts/visual/2026-12-25/chat-empty.png`（暖纸旧观感）vs 新 `home-dark.png`、`appearance-dark-full.png`、`appearance-light-full.png`、`genui-dark-full.png`、`genui-light-full.png`（全组件离线样张） |
| 视觉回归（Electron 真窗） | 第二次 `verify-ui-visual.mjs`：**会话抽屉键盘自检通过**（打开即聚焦、匹配 1/2、回车收起；窄窗「打开即聚焦、Esc 两级」），斜杠菜单 / 命令面板键盘路径全过；唯一失败项为离线连不上 Smithery 的 `/mcp/registry` 2 条 console error（环境噪声，基线已有） |
| 其余套件 | `bun-sidecar` 823 pass / 1 skip、`tsc --noEmit` 0 错；`bun-backend` 839 pass；`desktop` node 84 pass + bun 专项 23 pass；`verify-theme-first-paint.mjs` 六套家族（12 组明暗）首帧与最终态全通过 |

### 14.4 纠错（写下来避免重犯）

1. **首版抽屉焦点修复无效**：第一版只补了 `mounted` 依赖，实机视觉回归仍 `focusedOnOpen:false`。真因有两层：① 抽屉懒加载，首开时 `open` 已为 true 而组件尚未挂载；② `usePresence` 首次渲染以 `state='closed'` 挂载（容器带 `inert`），下一帧才翻 `open`。`setTimeout(0)` 抢在翻状态前调 `focus()`，`inert` 容器里的输入框收不到焦点，且之后没有依赖变化重试。第二版改为 `state === 'open'` 才聚焦并保留 `mounted`，Electron 探针与视觉回归均通过。
2. **无头探针里 `window.scrollTo` 无效**：页面滚动在内部 `.app-scroll` 容器上；取长页截图应直接把窗口调高（`size:[1440,2350]`），不是滚 `window`。
3. **文档脚本替换要核对 CRLF**：`design-system.md` 的表格行替换因换行符不一致静默未生效，需用 `Edit` 精确替换后复查（已补 `| Graphite | 石墨 |` 行）。
4. **视觉回归的 `console error` 含离线噪声**：本机访问不到 Smithery 时 `[api] /mcp/registry` 会按预期 `console.warn`（插件市场页面已有内联错误态），属环境现象、非本轮代码缺陷；抽屉键盘路径是本轮唯一真实失败项。
5. **`verify-theme-first-paint.mjs` 的日志变量作用域**：把固定的「5 套」改成动态后，汇总行误用了 `readThemeIds()` 内的局部变量 `families`，导致真实 12 组全部通过却以 `families is not defined` 报错退出；改为 `themes.length / 2` 后退出码 0，输出「6 套主题首帧与最终态全部通过」。改脚本也要实跑一次再宣称通过。

### 14.5 收口

- 代码提交：`feat(ui): 新增默认石墨主题、卡片化生成式 UI 并修抽屉聚焦`；文档/升版提交：`docs(release): 升版 v2.8.28（石墨主题与生成式 UI）并记录收口`。
- 版本：`version.py` / `web/package.json` / `desktop/package.json` 2.8.28；`api/data/news.yaml` 117 条（顶部新增 `graphite-theme-genui-cards-and-drawer-focus-fix`）。
- 便携版：`pwsh -File .\build-desktop-portable.ps1` → `dist/electron-portable/MaxmaHere-2.8.28-portable-x64.zip`；冒烟后用 `D:\Maxma\voice-models` 拷回 `win-unpacked\resources\maxma\data\voice-models`（冒烟会清空该目录）。

---

## §15 年轻向主题画廊与试穿换肤（v2.8.29，2026-12-26）

### 15.1 目标与方向

用户要求继续优化前端，设计新颖好看、面向年轻大学生的新主题，重点在 UI/UX 与前端功能。方向定为：不推翻现有「石墨默认 + 克制高级感」底座，而是新增有性格的 4 套年轻向家族（浅色淡染不刺眼、深色带色相底色拉层次、主色高辨识低滥用），同时把外观页从「参数在前、色块在后」改成「主题画廊优先 + 先试穿再保存」的渐进式体验。

### 15.2 落地内容

1. **4 套新潮家族（8 组配色，`category: 'youth'`）**：薄荷苏打 Mint Soda（清爽自习，`soda`）、落日橘子 Sunset Pop（落日散步，`sunset`）、蜜桃电波 Peach Wave（甜酷电台，`peach`，避开旧迁移键 `sakura`）、深海荧光 Neon Tide（极客夜机，`tide`）。家族扩至 10 套 20 组明暗（4 youth + 6 classic），默认仍 `graphite-dark`；`theme-boot.js` 白名单同步为 10 项，首帧不变。
2. **外观页主题画廊**：画廊置于参数区上方；卡片内嵌套 `data-theme` 渲染真实侧栏/用户气泡/回复卡/CTA 缩略界面，带中文名、英文名、`vibe` 场景标签与描述；筛选 `全部 10 / 元气新潮 4 / 经典纸墨 6`；保留 `.appearance-grid` 容器兼容 `scripts/_ui-theme-driver.cjs`。
3. **不落盘试穿模式**：「试穿」只调 `applyThemeTransition` 写 DOM 不写 `localStorage`；底部悬浮试穿栏通过 `createPortal(document.body)` 挂载（避免祖先 transform 破坏 fixed 居中），支持「换一套 / 取消 / 应用这套」；`Esc` 取消；未保存离开路由时卸载清理还原已保存主题。
4. **画廊预览明暗与设置明暗解耦**：画廊顶部 `浅色 / 深色` 只切换卡片预览明暗（`galleryMode`），试穿中切预览明暗则改试穿主题明暗，均不直接落盘；下方设置区「明暗模式」保持立即生效。
5. **快捷换肤**：`Alt+T` 全局保持明暗顺序切下一套家族（刻意避开浏览器 Ctrl+Shift+T）；命令面板新增 3 条快捷换肤（下一套/切明暗/随机）+ 20 条「主题：<中文名>（浅色/深色）」（放在 `PAGE_COMMANDS` 之后避免挤压页面入口）；「随机灵感」立即应用随机主题。纯逻辑集中在 `lib/themeGallery.ts` 并有单测。
6. **样张与样式**：新增默认 `campus`「学习」样张（大三期末周信号与系统复习计划卡 + 进度条 + 建议气泡），保留正文/代码/执行/数据/异常与 A/B 对比；样式独立 `appearance-studio.css`（全 token 颜色、零 backdrop-filter、圆角/字号走阶梯、reduced-motion 与窄屏降级）。

### 15.3 验证（真实命令与实测数字）

| 项 | 实测结果 |
|---|---|
| 颜色守卫 | `check-contrast` 10 家族 **216/216**；`check-no-purple` 22 个 CSS 0 命中；`check-chroma` 328 个强调色全 ≤0.22；`check-accent-text` 245 文件 0 命中 |
| TSX 守卫与 CI 对齐 | `check-hardcoded-colors` 222 TSX 0；`check-spacing` 通过；`check-motion-guard` 通过；`lint-changed.mjs` **0 error**；`check-file-size-budget.mjs` 与 `check-type-budget.mjs` 全过 |
| 单测 | `web` **790 pass / 0 fail**（新增 `themeGallery` 4 项 + `theme` View Transition 兜底与 `THEME_CHANGED_EVENT` 2 项等）；`bun-sidecar` **823 pass / 1 skip** 且 `tsc --noEmit` 0；`bun-backend` **839 pass / 0 fail**；`desktop` node **84 pass** + bun 专项 **23 pass** |
| 首帧与最终态 | `bun scripts/verify-theme-first-paint.mjs`（须用 bun 跑，`import.meta.dir`）**10 套 20 组全部通过** |
| Electron 交互探针（临时 `dist/studio-driver.cjs` + `run-studio-probe.mjs`） | 24 项检查全过、`consoleErrors: []`、exit 0：8 组新配色点卡片应用并落盘、画廊切明暗不落盘（4 组）、试穿不落盘/悬浮栏居中/Esc 还原/应用这套落盘/离开页面自动还原、`Alt+T` 轮转、命令面板搜「薄荷苏打」精确出 2 项并回车应用 |
| 截图取证 | `dist/studio-shots/`：`01-gallery-all-dark.png`、`02-gallery-youth-dark.png`、8 张 `chat-<theme>.png`（真实对话首页）、5 张 `specimen-<theme>.png`（学习样张）、`trybar-peach-preview.png` |
| 便携版 | `MaxmaHere-2.8.29-portable-x64.zip`（447.1 MB，SHA-256 `44c479634504a7e91a5f2e62080d0070a102b2413a4c21a6e23f5b109d0d27c4`），zip 内 `voice-models` 条目 **0**；冒烟 `PASS`：`version=v2.8.29`、`news: 118 entries`、`externals: 139 declared, 0 missing`、5 个内置免费模型、`stickers: 328`；冒烟后已从 `D:\Maxma\voice-models` 拷回 `win-unpacked\resources\maxma\data\voice-models`（16 文件 / 502,119,421 字节核对一致） |

### 15.4 实机纠错与推翻记录（真实踩坑，避免重犯）

1. **`--nd-surface` 被 `night-desk.css` 覆盖**：`night-desk.css` 在 `index.css` 中晚于 `theme-palettes.css` 导入，其 `:root, [data-theme]` 规则同优先级覆盖新主题 `--nd-surface`。已将 4 家族 8 组的 `--nd-surface*` 与 quiet/faint 比例显式写在 `night-desk.css` 后面。
2. **禁紫线与撞色对比度预检自救**：`peach-dark` 初版卡片色 HSL 色相 324°（离禁紫 325° 只差 1°），整套换暖莓果调（OKLCH ~350–355°）；`soda-light` 撞色初值对比度 3.86:1 不达标，改为 `#A85112`（5.03/5.45:1）后才过守卫。
3. **隐藏窗口（`show: false`）探针产生假阴性**：第一轮探针深色切换全失败且报 `Transition was aborted because of timeout in DOM update`，多张首页截图右侧主内容整块空白。查清原因：`.route-enter` 是 `opacity: 0→1` 入场动画，隐藏窗口里 CSS 动画与 View Transition 时间轴不推进/不产帧，回调迟迟不执行或超时，与配色本身无关。改 `show: true` + `showInactive()`（不抢焦点）并隔离全新 `userData` 后全部恢复。
4. **借隐藏窗口探针修掉真实换肤健壮性缺陷**：即便在真窗口，快速连按 `Alt+T` 或连点「换一套」也会让多个 View Transition 互相打断，产生未捕获 `AbortError` 且回调被跳过时 DOM 不更新。`applyThemeTransition` 现主动 `skipTransition()` 旧过渡、捕获 `finished` 拒绝，并在回调未执行时兜底把**最新一次**主题落 DOM（序号守卫保证不覆盖更新请求）；实测打断拒绝归零。
5. **推翻两处原设计**：
   - 原画廊「浅色/深色」分段按钮直接调 `selectTheme`（用户只想看浅色卡片却被直接改掉当前主题），已改为只切画廊预览明暗。
   - 原 `AppearanceView` 只持有本地 `committed` state，若用户开着外观页按 `Alt+T` 或用命令面板换肤，「正在使用」角标与试穿栏会显示过期状态；`setTheme` 现广播 `THEME_CHANGED_EVENT`，外观页订阅同步并结束旧试穿。
6. **不可重复执行临时生成脚本**：`dist/emit-palettes.mjs` 非幂等，已执行过一次把 8 块写入 `theme-palettes.css`，后续只改 CSS 不可再跑它。

### 15.5 收口

- 代码提交：`feat(ui): 新增四套年轻向主题与外观页主题画廊试穿模式`；文档/升版提交：`docs(release): 升版 v2.8.29 并同步主题画廊与设计规范文档`。
- 版本：`version.py` / `web/package.json` / `desktop/package.json` 2.8.29；`api/data/news.yaml` 118 条（顶部 `youth-theme-studio-four-new-palettes-and-gallery-try-on`）。
- 文档同步：`docs/brand-guidelines.md`（v3.3）、`dev_docs/design-system.md` §6.1、`PROJECT_INDEX.md` 主题段已更新为 10 家族与新画廊交互。

## 16. 成熟开源主题配色真实调研与候选适配（2026-12-26，v2.8.29 后调研，未改产品代码）

### 16.1 背景与原则

- 用户对 v2.8.29 自研的 4 套 youth 家族（soda / sunset / peach / tide）来源追问，得知为纯 OKLCH 自推算后明确要求「借鉴别人成熟的方案，提高大众欢迎度」。本轮仅做真实调研与候选验证，**未改动 `web/src` 产品代码**，工作区无未提交代码改动。
- 适配原则：**骨架与色相 100% 来自官方开源调色板**；禁紫（pink/mauve/iris/magenta/purple）剔除，强调色取同家族官方非紫 accent；先在同口味官方 token 里按优先级挑原生达标的色（如 muted 用 `subtext1`/`gray.l2`），没有达标的才**只调 HSLuv 明度 L**（H 与 S% 不动，双向找最小 |ΔL|），逐条留原值→新值台账。

### 16.2 数据源与热度/许可证（GitHub API 实测）

- `catppuccin/catppuccin`：主仓 **20,058 ★**、VS Code 仓 2,290 ★，MIT；色板取 `catppuccin/palette` 官方 `palette.json`（Latte / Mocha）。
- `rose-pine/neovim`：3,122 ★、总主题仓 `rose-pine/rose-pine-theme` 1,644 ★，MIT；色板取 `lua/rose-pine/palette.lua`（Dawn / Moon）。社区口碑：Catppuccin 胜在 26 色/9 表面色层级丰富（Cmux Themes 浅色人气前二为 Latte 与 Rosé Pine Dawn），Rosé Pine 胜在 15 色克制与纸感。
- `folke/tokyonight.nvim`：**8,367 ★**，Apache-2.0；取 Storm/Night 静态表 + 官方 Day 算法（`day.lua` 对 night 做 `invert`：`day_brightness=0.3`，HSLuv `L->100-L`（<40 再加 `(100-L)*0.3`）后 `bg_dark=blend(bg,0.9,fg)`）。JS 一比一移植官方 `hsluv.lua`，往返精度误差 0/255，复现 Day `bg #e1e2e7`、`fg #3760bf`、`blue #2e7de9`。
- `ayu-theme/ayu-colors`：色板仓 866 ★ / `vscode-ayu` 696 ★，MIT；TS 源码 `src/generated/*` 不入库，改用官方 npm 发布包 `ayu@9.1.0` 编译产物精确解析 hex（发现官方 UI 按钮对 `common.accent.tint` + `common.accent.on`）。
- `antfu/vscode-theme-vitesse`：主题仓 708 ★、`antfu-collective/vitesse` 脚手架 **9,424 ★**，MIT；直接读官方 VS Code 主题 JSON（`button.background`、括号高亮色、overlay alpha 合成值）。
- 参照：Maxma 已有 Flexoki（`kepano/flexoki` 3,974 ★）、Everforest（4,310 ★）、Kanagawa（6,485 ★）本就有开源出处；本轮调研补齐 5 个新家族候选。

### 16.3 原板 1:1 映射体检发现（为什么不能无脑照搬）

1. **「隐形紫」比仓库 hex 守卫更严**：仓库 `check-no-purple.mjs` 对 hex 查 HSL 色相 [270,325°) 且 S≥10%。Rosé Pine `iris`（`#907AA9` HSL 268.1° / `#C4A7E7` 267.2°）、Tokyo Night `magenta/purple`（HSL 261°-265°）能漏过 hex 守卫，但 OKLCH 色相在 299°–305°（视觉紫）；Catppuccin `pink`（HSL 316°）直接命中 hex 禁紫，`mauve` OKLCH 297° 且 Latte 版 chroma 0.25>0.22。全部剔除，并在调研脚本里额外加 OKLCH 270–325° 视觉紫扫描。
2. **成熟色板原生 1:1 塞进 UI 槽位的真实短板**：
   - Catppuccin Latte 原样映射 8 项对比度不达标（`overlay0` muted 2.83:1、blue `#1E66F5` chroma 0.226 且白字 4.34:1、`peach` 撞色 2.64:1；且 Latte `crust #DCE0E8` 比 `base` 更浅，不能当深色按钮字）。Mocha 主强调色映射 **12 项原生全过**。
   - Rosé Pine Dawn `subtle` 4.02:1、`love` 白字 4.04:1；Moon `subtle` 在 `overlay` 上 3.61:1。底色 `#FAF4ED / #FFFaf3` 与 `#232136 / #2A273F` 骨架质量极高，问题集中在 muted 与填充按钮字比。
   - Tokyo Night **Storm 原生映射 12 项全过、chroma 全过**；**Day 浅色偏弱**（官方反相后 `fg #3760BF` 对 `bg #E1E2E7` 仅 4.52:1，`comment #848CB5` 2.54:1），说明 Day 更偏代码语法配色而非界面层级。
   - Ayu 若自作主张用「白字压橙按钮」会失败；用官方 `accent.tint` 对 `accent.on`（Mirage `#FFCC66`/`#735923` 4.42 微调 L+1 即过；Light `#F29718`/`#7E4B01` 仅 3.18，提亮 tint L+12 为杏色 `#FEC091` 后通过）则全过。
   - Vitesse Dark 主强调色 12 项全过；Light 仅 `muted` 不足（`tab.inactiveForeground #6A737D` 微调 L-0.5 至 `#69727C` 即过）。
   - 额外发现：**Catppuccin Mocha 与 Rosé Pine Moon 的深色底**带蓝灰冷调（HSL 235–248°，仓库 hex 守卫通过），但严格 OKLCH 色相落 280–290°（C≈0.03–0.05）；若用户对这类蓝灰紫底也敏感，Ayu Mirage 与 Vitesse Dark 连底色都 0 视觉紫。

### 16.4 5 组已适配候选与验证结果

- 统计槽位（剔除 syntax/code-inline 后的 108 个表面与强调 token 槽）：**84/108（77.8%）直接使用官方原 hex 零改动**，24 个仅做 HSLuv L 微调。其中 **Catppuccin Mocha、Tokyo Night Storm、Vitesse Dark 三套深色的 primary / link / clash / muted 100% 官方原值**（Storm 最低对比 6.18:1，Mocha 5.65:1，Vitesse Dark 5.13:1）。
- 10 组（5 家族 × 明暗）全部通过：**WCAG 10/10（另 fg/bg 均 ≥7:1）、仓库 hex 禁紫 0 命中、chroma 全部 ≤0.22（含 `check-chroma` 覆盖的 `syn-*` 等全部 token），且 9 个强调色 token 的 OKLCH 视觉紫检查也 0 命中**；`code-inline` 与 `syn-*` 额外强制在 card/sidebar 上 ≥4.5 可读。

| 候选家族（中文暂定） | 浅色 / 深色口味 | 核心观感 | 主要微调（HSLuv ΔL） | 最低对比 |
|---|---|---|---|---|
| 猫咖奶泡 Catppuccin | Latte / Mocha | 奶油蓝灰粉彩 vs 经典蓝+蜜桃橙 | Latte: text -2、subtext1→muted -3、blue primary -1.5 / link -5.5、maroon clash -9.5；Mocha 主强调 0 调 | 4.52 / 5.65 |
| 雾玫瑰 Rosé Pine | Dawn / Moon | 奶油玫瑰纸感+松蓝 vs 雾紫粉主色+冰青/暖金 | Dawn: subtle -6、love primary -3.5；Moon: subtle +7（其余 primary `love #EB6F92`、link `foam`、clash `gold` 0 调） | 4.54 / 4.54 |
| 东京夜色 Tokyo Night | Day(反相+适配) / Storm | 冷蓝纸面 vs 矢车菊蓝+青+橙高对比 | Storm 主强调 0 调；Day 需较多明度适配（fg -12、comment -23.5） | 4.55 / 6.18 |
| 琥珀暖阳 Ayu | Light / Mirage | 杏色棕字按钮+深青链接+翠绿 vs 琥珀黄+靛青 | Light: gray.l1 muted -11、tint 杏色 +12；Mirage: tint +1、muted 直接用官方 `gray.l2`；两口味底色视觉紫=0 | 4.53 / 4.54 |
| 森屿极简 Vitesse | Light / Dark | 鼠尾草绿+暖白极简 vs 墨黑+鼠尾草绿+焦糖 | Light 仅 muted -0.5；Dark primary/link/clash/muted 全官方 0 调；全组（含底色）视觉紫=0 | 4.56 / 5.13 |

- 许可注意：Tokyo Night 为 **Apache-2.0**（若随仓库分发衍生配置，保留来源署名/许可说明），其余 4 家为 **MIT**；色值本身为事实数据，但注明出处仍是好习惯。

### 16.5 产物位置与渲染踩坑记录

- 原始下载色板：`dist/palette-research/raw/`（另 `ayu-npm/` 为 `bun add ayu@9.1.0` 官方包）；分析脚本 `analyze.mjs`、`color-utils.mjs`、`adapt.mjs`；结果 `raw-analysis.json`、`candidates.json`（含每 token 原值/新值/ΔL 台账）。
- 高清预览 PNG（Electron 离屏像素级 1:1 截图，模拟 Maxma 对话/GenUI/代码块/按钮界面）：`dist/palette-research/shots/{master,catppuccin,rose-pine,tokyo-night,ayu,vitesse}.png`。
- 踩坑与纠错：
  1. 环境变量 `ELECTRON_RUN_AS_NODE` 若被设为 `""` 空串，Electron 仍按纯 Node 运行（报 `bad option: --no-sandbox`）；必须 `Remove-Item Env:ELECTRON_RUN_AS_NODE`。
  2. `BrowserWindow` 放在 `x: -20000` 屏幕外坐标会导致合成器 `UnknownVizError`（`capturePage` 拒绝且 Promise 挂起）；应放在屏幕内 `x:40,y:40` + `focusable:false` + `showInactive()`。
  3. 连建多窗口在 150% DPI 下遇到 GPU 崩溃且 PNG 尺寸被 DPI 放大；改 `app.disableHardwareAcceleration()` + `--disable-gpu --force-device-scale-factor=1` + 单窗口 `setContentSize` 复用，6 张全部精确尺寸 EXIT 0。
  4. MSYS `tar` 把 `-C D:\...` 的盘符当远程主机名；npm tgz 用 `bun add` 最稳。
- 待用户决策：4 换 4（推荐 `Catppuccin / Rosé Pine / Ayu / Vitesse` 替换自研 `soda/sunset/peach/tide`，保持 10 家族结构，为新 ID 配 `theme-boot.js` 迁移映射）还是 5 套全收（含 Tokyo Night，家族扩为 11 或再指定替换槽位）；确认后走 v2.8.30 完整守卫 + 首帧验证 + Electron 实机探针 + 便携版构建闭环。

---

## 17. 方案 A 落地：四套自研年轻色板替换为官方开源色板（v2.8.30）

用户拍板方案 A（4 换 4，保持 10 家族 / 20 组结构与 `youth` 分类不变），并给出核心审美警告：「虽然人家的配色方案比较出众，但是具体效果还是得看你把颜色用在哪里，如果瞎搭配色彩分布，表现效果依旧很丑；把颜色用在合适的地方，效果可能会出奇的好。」本节记录真实壳层用色侦察结论、最终分布映射、踩坑修正与实机证据。

### 17.1 替换与迁移映射

| 中文名（vibe） | 产品 ID（仅纯字母） | 英文来源 | 浅色口味 | 深色口味 | 旧 ID 迁移（保留明暗） |
|---|---|---|---|---|---|
| 猫咖奶泡（奶泡自习） | `catppuccin` | Catppuccin（MIT） | Latte | Mocha | `soda-*` → `catppuccin-*` |
| 雾玫瑰（玫瑰信笺） | `rosepine` | Rosé Pine（MIT） | Dawn | Moon | `peach-*` → `rosepine-*` |
| 琥珀暖阳（焦糖午后） | `ayu` | Ayu（MIT） | Light | **Mirage**（非 Ayu Dark `#0D1017`） | `sunset-*` → `ayu-*` |
| 森屿极简（森屿留白） | `vitesse` | antfu Vitesse（MIT） | Light | Dark | `tide-*` → `vitesse-*` |

- 迁移双入口同步：`web/src/lib/theme.ts` 的 `LEGACY_THEME_FAMILIES` 与 `web/public/theme-boot.js` 的 `LEGACY_FAMILIES`（首帧脚本在 bundle 前完成迁移，避免闪色）；`LEGACY_FAMILIES` 同时接收已废弃的 `sakura-*` 等历史映射，家族 ID 正则严格 `/^[a-z]+$/`，因此 Rosé Pine 产品 ID 用 `rosepine`。
- 家族顺序：`['graphite', 'catppuccin', 'rosepine', 'ayu', 'vitesse', 'flexoki', 'mono', 'everforest', 'kanagawa', 'camellia']`，`Alt+T` 顺序随之更新（实机验证 `rosepine-dark` → `ayu-dark`）。
- 语法色取自官方源（Catppuccin token、Rosé Pine love/pine/foam/gold、Ayu `ayu-full.json` 的 `syntax.*` 但排除官方紫 `#A37ACC`、Vitesse `tokenColors` 按 scope 提取），修正了早期 `adapt.mjs` 把 Ayu `syn-keyword` 误用 accent 杏色再压棕的瑕疵。
- 四套官方色板许可均为 MIT，署名与出处文件 `assets/vendor-themes/LICENSES.md` 随仓库入库（`f684d37f`）。

### 17.2 真实壳层用色侦察（为什么只改 `--card` 不够）

- `night-desk.css` 晚于 `theme-palettes.css` 导入：`--nd-surface` 默认 `color-mix(background 96%, foreground 4%)`、`--nd-paper = var(--nd-surface)`，且 `.bg-card, .bg-sidebar { background-color: var(--nd-paper) !important }`、`.glass-panel` 与 `.kanna-sidebar`（`background: var(--nd-surface)`）全部吃 `--nd-surface`。因此必须逐族在 `night-desk.css` 显式覆盖 `--nd-surface`（卡面/侧栏纸面）、`--nd-surface-raised`（浮层）与 `--nd-surface-sunken`（输入井实体 hex）。
- `kanna.css` 里 `--brand` 大量用作 `color: var(--brand)`（激活图标、徽章字、进度条）叠在 11%–15% brand 淡色底上；`--primary` 用于 `.bg-primary` 实心按钮与画廊缩略 CTA 胶囊。若令 `brand = primary` 耦合，浅色 `primary` 为过「11% 淡色底文字对比」被迫压暗：Ayu Light 一度压成砖棕 `#A34F0A`（缩略 CTA 像棕色小胶囊）。
- 渐变 `--grad-a` / `--grad-b`（`linear-gradient(135deg, brand, clash)`）虽只用在 1px 描边、22×2px 眉线、2px 选中竖线与进度条，但 Chromium 在 OKLab 插值时蓝 + 酒红中点会变紫（如 `#61458A`）。
- 旧自研 youth 暗色把 `--nd-quiet-strength` / `--nd-faint-strength` 设成 46% / 36%（经典暗色家族为 69%–80%），直接压暗侧栏与元信息小字，是「发灰发糊、层次差」的实测根因之一。

### 17.3 最终分布规则（解耦 `primary` 与 `brand`）

1. **`--primary`（实心按钮填充 / 大统计卡 / 画廊缩略 CTA）**：只要求 `primary-foreground` 对比 ≥4.6、chroma ≤0.22、非紫；白字（亮字）按钮额外要求与画布对比 ≥4.0；深字亮底按钮（Ayu Light `#F29718` 配 `#2B1A05`）不强求与浅画布比 4:1（由描边/阴影给边界）。结果：
   - Latte `primary` `#1D63ED`（官方 blue 仅 L−1.5，白字 5.17），Mocha `#89B4FA`（官方原值 0 调）。
   - Dawn `primary` `#A65B70`（love 仅 L−4 配奶油字 4.65），Moon `#EB6F92`（官方 love 0 调配深字）。
   - Ayu Light `primary` **`#F29718`（官方 `common.accent.tint` 亮琥珀金 0 调，深咖字 7.36:1）**；Ayu Mirage `#FFD17E`（tint L+1.5 配官方 `accent.on` 棕字）。
   - Vitesse Light `primary` **`#1C6B48`（官方森林绿 0 调配白字）**；Vitesse Dark `#4D9375`（官方绿 0 调配 `#121212` 字 5.13:1）。
2. **`--brand`（图标/徽章字/进度条/ring）**：从同一官方主色色相独立解算，保证在 bg/card/paper/side 及自身 11% 淡色底上对比均 ≥4.6（例如 Ayu Light 的 `--brand` 用深琥珀 `#A34F0A` 负责浅底图标可读，亮琥珀金留给实心填充，各归其位）。`--brand-muted` 统一为 brand 的 11% `rgba`。`--accent`（中性 hover 底色）统一用「前景薄叠纸面」（暗色 6%、浅色 5% 混合），避免玫瑰粉混蓝紫卡面产生 HSL 288° 紫底色。
3. **`--nd-quiet-strength` / `--nd-faint-strength`**：逐族按合成色在实际纸面/卡片上 ≥5.2 / ≥4.65 解算，彻底淘汰 46%/36% 的糊字值。
4. **`--grad-a` / `--grad-b` 逐族指定 + OKLab 50% 中点非紫校验**：Latte 蓝→teal 青（中点 `#04629E` 海蓝）、Mocha 蓝→mint 薄荷绿（`#96CDD2`）、Dawn love→gold 暖焦糖（`#8E5646` 暖陶棕）、Moon love→gold（`#F2A08C` 珊瑚粉橙）、Ayu 亮琥珀→暖橙（`#CB751B` / `#FFBC6C`）、Vitesse 森林绿系同族渐变（`#686339` / `#9B9A74`）。
5. **格式与守卫兼容**：实体色全部 6 位大写 hex，带 alpha 的描边/玻璃/wash token 用 `rgba()`；不新增 `--clash-fill` 与任何新 `backdrop-filter` 声明，确保对比度（216/216）、禁紫（22 个 CSS 0 命中）、chroma（328 个 ≤0.22）、玻璃层数预算四道守卫全绿。

### 17.4 可复现脚本链与踩坑记录（勿用旧非幂等脚本）

- 严禁重跑一次性旧脚本 `dist/emit-palettes.mjs`（非幂等，会把已删的 soda 等旧块插回仓库）。正确幂等链：
  1. `node dist/palette-research/generate-mature-palettes.mjs`：以 `catppuccin-light` 的 87 个 token 顺序为模板生成 8 块并全量自检（ratio、brand 11% wash、徽章 wash、OKLab 渐变中点、双禁紫、chroma），输出 `mature-blocks.json`。
  2. `node dist/palette-research/apply-mature-css.mjs`：替换 8 个 `[data-theme]` 块并断言总数恰为 20，替换 `night-desk.css` 对应覆盖段为 8 条新覆盖行。
- 实机探针脚本（位于 gitignored 的 `dist/`）：`dist/run-theme30-probe.mjs`（起独立临时数据目录 Bun 后端 + 随机空闲端口 + 独立临时 userData 的 Electron）驱动 `dist/theme30-driver.cjs`，截图输出到 `dist/theme30-shots/`。运行前必须 `Remove-Item Env:ELECTRON_RUN_AS_NODE`。
- 探针踩坑（已定位为探针自身竞态而非主题代码缺陷）：
  1. `location.reload()` 后只等 `dataset.theme`（10ms 在 HTML 解析阶段即满足，React 尚未挂载）便再次 reload/loadURL，连续打断导航会把首屏 `/api/session` 请求打断成 `Failed to fetch`，并在合成器切换瞬间触发 `capturePage` 的 `UnknownVizError`。修复：旧 ID 迁移测试改为单次干净 `win.loadURL` 并同时等 `dataset.theme` 与 10 张画廊卡挂载完成；每步点击画廊明暗分段后等卡片 `aria-label` 变为目标明暗再点卡片；截图带最多 6 次 `capturePage` 重试；外层 JSON 结果单行输出防 stderr 警告穿插。

### 17.5 最终验收证据（v2.8.30）

- 守卫：对比度 216/216 通过、禁紫 22 个 CSS 0 命中、chroma 328 个强调色全 ≤0.22、accent-text 245 文件通过、硬编码色 222 TSX 0、间距 222 TSX 通过、文件大小/类型/动效预算守卫通过；`bun run build`（clean-dist + tsc + vite）18.29s 成功；web 单测 `bun test` **790 pass / 0 fail**（122 文件、5576 断言）。
- 首帧：解耦后最终色板重跑 `scripts/verify-theme-first-paint.mjs`，10 家族 20 组首帧与最终态 **全部通过，consoleErrorSample 为空**（截图与拼图在 `dist/first-paint-30/`）。
- 真实 Electron 探针（解耦后最终色板）：**20 项 checks 全 true（paletteThemeSearchCount=2）、consoleErrors=[]**——覆盖 `soda-dark` 真实启动迁移为 `catppuccin-dark`、画廊明暗切换不落盘、8 组新配色画廊应用与 localStorage 持久化、8 组对话首页与学习样张真实截图、试穿视觉生效/不落盘/试穿栏居中/Esc 还原/应用保存/SPA 离开页面还原、`Alt+T`（`rosepine-dark` → `ayu-dark`）、命令面板搜「猫咖奶泡」精确返回 2 条（浅色+深色）且回车应用为 `catppuccin-dark`。
- 像素级目检确认：Ayu Light 亮琥珀金仅用于 Logo 方块与 CTA 胶囊（配深咖字清晰），导航激活态为柔和琥珀薄雾；Latte 侧栏 crust / 画布 base / 输入井三层真实分离；深色 Mirage 琥珀金统计卡 + 冰青进度条层次清晰、次文字锐利；四组深色主色全为官方原值，无紫无荧光无廉价感。
---

## 18. 全界面丝滑动效重构（v2.8.31）——根因取证、借鉴落地、物理纠错与实机验收

### 18.1 静态审计 + 基线帧率定位到的 6 个真实根因

1. **`duration-fast/base/slow` 自定义 utility 只写 `transition-duration`**，不写 `--tw-duration` 与 `--tw-animation-duration`，导致 `tw-animate-css` 的浮层进入/退出动画永远退回默认 150ms（外观分段、弹窗时长参数改了也白改）。已在 `solid-glass.css` 三处 utility 补齐两个变量。
2. **退场被 JS 提前腰斩**：`usePresence` 默认卸载 140ms，而 `.motion-presence-pop` transform 过渡 180ms——每次关闭最后 40ms 被硬切卸载；抽屉退场位移只有 8~10px 像原地消失。已将 `usePresence` 默认与各处显式 `140` 统一改为 `200ms`（CSS 退场 150ms / transform 180ms < 200ms），抽屉退场位移改 ±22/24px。
3. **全屏毛玻璃 + opacity 叠加**：`motion-presence`、Dialog/AlertDialog/命令面板遮罩挂 `backdrop-blur-*` 同时跑 opacity，每帧全屏毛玻璃重采样。本次只删未加，命令面板与经典壳全屏遮罩移除 `backdrop-blur-md`，Dialog/AlertDialog/Workbench 遮罩移除 `backdrop-blur-xs/sm`。
4. **命令面板每次按键全表重渲染**：现场 `new` 命令数组、同步全量过滤、全部 ~80 个 option 每次按键/鼠标划过都重渲染——基线最长帧 115.2ms 的主因。改为 `useMemo`（commands）+ `useDeferredValue(query)` 非阻塞过滤 + `memo` 行/组 + `@formkit/auto-animate`（装而闲置后正式接入，行重排 150ms 内弹性重排）+ 去掉全屏 blur。
5. **侧栏/分段选中态「假切换」**：Kanna 侧栏靠两个 DOM 背景互淡 + `font-weight: 400↔500` 跳变（字重变化引起文字宽度微抖），观感「没什么体感」。改为 `LayoutGroup` + `motion.span` 共享 `layoutId` 真滑动胶囊（字重恒定 400、背景透明、胶囊 `z-index:-1`），并抽出通用 `SegmentedControl` 接入外观画廊明暗分段；最近会话列表接 `useAutoAnimate`（reduced-motion 关闭）。
6. **三形态窗口形变四个硬伤**：`setMode` 开头 `if (activeAnim) activeAnim.finish()` 先把上一段强制补到终点（快速反向瞬移根源）；`setInterval(16)` 在 165Hz 屏上只有 ~62fps 更新；`runTo` 与 Escape 在 `animatingRef.current` 时直接 return 吞掉用户打断；形变时目标 DOM 随窗口尺寸逐帧重排、穿过 `<900px` 断点、文字折行挤压；且隐藏过的 `panelWin` 起点取陈旧 `getBounds()` 而不是球的位置。

### 18.2 借鉴来源与引入 `motion` 的成本账（用户要求「成本高必须有意义」）

- **真实借鉴资料**：
  - motion.dev 官方 layout animations / layoutId 共享布局投影文档（`https://motion.dev/docs/react-layout-animations?platform=react&search=layout`）；
  - SmoothUI 动画 Tab 实现文章（`https://smoothui.dev/blog/building-animated-tabs`：共享 `layoutId` 胶囊、弹簧 stiffness/damping 组合、reduced-motion 退化 `duration: 0`）；
  - 开源动效模式汇总（`https://lobehub.com/skills/dylanfeltus-skills-motion-design-patterns`：stiffness 460~500、damping 30~38 利落弹簧区间参考）。
- **包体与成本实测**（`motion@^15.0.3`，`npm ci` 锁文件净增 69 行无其它依赖漂移）：
  - 最大 JS chunk `router-*.js`：1,095.12 kB（gzip 326.15 kB）→ 1,206.12 kB（gzip 368.47 kB），**+111.0 kB raw / +42.32 kB gzip**；最大 CSS **+0.95 kB raw / +0.52 kB gzip**。
  - 为什么不能只用更轻的 `LazyMotion` `domAnimation`：`layoutId` 共享布局投影必须完整 projection 引擎。
  - 这笔钱买到的真实收益：①本地 Electron 磁盘加载，无网络流量成本、仅一次性解析成本，换侧栏与所有分段控件真正的共享布局物理位移（不再手搓 FLIP 投影或双背景互淡）；②`useReducedMotion` 一致降级。已记入文档作为「增量开销必须对应真实体验」的成本审计依据。

### 18.3 物理曲线纠错：从「弹弓猛蹿」到零初速阻尼谐振子，并抓出两个实机级隐藏 bug

- **零初速物理曲线（原生窗口与渲染层共用 `springStep`）**：
  - 旧 `easeOutLiquid`（c1=0.62）起点导数 = **3.62**，前 10% 时间跑掉 32% 行程、前 25% 跑掉 62%，就是用户吐槽的「生硬猛蹿再慢蹭」；旧 `easeOutQuint` 起点斜率 5.0。
  - 新曲线：非全屏 `springStep(t, 0.8, 6.8)`（零初速起步、峰值约 +0.79% 在 t≈0.77 轻吸一下再归位）；全屏临界阻尼 `springStep(t, 1, 5.6)`（零初速、严格单调不过冲、绝不超屏幕工作区）。`MORPH_DURATION_MS` 调为 `orbToCompact: 280, compactToFull: 320, fullToCompact: 300, compactToOrb: 240`，补间默认 `frameMs: 16→8ms`、`performance.now()` 单调时钟。
- **实机验证过程中揪出并修复的 3 个真 bug（否则会带病交付）**：
  1. **`ζ=1` 临界阻尼除零 NaN**：标准谐振子公式含 `zeta / wd`（`wd = sqrt(1-ζ²)`），`ζ=1` 时 `wd=0` 导致 `Infinity * sin(0) = NaN`——让全屏形变每一帧 `setBounds` 收到 NaN 后被 `try/catch` 静默吞掉，最后一帧直接瞬跳到全屏！已加 `ζ>=1` 极限分支 `1 - e^(-u)(1+u)` 并写入有限数单测。
  2. **收球 `pendingMorph` 提前置空**：`setMode('orb')` 动画分支在 `emitState()` 之前把 `pendingMorph = null`，导致渲染层**永远收不到 `toMode:'orb'`**、收球时 DOM 被原生缩窗硬挤。已改为动画 `onDone` 里再清零，并加单测与实机断言。
  3. **按压松手先取消动画再读值**：`press-spring.ts` 的 `release()` 原先先 `stopAnim(activeDown)`（取消 `fill:forwards`）再读 `getComputedStyle(el).scale`，而 mouseUp 后 CSS `:active` 已移除 → 读到 1 → 误判「无需回弹」直接跳 1。已改为**先读 0.96 再取消**，实测松手峰值 scale = **1.00635**、45 帧采样后精确回 **1**。
- **orb→compact 球窗交接**：非球分支 `prevMode === 'orb'` 时起点强制取 `orbWin.getBounds()`（不再用陈旧 panel bounds）；有动画时 `orbHandoffTimer` 让球窗延迟到 45% 时长再 hide（球盖在长大的面板上，无「球先消失方框后冒出来」的断裂空洞），打断/dispose 时清理定时器并恢复 `orbWin` 不透明度。
- **渲染层固定舞台**：`CompanionRoot` 新增 `data-companion-stage` 内层舞台，包裹常驻 compact/full 双面板（`fullVisited` 预热保活不中断 WS）；形变期舞台 inline `width/height` 恒为 `toScreen` 目标宽高，`scale = min(1, winW/stageW, winH/stageH)` 永不超过 1（GPU 只做降采样不发糊、DOM 不逐帧 reflow、不穿移动端断点）；收球方向舞台保持面板尺寸、scale 1→0.58 折叠并在后段淡出；`t>=1` 或 reduced-motion 严格归位并清空全部 inline 样式。`runTo` 与 Escape 移除 `animatingRef.current` 阻断；`bridge.getState()` 补 `.catch` 防止单次 IPC reject 阻塞初始化。`window.__maxmaCompanionLastMorph` 暴露实测形变耗时供探针核验。

### 18.4 验收证据（同口径实测，不吹「零掉帧」）

- **自动化测试与守卫**：
  - `web` `bun test`：**798 pass / 0 fail**（基线 790 + 新增 8 条舞台/弹簧/按压测试）；`tsc --noEmit` 通过。
  - `desktop` `bun test`（注意：不能用 `node --test` 跑 bun 专用测试文件）：**107 pass / 0 fail**（24 文件）。
  - CI 内守卫本地全过：hardcoded-colors、spacing、motion-guard、contrast、no-purple、chroma、accent-text、file-size-budget、type-budget、`lint-changed.mjs`。
  - 诚实备注：本地 `web/scripts/check-css-weight.mjs` 报 `backdrop-filter` **11/10**——已用 `git show HEAD:...` 核对 **v2.8.30 HEAD 本来就是 11 组历史遗留**，本次只删未加，且 CI `frontend.yml` 不调用该脚本；未擅自改 LIMIT 造假。
- **帧率 before / after 对比**（165Hz 显示器，vsync 6.1ms；同脚本 `dist/motion-bench/run-bench.mjs`，改后基准加了 `disable-backgrounding-occluded-windows` 防 Chromium 遮挡停 rAF）：

  | 场景 | 平均帧间隔 before → after | 最长帧 before → after | p95 before → after | >预算帧占比 before → after |
  | --- | --- | --- | --- | --- |
  | `sidebarCollapse` | 6.07 → 6.06 ms | 12 → 12.2 ms | — | 0% → 0% |
  | `navRouteSwitch` | 6.35 → 6.29 ms | **97 → 78.9 ms（-18.7%）** | — | 0.8% → 0.3% |
  | `commandPaletteOpenTypeClose` | 6.43 → 6.20 ms | **115.2 → 54.5 ms（-52.7%）** | — | **1.2% → 0.4%** |
  | `themeViewTransition` | 8.0 → 7.63 ms（fps 125→131） | 66.7 → 66.6 ms | **18.2 → 12.2 ms（-33.0%）** | **6.2% → 2.8%（-55%）** |

  注：`themeViewTransition` 的 >33ms 极端帧数在复跑中为 7→8 帧（单次抖动级差异），p95 与超预算占比显著改善；`popoverOrMenuOpenClose` 平均 6.3ms 稳定、max 84.9→85.4ms（单帧噪声级），不宣称零掉帧。`navRouteSwitch` 残留个别长帧来自重路由页（如 ProvidersView）首次挂载本身。
- **真实 Electron 专属交互与三形态探针**（`dist/motion-bench/run-verify-interactions.mjs` + `verify-interactions.cjs`，结果 `verify-results.json`，截图 `dist/motion-shots/*.png`）：
  - `navSharedPill`：侧栏点「模型」胶囊从 248.8px 经中间点（273.69/290.22 等）平滑滑到 314.8px，切换前后 `fontWeight` 恒为 `400`。
  - `pressSpring`：按下 scale 0.96，松手峰值 1.00635，终值 1（44~45 帧采样）。
  - `presenceExit`：命令面板关闭 155ms 时仍挂载且 `data-presence-state="closed"`，275ms 时正常卸载；按钮 transition-duration 实测 `0.12s`（120ms 生效）。
  - `segmentedPill`：外观明暗胶囊 68px 真实横滑（1052.19 → 984.20），67 帧全量采样含多个中间点，终点误差 0.014px。
  - `orbShrinkFold`：`panelWin` 冷启动 1.29s 干净落定；收球 `toMode:'orb'` 形变真实到达舞台（`durationMs` 180ms 指令实测 185.9ms 完成），结束后舞台 inline 样式清空。
  - `orbToCompactStage`：展开期舞台 `style.width` 全程恒为 `420px`（落定后清空），`maxScale = 1`，原生窗口宽度多中间帧（8 帧严格在 80~405 之间）。
  - `morphInterruptC0`：形变到宽 1406px 时反向切回 compact，**打断前后原生窗口 bounds 差值 `jumpDeltaPx = 0`**（零瞬移）；连续三次 35ms 间隔快速切换 spam 后干净落定 `full`、`data-companion-morphing` 已删、`stageTf` 清空；console 错误 `[]`。
  - 探针环境踩坑备忘：测试用裸 Electron 必须自行 `ipcMain.handle('maxma:companion:get-state', ...)` 等 companion 通道（否则 `bridge.getState()` 的 invoke 无 handler reject，且现在有了 `.catch` 也不会崩；`broadcast-session` 同理）；`panelWin` 冷启动需轮询就绪后再测舞台内联样式，预热后再测中途帧；分段探针点击必须挑非当前激活的按钮，且区间判断用 `min/max` 兼容向左/向右两个方向。

---

## §19 v2.8.32 首页空态窄带/蚂蚁字重排与全局可读字号契约（2026-12-26）

### 1. 用户反馈与第一性原理根因
- 爸爸验收 v2.8.31 动效后发 `06-companion-full.png`（2560 宽全屏对话空态）批评：「布局很烂、整个页面这么大空白、中间这么小一点点位置有东西、字体跟蚂蚁一样小、能不能验证一下布局排版」。
- 改前量尺基线（`dist/motion-bench/layout-results-before.json` 与 `dist/layout-shots/before/`）实锤根因：
  - `.empty-hero-heading`、`.chat-input-inner`、`.chat-thread` 全焊死 `max-width: 760px` → 2560 主区下仅占列宽 **33.5%**；
  - 字号阶梯本身偏低且多处硬编码绕过 token：副标题 `--text-ui` **13px**、textarea **15px**、起步胶囊 `--text-caption` **12px/高 32px**（还被 `kanna.css` 高特异性覆盖掉 TSX 里的 `text-ui`）、composer 底栏 **12px/高 28px**；`night-desk.css` 另写死 7 处 `0.6875rem(11px)`/`0.75rem(12px)`/`0.9375rem(15px)`，模型页出现 **38 个 `<12px`** 可见文本节点；
  - DOM 碎片化：`Hero → ChatInput → EmptyContext(12px 模型小字) → WelcomeScreen(4 个灰胶囊)` 四层无组织堆叠；
  - 三形态全屏 `.companion-full-controls` 固定 `{ left: 12, bottom: 10 }` 直接压在左下侧栏底部按钮区，且自带一条多余 `backdrop-filter` 导致 `check-css-weight` 长期 11/10 超 1。

### 2. 落地改动（零新增依赖、提示词与工具预算零增长）
- **字号 token 阶梯抬一档**（`web/src/index.css`）：`--text-micro` 11→12px、`--text-caption`/`--text-meta` 12→13px、`--text-ui` 13→14px、`--text-body` 15→16px、`--text-code` 12.5→13px；`night-desk.css` 写死 rem 全部改 `var(--text-micro/caption/body)`。侧栏行高 `.kanna-nav-row` `min-height` 32→35px 配套呼吸。
- **空态对齐契约**：`.chat-column[data-empty="true"]` 定义 `--empty-content-max: clamp(680px, 48vw, 980px)` 与 `--empty-pad: clamp(20px, 4vw, 56px)`，Hero、Composer 内盒、起步卡网格三件套共享内容盒宽度与水平内边距；非空态 `.chat-thread` 与 `.chat-input-inner` 与 `NextPromptChips` 统一放宽到 `min(960px, 100%)`（移除 TSX 里写死的 `max-w-[760px]`）。
- **结构与卡片**：`EmptyContext` 从输入框下方移入 `EmptyHeroHeading` 并做成 13px 品牌色胶囊徽章；`WelcomeScreen` 重写为 4 张带 Lucide 图标的起步卡（14px/600 标题 + 13px ≤14 字单行短说明 + `text-wrap: pretty` 防孤字；宽屏 4 列、≤1540px 2×2、`max-height:740px` 紧凑收敛），点击仍走 `onStart(prompt)` 填入输入框并聚焦，头栏如实写「点一下填入输入框」。卡片加 `.press-scale` 接入全局按压弹簧，hover `translateY(-2px)` 走 `--ease-spring-gentle`。
- **三形态**：`CompactView` 空态标题升至 `text-display`（22px）、副文案 `text-ui`（14px）、三条快捷行 14px 字/44px 高/336px 宽；`.companion-full-controls` 移到 `{ top: 8, right: 210 }`、去 `backdrop-filter` 改纸面实体与软阴影（`backdrop-filter` 总数 11→10，css-weight 守卫回到 **10/10**）。

### 3. 实机量尺验证与探针纠错记录（都写进了防退化单测）
- 新建 `dist/motion-bench/run-layout-probe.mjs` + `layout-probe-driver.cjs`（gitignored `dist/` 探针，不进仓库）：真实 Bun 后端 + 真实 Electron 主窗与 `createCompanionManager` 三形态窗口。
- **探针踩坑与纠错**：
  1. 探针驱动中途 `executeJavaScript` 抛错时启动器曾把上一轮残留 `layout-results-after.json` 打印出来——改为**每次跑前删除旧结果文件**，并在驱动挂 `unhandledRejection`/`uncaughtException` 写 `probe-crash-<tag>.log`（含 `CUR_STEP` 步骤标记）立即退出。
  2. 三形态 `CompactView` 在切到 `full` 后通过 `compactVisited` + `display:none` 保留挂载且 DOM 顺序在前，导致 `document.querySelector('[data-slot="composer"]')` 命中 0×0 的隐藏紧凑面板——探针统一改为「取第一个 `vis()` 可见实例」。
  3. 全屏控制胶囊首试 `right:184px` 被探针抓到与「导入」按钮重叠 **126px²**，改 `right:210px` 后复测 `maxOverlap: 0`。
  4. Python `write_text(newline='\r\n')` 对含 CRLF 的文本会叠出 `\r\r\n`——改用字节级统一换行并断言无 `\r\r\n`。
- **最终改后数据（`layout-results-after.json`，33/33 项断言全过，`passed: true`、`errors: []`）**：
  - 2560×1528（inner 2538×1446）：h2 **48px**、副标题 **17px**、textarea **16px**（min-height 58）、composer 宽 **980px（主区 43.2%）**、起步卡标题 **14px**/说明 **13px**（单行 h=19px 无孤字）、底栏按钮 **14px/高 30px**、三件套左右对齐误差 **0 / 0 / 0px**、卡片与 composer 重叠 0、距底边余量 455px、全页 `<12px` 可见文本 **0 个**（最小 12px）。
  - 1920×1040（inner 1898×958）：h2 **45.55px**、composer **911px（主区 55.9%）**、其余字号同档、对齐误差 0、`<12px` 为 0、距底余量 212px。
  - 1280×800（inner 1258×718）：h2 **32.31px**（矮屏媒体查询保留 ≥2rem，首轮 28px 已上调修正）、composer **680px（主区 68.7%）**、2×2 卡片、对齐误差 0、`<12px` 为 0、距底余量 50px、无横向溢出。
  - 琥珀暖阳 `ayu-light` 浅色 1920/2560 实机截图确认浅色卡片边界、阴影与对比层次干净。
  - 交互闭环：点击首张「周报起草」卡后 textarea 值变为对应完整 prompt（长度 >10），清空后值为空串。
  - 有消息态：`.chat-thread` 宽 **960px**，用户气泡字号 **16px**。
  - 模型页 2560：`minFs: 12`、`below12: 0`（改前 `minFs: 11`、38 个 `<12px`）。
  - 紧凑小窗 420×680：空态标题 **22px**、快捷行 **14px / 44px 高**、副文案 **14px**，`scrollX=0`、`scrollY=0`。
  - 三形态全屏 2560：composer 实测 **980px**、三件套对齐误差 **0px**、主区占比 **42.8%**、控制胶囊与全部按钮/页签最大重叠面积 **0px²**。
- **回归与成本**：web `bun test` **803 pass / 0 fail**（含新增 `web/tests/empty-state-layout.test.ts` 5 条契约单测）、desktop `bun test` **107 pass / 0 fail**；v2.8.31 动效交互探针 `run-verify-interactions.mjs` 重跑 `passed: true`（`jumpDeltaPx=0` 等不变量未退化）；tsc、ESLint（0 error）、硬编码色、间距、动效守卫、对比度 216/216、禁紫 0、chroma 328、accent-text、type/token 预算（工具 4,939 字符、系统提示词 4,212 字符持平基线）、体量棘轮、css-weight **10/10** 全绿。
- **便携版与交付**：dist/electron-portable/MaxmaHere-2.8.32-portable-x64.zip，大小 **468,827,255** 字节，SHA-256 **5fbc72ab7841c20e0f75cbc178abc76adc8886ae821332223f55ac948158b5fb**（与 .sha256 一致，zip 内 oice-models 条目 0 个、内含 ersion.py 为 2.8.32）；官方冒烟 uild/portable-smoke-test.ps1 PASS（v2.8.32、news 121、externals 139/0 缺失、5 免费模型、328 贴纸）；本地解压目录已补回 16 个语音模型（16 文件 / 502,119,421 字节）。
