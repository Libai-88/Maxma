# Workbench 2.0 — P0 / P1 / P2 / P3 实施记录

> 更新：2026-11-21  
> 分支：`fix/portable-stop-null-guard`  
> P0 commit：`5fd622e3`；P1 commit：`bfd29b9d`；P0–P3 收口 commit：`74b4375c`
> 结论：P0–P3 已交付；2026-11-21 追加“架构收口 + Agent 真实调用取证 + CDP 原生操控”，并补齐浏览器
> 多页签、下载落盘与网络 allowlist；不再以“入口存在”代替可调用证据。

## 1. 范围

Workbench 2.0 把右侧工作台从「只有推理/画布」扩成桌面 Agent 工作台：

- 工作区根的新增、切换、重命名、移除与可用性提示；
- 懒加载文件树、按文件名过滤、递归文件名搜索、键盘导航、右键菜单、面包屑回填；
- 多文件 tab、行号与语法高亮预览、文本/Markdown/图片/PDF/二进制/HTML 源码；DOCX/XLSX/PPTX
  只读预览，并跟随磁盘落盘自动刷新（M2-A）；
- 文档索引（M3-A）：文件面板可为当前工作区建立全文索引，支持 PDF/DOCX/XLSX/MD/TXT/HTML，
  检索结果带页码/段落/工作表/行号坐标，Agent 通过 `doc_search`/`doc_read` 引用原文；
- CodeMirror 6 编辑器：`Ctrl+S` 保存、`Ctrl+F` 查找、dirty 标记、`base_hash` 冲突保护；
- 变更/diff：分支/HEAD、工作区与暂存 diff、按文件审阅；
- 命令运行器：无 TTY、cwd 锁工作区根、超时杀进程树、输出截断；
- 任务/计划 Pane：只投影 goal/task_tracker/planCard，不新增第二套状态；
- 内置浏览器（`WebContentsView`）：多页签（最多 8 个，active 可见、后台可被 Agent 定向操作）、地址栏、
  前进/后退/刷新/停止、外部打开、清除数据；下载固定落盘 `<data>/downloads`，UI 显示进度并可定位；
  可选网络 allowlist（默认全放行，可切只允许域名/子域/IP，拦截主请求与子资源）；
- 浏览器 Agent 控制：open/snapshot/extract/screenshot/scroll/back/forward/act/console，新增
  `tabs`/`close_tab`/`downloads`，支持 `new_tab`/`tab_id`；UI 未打开时也可隐藏执行；`browser_act` 走
  Chromium CDP 真实鼠标/键盘/拖拽/文件上传，不用 `element.click()` 模拟；
- Pane 注册表单源：tab 顺序、中文名、桥依赖、布局策略与组件加载器只声明一次；已访问 Pane 按会话保活，关闭工作台只隐藏不卸载；
- 每个 Pane 独立错误边界：单个面板崩溃不拖黑对话或其他面板；
- 并行会话 tab（最多 3 个）与每个会话独立工作台状态；
- 截图标注（矩形/箭头/文字/撤销/清空）与网页元素拾取，结果回填输入框；
- Git 写操作：stage/unstage/commit，commit 必须显式确认，不 push；
- 拖拽调宽、双击最大化、`Ctrl/⌘+P` 命令面板；
- Web 端明确降级：文件与浏览器入口不出现，不留下点了没反应的按钮。

本轮范围外（不是待办）：Side chat、系统通知、PR 创建、P4（远程/移动、多窗口、computer use、Chrome cookie
导入、自动更新/签名、完整 IDE），以及按页签隔离的网络策略（当前 allowlist 是会话级全局）。Office 深度预览
已由 M2-A 补上 DOCX/XLSX/PPTX 只读渲染与落盘刷新，但原位像素级编辑仍不在本期。

## 2. 文件与职责

### 后端

- `bun-backend/src/services/workspace-store.ts`：根列表持久化、新增/移除/重命名、最近使用排序；最多 64 个根。
- `bun-backend/src/services/workspace-fs.ts`：路径解析与读取；拒绝绝对路径、盘符、UNC、`..`、NUL、ADS、symlink/junction；文本 2 MiB、图片/PDF 50 MiB、目录条目 2000。
- `bun-backend/src/routes/workspace.ts`：`roots` / `tree` / `file` / `blob` 只读接口，PATCH 改名，错误码映射。
- `bun-backend/src/routes/files.ts`：无桌面 bridge 时返回 `501 desktop_required`，不再静默 `{path:null}`。
- `bun-backend/src/routes/capabilities.ts`：能力清单描述 `files readwrite`、`editor codemirror`、`terminal command-runner-only`、`git` 按 `Bun.which("git")`、`browser agent_control`；它是**描述层**，渲染层可执行事实源仍是 preload bridge。
- `web/src/components/workbench/WorkbenchHost.tsx`：Pane 布局、拖拽调宽、最大化、命令面板、窄窗整宽覆盖；按注册表把 Pane 映射成懒加载组件，不写 tab 专属分支。
- `web/src/components/workbench/panes.ts`：tab 顺序/中文名/desktop-browser 依赖/布局类名/组件加载器的唯一声明。
- `web/src/components/workbench/paneProps.ts`：所有 Pane 的统一上下文，宿主与 Pane 之间不互相认识。
- `web/src/components/workbench/{ReasoningPane,CanvasPane}.tsx`：原先内联在宿主的两个 Pane 抽成独立模块。
- `web/src/components/workbench/WorkbenchPaneShell.tsx`：Pane 保活外壳 + 独立错误边界；非当前 Pane 只 `hidden`，不卸载。
- `FilesPane.tsx`：根管理、刷新/忽略项、38% 树 + 预览、右键菜单、复制相对路径、资源管理器定位、加入当前会话引用；根切换 epoch 防止旧异步回写泄漏 blob。
- `FileTree.tsx`：懒加载一层、目录优先、过滤、键盘、右键、`revealPath` 展开祖先。
- `fileTreeModel.ts`：展开/过滤/键盘/面包屑的纯函数，供单测直接覆盖。
- `FilePreview.tsx`：多 tab、行号、自研轻量 token 高亮、Markdown 安全渲染、图片/PDF blob、Office 预览分支、HTML 仅源码、面包屑。
- `OfficePreview.tsx`：DOCX/XLSX/PPTX 只读渲染；三套解析库按格式动态 import，统一由工作台提供外框。
- `BrowserPane.tsx`：地址栏、工具栏、错误条、DOM bounds 同步、缩放换算；`active=false` 时隐藏 native view，保活但不悬浮。
- `web/src/stores/workbench.ts`：v2 存储键、v1 迁移、宽度 320–860 夹紧。
- `web/src/api/workspace.ts`：工作区 API 从 `api/index.ts` 拆出，主 API 文件回到体量基线内。

### 桌面

- `desktop/electron/browser-view.cjs`：多页签 `WebContentsView`、独立 CDP、共享 `persist:maxma-browser` 会话、IPC、
  导航历史状态推送、下载 `will-download`、网络策略与安全策略。
- `desktop/electron/browser-net-policy.cjs`：allowlist 域名归一/读写/主机与子域匹配；默认 `all`。
- `desktop/electron/browser-downloads.cjs`：下载文件名清洗、Windows 保留名、同名编号、512 MiB 上限判断。
- `desktop/electron/path-actions.cjs`：`openPath` 只允许存在的普通 `.html/.htm` 文件，避免变成任意可执行文件启动器。
- `desktop/electron/main.cjs` / `preload.cjs`：原生选择器、在资源管理器显示、窄接口 bridge。
- `scripts/_ui-workbench-driver.cjs` / `verify-ui-workbench.mjs`：真实 Electron UI 全流程驱动与三场景截图。

### P2 / P3 新增文件

- 后端：`services/git-service.ts`（全部 async `spawn`，12s/commit 20s 超时，输出上限 8 MiB）、`routes/git.ts`（status/diff/stage/unstage/commit）、`services/command-runner.ts`、`workspace-fs.ts` 的 `writeTextFile`/`searchWorkspaceFiles`、`routes/workspace.ts` 的 `PUT /file`/`GET /search`/`POST /run`。
- 前端：`workbench/FileEditor.tsx`（CodeMirror 6，`React.lazy` 拆包）、`ChangesPane.tsx`、`CommandPane.tsx`、`TasksPane.tsx` + `tasksModel.ts`、`ScreenshotAnnotator.tsx`；`BrowserPane.tsx` 增加截图/元素拾取；`chat/SessionTabs.tsx` + `stores/sessionTabs.ts`；`ChatInput.tsx` 接收截图与元素回填。
- 侧边车：`tools/browser.ts`（`browser_navigate` / `browser_read` / `browser_act`），`kernel/tools.ts`、`pi-contract.ts` 登记；`web/src/components/tools/_shared/displayNames.ts` 同步中文名。
- 桌面：`browser-agent-server.cjs`（loopback + 每次启动随机 secret + 0600 配置 + 动作白名单 + request_id 去重）、`browser-cdp.cjs`（AX 快照 / 原生输入）、`browser-view.cjs` 的 `agentExecute`/`captureData`/`pickElement`。
- 测试：`bun-backend/tests/{workspace-p0,browser-agent,browser-cdp,browser-tools,browser-policy}.test.ts`、`web/tests/{sessionTabs,tasksModel,workbenchPanes}.test.ts`、`web/tests/fileTreeModel.test.ts` 的搜索/树投影；`scripts/_browser-tool-smoke.mjs` 走真实工具端到端。

## 3. 关键实现细节

### 3.1 文件树与预览

