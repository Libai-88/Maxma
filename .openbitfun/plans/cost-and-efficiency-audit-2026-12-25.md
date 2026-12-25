# Maxma vs 上游 Pi 底层成本与质量审计（2026-12-25）

> 范围：token/API 请求成本、工具契约与提示词效率、进程/内存生命周期、会话与后端存储生命周期、模型行为稳定性。
> 原则：**不改上游 Pi 包源码（`node_modules/@earendil-works/*` 零改动）、不抬任何预算基线、不删减用户可用能力、不牺牲安全护栏**。状态：全部修复已落地并全量验证。

## 1. 实测方法（不信估算，直接截真实包体与真实进程内存）

1. 本地 mock OpenAI SSE 服务直接截获模型 API 收到的真实 HTTP JSON 请求体（`handlePiCreateSession` 与 Pi 原生 `createAgentSession` 对照），分别测「纯上游 Pi」「Maxma 普通会话」「Maxma 桌面桥就绪会话（含一次 `tool_search` 后）」「`desktop-voice` 专用会话」。
2. 直接读取运行中桌面端的真实子进程工作集内存（PowerShell `WorkingSet64`），并用独立 PID 做隔离的真机 piper 空闲回收实验（全程不碰桌面端原有进程 PID 20608）。

## 2. 发现的问题与实测证据

### A. 每轮请求成本与旧预算探针盲区
- 同一环境（临时空项目目录、无外部技能）实测真实出站请求：
  - **纯上游 Pi**：默认激活 4 个内置工具（`read/bash/edit/write`），工具 schema **2,841 字符**；系统提示词 **2,714 字符**。
  - **Maxma 普通会话**：真实请求携带 **18 个工具 / 10,758 字符** 工具 schema（7 个内置工具 + `tool_search` + 9 个直挂自定义工具 + `submit_plan`），系统提示词 **8,124 字符**（含本机当前启用的人格 `SOUL` 与用户档案 `USER`）。
- **旧 token 预算探针盲区**：`scripts/check-token-budget.mjs` 的探针只统计 `buildPiCustomTools` 的自定义描述符（报「10 个 / 4,939 字符」），漏掉了每次请求必带的内置工具与 `tool_search`——真实请求工具 schema 是其 **2.2 倍**。本次**未抬旧基线 JSON、未跑 `--write`**，而是新增直接截获真实 HTTP 请求的预算守卫测试锁住全量真实口径。
- **系统提示词内部矛盾与重复**：系统提示同时出现 ① Pi 原生 `<tools>` 声明块、② `capabilitiesBlock()` 的 `工具：...` 内联列表（把 40 多个 active/deferred 名字混在一起）、③ `AGENTS.md` 的「不在其中的名字就是不存在」。模型看到列表里的 deferred 工具名容易**未加载就直接调用导致工具不存在报错**；同时 `AGENTS.md` 与后置 `canvasPrompt` 出现两段同名 `## 设计画布`。
- **`tool_search` 工具膨胀**：实测一次默认 `limit=8` 的搜索后，后续每一轮请求常驻工具从 18 个涨到 **26 个**，工具 schema 从 10,758 涨到 **15,501 字符**（+4,743 字符/轮），并在该分支上永久保留（Pi 官方机制）。

### B. 语音会话与客户端稳定性（真实代码级 bug）
1. **`VoiceAgentClient` BUSY 死锁（P1）**：后端遇到并发冲突只发一帧 `{type:"error", payload:{code:"BUSY"}}`、不发 `done`。而客户端 `parseVoiceAgentFrame` 对 BUSY 保持 `state.active=true`，`handleFrame` 又只对非 BUSY 调 `reject`——导致 Promise **永久悬挂**、`sendTurn` 里的重试代码成为死代码，实时语音界面卡死在 `thinking`。
2. **BUSY 失败回退污染主聊天**：`useLiveVoice` 对 `streamedAny=false` 的错误统一回退 `chat.send`——BUSY 一旦 reject 会把本应走专用会话的指令误发到主聊天上下文。
3. **关闭/断线 Promise 泄漏**：`VoiceAgentClient.close()` 直接把 `activeTurn = null` 而不调用 `reject`；WS 意外断开时也没有 reject 在途 Promise。
4. **语音专用会话污染与上下文无限增长**：每次语音专用会话通过普通 `POST /sessions` 创建，会写磁盘 JSONL 进历史记录、出现在 `GET /api/sessions` 列表（前端侧边栏直接合并这两份列表），而 `close()` 从不调用后端删除；`useLiveVoice.stop()` 只 `cancel` 不关闭客户端，导致下次开启实时语音复用旧 session id，**多次开关语音把历史对话上下文和每轮 token 成本越滚越大**。内部语音会话还会出现在用户侧边栏里。

### C. 进程与内存生命周期
- **Piper worker 常驻 99MB 不释放**：桌面端启动即 `tts.warmup()` 拉起常驻 `piper.exe` worker，实测单进程工作集 **99 MB**；即便用户从不用语音也一直常驻到应用退出。
- **终端宿主进程与注册表永不回收**：每个用过的聊天会话在 `sessionManagers` Map 里留下一个 `TerminalSessionManager`，最后一个终端会话关闭后 `pty-host.exe` 也永久驻留直到 sidecar 退出。
- **重复同步磁盘读取**：`buildPiCustomTools` 一次装配内调用 4 次 `isDesktopAgentAvailable()`（每次读盘 + JSON.parse + `kill(pid,0)` 探测）。

