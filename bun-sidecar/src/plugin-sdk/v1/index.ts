/**
 * `maxma-sidecar/v1` —— 插件开发者唯一公开入口。
 *
 * 只导出契约类型、`PLUGIN_API_VERSION` 与受限运行时句柄工厂；
 * 测试夹具在 `maxma-sidecar/v1/testing`，避免插件运行时加载测试代码。
 */

export * from "./types";
export { createPluginContextV1 } from "./runtime";
export type { PluginContextV1, PluginContextV1Options, PluginLoggerV1 } from "./runtime";
