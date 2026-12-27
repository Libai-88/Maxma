/**
 * 统一能力注册表：工具 exposure/元数据、工作台面板元数据与 CapabilityDescriptor 的单一事实源。
 *
 * 本文件保持纯数据与纯函数（不 import React、DOM、fs 或引擎模块），使
 * `scripts/gen-capabilities.ts`（Node 原生 TS）、Sidecar 工具和 Bun 后端可共同引用。
 */
export type CapabilityScope = 'global' | 'session' | 'object';
export type CapabilityPermission = 'read' | 'write' | 'network' | 'browser' | 'filesystem' | 'execute';
export type CapabilityAvailability = 'available' | 'disabled' | 'requires_desktop' | 'requires_approval';

export interface CapabilityDescriptor {
  id: string;
  version: string;
  title: string;
  description: string;
  scope: CapabilityScope;
  tools: string[];
  objectTypes: string[];
  permissions: CapabilityPermission[];
  availability: CapabilityAvailability;
  docsRef?: string;
}

export type WorkbenchPaneId =
  | 'reasoning' | 'tasks' | 'canvas' | 'deck' | 'materials'
  | 'files' | 'changes' | 'commands' | 'browser';

export interface PaneCapabilitySpec {
  id: WorkbenchPaneId;
  label: string;
  group: 'conversation' | 'design' | 'workspace' | 'browse';
  summary: string;
  requires: 'none' | 'desktop' | 'browser';
  keepAlive: boolean;
  popout: boolean;
  bodyClassName: string;
  tools: string[];
  objectTypes: string[];
  permissions: CapabilityPermission[];
  docsSkill?: string;
}

/** 工作台面板唯一顺序与元数据；Web 组件只按 id 绑定 icon 与懒加载 loader。 */
export const CAPABILITY_PANES: readonly PaneCapabilitySpec[] = [
  { id: 'reasoning', label: '推理', group: 'conversation', summary: '思考与推理', requires: 'none', keepAlive: true, popout: true, bodyClassName: 'overflow-y-auto scrollbar-thin p-2', tools: [], objectTypes: [], permissions: ['read'], docsSkill: 'maxma-runtime' },
  { id: 'tasks', label: '任务与决策', group: 'conversation', summary: '目标、创作阶段与决定', requires: 'none', keepAlive: true, popout: true, bodyClassName: 'overflow-y-auto scrollbar-thin p-2', tools: ['run_status', 'object_search'], objectTypes: ['task'], permissions: ['read'], docsSkill: 'maxma-runtime' },
  { id: 'canvas', label: '画布', group: 'design', summary: '设计画板：编辑与导出', requires: 'none', keepAlive: true, popout: false, bodyClassName: 'overflow-hidden', tools: ['canvas_read', 'canvas_apply', 'canvas_export'], objectTypes: ['canvas'], permissions: ['read', 'write'], docsSkill: 'canvas' },
  { id: 'deck', label: '演示', group: 'design', summary: '制作演示文稿并导出 PPTX', requires: 'none', keepAlive: true, popout: true, bodyClassName: 'overflow-hidden p-2', tools: ['deck_compose', 'deck_compose_finish', 'deck_create', 'deck_read', 'deck_apply', 'deck_export', 'deck_import', 'deck_templates', 'deck_assets'], objectTypes: ['deck'], permissions: ['read', 'write'], docsSkill: 'deck' },
  { id: 'materials', label: '资料', group: 'workspace', summary: '查找、预览和投递资料，核验结论及原文出处', requires: 'none', keepAlive: true, popout: false, bodyClassName: 'overflow-hidden p-2', tools: ['material_add', 'material_list', 'material_get', 'material_evidence', 'object_search'], objectTypes: ['material'], permissions: ['read', 'write'], docsSkill: 'maxma-runtime' },
  { id: 'files', label: '文件', group: 'workspace', summary: '浏览编辑工作区文件', requires: 'desktop', keepAlive: true, popout: true, bodyClassName: 'overflow-hidden p-2', tools: [], objectTypes: ['file'], permissions: ['filesystem', 'read', 'write'], docsSkill: 'coding-starter' },
  { id: 'changes', label: '变更', group: 'workspace', summary: '审阅 diff 并提交', requires: 'desktop', keepAlive: true, popout: true, bodyClassName: 'overflow-hidden p-2', tools: [], objectTypes: ['file'], permissions: ['filesystem', 'read'], docsSkill: 'coding-starter' },
  { id: 'commands', label: '命令', group: 'workspace', summary: '执行命令与输出', requires: 'desktop', keepAlive: true, popout: true, bodyClassName: 'overflow-hidden p-2', tools: [], objectTypes: ['task'], permissions: ['execute'], docsSkill: 'maxma-runtime' },
  { id: 'browser', label: '浏览器', group: 'browse', summary: '隔离打开网页，交给 Agent', requires: 'browser', keepAlive: true, popout: false, bodyClassName: 'overflow-hidden', tools: ['browser_navigate', 'browser_read', 'browser_act'], objectTypes: ['material'], permissions: ['browser', 'network', 'read'], docsSkill: 'maxma-runtime' },
] as const;