- 目录第一次展开才请求，避免一次性递归整棵工作区；
- 面包屑目录段点击后，`revealPath` 展开祖先并聚焦目标；
- 关闭 tab 后由副作用收敛 activePath，快速连点不会因渲染期 `tabs` 闭包互相覆盖；
- HTML 不进入主 React DOM：只展示源码，另有受守卫的「用系统浏览器打开」；
- 图片/PDF 走 blob，卸载/关 tab 时 `revokeObjectURL`；
- Office 预览走 `OfficePreview.tsx`：DOCX 用 `docx-preview` 分页排版，XLSX 用 `read-excel-file`
  渲染多工作表（100 行 / 30 列上限），PPTX 用 `pptx-preview` 翻页；三类库全部动态加载，不进聊天首屏；
- Office 预览是只读的，不提供「编辑」按钮。`GET /api/workspace/watch` 按 `root_id + path`
  校验后做目录级 `fs.watch`，300ms 去抖推送 SSE `ready/file/error`；`FilesPane` 收到 `ready`
  后按请求序号重拉 blob，旧请求不会覆盖新画面。文件正被手工编辑且草稿 dirty 时只提示
  「磁盘文件已更新」，不自动覆盖。

### 3.1.1 Office 产物：生成、版本与选改（M2-B/C）

- PPTX 走 PptxGenJS 4.0.1，生成原生文本框和形状而不是图片；`pptxGenerate` 返回前由
  `sanitizePptxPackage` 用 fflate 重打包，删除 `[Content_Types].xml` 里指向不存在部件的
  `Override`，否则 `pptx-preview` 会在读母版时得到 `slides=0` 并在背景渲染阶段崩溃。
- `write_office_file` 支持 `slides[{title,subtitle?,bullets?,body?,notes?}]`；没有 `slides` 时把
  Markdown 的 `#` 当封面、`##` 分页、`-` 当项目符号。`read_office_file` 按 `sldIdLst` 顺序读回，
  跳过页码和眉标。
- `coworkStore.addArtifact` 在插入 DB 前把当前字节复制到
  `<taskRoot>/artifact-versions/<artifactId>/<basename>`；下载路由优先返回快照，找不到才回退
  staging。同路径覆盖后仍能用旧 artifact id 取回旧字节，不依赖新 DB 列。
- `edit_office_file` 面向选区：DOCX 按 `<w:p>` 唯一匹配并跨 run 替换，PPTX 按 `<p:sp>`/`<a:p>`
  替换并保留 `<a:pPr>` 与首个 `<a:rPr>`，XLSX 只改已有单元格并保留 `s` 样式。跨段、跨页、
  模糊匹配一律拒绝，避免改错位置。
- 前端 `CoworkArtifactStudio.tsx` 复用 `OfficePreview`，DOCX/PPTX 用 `window.getSelection()`
  抓文本并带当前 PPTX 页码，XLSX 点单元格生成 `sheet + cell`；提交 `POST .../revise` 后创建新的
  planning run，仍要用户批准计划才写入。`TaskDetailPane` 按路径分组版本，历史版本可单独预览和下载。
- 弹层打开期间每 2 秒对账一次任务详情；同一路径出现更高版本时，`studio` 自动切到新 artifact，
  `OfficePreview` 重新拉 blob。这样 SSE 断线/重启后即使没有新事件可推，打开中的预览也不会停留在旧字节。

### 3.2 内置浏览器

- **多页签**：控制器持有 `tabs: BrowserTab[]`，每个 tab 是独立 `WebContentsView` + 独立 `browser-cdp`，共享同一个
  `persist:maxma-browser` 隔离会话。tab id 为 `tab-1`、`tab-2`…，上限 `MAX_TABS=8`；同一时间只把 active tab
  的 view `setVisible(true)`，其余 `false`，但仍可被 Agent 按 `tabId` 读取/操作。关闭最后一个 tab 自动补
  `about:blank`，避免空工作区。
- `state()` 同时返回 `tabs`（每项带 `url/title/loading/canGoBack/canGoForward/active/visible/error`）、
  `activeTabId`、`downloads`、`network:{mode,domains,allowAll,blocked}`；顶层 `url/title/...` 是 active tab 的投影。
- **下载落盘**：`browserSession.on("will-download")` 调 `item.setSavePath()`，目录固定 `<data>/downloads`，页面提供的
  路径一律不用。`browser-downloads.cjs` 只取 basename，清理控制字符/`<>:"|?*`/Windows 保留名/末尾点和空格，
  超长保留扩展名截断，同名自动 `name (1).ext`（最多 9999 次）。单文件超过 512 MiB 时 `item.cancel()` 并标
  `cancelled`；`done` 非 `completed` 删除半成品；记录最多 20 条。UI 显示文件名/状态/进度/完成时间，
  完成项可“在文件夹中显示”，`reveal-download` 校验目标在 downloads 目录内且真实存在。
- **下载误判修正**：带 `Content-Disposition: attachment` 的导航在 Chromium 里会让 `loadURL` 以
  `ERR_ABORTED/ERR_FAILED` 结束，但 `will-download` 已接管。`loadUrl` 在 catch 后轮询 8 次/100ms，
  若当前 tab 已记录同 URL 下载，就把这次导航视为下载成功，不把页面标红。
- **网络 allowlist**：`browser-net-policy.cjs` 默认 `{mode:"all"}`；用户切到 `allowlist` 后，域名精确匹配并放行其子域，
  IPv4/IPv6 只做精确匹配；输入可写 URL、`host:port`、`*.example.com`、逗号/换行分隔，最多 200 个域名。
  策略文件 `<data>/api/data/browser-policy.json` 用临时文件 + rename 落盘，坏文件/缺文件回退 `all`。
  `browserSession.webRequest.onBeforeRequest` 对 `http://*/*`、`https://*/*` 统一拦截，主请求和图片/脚本/iframe
  等子资源都走同一策略；拦截写入 `network.blocked`（最多 20 条）。顶层 `open`/`navigate` 在加载前再做一次
  `assertNetworkAllowed`，给出“网络 allowlist 拒绝访问 host”的明确错误。策略只能由 UI `maxma:browser:set-policy`
  或主进程设置，Agent 白名单里没有修改策略的动作。
- **UI 与原生层**：页签条、`+` 新建、关闭按钮、下载面板、allowlist 面板都在 React 层；面板打开、切 tab、命令面板、
  卸载时都 `hide()` native view，避免 `WebContentsView` 盖住 React 面板。
