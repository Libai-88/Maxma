/**
 * kernel/session-diagnostics.ts — 收集会话创建期可上报的诊断。
 *
 * pi 的 `AgentSessionRuntime` 要求宿主在启动和每次会话替换后调用
 * `takeUnreportedDiagnostics()`；但 Maxma 目前是手工 `new AgentSessionRuntime`，
 * 没有经过官方 `createAgentSessionRuntime` 工厂，`servicesFor()` 里的
 * `diagnostics` 一直是空数组。结果设置文件解析失败、技能/提示词/主题冲突、
 * 扩展加载告警都只剩控制台，用户看不到。
 *
 * 这里不复制 pi 的诊断逻辑，只从已创建会话的官方对象上取：
 *   - `settingsManager.drainErrors()`：全局/项目 settings.json 读写错误；
 *   - `resourceLoader.getExtensions()`：扩展加载错误/告警；
 *   - `resourceLoader.getSkills()/getPrompts()/getThemes()`：资源冲突与解析告警。
 *
 * 模型回退消息由 runtime 自己提供，不在这里拼。
 */

import type {
  AgentSession,
  AgentSessionRuntimeDiagnostic,
} from "@earendil-works/pi-coding-agent";

function truncate(value: string, max = 2000): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * 收集本次会话创建时可上报的诊断，并按 `type + message` 去重。
 * 调用会 drain 设置错误；一个会话只应调用一次，避免重复弹窗。
 */
export function collectSessionDiagnostics(session: AgentSession): AgentSessionRuntimeDiagnostic[] {
  const out: AgentSessionRuntimeDiagnostic[] = [];
  const seen = new Set<string>();
  const add = (
    type: AgentSessionRuntimeDiagnostic["type"],
    message: string,
  ): void => {
    const text = truncate(message.trim());
    if (!text) return;
    const key = `${type}\0${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ type, message: text });
  };

  for (const error of session.settingsManager.drainErrors()) {
    const where = `${error.scope}${error.path ? ` ${error.path}` : ""}`;
    add("error", `设置加载失败（${where}）：${error.error.message}`);
  }

  const extensions = session.resourceLoader.getExtensions();
  for (const error of extensions.errors ?? []) {
    add("error", `扩展加载失败（${error.path}）：${error.error}`);
  }
  for (const warning of extensions.warnings ?? []) {
    add("warning", `扩展加载告警（${warning.path}）：${warning.warning}`);
  }

  const resourceGroups: Array<{
    label: string;
    diagnostics: Array<{ type: string; message: string; path?: string }>;
  }> = [
    { label: "技能", diagnostics: session.resourceLoader.getSkills().diagnostics },
    { label: "提示词", diagnostics: session.resourceLoader.getPrompts().diagnostics },
    { label: "主题", diagnostics: session.resourceLoader.getThemes().diagnostics },
  ];
  for (const group of resourceGroups) {
    for (const diagnostic of group.diagnostics) {
      const where = diagnostic.path ? ` ${diagnostic.path}` : "";
      add(
        diagnostic.type === "error" ? "error" : "warning",
        `${group.label}资源诊断${where}：${diagnostic.message}`,
      );
    }
  }

  return out;
}