## 3. 修复措施（全部零能力删减）

| 项 | 改动 | 质量保护 |
|---|---|---|
| 提示词去重与消歧 | `capabilitiesBlock` 只单列 `GENERATED_DEFERRED_TOOLS` 并明确标注「先用 tool_search 加载再调用」；`AGENTS.md` 改为「直接工具以系统声明为准」，删除重复 `设计画布` 段；加入 `tool_search` 用具体工具名 query、`limit 设 2–4` 指引 | 保留 `## 本机实际能力` 与全部面板索引；`capabilities.test.ts` 的 `browser_navigate` 与面板断言全过；旧 `tool.count=10/deferredChars=11226` 等棘轮不变 |
| 真实请求预算闸 | 新增 `real-request-budget.test.ts` 直接抓 HTTP 请求体，锁定 `tools <= 18`、`toolChars <= 10,758`、提示词无旧矛盾句且 ≤ 新精简上限 | 任何未来往真实请求里偷塞工具/提示词膨胀都会直接红，堵住探针盲区 |
| BUSY 与断线修复 | `handleFrame` 对所有 error（含 BUSY）统一 reject Promise 并清空 `activeTurn`（纯函数 `parseVoiceAgentFrame` 保留原 BUSY 状态字段兼容既有契约）；`sendTurn` 对 BUSY 按 250ms/600ms 有界重试 2 次；`useLiveVoice` 对最终 BUSY 只回聆听态、不回退主聊天；`close()` 先结算 Promise 再关连接、意外 WS close reject 在途轮次 | 主动 `cancel` 仍以 `code:'cancelled'` 静默返回不重发；非 BUSY 初始失败才回退主聊天（保留原有兜底价值） |
| 语音会话隔离与回收 | 后端 `desktop-voice` 透传 `in_memory:true`（不落盘、不进 `/sessions/history`），记录打 `runtimeMode` 并在 `GET /api/sessions` 过滤；`close()` 异步带 5s 超时调 `DELETE /api/sessions/:id`（走既有 `destroy_session` 完整释放 guard/dispose/Map）；`stop()` 关闭并置空客户端，下次开启全新会话 | 用户普通会话持久化与列表行为 0 改动；同一段语音对话内 pause/resume 仍保留上下文 |
| Piper 空闲内存回收 | `workerIdleMs`（默认 5 分钟，`MAXMA_VOICE_TTS_WORKER_IDLE_MS` 可调、`0` 关闭卸载）空闲后 `_killWorker()`；合成行结束、播放结束、活动发起时重置计时；`pumping/queue/inHelper/collect` 忙碌态一律不杀 | 连续对话中 worker 始终热（首声仍 ~170ms 级）；闲置后才卸载，下一次朗读 `_ensureWorker` 自动重新预热 |
| 终端宿主回收 | 会话表清空且宿主存在时起 `idleHostMs`（默认 60s，`MAXMA_TERMINAL_IDLE_HOST_MS`）空闲计时，到点无新会话则关闭 `pty-host.exe` 并回调从 `sessionManagers` 删除；`sessionManagers` 上限 8 个（满员只回收空闲管理器） | 仍有活动终端会话时不回收；`ensureClient` 任何调用先取消空闲计时 |

## 4. 为什么保留 18 个默认激活工具，不盲目全改成 deferred？

从第一性原理算账：把工具放进 deferred 后，模型要用它必须先调一次 `tool_search`，**多一次完整模型往返**（重发整段对话上下文 + 多等 1–3 秒）。小工具 schema（如 `web_search` 406 字符、`code_search` 332 字符）常驻的成本远低于一次额外模型往返；同时旧 `deferredChars` 棘轮（11,226）也不允许无成本地把大量工具挪进 deferred。因此本轮只砍掉「纯重复/矛盾文本」和「后台资源泄漏」，不动默认激活工具集与人格档案，确保办事效果不下降。

## 5. 验证结果

- 单测：新增 `real-request-budget`、`voice-session-lifecycle`、`terminal-idle-host`、`tts-worker-idle`、`voice-agent-client` 共 12 个新用例全过；相关契约/能力/AGENTS.md 测试 29 项全过；`check-token-budget.mjs` exit 0（`systemPrompt.chars` 4679 → **4541**，`deferredChars` 11,224 ≤ 11,226，未改基线）。
- 真实请求复测：同一人格下真实 HTTP 请求系统提示词由 **8,124 → 7,986 字符（-138 字符/轮）**，工具 18 个不变（0 删减）；`desktop-voice` 保持 **668 字符提示词 + 2 工具**。
- 真机内存隔离实测：独立拉起的 piper 工作集 **99MB**，3s 空闲阈值后 4.5s 内进程彻底退出，而桌面端原 piper 进程（PID 20608）始终存活未受影响。
- 真实语音全链路回归：`verify-live-voice-rt08.mjs` 9/9 全过（自动发送、Piper 播完复听、手动停声 1ms、插话停声取消 ~21ms 且旧模型流中止并自动成新回合、回声 30s 0 自触发、Esc、停止词暂停关麦、托盘隐私停麦）。
- 全量闸门：`bash scripts/verify-all-gates.sh` 退出码 0（见 PR 描述与变更记录）。