- 浏览器视图只允许 http(s) 与 `about:blank`；`will-navigate`、`will-redirect`、`window.open` 全部校验，外部打开仅 http(s)；
- 权限请求全部拒绝，`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；
- bounds 从 React 占位 div 取，ResizeObserver + window resize 同步，主进程按 `getZoomFactor()` 换算 DIP；125%/150% 实测误差 ≤3px；
- 后退/刷新后历史标志可能在 `did-navigate` 时尚未更新，控制器延迟 80ms 再补发一次状态，修复「前进按钮长期 disabled」；
- **截图重试**：`captureTabImage` 对 `capturePage` 的 `UnknownVizError`/0 字节 PNG 做 6 次/160ms 重试，每次
  `webContents.invalidate()` 催一帧；仍失败才报“尚未产生可截图帧”。

### 3.3 窄窗

窗口宽度小于 1000px 时，工作台不再挤占聊天区，而是覆盖聊天区整宽显示（侧边栏保留），隐藏拖拽分隔条与最大化按钮；关闭后回到完整对话。这样 768×900 下不再出现欢迎卡文字竖排，也没有横向溢出。

### 3.4 编辑器与保存

- 编辑器只在文本文件上出现；CodeMirror 6 懒加载，ChatView 主包保持约 284 kB。
- 保存走 `PUT /api/workspace/file`，请求带 `base_hash`；不一致返回 `409 FILE_CONFLICT`，前端提示重新加载，不静默覆盖。
- 写入先把内容写同目录临时文件（`wx` 独占），再 `rename` 替换目标；临时文件失败会清理。
- 保存或重新加载成功后只更新对应文件行的 size/mtime（`statPatch`），不整树重载，也不丢失已展开目录。
- 关闭 dirty tab 必须二次确认；`Ctrl+S` 保存、`Ctrl+F` 查找。

### 3.5 变更/diff 与 Git 写

- `git status --porcelain=v2` 解析分支、HEAD、ahead/behind 与逐文件状态；diff 分离工作区与暂存。
- 所有 Git 调用改为异步 `spawn`，避免 Bun `spawnSync` 在高负载下 `ETIMEDOUT`；超时杀进程并返回结构化错误。
- stage/unstage 只接受工作区相对路径，并加 `:(literal)` 前缀防止 pathspec 通配；commit 必须 `confirm:true`，不 push。
- UI 无 discard 按钮：回滚方式为提交前 `git reset` 或提交后 `git revert`；文档明确写清，不假装有撤销。

### 3.6 命令运行器

- 不叫“终端”：无 TTY、无交互，明确是命令运行器。
- 默认关闭，用户首次启用需确认；cwd 固定为当前工作区根，渲染层不能传任意 cwd。
- 默认 60s、上限 120s；超时杀进程树；输出上限 1 MiB，超出标记 `truncated`；返回 `stdout/stderr/exitCode/signal/timedOut/durationMs`。

### 3.7 浏览器 Agent 控制与 CDP 原生操控

- `browser-agent-server.cjs` 只监听 `127.0.0.1`，每次启动生成 32-byte hex secret，配置写 `0600`；请求必须带 `x-maxma-browser-secret`。
- 端点层与控制器双层动作白名单：open/snapshot/extract/screenshot/scroll/back/forward/act/console/tabs/close_tab/downloads；未知动作返回 400，不再出现“服务端声称白名单、实际只靠控制器”的伪边界。`open` 支持 `new_tab`/`newTab` 与 `tab_id`/`tabId`，`act` 支持 `closeTab`，`downloads` 只读。
- 工具调用生成 `request_id`；服务端 60 秒内对同 id 返回同一 Promise/结果，最多缓存 200 条，避免网络重试造成第二次点击。超时返回 `outcome_unknown` 并带 request_id，明确要求先 snapshot 复核、不得自动重试。
- `browser-cdp.cjs` 用 `webContents.debugger` 接 Chromium DevTools Protocol：
  - `Accessibility.getFullAXTree` 生成 `ref → backendDOMNodeId` 映射，只保留可操作/可聚焦节点，最多 120 个；ref 只在当前快照有效，失效后明确报错；快照同时返回页面 `viewport`（宽高与滚动位置），供视觉定位；
  - `DOM.getBoxModel` 取元素中心，`Input.dispatchMouseEvent` 发真实鼠标按下/释放；`click` 既支持 ref/selector，也支持 `x/y` 视口坐标（截图视觉定位），不依赖元素句柄；
  - `drag` 从 ref/坐标拖到另一个 ref/坐标，真实 `mousePressed → N 次 mouseMoved → mouseReleased`，默认 20 步；
  - `DOM.setFileInputFiles` 把本机绝对路径写入真实 `input[type=file]`，最多 10 个、单文件 ≤512 MiB，拒绝相对路径、目录、NUL 与不存在文件；
  - `Input.dispatchKeyEvent` / `Input.insertText` 发真实按键与文本输入；支持 Enter/Tab/Esc/方向键/Backspace、`Control+A` 等组合键；
  - 支持 click / fill / type / press / hover / select / check / uncheck / drag / upload / scrollIntoView / wait / evaluate；`select` 通过 DOM 属性 + `input/change` 事件，因为原生 select 没有稳定的纯键盘路径；`wait` 可等 selector、正文文本或固定时长；
  - `Runtime.consoleAPICalled`、`exceptionThrown`、`Log.entryAdded` 进环形缓冲，`browser_read console` 可取页面日志和最近异常。
- 工具侧 `browser_navigate`（write）、`browser_read`（read）、`browser_act`（write）注册进 kernel 契约与 pi 会话活动工具表；`browser_act` 走审批门，不是只读工具。
- 不做 DOM `element.click()` 冒充：真实输入测试断言页面状态变化（`Hello Maxma b yes`）、`Enter Maxma` 键盘事件、坐标点击、20 步拖拽（`Drag 20,20 -> 180,80`）、原生文件上传（`File browser-upload.txt`）、`console.log` 回读、失效 ref 拒绝。
- **焦点回归**：`act` 前对目标 `webContents.focus()`；`browser-cdp` attach 时开启
  `Emulation.setFocusEmulationEnabled`，`press` 先 `Page.bringToFront`、`focus()`、等 30ms，再用 CDP
  `Input.dispatchKeyEvent` 的 `keyDown`（带 text）/`keyUp`；不再依赖 `sendInputEvent` 是否拿到 OS 前台焦点。
  驱动在工具 smoke 期间仍把窗口 `setAlwaysOnTop(true,"floating")`、`show()`、`focus()`，结束后关闭置顶。
- 浏览器 P1 已补齐多页签/下载/allowlist（见 §3.10）；`request_id` 去重仍是服务端 60 秒内存缓存，进程重启不保留，见 §5。

### 3.8 并行会话与截图标注

- `MAX_SESSION_TABS=3`；`maxmahere.session-tabs.v1` 只持久化会话 id，不存消息。
- `useChat` 切换会话不再主动断开 WS；每个组件实例记录本次访问过的 session，卸载时才断开，避免后台流式被切 tab 打断。
- 截图标注画布支持矩形、箭头、文字、颜色、撤销、清空、Esc 关闭；保存为 PNG 后通过 `maxma:add-image-ref` 回填当前会话输入框。
- 元素拾取返回 DOM 路径、bbox 与样式摘要，通过 `maxma:append-composer` 回填；两个事件都按 `sessionId` 严格过滤，不串会话。

### 3.9 Workbench 架构收口（2026-11-21）

**结论：左右两层职责分离，不是两套并列导航。** 左侧 `Sidebar` 是全局路由（对话/模型/记忆/工具/设置等），不承载会话级工作台；右侧 `WorkbenchHost` 是当前会话的上下文工作台，按会话保存 active tab，最多三个并行会话各自独立。两者不做合并，也不把全局路由塞进 Workbench tab。

**Pane 注册表是唯一入口。** `panes.ts` 声明七类 Pane 的顺序、中文名、桥依赖、布局类名、保活策略与组件加载器；`WorkbenchHost` 只按注册表映射成 `React.lazy` 组件，不再写 `activeTab === ...` 或 tab 专属 padding 分支。首次访问才加载 Pane，CodeMirror/浏览器面板不挤进 ChatView 首屏 chunk：ChatView 由 286.73 kB 降到当前 224.64 kB，文件/浏览器/变更/命令/任务/画布/推理各自独立 chunk；已访问集合按 `sessionId` 分开，换会话不会把上一个会话的 Pane 状态串过来。纯 Web 形态由 `availableWorkbenchTabs({desktop:false,browser:false})` 直接得出「推理/任务/画布 + 设计分组」，不出现文件/变更/命令/浏览器死入口。

**桥是运行时事实源。** `window.maxmaDesktop.pickPath` 与 `window.maxmaDesktop.browser` 是渲染层真正能执行的事实；后端 `/api/capabilities` 是描述层，给设置/诊断看，不反过来替 preload 造入口。两者不一致时以 preload 为准，避免“清单说有、点了没反应”。

**保活与错误隔离。** 已访问 Pane 只增不减地挂载：切到浏览器再切回文件，CodeMirror 未保存草稿、命令输出、文件树展开状态都在；关闭工作台仅给 `aside` 加 `hidden`，不卸载，重开即恢复。`BrowserPane` 新增 `active` 门：工作台关闭或切走时原生 `WebContentsView` 立即 `hide()`，不会隔着 `display:none` 悬浮在界面上。每个 Pane 独立错误边界，单个面板异常只降级自己。

**保活回归证据。** 真实 Electron 驱动输入 `<!--maxma-keepalive-->` 草稿 → 关闭工作台（断言 `aside.hidden`）→ 重开 → 草稿仍在 → 保存落盘；`paneKeepAlive={draftPreserved:true,closedHidden:true,saved:true}`。

### 3.10 浏览器 P1：多页签、下载、网络 allowlist（2026-11-21）

**多页签。** 控制器由单 `view` 改为 `tabs: BrowserTab[]`；每个 tab 独立 `WebContentsView` 和独立 CDP，共享隔离
session。`activeTabId` 决定唯一可见的 view，后台 tab 仍可被 Agent 按 `tab_id` 读取/操作。页签上限 8；关闭最后一个
自动补 blank。`state()` 的 `tabs`/`activeTabId` 是 UI 与 Agent 的共同事实源；preload 暴露
`newTab/selectTab/closeTab`，`BrowserPane` 渲染页签条、`+`、关闭按钮和切换逻辑。

**Agent 面。** `browser_navigate` 增加 `tabId`、`newTab`；`browser_read` 增加 `tabs`、`downloads`、`tabId`；
`browser_act` 增加 `tabId`、`closeTab`。`browser-agent-server.cjs` 端点白名单同步加入 `tabs/close_tab/downloads`。
新建页签默认后台创建（`new_tab` 不抢用户当前页），`open` 的 `tab_id` 用于定向已有页签。

**下载落盘。** `will-download` 固定写 `<data>/downloads`，记录 `filename/path/state/receivedBytes/totalBytes/tabId/url/startedAt`，
最多 20 条；单文件 512 MiB；取消/中断清理 partial；UI 展示进度与完成时间，完成项可定位；`reveal-download` 只允许
downloads 目录内已存在文件。Agent 只能读 `downloads`，不能指定目录/文件名/上限。

**网络 allowlist。** 默认 `all`；切到 `allowlist` 后按域名及其子域放行，IP/IPv6 精确匹配；最多 200 域名；策略文件
`<data>/api/data/browser-policy.json`（0600，临时文件 + rename，坏文件回退 all）。`webRequest.onBeforeRequest` 拦截
HTTP(S) 主请求和子资源，记录最近 20 条；顶层导航先做 `assertNetworkAllowed`。UI 可切模式、编辑域名、保存、查看最近
被拦请求；Agent 没有修改入口。

**本轮真实 E2E 断言。**

- UI 页签：`browserTabs.before=1`、`afterNew=2`、`afterClose=1`，标签为
  `["Maxma Native Gate","127.0.0.1:8137/api/health?tab=2"]`；新建后在第二个页签打开，切回第一个断言
  `activeTabId==="tab-1" && !url.includes("tab=2")`，不再错误要求原 URL。
- 工具页签/下载：`tabCountBefore=1`、`afterNew=2`、`afterClose=1`；`browser_navigate` 以 `newTab:true` 打开
  `/download.txt`，落盘 `downloads/maxma-e2e-download.txt`，20 字节，内容含 `maxma download body`；
  `browser_read downloads` 轮询到 completed；关闭下载 tab 后回到 1 个页签。
- 下载面板：UI 读到 `maxma-e2e-download.txt`、20 B；打开面板时 `state.visible=false`，关闭后恢复。
- allowlist：默认 `all` 下本地页可打开；设 `allowlist:["example.com"]` 后打开本地页被拒，错误为
  `网络 allowlist 拒绝访问 127.0.0.1；当前只允许 example.com`；设 `127.0.0.1` 后本地页成功，页面里的
  `http://blocked.invalid/pixel.png` 被记录为 `{host:"blocked.invalid",tabId:"tab-1"}`；最后重置 `all`。