export interface CapabilityToolSpec {
  name: string;
  label: string;
  summary: string;
  category: string;
  capabilityId: string;
  permissions: CapabilityPermission[];
  approval: 'read' | 'write';
  deferred: boolean;
  requiresDesktop?: boolean;
}

export function capabilityRegistryMode(): 'off' | 'shadow' | 'on' {
  const mode = process.env.MAXMA_CAPABILITY_REGISTRY?.trim().toLowerCase();
  return mode === 'off' || mode === 'shadow' ? mode : 'on';
}

/** Maxma 自定义工具目录：工具名、中文标签、所属能力、审批与 deferred 归属的单源。 */
export const CUSTOM_TOOL_SPECS: readonly CapabilityToolSpec[] = [
  { name: 'remember_memory', label: '记住记忆', summary: '持久化用户明确要求记住的事实或偏好', category: 'memory', capabilityId: 'memory', permissions: ['write'], approval: 'write', deferred: false },
  { name: 'search_memories', label: '检索记忆', summary: '检索人格、项目与会话长期记忆', category: 'memory', capabilityId: 'memory', permissions: ['read'], approval: 'read', deferred: false },
  { name: 'merge_memories', label: '合并记忆', summary: '合并重复或冲突的长期记忆', category: 'memory', capabilityId: 'memory', permissions: ['write'], approval: 'write', deferred: false },
  { name: 'web_search', label: '网页搜索', summary: '搜索公开网页并抓取正文摘录', category: 'web', capabilityId: 'web', permissions: ['network', 'read'], approval: 'read', deferred: false },
  { name: 'web_fetch', label: '抓取网页', summary: '抓取公开网页正文并保留 URL 来源', category: 'web', capabilityId: 'web', permissions: ['network', 'read'], approval: 'read', deferred: false },
  { name: 'ask_user', label: '向用户提问', summary: '通过选项卡向用户对齐关键选择', category: 'interactive', capabilityId: 'runtime', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'send_meme', label: '发表情', summary: '按情绪或关键词发送表情包', category: 'fun', capabilityId: 'runtime', permissions: ['read'], approval: 'read', deferred: false },
  { name: 'meme_list', label: '表情清单', summary: '列出图库表情路径与关键词', category: 'fun', capabilityId: 'runtime', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'meme_manage', label: '表情图库维护', summary: '收录或更新自定义表情图库', category: 'fun', capabilityId: 'runtime', permissions: ['write'], approval: 'write', deferred: true },
  { name: 'list_rules', label: '质量规则', summary: '查询当前质量与编码规则', category: 'system', capabilityId: 'runtime', permissions: ['read'], approval: 'read', deferred: false },
  { name: 'code_search', label: 'Code Search', summary: '在已索引工作区做全文代码检索', category: 'code', capabilityId: 'code', permissions: ['read', 'filesystem'], approval: 'read', deferred: false },
  { name: 'code_definition', label: 'Code Definition', summary: '查找符号定义位置', category: 'code', capabilityId: 'code', permissions: ['read', 'filesystem'], approval: 'read', deferred: true },
  { name: 'code_references', label: 'Code References', summary: '查找标识符引用位置', category: 'code', capabilityId: 'code', permissions: ['read', 'filesystem'], approval: 'read', deferred: true },
  { name: 'code_symbols', label: 'Code Symbols', summary: '列出文件符号或按名称检索符号', category: 'code', capabilityId: 'code', permissions: ['read', 'filesystem'], approval: 'read', deferred: true },
  { name: 'code_diagnostics', label: 'Code Diagnostics', summary: 'TS/JS 语法级诊断', category: 'code', capabilityId: 'code', permissions: ['read', 'filesystem'], approval: 'read', deferred: true },
  { name: 'code_apply_patch', label: 'Apply Patch', summary: '事务式修改工作区文件并可运行类型检查', category: 'code', capabilityId: 'code', permissions: ['write', 'filesystem', 'execute'], approval: 'write', deferred: false },
  { name: 'exec_command', label: '持久终端执行', summary: '在持久 ConPTY/管道会话中执行命令并保留会话状态', category: 'code', capabilityId: 'code', permissions: ['execute'], approval: 'write', deferred: true, requiresDesktop: true },
  { name: 'write_stdin', label: '终端输入与轮询', summary: '向持久终端会话写入交互输入或读取增量输出', category: 'code', capabilityId: 'code', permissions: ['execute'], approval: 'write', deferred: true, requiresDesktop: true },
  { name: 'apply_patch', label: 'Codex 补丁编辑', summary: '按 Codex *** Begin Patch 格式批量事务编辑文件', category: 'code', capabilityId: 'code', permissions: ['write', 'filesystem'], approval: 'write', deferred: true, requiresDesktop: true },
  { name: 'doc_search', label: 'Document Search', summary: '在文档索引中检索 PDF/Office/文本内容', category: 'doc', capabilityId: 'files', permissions: ['read', 'filesystem'], approval: 'read', deferred: true },
  { name: 'doc_read', label: 'Document Read', summary: '按页码/段落/行号读取文档原文', category: 'doc', capabilityId: 'files', permissions: ['read', 'filesystem'], approval: 'read', deferred: true },
  { name: 'read_office_file', label: 'Read Office File', summary: '读取 DOCX/XLSX/PPTX/PDF 内容', category: 'office', capabilityId: 'office', permissions: ['read', 'filesystem'], approval: 'read', deferred: true },
  { name: 'write_office_file', label: 'Write Office File', summary: '生成 DOCX/XLSX/PPTX/CSV 文件', category: 'office', capabilityId: 'office', permissions: ['write', 'filesystem'], approval: 'write', deferred: true },
  { name: 'edit_office_file', label: 'Edit Office Selection', summary: '按选区精确修改 Office 文本或单元格', category: 'office', capabilityId: 'office', permissions: ['write', 'filesystem'], approval: 'write', deferred: true },
  { name: 'canvas_read', label: '读取设计画布', summary: '读取画布元素、尺寸与 runbook', category: 'design', capabilityId: 'canvas', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'canvas_apply', label: '编辑设计画布', summary: '原子批量编辑画布元素与工作流', category: 'design', capabilityId: 'canvas', permissions: ['write'], approval: 'write', deferred: true },
  { name: 'canvas_export', label: '导出设计画布', summary: '导出画布 PNG 并返回预览', category: 'design', capabilityId: 'canvas', permissions: ['read', 'write', 'filesystem'], approval: 'write', deferred: true },
  { name: 'deck_compose', label: '规划并检查演示初稿', summary: '按逐页论点、证据与数据生成可审阅候选稿', category: 'design', capabilityId: 'deck', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'deck_compose_finish', label: '保存可编辑演示', summary: '保存或按页返修后保存演示候选稿', category: 'design', capabilityId: 'deck', permissions: ['write'], approval: 'write', deferred: true },
  { name: 'deck_create', label: '新建演示文稿', summary: '新建并打开可编辑演示文稿', category: 'design', capabilityId: 'deck', permissions: ['write'], approval: 'write', deferred: true },
  { name: 'deck_templates', label: '查看演示模板', summary: '列出内置版式模板包', category: 'design', capabilityId: 'deck', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'deck_read', label: '读取演示文稿', summary: '读取演示页索引、revision 与 runbook', category: 'design', capabilityId: 'deck', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'deck_apply', label: '编辑演示文稿', summary: '原子批量编辑演示页与元素', category: 'design', capabilityId: 'deck', permissions: ['write'], approval: 'write', deferred: true },
  { name: 'deck_export', label: '导出演示文稿', summary: '导出原生可编辑 PPTX', category: 'design', capabilityId: 'deck', permissions: ['write', 'filesystem'], approval: 'write', deferred: true },
  { name: 'deck_import', label: '导入演示文稿', summary: '把 .pptx 导入为可编辑演示文稿', category: 'design', capabilityId: 'deck', permissions: ['read', 'write', 'filesystem'], approval: 'write', deferred: true },
  { name: 'deck_assets', label: '检索演示素材', summary: '检索图标或下载开放图片到工作区', category: 'design', capabilityId: 'deck', permissions: ['read', 'write', 'network'], approval: 'write', deferred: true },
  { name: 'material_add', label: '保存材料', summary: '把文字或工作区图片存入会话材料库', category: 'doc', capabilityId: 'materials', permissions: ['read', 'write'], approval: 'write', deferred: true },
  { name: 'material_list', label: '列出材料', summary: '列出会话材料索引', category: 'doc', capabilityId: 'materials', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'material_get', label: '读取材料', summary: '按 id 读取材料正文或元数据', category: 'doc', capabilityId: 'materials', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'material_evidence', label: '资料证据核验', summary: '提取可定位的原文并保存逐条结论与证据', category: 'doc', capabilityId: 'materials', permissions: ['read', 'write'], approval: 'write', deferred: true },
  { name: 'material_research', label: '材料优先研究', summary: '先查会话材料，缺口才联网入库', category: 'web', capabilityId: 'research', permissions: ['read', 'write', 'network'], approval: 'write', deferred: true },
  { name: 'browser_navigate', label: '打开网页', summary: '在桌面内置浏览器中打开 URL', category: 'web', capabilityId: 'browser', permissions: ['browser', 'network'], approval: 'write', deferred: true, requiresDesktop: true },
  { name: 'browser_read', label: '浏览器读页面', summary: '读取桌面浏览器正文或截图入库', category: 'web', capabilityId: 'browser', permissions: ['browser', 'read'], approval: 'read', deferred: true, requiresDesktop: true },
  { name: 'browser_act', label: '浏览器原生操作', summary: '点击、输入或滚动桌面原生网页', category: 'web', capabilityId: 'browser', permissions: ['browser', 'write'], approval: 'write', deferred: true, requiresDesktop: true },
  { name: 'desktop_observe', label: '观察桌面控件', summary: '读取前台应用原生控件树（默认不截图）', category: 'desktop', capabilityId: 'desktop', permissions: ['read'], approval: 'read', deferred: true, requiresDesktop: true },
  { name: 'desktop_act', label: '原生操作桌面', summary: '按原生控件 token 点击/输入/启动应用', category: 'desktop', capabilityId: 'desktop', permissions: ['write'], approval: 'write', deferred: true, requiresDesktop: true },
  { name: 'capability_list', label: '查询能力列表', summary: '列出当前会话能力与可用性、审批要求', category: 'system', capabilityId: 'runtime', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'capability_get', label: '查询能力详情', summary: '查看单个能力或工具的可用性与文档', category: 'system', capabilityId: 'runtime', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'object_search', label: '搜索会话对象', summary: '搜索本会话材料、研究、文档与对象', category: 'system', capabilityId: 'runtime', permissions: ['read'], approval: 'read', deferred: true },
  { name: 'run_status', label: '查询运行状态', summary: '查询任务运行状态与文档 revision', category: 'system', capabilityId: 'runtime', permissions: ['read'], approval: 'read', deferred: true },
] as const;

