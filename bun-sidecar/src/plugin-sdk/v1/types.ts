/**
 * 插件公开契约 v1 的类型面（`maxma-sidecar/v1`）。
 *
 * 外部插件只从公开入口拿类型与 `PLUGIN_API_VERSION`；宿主内部实现文件
 * （注册表实例、数据库句柄、可写 Map）不出现在这里。类型一律用 `export type`
 * 转发：插件若只做类型引用，编译后运行时不会加载任何宿主模块。
 */

/** 当前宿主支持的插件契约版本；插件清单 `apiVersion` 必须等于该值。 */
export { PLUGIN_API_VERSION } from "../../plugins/plugin-contract";

export type {
  MaxmaPlugin,
  MaxmaPluginManifest,
  MaxmaPluginScope,
  CapabilityRegistration,
  CapabilityRegistry,
  ToolRegistrationOptions,
  RegisteredTool,
  ToolRegistry,
  ObjectTypeRegistration,
  ObjectRegistry,
  RouteRegistration,
  RouteRegistry,
  PaneRegistration,
  PaneRegistry,
  DocRegistration,
  DocsRegistry,
  PluginContributionSet,
  PluginLoadErrorCode,
} from "../../plugins/plugin-contract";

export type {
  MaxmaToolContent,
  MaxmaToolResult,
  MaxmaToolDescriptor,
  ToolFailureKind,
  ToolFailurePayload,
} from "../../tools/descriptor";