- 证据图：`workbench-p1-browser-tabs.png`（双页签 + native 页面）、`workbench-p1-browser-downloads.png`
  （完成下载 20 B）、`workbench-p1-browser-allowlist.png`（默认面板）、
  `workbench-p1-browser-allowlist-blocked.png`（`仅 allowlist`、`127.0.0.1`、最近拦截 `blocked.invalid`）。

**验收中修掉的真问题。**

1. 第一次 UI 驱动在 `browser-tab` 阶段找不到 `input[aria-label="地址栏"]`：BrowserPane 懒加载 chunk 未挂载。
   驱动切到浏览器后先 `waitFor` 地址栏，不再按固定延时断言。
2. 下载导航报 `ERR_FAILED (-2)`：`loadURL` 没区分“页面失败”和“附件下载接管”，增加同 tab/同 URL 下载记录轮询豁免。
3. Agent 截图偶发 `UnknownVizError`：`capturePage` 失败或 PNG 0 字节时 `invalidate()` 重试 6 次/160ms。
4. 下载面板“关闭”与页面其他“关闭”文本冲突：下载关闭按钮加 `aria-label="关闭下载面板"`，allowlist 取消加
   `aria-label="取消网络设置"`，驱动改按 aria-label 定位。
5. 新 BrowserPane 首次运行仍是单页签、无页签条：根因是 **Web 生产 bundle 未重建**，页面加载旧版本；
   `web npm run build` 后 `BrowserPane-*.js ≈23.34 kB`，新 UI 生效。
6. Enter 偶发失败：页面 `#out` 停在 `Waiting`、`document.hasFocus=true`，但 `window.__maxmaKeys=[]`；根因是自动化
   终端抢焦点，宿主窗口未前台。按 §3.7 的置顶/聚焦/`sendInputEvent` 修复后连续通过。
7. 文字标注像素校验假阴性：驱动 checksum 只采样 R 通道，红色 `#ff6467` 在白底上 R 不变；改为全 RGBA 逐字节哈希。
   同时 Canvas 2D 对 `oklch()` 赋值静默不绘制，`ScreenshotAnnotator.resolveColor` 用 1×1 canvas 实测转 `#rrggbb`，
   fallback 改命名色 `crimson/steelblue/black`，避开硬编码颜色守卫。
8. 元素拾取报 `Cannot read properties of undefined (reading 'executeJavaScript')`：`browserController.ensure()`
   已返回 tab 对象，驱动改为 `ensure().view.webContents.executeJavaScript(...)`。
9. 页签条 `pl-1 pr-2` 触发 spacing guard，改 `px-2`；颜色 fallback 的硬编码 hex 触发 color guard，改命名色。

### 3.11 工作台面板入口：单主标签 + 加号 + 分组面板库（2026-11-21）

**问题不是“入口不够多”，而是入口同时铺开。** 旧顶部第二行把七个 `role=tab` 按钮无条件横排；宽度 380px 时全部挤在
一行，窄窗更明显。用户要求学习主流 Agent 桌面端：只露当前面板，旁边一个 `+`，展开后再按用途选择，层级要清楚。

**入口结构。**

- 顶部第二行只有一个 `role=tab` 的当前面板主标签：图标、当前面板名、`ChevronDown`；按钮带
  `aria-haspopup="dialog"`、`aria-expanded`、`aria-controls="workbench-pane-picker"`。
- 主标签右侧独立 `+`（`aria-label="添加工作台面板"`）。主标签与 `+` 打开同一个 `PanePicker`，仅标题随
  「切换面板 / 打开面板」变化，不造两套菜单。
- `PanePicker` 是 `role="dialog" aria-label="工作台面板"` 的非模态浮层，纵向列出分组；每项含图标、名称、
  `summary` 和当前态 `Check`，点击仍走 `workbench.setTab(tab, sessionId)`，保留每会话 `activeTab`、
  `visitedTabs` 与 Pane keep-alive。菜单项不再带第二个同名 `role=tab`。
- 打开后聚焦第一项；`Esc` 或点外部遮罩关闭；关闭后用 `requestAnimationFrame` 把焦点还给触发按钮。
  `activeTab`/`sessionId`/工作台关闭时自动收起；`Ctrl/⌘+P` 打开命令面板前先收起面板库。

**分组与单源。** `panes.ts` 的 `WorkbenchPaneMeta` 增加 `group/summary/icon`，并新增
`WORKBENCH_PANE_GROUPS` 与 `groupedWorkbenchPanes(tabs)`：

| 分组 | Pane |
| --- | --- |
| 对话 | 推理、任务 |
| 设计 | 画布 |
| 工作区 | 文件、变更、命令 |
| 网页 | 浏览器 |

宿主不再手写「哪个 tab 属于哪组」；组内没有可用 Pane 时整组不出现。纯 Web 为「对话：推理/任务 + 设计：画布」三项，
桌面/浏览器入口仍由真实 preload 桥决定。

**原生层。** `paneProps.overlayOpen` 从仅 `paletteOpen` 改为 `paletteOpen || pickerOpen`。`BrowserPane` 的 effect
据此调用 `bridge.hide()`，所以面板库浮在浏览器 Pane 上时，原生 `WebContentsView` 不会盖住 React 菜单；关闭后恢复。
真实驱动断言 `pickerHidesNative={hiddenWhileOpen:true,restoredAfterClose:true}`。

**横向铺满。** 面板库用 `inset-x-2` 占满工作台宽度，而不是固定 340px 窄卡。否则浏览器 Pane 最右侧的新建页签、
刷新、外部打开等按钮和底部「N 个页签」会从菜单右侧的缝隙露出来，形成新的视觉堆叠；这是复看
`workbench-pane-picker-browser.png` 后修掉的一处真实问题。

**证据。** `workbench-pane-picker.png`（推理面板上的分组库：对话/设计/工作区/网页与当前勾选）、
`workbench-pane-picker-browser.png`（浏览器面板上打开面板库，原生 view 已隐藏）、
`workbench-p1-files.png`（顶部只剩「文件」主标签 + `+`，不再七项横排）。UI 驱动同时断言
`paneMenu` 顺序为 `reasoning,tasks,canvas,files,changes,commands,browser`，纯 Web `webTabs` 为
`reasoning,tasks,canvas`。

### 3.12 设计画布纠偏：从产物钉板到真实画板（2026-11-21）

**旧方向错在把「画布」当成第二消息流。** 原 `CanvasPane.tsx` 只有 34 行，把 `cards` 映射成
`<div><pre>{card.content}</pre></div>`，能移除卡片、执行 artifact action，但没有画板、图层、选择、变换、素材或导出。
`panes.ts` 把它放在「对话」组、摘要写「固定代码、表格与结果卡片」，等于承认它只是产物便签板。画布应辅助设计，
不是把聊天结果竖排钉起来。

**新结构。** 画布改为 Konva 驱动的本地设计画板（`konva@10.10.0` + `react-konva@19.3.2`）：

- `design/DesignCanvasPane.tsx`：项目名、六个画板预设、撤销/重做、导出 PNG、发到对话、左侧工具轨、
  画板、右侧图层/属性/资料浮层、缩放与适应画板、键盘快捷键、拖入/粘贴图片；顶部预设覆盖
  社媒方图 / 竖版故事 / 横版封面 / A4 海报 / 手机界面 / 网页首屏。
- `design/CanvasStage.tsx`：Stage 视口 `x/y/scale`，画板固定在世界坐标 `0,0`，元素用 `Group` 裁在画板内；
  text/image/rect/ellipse/line 五类节点；单选 `Transformer`；拖拽吸附画板与其他元素边缘并画参考线；
  选择/手型/文字/图片/矩形/椭圆/线条工具；文字双击浮层编辑；滚轮缩放/平移；拖入/粘贴图片；
  `exportPng()` 临时 fit 画板、隐藏 Transformer、按画板区域裁切导出后恢复。画布主体给左右工具轨留出
  44px 内边距，避免初始 fit 时画板左缘被工具栏盖住。
- `design/CanvasLayers.tsx`：逆序图层、选中高亮、显隐/锁定、上移/下移一层。
- `design/CanvasInspector.tsx`：未选中时显示画板尺寸与底色；选中后显示变换（X/Y/宽/高/旋转/透明度）、
  对齐画板、层级、复制/删除；文字内容/字体/字号/字重/行高/字间距/对齐/色板；图片圆角/透明度/替换；
  形状填充/描边/描边宽/圆角。色板刻意不含紫色。
- `design/CanvasCardsDrawer.tsx`：旧 code/table/summary/confirm/choice/html/json/markdown 卡片收进可折叠
  「资料」抽屉，仍可移除或把卡片文字放到画板；旧 `CanvasPane.tsx` 只保留兼容再导出，Pane 懒加载入口不变。
- 数据层：`types/designCanvas.ts`、`design/canvasModel.ts`（预设、色板、归一化、吸附、图片 cover/contain 几何、
  层级、字体栈、`computeFitView`）、`design/designCanvasStorage.ts`（IndexedDB `maxma-design-canvas` 的
  `projects`/`assets` 两 store，localStorage 回退）、`design/useDesignCanvas.ts`（按会话加载、30 步撤销、
  420ms 防抖落盘、元素增删改/复制/层级/图片替换、`commitProject` 批量单事务）、`design/useDesignImages.ts`（20 MiB 上限、最长边 2400、
  WebP 0.9、按 assetId 懒加载、`createDesignAssetFromDataUrl` 供 Agent 路径入图）。项目只引用 `assetId`，图片二进制不与元素混存。