export const CUSTOM_TOOL_SPEC_BY_NAME: ReadonlyMap<string, CapabilityToolSpec> = new Map(
  CUSTOM_TOOL_SPECS.map((spec) => [spec.name, spec]),
);

/** deferred 工具名由注册表工具目录单源派生；kernel/tools.ts 只转包装成 Set。 */
export const DEFERRED_TOOL_NAMES: readonly string[] = CUSTOM_TOOL_SPECS.filter((spec) => spec.deferred).map((spec) => spec.name);

interface ExtraCapabilitySeed {
  id: string;
  title: string;
  description: string;
  scope: CapabilityScope;
  tools: string[];
  objectTypes: string[];
  permissions: CapabilityPermission[];
  docsSkill: string;
  approvalNote?: string;
}

const EXTRA_CAPABILITIES: readonly ExtraCapabilitySeed[] = [
  { id: 'web', title: '公开网页检索', description: '直接搜索与抓取公开网页正文，适合补充事实与来源 URL。', scope: 'session', tools: ['web_search', 'web_fetch'], objectTypes: ['research', 'material'], permissions: ['network', 'read'], docsSkill: 'research-evidence' },
  { id: 'research', title: '材料优先研究', description: '先查会话材料，仅缺口联网并把摘录与图片连同来源存入材料库。', scope: 'session', tools: ['material_research', 'web_search', 'web_fetch', 'material_get'], objectTypes: ['research', 'material'], permissions: ['read', 'write', 'network'], docsSkill: 'research-evidence' },
  { id: 'runtime', title: '运行时查询与工作协议', description: '查询能力、会话材料与对象、运行任务与文档 revision，并读取自主工作协议与失败分类。', scope: 'session', tools: ['capability_list', 'capability_get', 'object_search', 'run_status', 'ask_user'], objectTypes: ['task', 'research', 'deck', 'canvas', 'material'], permissions: ['read'], docsSkill: 'maxma-runtime' },
  { id: 'office', title: 'Office 文档读写', description: '读取、生成或按选区修改工作区 Office 文件。', scope: 'session', tools: ['read_office_file', 'write_office_file', 'edit_office_file'], objectTypes: ['file'], permissions: ['read', 'write', 'filesystem'], docsSkill: 'office-starter' },
  { id: 'code', title: '代码检索与修改', description: '检索代码符号与引用、诊断语法并事务式应用补丁。', scope: 'session', tools: ['code_search', 'code_symbols', 'code_definition', 'code_references', 'code_diagnostics', 'code_apply_patch', 'exec_command', 'write_stdin', 'apply_patch'], objectTypes: ['file'], permissions: ['read', 'write', 'filesystem', 'execute'], docsSkill: 'coding-starter' },
  { id: 'memory', title: '长期记忆', description: '检索、保存与合并跨会话长期记忆。', scope: 'global', tools: ['remember_memory', 'search_memories', 'merge_memories'], objectTypes: ['memory'], permissions: ['read', 'write'], docsSkill: 'maxma-runtime' },
  { id: 'desktop', title: '桌面原生操控', description: '通过 Windows UIA 原生控件模式与名称直接观察和操作桌面应用，默认不截图，高危操作原生确认。', scope: 'session', tools: ['desktop_observe', 'desktop_act'], objectTypes: [], permissions: ['read', 'write'], docsSkill: 'maxma-runtime' },
];

