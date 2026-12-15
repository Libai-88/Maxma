# MaxmaHere

> 基于 pi 引擎的本地优先 AI Agent 客户端（Web 便携包与 Electron 桌面便携包两种形态）。

MaxmaHere 提供多 LLM Provider、流式对话、Agent 工具、MCP、Skill、人设、记忆、权限审批和一键便携打包能力。

## 先读这里

当前架构、数据流、持久化、安全边界、测试和修改导航统一见：

- [docs/00-当前架构.md](docs/00-当前架构.md)
- [PROJECT_INDEX.md](PROJECT_INDEX.md)

安全变更还必须阅读：

- [docs/security-contract.md](docs/security-contract.md)
- [dev_docs/permission-modes.md](dev_docs/permission-modes.md)

想自己加能力（工具、命令、技能）先读：

- [docs/plugin-development.md](docs/plugin-development.md) — 扩展与技能开发（含 `bun scripts/new-extension.mjs` 与界面上手）

## 技术栈

| 层 | 技术 |
| --- | --- |
| Agent 引擎 | `@earendil-works/pi-coding-agent`（Bun/TypeScript，in-process） |
| 后端 | Bun + Hono（`bun-backend/`） |
| 前端 | React 19 + Vite 6 + TypeScript + Tailwind CSS 4 + shadcn/ui（Base UI）+ Solid Glass；zustand + react-router |
| 持久化 | YAML、SQLite、pi session、浏览器 localStorage |
| 打包 | Bun bundle（`bun.exe` + `server.js`）+ Web 便携包 |

数据流：

```text
React -> HTTP/WebSocket -> Bun 后端 -> pi 引擎（in-process）-> LLM/MCP
```

## 快速开始（Windows 一键）

只需两个脚本：

```bat
install.bat   一键安装（Bun 运行时 + 依赖 + 环境配置）
start.bat     一键启动（后端 + 前端，并打开浏览器 http://localhost:5173）
```

首次启动即可使用 Maxma 内置的免费模型通道（MiMo V2.6、Space Bunny），无需登录、注册或填写 API Key；也可以在网页“提供商”页面添加云端服务（填写 Base URL 与 API Key）或 Ollama、vLLM、LM Studio 等本地服务。浏览器访问 `http://localhost:5173`（开发）或 `http://127.0.0.1:8000`（后端直接托管 `web/dist`）即为 web 端。

## 差异化：Maxma 任务护照

每个 Cowork 交付都带一张本地护照（Maxma Passport）：任务目标、模型路由、审批决定、产物 SHA-256 与数据边界收在同一张凭证里，任务详情可直接查看、下载 JSON / Markdown，并在弹窗内用浏览器本地重算指纹完成自校验；交付包 ZIP 也会自动附带 `MAXMA-PASSPORT.json`、`MAXMA-PASSPORT.md` 与零依赖的 `MAXMA-PASSPORT-VERIFY.mjs`。护照指纹对键排序后的规范 JSON 计算，可离线复算；它不是日志导出，而是“这次交付是怎么来的”的交付凭证。

说明与边界见 [docs/cowork-passport.md](docs/cowork-passport.md)。

## 手动搭建（进阶 / 跨平台）

需要 Bun 1.3+、Node.js 18+。

```bat
powershell -File build\prepare-bun.ps1   REM 准备固定版 bun.exe（或全局安装 bun）
cd bun-backend && bun install
cd ../bun-sidecar && bun install
cd ../web && npm ci
```

## 启动与测试

```bat
start.bat
```

```text
后端：cd bun-backend && bun run src/server.ts（默认 :8000）
前端：cd web && npm run dev
后端测试：cd bun-backend && bun test
前端类型：cd web && npx tsc --noEmit
前端语义色守卫：cd web && npm run lint:colors
引擎测试：cd bun-sidecar && bun test
```

## 构建

> 构建流程、**产物固定位置**、验证方式与构建约束统一见
> [dev_docs/build-and-artifacts.md](dev_docs/build-and-artifacts.md)。

```bat
cd web && npm run build   REM 前端构建 → web\dist（固定）
build\build-server.bat    REM 产出 web\dist 与 dist\bun-server（server.js + bun.exe + sharp 原生件 + 插件栈）
build-portable.bat        REM 组装 Web 便携包到 dist\web-portable
```

Windows 桌面便携版：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File build-desktop-portable.ps1 -SkipDependencyInstall
```

输出 `dist\electron-portable\MaxmaHere-<版本>-portable-x64.zip` 及同名 `.sha256` 校验文件。

便携包冒烟检查：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File build\portable-smoke-test.ps1
```

## 当前实现边界

- Agent 推理和工具循环只在 pi 引擎（kernel）中执行。
- Bun 后端是 API、会话和安全策略层，不是 Agent 图执行器。
- MCP 配置变更后，新建 session 或调用 `reload_mcp_for_session` 才能保证使用最新配置。
- 自动化功能随旧后端下线（capabilities 清单 `automation.enabled=false`）；`/kb` 知识库路由已移除。
- 插件子系统已落地（真实注册表 + Jet Hub 管理页 + 渠道模型接入 pi 模型选择器），但网络安装面保持拒绝。
- 分发形态有两种：Web 便携包，以及 Electron 桌面便携包（同一套后端产物的桌面壳）。

## License

MIT