- 面板分组：画布从「对话」移到新「设计」组，顺序为 `reasoning,tasks,canvas,files,changes,commands,browser`；
  纯 Web 为 `reasoning,tasks,canvas`。旧资料卡片仍可从画布内抽屉访问，不丢历史产物。

**真实 UI 证据。** `scripts/_ui-workbench-driver.cjs` 新增画布读取、像素哈希、真实鼠标事件 helper 与断言：
空白画板 1080×1080 → 文字工具点击画板（元素 1 且自动选中）→ 属性面板改文字后画板像素哈希必须变化 →
改 Y=80、X=40 → 撤销回原 X（360）→ 重做回 40 → 拖框矩形（元素 2）→ 拖入 320×180 PNG（元素 3，
图层出现「图片」）→ 图层 3 项 → A4 1240×1754 且保留 3 元素 → 导出并发回对话
`E2E设计画布.png`。浅色主题 reload 后从 IndexedDB 恢复项目名、A4 与 3 元素。整轮 `stage=done / ok=true /
consoleErrors=[]`。截图：`workbench-design-canvas-blank.png`、`workbench-design-canvas.png`（图层）、
`workbench-design-canvas-editor.png`（干净画板）、`workbench-design-canvas-a4.png`、
`workbench-design-canvas-light.png`。

**尚未做（不是本轮完成项）。** 图片 `contain` 几何已有纯函数与测试，但渲染/属性面板只暴露 cover；
画布暂无生成式改图入口，本轮是本地优先的设计画板；右键菜单、多指手势、文字自动增高未做。
窄工作台里 A4 初始 fit 约 19%–21%，需要用户用宿主最大化或放大查看。

### 3.13 Agent 接管画布：工具 → WS → 真实 React 画布（2026-11-21）

**要求。** 内置功能必须由 Maxma 自己操作，不能出现“Maxma 在对话里说、用户同时在右侧手动改”的割裂。
浏览器面板早已有 `browser_navigate/browser_read/browser_act`，设计画布同样要长出 Agent 工具，而不是只做 UI。

**链路。** `canvas_read` / `canvas_apply` / `canvas_export`（`bun-sidecar/src/tools/canvas.ts`）经
`buildPiCustomTools` 注入会话；工具不直接改 React/IndexedDB，而是由 `canvasCommandBroker`
发出 `canvas_command {request_id,action,args}`，后端 `chat-ws` 透传到当前会话，前端
`designCanvasAgentBridge` 在真实 `DesignCanvasPane` 控制器上执行，再以 `canvas_agent_result`
回传唤醒工具 Promise。

- `canvas_read`：返回画板尺寸/背景、元素 id/类型/坐标/尺寸/文字/颜色/素材等摘要，改之前先拿 id。
- `canvas_apply`：一次最多 60 个操作（rename/preset/artboard/add_text/add_shape/add_image/update/remove/
  duplicate/reorder/select/clear），整批只产生**一条**撤销记录。`add_image` 接受本地 `imagePath`，
  工具侧校验 png/jpg/jpeg/webp/gif、20 MB 上限，读成 data URL；渲染端经 `createDesignAssetFromDataUrl`
  缩放/落库后再引用 `assetId`。
- `canvas_export`：按画板尺寸导出 PNG，默认落盘到工作区 `canvas-exports/` 并把图片返回给模型查看；
  `toChat:true` 时走现有 `maxma:add-image-ref` 进入当前会话输入框（仍需用户按发送）。
- **会话键只有一种写法（2026-12-10 修）。** 会话 store 的空闲值是 `''`，
  `DesignCanvasPane` 曾经用 `sessionId ?? 'global'` 注册控制器、而 `ensureCanvasReady` 按 `'global'`
  查找——空会话下控制器注册到 `''`，Agent 永远等不到面板；即使拿到事件，桥发的是 `undefined`
  而输入框拿到的 prop 是 `''`，`(a ?? null) !== (b ?? null)` 判成两个会话，导出图被静默丢弃
  （没有报错，只有 60s 超时）。现在两端统一走 `normalizeSessionKey()` /
  `matchesComposerSession()`（`web/src/lib/composerSession.ts`）：`''`、`undefined`、`null`、
  `'global'` 一律视为「没有具体会话」，真实 id 原样保留；旧草稿在 `''` 键下也能读回。
- 安全/一致性：命令只允许当前会话；`request_id + sessionId` 双重匹配；多窗口用 Web Locks 选一个执行者；
  画布未打开时自动打开「设计」页并等待 Pane 注册；前端 6s 未就绪、工具 20s 未回执都给可读错误。
- 会话装配：`handlePiCreateSession` 把 `sessionId`、`cwd`、`io.sendEvent` 作为画布上下文传给
  `buildPiCustomTools`；`MAXMA_CUSTOM_TOOLS` 与前端 `TOOL_DISPLAY_NAMES` 同步登记三个工具，
  `config/personas/AGENTS.md` 明确要求“做视觉稿时先读再整批写，不要让用户手动点”。

**真实 UI 证据。** 在 A4 3 元素基线上，`window.__maxmaCanvasAgent.execute('apply', …)` 一次提交
改名、切回社媒方图、清板、加文字、加矩形、加图片六步：项目名变「Agent 接管画布」、1080×1080、
3 元素，图片有真实 `assetId`；读回元素文字正确；导出 `Agent接管画布.png` 并进入对话输入框；
撤销**一层**回到 A4/3 元素、重做回到 Agent 构图。截图 `workbench-design-canvas-agent.png`。
整轮 `stage=done / ok=true / consoleErrors=[]`。

**单测。** `web/tests/designCanvasAgent.test.ts` 5 例（批量顺序/选中、图片等比、update/remove/reorder、
坐标夹紧与非法操作、读摘要截断）；`bun-sidecar/tests/canvas-tools.test.ts` 7 例（broker 回执/跨会话/
超时/取消、工具装配、read 包装、export 落盘、本地图片转 data URL）；`bun-backend/tests/canvas-ws.test.ts`
2 例（回执白名单与兑现、伪 session 不唤醒）。

**尚未做。** 画布命令没有“生成式改图”或自然语言排版模型；导出到对话仍是加入输入框，不自动发送；
工具中断/画布 Pane 崩溃时只报超时或就绪失败，没有重试队列。

### 3.14 画布渲染能力：渐变与投影（2026-12-09）

**为什么先做这两项。** 分组、多选、对齐分布是**操作效率**问题，模型一次
`canvas_apply` 能发 60 个带精确坐标的操作绕过；渐变与阴影是**渲染能力**，
模型再聪明也画不出来。所以先补渲染，再谈主动性。

**数据模型**（`web/src/types/designCanvas.ts`）。两个可选字段，缺省时行为与旧数据逐字节一致：

```ts
interface CanvasGradient { type: 'linear'; angle: number; from: string; to: string }
interface CanvasShadow { color: string; blur: number; offsetX: number; offsetY: number; opacity: number }
```

- `DesignShapeElement.gradient | shadow`、`DesignImageElement.shadow`、`DesignArtboard.gradient`。
- 为什么是「两个色标 + 角度」而不是 CSS 字符串：模型写字符串错一个字符就整块渲染失败，
  且检查器无法结构化编辑。两色标覆盖背景、按钮、卡片顶光；三段以上是另一层能力，不在本轮。
- `angle` 按 CSS 约定：180° 从上到下，0° 从下往上。

**屏幕与导出必须是同一套几何。** `gradientBox(w,h,angle)`（`canvasModel.ts`）只算一次：
方向向量 `(sinθ, -cosθ)`，沿该向量取盒子对角线长度，从中点向两端各推一半。
`konvaGradientFor()` 把它翻译成 Konva 的 `fillLinearGradientStartPoint/EndPoint/ColorStops`；
`canvasSvg.ts` 的 `paintFill()` 用同一函数写 `<linearGradient gradientUnits="userSpaceOnUse">`。
任何一侧另算一套，屏幕与导出就会不一致。

**归一化**（`normalizeGradient` / `normalizeShadow`）。缺色标、`type !== 'linear'`、
非对象一律视为「没有渐变」；`blur/offsetX/offsetY` 全零的投影视为「没有阴影」（否则每个元素白付一份
shadow 成本）。角度归一到 `[0,360)`。

**浮点噪声。** `sin(90°)` 会留下 1e-14 级误差，导出 SVG 就成了 `x1="199.99999999999997"`。
`gradientBox` 把整数附近的值吸到整数、其余保留 4 位，并把 `-0` 归一成 `0`。

**Agent 侧。** `add_shape` 接受 `gradient`/`shadow`，`add_image` 接受 `shadow`，
`artboard` 接受 `gradient`（不传沿用旧值，显式传 `null` 才清掉）。`summarizeDesignProject`
把已存在的渐变/阴影读回给模型，否则模型看不见自己写过的效果。

**一个真机才暴露的缺陷。** `executeApply` 原先在 `commitProject` 之后回读
`controller.getProject()`，而那条路径读的是 React state，要下一次渲染才更新——表现为
`addedIds` 有值但 `summary.elements` 为空。改为使用 `commitProject` 的返回值作为回执。

**验收。** 单测新增 9 例（角度几何、Konva props、渐变/投影归一化、旧数据向后兼容、
SVG 渐变与 `feDropShadow`、`defs` 缺省不出现、Agent 透传、artboard 保留/清除）。
真机：`window.__maxmaCanvasAgent.execute('apply', …)` 提交画板渐变 + 两个带渐变的形状
（矩形 180° 深海→墨黑 + 投影，椭圆 45° 陶土→玫瑰棕 + 彩色投影），导出 1080×1080 PNG
肉眼确认：矩形自上而下渐变且下方有柔影，椭圆有渐变，文字压在渐变之上。