export interface CapabilityRuntimeEnv {
  /** 原生浏览器桥是否就绪（桌面 browser-agent.json 存活）。 */
  browserAvailable: boolean;
  /** 桌面 preload 桥是否可用（纯 Web 模式为 false）。 */
  desktopAvailable: boolean;
  /** 桌面控制 loopback 服务是否存活（不填时回落 browserAvailable 兼容旧调用方）。 */
  desktopControlAvailable?: boolean;
  /** 会话权限档位；未知时按 ask 保守处理写入审批。 */
  permissionMode?: string;
  /** 当前会话实际注册的工具名；未提供时不按会话白名单裁剪。 */
  knownTools?: readonly string[];
}

export interface ResolvedToolCapability {
  name: string;
  label: string;
  exposure: 'direct' | 'deferred';
  registered: boolean;
  availability: CapabilityAvailability;
  approval: 'read' | 'write';
  requiresApproval: boolean;
  permissions: CapabilityPermission[];
  reason?: string;
}

export interface ResolvedCapability {
  descriptor: CapabilityDescriptor;
  reason?: string;
  requiresApproval: boolean;
  permissionMode: string;
  docsSkill?: string;
  approvalNote?: string;
  toolStates: ResolvedToolCapability[];
  uiPanel?: { id: string; label: string; requiresBridge: 'none' | 'desktop' | 'browser'; panelAvailability: CapabilityAvailability };
}

