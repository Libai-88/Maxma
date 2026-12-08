/**
 * routes/mcp.ts — MCP 服务器配置 CRUD + 热加载 + Registry + OAuth
 * （api/routes/mcp.py 的 Bun 直译，阶段二 2.4b）。
 *
 * 存储：api/data/mcp_servers.yaml（与 Python MCP_CONFIG_PATH 同文件同格式）。
 * mcp_tools 状态源：从活跃 pi 会话的工具注册表读取真实工具。
 * discovered/reload：配置由 YAML 提供，工具状态从当前会话聚合；
 * pi 会话的 MCP 配置在创建时绑定，配置变更后需重建会话。
 *
 * 校验分工：Pydantic 422（字段类型）先行，transport 级 400（业务）在后——
 * 与 FastAPI 先校验 body 再进 handler 的顺序对齐。
 *
 * ## 本文件是门面
 *
 * 原先 936 行的实现已按职责拆到 `routes/mcp/`，这里只保留**对外契约**的 re-export。
 * `server.ts`、`services/connector-registry.ts` 与 `tests/mcp-2.4b.test.ts` 的
 * import 路径全部不变。
 *
 * 拆分的主要动机不只是体量：`routes/mcp.ts` 与 `routes/mcp-validation.ts` /
 * `routes/mcp-oauth.ts` 之间原本存在**真实的循环依赖**——现在各层单向依赖。
 */

// ── 存储层 ───────────────────────────────────────────────
// 读写 mcp_servers.yaml。loadRaw 有外部消费者（connector-registry.ts 与测试）。
export {
  McpYamlCorruptedError,
  findEntry,
  loadRaw,
  mcpYamlPath,
  reloadView,
  saveRaw,
  type Entry,
} from "./mcp/store";

// ── 请求体校验 ───────────────────────────────────────────
// validateCreateBody / validateUpdateBody 共用全部 coerce / check 与错误构造函数。
export {
  buildServerDict,
  validateCreateBody,
  validateUpdateAgainstTransport,
  validateUpdateBody,
  type DetailEntry,
  type ValidationError,
} from "./mcp/validate";

// ── 工具聚合与 Registry 代理 ─────────────────────────────
export {
  SMITHERY_REGISTRY_URL,
  collectMcpTools,
  fetchRegistry,
  type McpDeps,
  type RegistryFetchError,
} from "./mcp/probe";

// ── OAuth 端点 ──────────────────────────────────────────
export { registerOAuthRoutes } from "./mcp/oauth-routes";

// ── 路由装配 ────────────────────────────────────────────
export { createMcpRoutes } from "./mcp/routes";