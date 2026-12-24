/**
 * 由 scripts/gen-capabilities.ts 从 capability-registry.ts 生成，请勿手改。
 * 只包含纯元数据；组件图标与动态 import loader 在 panes.ts 按 id 绑定。
 */
export const WORKBENCH_PANE_DATA = [
  { id: "reasoning", label: "推理", group: "conversation", summary: "思考与推理", requires: "none", keepAlive: true, popout: true, bodyClassName: "overflow-y-auto scrollbar-thin p-2" },
  { id: "tasks", label: "任务与决策", group: "conversation", summary: "目标、创作阶段与决定", requires: "none", keepAlive: true, popout: true, bodyClassName: "overflow-y-auto scrollbar-thin p-2" },
  { id: "canvas", label: "画布", group: "design", summary: "设计画板：编辑与导出", requires: "none", keepAlive: true, popout: false, bodyClassName: "overflow-hidden" },
  { id: "deck", label: "演示", group: "design", summary: "制作演示文稿并导出 PPTX", requires: "none", keepAlive: true, popout: true, bodyClassName: "overflow-hidden p-2" },
  { id: "assets", label: "素材", group: "workspace", summary: "收集素材，发送到对话、画布或演示", requires: "none", keepAlive: true, popout: false, bodyClassName: "overflow-hidden p-2" },
  { id: "materials", label: "材料", group: "workspace", summary: "研究资料：浏览、预览与复用", requires: "none", keepAlive: true, popout: false, bodyClassName: "overflow-hidden p-2" },
  { id: "files", label: "文件", group: "workspace", summary: "浏览编辑工作区文件", requires: "desktop", keepAlive: true, popout: true, bodyClassName: "overflow-hidden p-2" },
  { id: "changes", label: "变更", group: "workspace", summary: "审阅 diff 并提交", requires: "desktop", keepAlive: true, popout: true, bodyClassName: "overflow-hidden p-2" },
  { id: "commands", label: "命令", group: "workspace", summary: "执行命令与输出", requires: "desktop", keepAlive: true, popout: true, bodyClassName: "overflow-hidden p-2" },
  { id: "browser", label: "浏览器", group: "browse", summary: "隔离打开网页，交给 Agent", requires: "browser", keepAlive: true, popout: false, bodyClassName: "overflow-hidden" },
] as const;