function toolStateOf(spec: CapabilityToolSpec, env: CapabilityRuntimeEnv): ResolvedToolCapability {
  const mode = env.permissionMode ?? 'ask';
  const isBrowserTool = spec.name === 'browser_navigate' || spec.name === 'browser_read' || spec.name === 'browser_act';
  const isDesktopTool = spec.capabilityId === 'desktop' || (spec.requiresDesktop === true && !isBrowserTool);
  const bridgeOk = isBrowserTool ? env.browserAvailable : isDesktopTool ? (env.desktopControlAvailable ?? env.browserAvailable) : env.browserAvailable;
  const registered = env.knownTools ? env.knownTools.includes(spec.name) : !(spec.requiresDesktop && !bridgeOk);
  let availability: CapabilityAvailability = 'available';
  let reason: string | undefined;
  if (spec.requiresDesktop && !bridgeOk) {
    availability = 'requires_desktop';
    reason = isDesktopTool
      ? '桌面控制助手未运行（desktop_required）：仅在 Maxma 桌面端开启桌面控制（且未设 MAXMA_DESKTOP_CONTROL=off）时可用。'
      : '内置浏览器工具需要桌面端浏览器桥；未就绪时可改用 material_research / web_search / web_fetch。';
  } else if (!registered) {
    availability = 'disabled';
    reason = '当前会话未注册该工具。';
  }
  return {
    name: spec.name,
    label: spec.label,
    exposure: spec.deferred ? 'deferred' : 'direct',
    registered,
    availability,
    approval: spec.approval,
    requiresApproval: spec.approval === 'write' && mode !== 'auto',
    permissions: spec.permissions,
    ...(reason ? { reason } : {}),
  };
}