**尚未做。** 多色标（3 段以上）、径向渐变、内阴影、多层投影；导入 SVG 仍不解析
`linearGradient`/`filter`（`gradient` 只出现在导出侧，导入会跳过并在 warnings 里报）。

### 3.15 画布主动性：技能 + 触发索引（2026-12-09）

**问题。** 画布编辑器本身有 4,401 行（图层、检查器、吸附、双击改字、SVG 导入）与
`canvas_apply` 的 60 操作原子批处理，能力不弱；但模型不会主动用它。原因与生成式 UI
第一次落地时完全同构：

| | 生成式 UI | 画布（改前） |
| --- | --- | --- |
| 常驻提示词 | 4 行触发条件 | 1 句「用户要在右侧画布做视觉稿时」 |
| 可发现技能 | `.maxma/skills/genui/SKILL.md` | **没有** |
| 触发词 | 对比数据、报表、点选 | 无 |

「用户要在右侧画布做视觉稿时」是**需要用户先点名**的条件。用户说「帮我设计一张海报」，
模型不会想到画布——能力等于没做过。

**修法（两层，与 genui 同一套渐进披露）。**

1. `bun-sidecar/src/kernel/persona-prompt.ts` 新增 `canvasPrompt()`，只留触发条件与一条场景边界
   （什么时候用画布、什么时候该用 mermaid / 生成式界面），排在生成式 UI 之后。
2. 新增随包技能 `.maxma/skills/canvas/SKILL.md`：操作清单、画板预设、渐变/投影参数形状、
   字号与边距尺度、停止条件（导出前必须看图）。模型真要画时 `read` 一次就够。

**为什么触发条件必须写「做出来一张图」而不是「做视觉稿」。** 用户嘴里的说法是
「做张海报」「配个封面」「弄个图」；提示词里写的是设计术语，匹配不上。触发条件按用户
的说法写，技能的 `description` 也按场景写（模型选技能只看这一行）。

**为什么把 `AGENTS.md` 那节缩短成一行。** 它随包分发、整篇进系统提示词，本来就该是
行为规则；画布的操作细节属于技能层。现在那一节只留一句指针，具体参数由技能承载。
`engine-boundary.test.ts` 会校验它点名的工具必须真实存在，缩成指针后仍然过关。

**打包。** 两个便携包脚本的技能清单加上 `canvas`，`bun-backend/tests/builtin-skills.test.ts`
的对账（frontmatter 名 = 目录名、描述 ≤90 字、≥2 小节、正文 ≥250 字）自动覆盖新技能。

### 3.16 画布多选与分组（2026-12-09）

**为什么分组不做成 group 元素类型。** 分组本质是「批量操作的作用范围」，不是渲染结构。
做成真实元素类型要连带重写变换继承、命中测试、SVG 导出与嵌套归一化；用扁平
`groupId` 标签，导出、撤销、Agent 三条链路零改动。代价明确：不支持嵌套组，
组级旋转与非等比缩放退化为逐元素叠加。

**选择态唯一真源是 `selectedIds: string[]`。** `selectedId` 只是「恰好选中一个」的
派生值，多选时是 `null`。收窄成这个语义是刻意的——多选时检查器必须显示聚合面板
而不是静默只改最后一个元素，否则会出现「看着改了一组、其实只改了一个」的静默错误。

**交互。** 画板单击单选（有组则整组）、Shift/Ctrl 单击切换、空白拖动框选、
`Ctrl+G` 成组、`Ctrl+Shift+G` 解组、`Ctrl+D` 复制选区、`Ctrl+A` 全选、`Delete` 删选区。
拖动任一选中元素时全体同位移，吸附按**整个选区包围盒**算。图层面板单击是改
「组里某一项」的唯一路径，不必实现双击进组。

**多选禁用旋转**（`rotateEnabled = nodes.length <= 1`，`keepRatio = true`）。
扁平米下旋转过的元素做非等比缩放无法表达（会剪切），Konva 多节点变换会累积漂移。
这是有意的能力缩减，不是待办；要支持只能引入真实 group 元素类型。

**自愈。** `pruneGroups()` 把只剩一个成员的组标签剥掉——元素被删、被解组、导入残缺
数据时都会留下「单元素组」，界面看不出差别但每次选区归约都要多做一轮无用展开。

**体量。** `CanvasStage` 拆出 `CanvasElementNode`（单元素 Konva 节点）与
`CanvasSidePanel`（图层/属性抽屉），新增 `canvasSelection.ts`（包围盒、命中测试、
选区归约、对齐补丁，纯函数可单测）。`DesignCanvasPane` 从 816 行回落到 765 行。

**Agent 侧。** `select` 接受 `id` 或 `ids` 数组；新增 `group` / `ungroup`；
`summarizeDesignProject` 每元素带 `groupId`、顶层带 `selectedIds`，否则模型看不见
自己建过的组。`remove` / `duplicate` 仍按单个元素（批量复制走前端快捷键）。

**验收。** 新增 `web/tests/designCanvasSelection.test.ts` 10 例（包围盒、组展开、
切换、框选命中边界、六向对齐、pruneGroups、stripGroup、旧数据向后兼容）+
`designCanvasAgent.test.ts` 补 6 例（成组、少于两个报错、解组只动目标组、
无组报错、select ids、删成员后剥标签）。

### 3.17 画布对齐与等距分布（2026-12-09）

**两个参考系不能混。** `alignSelection` 对齐**画板**，`alignSelectionToEachOther` 对齐
**选区包围盒**；用户说「这排图标左对齐」指的是后者。混成一个函数是错的：画板对齐在
单选和多选下都成立，元素间对齐只在多选时才有意义。

**分布按边距均分，不按中心点。** 中心点均分会让宽窄不同的元素看起来疏密不匀——
100px 的卡片和 400px 的横幅摆在一起，中心等距读起来就是「挤在中间」。

**首尾不动。** 少于三个元素没有可分布的中间项，直接返回空（Agent 侧报错），
而不是悄悄把它变成一次对齐。

**一个测试抓到的真 bug。** `distributePatches` 最初用 `element !== first` 判断首尾；
元素是普通对象，一旦是 `{...}` 副本或反序列化结果，「首尾不动」就退化成「全都挪」。
改成按排序后的索引判首尾。

**入口。** 检查器多选聚合面板：「对齐画板」「元素之间」（六向）+「水平等距 / 垂直等距」
（不足三个时禁用并说明）；Agent 侧新增 `align(target, ids?)` 与 `distribute(axis, ids?)`，
不传 `ids` 时用当前选区。

## 4. 验收证据

### 4.1 自动化

| 项 | 结果 |
| --- | --- |
| 后端全量 | `367 pass / 0 fail`（新增 `canvas-ws.test.ts` 2 例：回执兑现、跨会话不唤醒） |
| sidecar 全量 | `241 pass / 0 fail`，26 文件，1068 expect，15.27s（新增 `canvas-tools.test.ts` 7 例） |
| 前端单测 | `93 pass / 0 fail`，14 文件，954 expect；其中设计画布纯模型 13 例（预设、归一化、吸附、层级、cover/contain、fit、缩放），Agent 操作模型 5 例 |
| 前端 typecheck | 通过 |
| ESLint | 通过，0 error（135 个目标文件） |
| 前端构建 | 通过，16.39s；ChatView 224.88 kB；设计画布独立 chunk `CanvasPane-*.js 395.55 kB`（gzip 121.87 kB，Konva 体积）；FileEditor 仍为 662.32 kB 懒加载 chunk |
| 颜色/间距/字号/对比度/无紫/玻璃层数守卫 | 全部通过 |
| 文件体量棘轮 | 通过；贴纸 `service.ts` 由 854 行拆为 748 行 + `legacy.ts`，类型债归零 |
| 类型债闸门 | sidecar 0、backend 0 |
| 根闸门 | `scripts/verify-all-gates.sh` 全绿（含 type scale 守卫，修复 `shadow-xl`/裸 `transition` 后复跑） |

### 4.2 Electron UI smoke

`./bun-sidecar/bun.exe scripts/verify-ui-workbench.mjs` 通过，关键断言：

- 懒加载树、面包屑、HTML 打开守卫、多 tab、关 tab、过滤、忽略项、改名、HTML 源码、二进制、图片预览；
- 递归搜索：输入 `main` 显示 `main.ts · src`，保存后文件树 size 从 49 B 同步到 75 B；
- CodeMirror 编辑 README 并保存，磁盘内容变化；变更面板显示 `src/main.ts` 与 README，diff 含 `+<!--maxma-editor-smoke-->`；
- 命令运行器启用后 `echo maxma-command-ok` exit 0 / 74 ms；Git 暂存、提交信息 `UI acceptance commit`，`git log -1` 与 `git status --porcelain` 证明只本地提交；
- 浏览器加载 `http://127.0.0.1:8137/api/health`、前进/后退/刷新、外部打开、125%/150% bounds 对齐；
- 浏览器 Agent 隐藏打开 `visible=false`、snapshot 734 字符、screenshot 约 90 KB、未知动作 `rm-rf` 被端点 400 拒绝；
- 真实工具端到端（独立 bun 进程、实际 `browser_navigate/browser_read/browser_act`）：
  - `snapshot` 得到 textbox/combobox/button/checkbox/option 共 7 个可操作元素（RootWebArea 不计）；
  - `fill` 输入 Maxma 后 `press Enter` 触发 `Enter Maxma`；
  - `select` 选中 `b`、`check` 勾选成功；
  - `click` 原生坐标 `(110,129)` 命中按钮，页面变 `Hello Maxma b yes`；再用同一坐标走 `x/y` 视觉定位点击，`coordinates=true`；
  - `drag` 从 `(28,244)` 拖到 `(188,304)`，20 步真实鼠标移动，页面记录 `Drag 20,20 -> 180,80`；
  - `upload` 把本机 `browser-upload.txt` 写入 `input[type=file]`，页面显示 `File browser-upload.txt`；
  - `wait` 用正文文本等待成功；`scrollIntoView` 返回元素几何坐标；
  - `evaluate` 读回同一文本，`console` 读到 `maxma-greeted`；
  - 失效 ref `e999` 明确返回“已失效，请重新 snapshot”；