function buildResolvedForSeed(seed: {
  id: string; title: string; description: string; scope: CapabilityScope;
  tools: string[]; objectTypes: string[]; permissions: CapabilityPermission[];
  docsSkill?: string; approvalNote?: string;
}, pane: PaneCapabilitySpec | undefined, env: CapabilityRuntimeEnv): ResolvedCapability {
  const mode = env.permissionMode ?? 'ask';
  const states = seed.tools.map((name) => CUSTOM_TOOL_SPEC_BY_NAME.get(name)).filter((s): s is CapabilityToolSpec => Boolean(s)).map((spec) => toolStateOf(spec, env));
  const relevant = states;
  const usable = relevant.filter((s) => s.availability === 'available');
  let availability: CapabilityAvailability = 'available';
  let reason: string | undefined;
  if (pane?.id === 'browser') {
    if (!env.browserAvailable) {
      availability = 'requires_desktop';
      reason = '内置浏览器仅在 Maxma 桌面端且浏览器桥就绪时可用；纯网页模式可改用 web_search / web_fetch / material_research。';
    }
  } else if (relevant.length > 0 && usable.length === 0) {
    if (relevant.some((s) => s.availability === 'requires_desktop') || (pane && pane.requires !== 'none' && !env.desktopAvailable)) {
      availability = 'requires_desktop';
      reason = pane?.requires !== 'none' ? '该能力依赖桌面端桥接，当前运行形态未连接桌面桥。' : '该能力的工具在当前会话均不可用。';
    } else {
      availability = 'disabled';
      reason = '该能力声明的工具在当前会话均未注册。';
    }
  } else if (!relevant.length && pane && pane.requires !== 'none') {
    const panelOk = pane.requires === 'browser' ? env.browserAvailable : env.desktopAvailable;
    if (!panelOk) {
      availability = 'requires_desktop';
      reason = '该工作台面板需要桌面端桥接，当前环境未连接。';
    }
  }
  const requiresApproval = relevant.some((s) => s.requiresApproval);
  const descriptor: CapabilityDescriptor = {
    id: seed.id,
    version: '1.0.0',
    title: seed.title,
    description: seed.description,
    scope: seed.scope,
    tools: seed.tools,
    objectTypes: seed.objectTypes,
    permissions: seed.permissions,
    availability,
    ...(seed.docsSkill ? { docsRef: `skill:${seed.docsSkill}` } : {}),
  };
  const uiPanel = pane ? {
    id: pane.id,
    label: pane.label,
    requiresBridge: pane.requires,
    panelAvailability: (pane.requires === 'browser' ? env.browserAvailable : pane.requires === 'desktop' ? env.desktopAvailable : true)
      ? 'available' as const
      : 'requires_desktop' as const,
  } : undefined;
  const note = seed.approvalNote ?? (['deck', 'canvas'].includes(seed.id)
    ? '工具权限之外，大纲/方案确认卡、跳过阶段和切换快速模式始终需要用户点击确认。'
    : undefined);
  return {
    descriptor,
    ...(reason ? { reason } : {}),
    requiresApproval,
    permissionMode: mode,
    ...(seed.docsSkill ? { docsSkill: seed.docsSkill } : {}),
    ...(note ? { approvalNote: note } : {}),
    toolStates: states,
    ...(uiPanel ? { uiPanel } : {}),
  };
}