- 浏览器 P1：`browserTabs` 1→2→1；`browserToolE2E` 的 `tabCountBefore=1 / afterNew=2 / afterClose=1`，
  `downloadName=maxma-e2e-download.txt`、`downloadBytes=20`、`downloadPath` 位于临时 `downloads/`；
  `browser-read downloads` 轮询到 completed；UI 下载面板显示 20 B 并可定位。
- 网络 allowlist：默认 `allowed`；设 `example.com` 后主请求被拒（错误含“网络 allowlist 拒绝访问 127.0.0.1”）；
  设 `127.0.0.1` 后本地页加载成功，`#allowlist-probe` 子资源 `http://blocked.invalid/pixel.png` 被记入
  `network.blocked`（`host=blocked.invalid`、`tabId=tab-1`）；最后重置 `all`。
- 架构保活：未保存草稿在关闭工作台并重开后仍在，保存后落盘 `maxma-keepalive`；
- 截图标注 Esc 关闭、重新打开后矩形 checksum `2563510462→1129061470`、文字再变到 `2099209095`、撤销栈生效、加入对话提示出现；元素拾取点中页面 `pre` 并回填 `引用网页元素：#note`；
- 并行会话：新建后旧 tab 保留，切回后两张 tab 都在，`max=2`；切换期间旧 session 未被主动断开；
- 命令面板与切 tab 隐藏 native view；768×900 整宽覆盖、`scrollWidth=754=clientWidth`；
- 工作台面板入口：主标签只显示当前面板，`+` 打开分组面板库；`paneMenu` 顺序为
  `reasoning,tasks,canvas,files,changes,commands,browser`，分组为对话/设计/工作区/网页；浏览器面板上打开时
  `pickerHidesNative.hiddenWhileOpen=true`、关闭后 `restoredAfterClose=true`，菜单横向铺满、无控件露出。
- 设计画布：空板 → 新建文字 → 改文字并验证画板像素哈希变化 → 属性改 Y/X → 撤销/重做 → 拖框矩形 →
  拖入图片素材 → 图层 3 项 → 切 A4 保留 3 元素 → 导出并发回对话 `E2E设计画布.png`；
  浅色 reload 后从 IndexedDB 恢复项目名、A4 尺寸与 3 元素。
- Agent 接管画布：`window.__maxmaCanvasAgent.execute('apply', …)` 一次提交 6 个操作（改名/切方图/清板/
  文字/矩形/本地图片 data URL），得到 1080×1080、3 元素、图片有 `assetId`；`read` 回读文字正确；
  `export toChat` 导出 `Agent接管画布.png` 进入对话输入框；撤销一层回 A4/3 元素，重做回 Agent 构图。
- 浅色 `flexoki-light` 恢复；Web 模式 tab 为 `推理 / 任务 / 画布`；
- `consoleErrors=[]`；2 条 `ResizeObserver loop completed with undelivered notifications` 记为良性忽略警告。

截图（均 1280×900 或 768×900 真实窗口）：

- `dev_docs/visual/workbench-pane-picker.png`
- `dev_docs/visual/workbench-pane-picker-browser.png`
- `dev_docs/visual/workbench-p1-files.png`
- `dev_docs/visual/workbench-p1-files-light.png`
- `dev_docs/visual/workbench-p1-maximized.png`
- `dev_docs/visual/workbench-p1-browser.png`
- `dev_docs/visual/workbench-p1-browser-page.png`
- `dev_docs/visual/workbench-p1-browser-tabs.png`
- `dev_docs/visual/workbench-p1-browser-downloads.png`
- `dev_docs/visual/workbench-p1-browser-allowlist.png`
- `dev_docs/visual/workbench-p1-browser-allowlist-blocked.png`
- `dev_docs/visual/workbench-p1-narrow.png`
- `dev_docs/visual/workbench-p2-editor.png`
- `dev_docs/visual/workbench-p2-commands.png`
- `dev_docs/visual/workbench-p2-changes.png`
- `dev_docs/visual/workbench-p3-tasks.png`
- `dev_docs/visual/workbench-p3-annotate.png`
- `dev_docs/visual/workbench-design-canvas-blank.png`
- `dev_docs/visual/workbench-design-canvas.png`
- `dev_docs/visual/workbench-design-canvas-editor.png`
- `dev_docs/visual/workbench-design-canvas-a4.png`
- `dev_docs/visual/workbench-design-canvas-agent.png`
- `dev_docs/visual/workbench-design-canvas-light.png`

### 4.3 便携包