const PANE_CAPABILITY_TITLES: Record<string, string> = {
  reasoning: '推理过程面板', tasks: '任务与运行决策', canvas: '设计画布', deck: '演示文稿',
  materials: '统一资料库', files: '工作区文件', changes: '代码变更审阅',
  commands: '命令执行面板', browser: '桌面内置浏览器',
};

/** 运行时插件层注入的能力覆盖器；脚本生成与纯函数测试未安装时恒为原结果。 */
export type CapabilityOverlayProvider = (base: ResolvedCapability[], env: CapabilityRuntimeEnv) => ResolvedCapability[];
let capabilityOverlayProvider: CapabilityOverlayProvider | null = null;
export function setCapabilityOverlayProvider(provider: CapabilityOverlayProvider | null): void {
  capabilityOverlayProvider = provider;
}

/** 求值全部能力；顺序稳定（先面板能力，再跨面板专项能力）。 */
export function evaluateCapabilities(env: CapabilityRuntimeEnv): ResolvedCapability[] {
  const out: ResolvedCapability[] = [];
  for (const pane of CAPABILITY_PANES) {
    out.push(buildResolvedForSeed({
      id: pane.id, title: PANE_CAPABILITY_TITLES[pane.id] ?? pane.label, description: pane.summary,
      scope: 'session', tools: pane.tools, objectTypes: pane.objectTypes, permissions: pane.permissions, docsSkill: pane.docsSkill,
    }, pane, env));
  }
  for (const extra of EXTRA_CAPABILITIES) out.push(buildResolvedForSeed(extra, undefined, env));
  return capabilityOverlayProvider ? capabilityOverlayProvider(out, env) : out;
}

/** 按能力 id、面板 id 或工具名查找能力详情（大小写敏感 id，工具名精确匹配）。 */
export function findResolvedCapability(id: string, env: CapabilityRuntimeEnv): ResolvedCapability | undefined {
  const all = evaluateCapabilities(env);
  const direct = all.find((item) => item.descriptor.id === id);
  if (direct) return direct;
  const spec = CUSTOM_TOOL_SPEC_BY_NAME.get(id);
  if (spec) return all.find((item) => item.descriptor.id === spec.capabilityId) ?? all.find((item) => item.descriptor.tools.includes(id));
  return all.find((item) => item.descriptor.tools.includes(id));
}