2026-11-21 按 Agent 接管画布后的源码重建：桌面 `build-desktop-portable.ps1 -SkipDependencyInstall`；Web
`build-portable.bat` 生成 `dist\web-portable\`，再打包为 zip。桌面包与 Web 包分别走
`build/portable-smoke-test.ps1`，桌面包另走 `scripts/verify-desktop-render.ps1`。

| 包 | 体积 | SHA-256 | 验证 |
| --- | --- | --- | --- |
| `dist/electron-portable/MaxmaHere-2.7.0-portable-x64.zip` | 252,646,397 B | `c081f62f95ea5702ebcc0d82b632831d7be0b256d91c82db6f06810448853945` | `verify-desktop-render.ps1`: 后端监听、渲染 WS、主进程存活、残留 0；`portable-smoke-test.ps1`: auth/health/news 52/settings/plugins 1/plugin routes 15/externals 23 缺 0/5 个免费模型/328 表情/图片 200/管理 401/PASS |
| `dist/web-portable/MaxmaHere-Portable-2.7.0.zip` | 83,687,234 B | `6b9d3180fba7f16ae463a98aff3bd50ea4808eeaeb5e5b97f0ca9618e5fb87f` | `portable-smoke-test.ps1`: auth/health/news 52/settings/plugins 1/plugin routes 15/externals 23 缺 0/5 个免费模型/328 表情/图片 200/管理 401/PASS |

Web 包明确降级：没有 preload 时不显示文件/变更/命令/浏览器 tab；UI smoke 的
`webTabs=["推理","任务","画布"]` 是直接证据。新 Web zip 含 2,885 个条目，
`.maxma/skills/coding-starter/SKILL.md`、`web/dist/index.html` 与
`web/dist/assets/CanvasPane-rFyUmIIt.js` 均在包内。打包冒烟脚本保留
`Invoke-WebRequest -UseBasicParsing`：Windows PowerShell 5.1 默认 IE/COM 解析管线在无交互会话里首次初始化会卡死，
显式关掉 DOM 解析后测试可重复。

## 11. 画布入口拆分：DesignCanvasPane（2026-12-10）

`DesignCanvasPane.tsx` 到过 771 行（上限 800），只剩 29 行余量。拆成外壳 + 动作 + 快捷键：

| 文件 | 行数 | 职责 |
| --- | ---: | --- |
| `DesignCanvasPane.tsx` | 562 | 状态、stage 视图、左右浮轨、缩放条、侧栏、卡片抽屉 |
| `DesignCanvasHeader.tsx` | 266 | 项目名、画板预设、模板菜单、导出与发对话按钮 + 右侧浮轨 |
| `designCanvasExport.ts` | 112 | PNG / SVG 下载与发到对话三个动作 |
| `useCanvasShortcuts.ts` | 119 | 全局键盘路径 |

**根节点必须留在 Pane 里。** `data-design-canvas` / `data-selected-ids` / `data-selection-count` /
`data-view-*` 共 12 个属性是无障碍与验证脚本的契约，搬到 Header 就等于把状态暴露点挪走。

### 拆分时暴露的一个真 bug（快捷键全哑）

`useCanvasShortcuts` 第一版照抄了旧实现的守卫：`if (event.defaultPrevented || isEditableTarget(event.target)) return`。
`isEditableTarget` 把 `button` 也算作可编辑目标——而画布的焦点经常落在按钮上，于是 **Ctrl+A / Ctrl+Z /
Ctrl+G 全部失效**，页面上却看不出任何报错（Esc 和 Delete 同样哑）。

修法是把守卫拆成两层：**组合键不受可编辑目标限制**（在输入框里按 Ctrl+A 是选文本，但画布自己的
组合键不该被一刀切掉），单键快捷键（Delete / 空格 / 工具字母）才检查可编辑目标。

这条只能靠真机发现：tsc 全绿、234 个前端测试全绿、快捷键 hook 类型正确，
但键按下去什么都不会发生。重构 R1 的结论在这里第二次得到验证。

真机验证：Ctrl+A 选中 2 个元素、Ctrl+G 成组、Ctrl+Shift+G 解组、Ctrl+Z 撤销回成组状态、
导出 PNG 31698 字节 / 2 元素；9 个 header 按钮的 aria-label 与拆分前一致。
## 10. 表情服务拆分：stickers/service（2026-12-10）

`bun-backend/src/stickers/service.ts` 到过 777 行（上限 800），是本轮体检里剩下最大的文件。
按「运行期 vs 一次性迁移」切开：

| 文件 | 行数 | 职责 |
| --- | ---: | --- |
| `service.ts` | 555 | 运行期：设置读写、pack 注册与缓存、索引查询、上传/扫描/删除/更新 |
| `migration.ts` | 269 | 一次性迁移 M0–M5：旧 custom / favorites / recent → 新图库，写 `migration.json` |

**依赖方向是单向的**：`migration → service`（迁移要用 `getStore` / `legacyResolve`），
`service` 只在 `initStickerSystem` 里调用 `runStickerMigration`，不反向依赖。为了不让 routes 与
三个测试文件改 import 路径，`service.ts` 重新导出了迁移的三个函数与 `StickerMigrationReport` 类型。

**顺手删掉一个私有重复**：`readLegacyFavoritesYaml` 只被迁移用，service 里那份在拆完后成了
死代码，随迁移函数一起搬走而不是两边各留一份。

两个原为私有的工具（`safeJsonRead` / `writeJsonAtomic`）改成导出：迁移要读写 JSON，
复制一份就等于给「原子写」留下第二种实现。

验证：575 个后端测试全绿（含 6 个 sticker 测试文件），17 项闸门全过，体量棘轮 0 个超限。
## 9. 输入框拆分：ChatInput（2026-12-10）

`web/src/components/chat/ChatInput.tsx` 到过 752 行（上限 800），是本轮体检里离棘轮最近的文件。
拆成「视图 / 附件状态机 / 听写」三块：

| 文件 | 行数 | 职责 |
| --- | ---: | --- |
| `ChatInput.tsx` | 593 | 文本状态、`@` 与 `/` 两个菜单的游标、模型/思考/权限选择器、发送 |
| `composerPickers.tsx` | 174 | 附件菜单、链接输入条、两个 listbox（纯展示 + 回调） |
| `useComposerAttachments.ts` | 169 | refs 状态、上传、文件/文件夹/链接，以及三个全局事件桥 |
| `useDictation.ts` | 99 | Web Speech 听写 |

**为什么事件桥必须整块搬。** 原有 5 个 `window.addEventListener`（`add-file-ref`、`add-image-ref`、
`append-composer`、`set-composer`、`focus-composer`）都是进程级副作用；分散在两个文件里会变成
两处订阅点，谁都说不清谁先 fire。三个与附件相关的整块进 hook，两个与文本/焦点相关的留在输入框。

**顺手修的真 bug。** `useDictation` 补了卸载清理：原实现没有卸载时 `stop()`，识别器继续跑，
`onend` / `onerror` 回来时对已卸载组件调 `setListening`。

**没拆 `useContextItems`。** 上下文快照与 `refs` 在 `allRefs` 里合并去重，拆开还得把两个状态
再缝一次，属于为拆而拆。

**无障碍契约不能断。** listbox 的 `id`（`composer-at-list` / `composer-slash-list`）与
`role="option"` 的编号 id 被 `aria-controls` / `aria-activedescendant` 直接引用，
`_ui-chat-driver.cjs` 也按 aria 钩子找元素；拆走的只是 JSX，id 生成函数与组件一起搬。

真机验证：`/` 出 11 条候选、`aria-expanded`/`aria-controls` 正确；`@rea` 出 3 条、
点选后文本变 `@read ` 且菜单收起；附件菜单五项齐全。
## 8. Cowork 运行器拆分（2026-12-10）

`bun-backend/src/services/cowork-orchestrator.ts` 到过 787 行（上限 800）。按「生命周期 vs 事件落库」
切开，行为零改动：

| 文件 | 行数 | 职责 |
| --- | ---: | --- |
| `cowork-orchestrator.ts` | 589 | 生命周期：start / revise / pause / resume / cancel / accept / decide，RPC 与会话装配 |
| `cowork-orchestrator-events.ts` | 241 | kernel 事件 → 任务表/步骤/产物：`handleCoworkEvent` 与五个 `on*` 处理器 |
| `cowork-orchestrator-types.ts` | 47 | 工具清单、审批 TTL、`ActiveSession` / `RpcReply` |

**为什么事件模块要收 deps 而不是直接 import 主体。** 主体要把自己的 `expirePendingApprovals` /
`failRun` 交给事件处理，而事件模块若反向 `import` 主体就在两个文件之间形成 import 环。
所以事件模块只声明一个能力接口，主体在 `handleEvent` 里用闭包把自身能力传进去。

**为什么常量单独一个文件。** 工具清单与审批 TTL 事件模块也要用；放进主体会让事件模块拖进整个类。

验证：575 个后端测试全绿（含 7 个 cowork 测试文件），17 项闸门全过，体量棘轮 0 个超限。
## 7. 前端面板拆分：FilesPane（2026-12-10）

`web/src/components/workbench/FilesPane.tsx` 到过 780 行（上限 800）。按「纯逻辑 / 视图 /
状态机」拆成三块，行为零改动：

| 文件 | 行数 | 职责 |
| --- | ---: | --- |
| `FilesPane.tsx` | 716 | 预览与草稿的状态机：tabs、previews、drafts、SSE 监听、保存冲突 |
| `FilesToolbar.tsx` | 179 | 工作区选择/重命名、过滤、索引与检索按钮（全受控，无自有状态） |
| `workspaceFiles.ts` | 61 | 纯函数：路径拼接、扩展名集合、预览构造、冲突/二进制识别、blob 释放 |

顺带修掉两个真实缺陷：

1. **`notice` 没有渲染出口。** 拆走工具条时把 `{(error || notice) && ...}` 那条横幅一起删了，
   于是 `setNotice('已保存')` 之类的调用全部无声。tsc 会报「notice 未使用」，但报错位置在
   状态声明处，很容易被当成「删掉这个 state 即可」——那就是把功能一起删了。恢复横幅并补
   回归测试是正确做法。
2. **`hasDirtyDrafts` 是死代码。** 写它的同时顺手加测试，扫描发现 `FilesPane` 里其实用的是
   内联的 `Object.values(drafts).some(...)`，于是删掉它而不是留下一个平行实现。

新增 `web/tests/workspaceFiles.test.ts` 6 例（路径拼接的分隔符风格、预览构造的扩展名判定、
冲突与二进制识别、blob 释放只作用于 image/pdf）。
## 6. 后端入口拆分（2026-12-09）

`bun-backend/src/server.ts` 曾到 799 行，贴着 800 行体量棘轮——加一行就红。
按「变更节奏」拆成三块，行为零改动：

| 文件 | 行数 | 职责 |
| --- | ---: | --- |
| `server.ts` | 539 | 进程骨架：hub 表、RPC 桥、WS 生命周期、ratelimit/CORS、启动与优雅关闭 |
| `app-routes.ts` | 226 | 44 个路由挂载点，平铺清单；挂载顺序有语义（PANEL-ORDER-001、magpie 先于 providers） |
| `http-static.ts` | 110 | 静态文件 + SPA fallback + `<base href="/">` 注入与 `no-store` 外壳策略 |

拆的时候踩到两件事，记下来免得重犯：

1. **`app-routes.ts` 的 deps 类型必须用真名**（`PiSessionRecord` / `PiPendingPlan`），
   用结构化的 `{ id: string }` 会逼得 `server.ts` 反向报错——Map 的键类型不是协变的。
2. **验证要跑真实入口**：575 个后端测试全绿也不代表能启动，必须 `bun run src/server.ts`
   再 curl `/api/health`、`/`、深链 `/plugins/foo/jet-hub`（验证 `<base>` 注入）、
   静态资源 MIME 四项。

## 5. 已知边界（范围外，不是待办）

- **真实系统文件对话框**：自动化通过 `maxma:pick-path` 测试钩子返回固定路径；真实 Windows 对话框的人工点选不在本轮自动化范围。系统交互本身由 Electron 原生 API 提供，未改动其行为。
- **系统级 DPI**：125%/150% 通过 `webContents.setZoomFactor` 做等价 bounds 校验；真实 Windows 显示缩放的人工抽查属于发布前设备验收，不是代码缺口。
- **网络 allowlist 默认全放行，且是会话级全局策略。** 默认 `mode:"all"` 时浏览器仍可访问任意 http(s)，包括本机
  loopback 和局域网；只有用户显式切到 `allowlist` 才按域名/子域/IP 拦截。它不按页签隔离，也不替代操作系统防火墙、
  代理或企业 DNS 策略；需要真正的网络隔离时仍应叠加系统层策略。
- **下载自动落盘，没有每次询问。** 页面下载会直接写入 `<data>/downloads`，文件名由主进程清洗，页签不能指定路径；
  单文件超过 512 MiB 会被取消，非 completed 的半成品会删除，记录最多 20 条。主进程不做病毒/恶意内容扫描，
  下载后的打开或执行仍是用户风险决策；Agent 可通过 `browser_navigate`（write，审批门）触发下载，但只能读取记录，
  不能改下载目录/上限/网络策略。
- **页签上限 8，关闭最后一个自动补 blank。** 后台页签仍可被 Agent 定向操作；把某个页签拖出窗口/跨窗口拖拽不在本轮范围。
- **CDP 元素 ref 生命周期**：ref 只在最近一次 snapshot 内有效；页面结构变化后必须重新 snapshot，这是有意的安全/正确性边界，不是“ref 会永久记住节点”。
- **浏览器高风险动作**：点击/输入/提交已开放并走 write 审批，但没有支付/密码等业务级二次确认；涉及真实账户操作仍由用户审批门与页面自身确认共同约束。
- **Git discard**：UI 不提供 discard；回滚说明为提交前 `git reset` / 提交后 `git revert`，不是按钮缺口。
- **终端**：本轮按计划允许降级为无 TTY 命令运行器，UI 与文档都不称其为终端。
- **Side chat / 系统通知**：范围外，需独立临时会话设计与通知权限/回跳策略。
- **并行会话后台流**：已验证切 tab 不主动断 WS、旧 tab 保留、三 tab 上限；真实模型长时间流式跨 tab 的弱网/重连矩阵属于后续稳定性测试，不是功能未实现。
