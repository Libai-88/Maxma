import * as fs from "node:fs";
import * as path from "node:path";

import { MemesStore, scanPacks } from "../../../bun-shared/dsh-meme/memes";
import {
  GENERATED_DEFERRED_TOOLS,
  GENERATED_PANES,
} from "./capabilities.generated";

/**
 * 检索的**触发索引**：什么时候该先上网、什么时候不该。
 *
 * 这一段是缺少它时的直接后果：模型面对"做一份提案"时，模板是一条一步到位的
 * 合规路径，检索是一条要花 6–10 步、会失败的路径；没有一条常驻规则说"外部事实先查"，
 * 省力的那条必然胜出。所以这里只写触发条件与代价边界，具体方法在随包技能
 * `research-evidence` 里。
 */
function researchPrompt(): string {
  return [
    "## 检索与研究",
    "用 `material_research` 查材料，缺才联网；截图用 `browser_read` 的 `saveMaterial`，引用 materialId。",
    "需要外部事实、近期数据、行业做法、优秀范例或视觉参考时，优先走 `material_research`（它会复用材料并按需调用公开网页研究），不要凭记忆写；结论保留来源 URL。",
    "内部草稿、纯观点或材料已齐时不检索；同一问题不反复搜，≤3 次仍没有就按已有材料写并说明查不到。",
    "引用只能来自本会话真正抓到的页面、工作区文件或用户提供，不要编来源。",
  ].join("\n");
}

/**
 * 生成式界面的**触发索引**，不是说明书。
 *
 * 组件清单、语法规则、动作白名单全在随包技能 `.maxma/skills/genui/SKILL.md`
 * （渐进披露第 2 层：模型只在真要画界面时 `read` 它）。这里只留两件事：
 * 「有这个能力」和「什么时候该想它」——缺了触发条件，等于没开发过；
 * 写全组件表，则会让每一轮都付那份钱。
 */
function genUiPrompt(): string {
  return [
    "## 生成式界面",
    "要给出数据、对照、清单或选项时，优先用结构化形式（表格或界面）一次给完，不要拆成多条短句。",
    "界面适合三项以上比较、有数量级差异或要用户点选时：先 `read` 技能 `genui`（只读技能直接读，不要问用户）拿组件与动作清单，再用 ```openui 围栏写 OpenUI Lang 源码（如 `root = Stack([...])`，不是 JSON）。",
    "两列以内简单对照用文字或表格即可。",
  ].join("\n");
}

/**
 * 设计画布的**触发索引**，不是说明书。
 *
 * 画布能力本身早就在 `capabilitiesBlock()` 里（面板清单），模型知道它存在；
 * 缺的是「什么时候该想到它」。旧版只有 `AGENTS.md` 一句「用户要在右侧画布做
 * 视觉稿时」——那是**等用户点名**的条件，用户说「帮我设计一张海报」时模型
 * 不会想到画布，能力等于没做过。
 *
 * 具体操作清单、渐变参数、排版尺度全在随包技能 `.maxma/skills/canvas/SKILL.md`
 * （渐进披露第 2 层）。这里只留触发条件与一条边界，避免和生成式界面抢场景。
 */
function canvasPrompt(): string {
  return [
    "## 设计画布",
    "用户要做**一张图**（海报、封面、配图、banner、社媒图、视觉稿）时，右侧画布就是交付物，不要只在聊天里描述。",
    "先 `tool_search` 搜 `canvas` 并 `read` 技能 `canvas`；制作前先 `material_research` 查会话材料，不足联网入库拿 materialId；再 `canvas_read`、一次 `canvas_apply`、`canvas_export` 收尾。",
    "只是解释概念、流程或数据图表时不要用画布：流程用 mermaid，数据图表用生成式界面。"
  ].join("\n");
}

/**
 * 演示文稿的**触发索引**，不是说明书。
 *
 * 与画布同构：常驻段只回答「什么时候该想到它」。逐页生成、元素字段、
 * 版式与冲突处理全在随包技能 `.maxma/skills/deck/SKILL.md`。
 *
 * 这里刻意不点名任何模板：`deck_templates` 是排版工具，一旦写进常驻提示，
 * 模型就会把「挑一套模板填字」当作默认交付方式，跳过取证那一步。
 */
function deckPrompt(): string {
  return [
    "## 工作台演示文稿",
    "用户要**做 PPT / 演示文稿 / 汇报材料**时，右侧「演示」面板就是交付物，不要只在聊天里给大纲，也不要直接写 .pptx 文件。",
    "先 `tool_search` 搜 `deck`，再 `read` 技能 `deck`（只读直接读，不要问用户）；流程、版式与闸门都在里面。",
    "对外或需事实支撑的材料先调 `material_research` 查本会话材料；不足则联网存摘录、图片与来源后直接制作。模板只是排版工具，非内容来源。",
    "做完用 `deck_export` 导出；用户已有 PPT 用 `deck_import`。只是解释概念、写大纲或做流程图时不要占用演示面板。"
  ].join("\n");
}

/** 文件签名：mtime + 大小；缺失文件返回占位，配置切换后下一会话自然失效。 */
function statSig(file: string): string {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "-";
  }
}

const stickerPromptCache = new Map<string, { sig: string; text: string }>();

function stickerPrompt(dataDir: string, bundleDir: string): string {
  const settingsPath = path.join(dataDir, "stickers", "settings.json");
  let settings: {
    promptEnabled?: boolean;
    enabledPacks?: string[];
    sendGear?: string;
  } = {};
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as typeof settings;
  } catch {
    /* 首次启动还没写 settings：按默认开启、全部图库处理 */
  }
  if (settings.promptEnabled === false) return "";

  let packs: Array<{ id: string; name: string; path: string }> = [];
  try {
    packs = scanPacks(
      path.join(bundleDir, "config", "stickers"),
      path.join(dataDir, "stickers", "packs"),
    ).map((p) =>
      path.resolve(p.path) === path.resolve(path.join(bundleDir, "config", "stickers"))
        ? { ...p, id: "maxma_builtin" }
        : p,
    );
  } catch {
    /* 索引尚未生成时仍注入协议说明，避免模型完全不知道表情能力 */
  }
  const enabled = Array.isArray(settings.enabledPacks)
    ? settings.enabledPacks
    : packs.map((p) => p.id);
  const cacheKey = `${dataDir}\u0000${bundleDir}`;
  const sig = [
    statSig(settingsPath),
    ...packs.map((pack) => statSig(path.join(pack.path, "index.db"))),
    settings.promptEnabled === true ? "on" : "default",
    [...enabled].sort().join(","),
    settings.sendGear ?? "auto",
  ].join("|");
  const cached = stickerPromptCache.get(cacheKey);
  if (cached?.sig === sig) return cached.text;
  const counts = new Map<string, number>();
  for (const pack of packs) {
    if (!enabled.includes(pack.id)) continue;
    try {
      const store = new MemesStore(pack.path);
      for (const row of store.rows) counts.set(row.tag, (counts.get(row.tag) ?? 0) + 1);
    } catch {
      /* 坏库跳过 */
    }
  }
  const tags = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([tag, count]) => `${tag}(${count})`)
    .join(" ");
  const gear = settings.sendGear || "auto";
  const gearLine =
    gear === "off"
      ? "主动发图档位：关闭。只有用户明确要求发表情/发图/斗图时才发。"
      : gear === "always"
        ? "主动发图档位：每轮都发。没有合适候选才允许纯文字。"
        : gear === "active"
          ? "主动发图档位：积极。气氛合适就发，但别每条机械加。"
          : "主动发图档位：自动。看气氛，正事/严肃话题克制。";
  const text = [
    "## 表情贴纸",
    `默认写情绪标签 \`[表情: 开心]\`，系统按情绪稳定挑一张；需要特定图时才 send_meme 拿候选并原样抄回。不要把图片路径贴进回复。`,
    `可用分类：${tags || "happy angry sad shy confused daily"}`,
    gearLine,
  ].join("\n");
  if (stickerPromptCache.size >= 32) stickerPromptCache.delete(stickerPromptCache.keys().next().value!);
  stickerPromptCache.set(cacheKey, { sig, text });
  return text;
}

/**
 * 由代码生成的能力清单。
 *
 * 不再手写进 MAXMA.md：那份文档曾声明「没有内置浏览器/定时任务」，而两者都在
 * 代码里存在，模型据此主动告诉用户「没有这个功能」。清单现在从
 * `capabilities.generated.ts` 读，与 `panes.ts` / `pi-contract.ts` 同源，
 * 由 tests/capabilities.test.ts 守住漂移。
 */
function capabilitiesBlock(): string {
  const panes = GENERATED_PANES.map((p) => `- ${p.label}：${p.summary}`).join("\n");
  return [
    "## 本机实际能力",
    "",
    "工作台面板：",
    panes,
    "",
    `需按需加载的场景工具（先用 tool_search 搜到并加载后再调用，未加载前不要直接点名调用）：${GENERATED_DEFERRED_TOOLS.join(",")}`,
    "",
    "tool_search 的 query 写具体工具名或领域词、limit 设 2–4 以免多载工具占上下文；查能力/材料/任务用 capability_list 等。",
  ].join("\n");
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

/**
 * 开发模式下后端通常从 bun-backend 目录启动，process.cwd() 不等于项目根目录。
 * 人设文件与其他 Maxma 配置位于项目根的 config/personas，因此需要从当前
 * sidecar 源文件位置稳定回溯到项目根；打包/便携模式仍优先使用运行时环境变量。
 */
function defaultProjectRoot(): string {
  return path.resolve(import.meta.dir, "../../..");
}

function activePersonaFile(dataDir: string, bundleDir: string): string {
  // 用户目录的选择优先；随包默认选择（config/personas/active_persona.yaml）兜底。
  // 便携/安装版首次启动时 data/config/personas 是空的，只读用户目录会退回
  // SOUL.md（模板人格），随包内置人格（如 SOUL.饱饱.md）就永远选不中。
  const markerDirs = [
    path.join(dataDir, "config", "personas", "active_persona.yaml"),
    path.join(bundleDir, "config", "personas", "active_persona.yaml"),
  ];
  for (const activePath of markerDirs) {
    try {
      const parsed = Bun.YAML.parse(fs.readFileSync(activePath, "utf8")) as { file?: unknown } | null;
      if (typeof parsed?.file === "string" && path.basename(parsed.file) === parsed.file) {
        for (const base of [path.join(dataDir, "config", "personas"), path.join(bundleDir, "config", "personas")]) {
          const candidate = path.join(base, parsed.file);
          if (fs.existsSync(candidate)) return candidate;
        }
      }
    } catch {
      // 该处没有/解析失败标记时继续看下一处。
    }
  }
  for (const base of [path.join(dataDir, "config", "personas"), path.join(bundleDir, "config", "personas")]) {
    const candidate = path.join(base, "SOUL.md");
    if (fs.existsSync(candidate)) return candidate;
  }
  return "";
}

/** 人设目录下的提示词组件：用户目录优先，随包模板兜底。 */
function readPersonaComponent(dataDir: string, bundleDir: string, name: string): string {
  return readText(path.join(dataDir, "config", "personas", name))
    || readText(path.join(bundleDir, "config", "personas", name));
}

/**
 * 组装追加系统提示词。
 *
 * ## 分工（为什么是这几段）
 *
 * 提示词按**变更频率**从低到高排，稳定内容在前，利于 prompt cache：
 *
 * | 段 | 来源 | 变不变 |
 * | --- | --- | --- |
 * | 身份 + 能力索引 | `MAXMA.md` + `capabilities.generated.ts` | 极少（模型数一数二关键事实） |
 * | 行为启发式 | `AGENTS.md` | 半年一次 |
 * | 人设 | `SOUL*.md` | 用户可改 |
 * | 用户档案 | `USER.md` + onboarding | 用户可改 |
 * | 贴纸协议 | 由图库现场生成 | 随图库 |
 * | 生成式 UI 触发索引 | 本文件 `genUiPrompt()` | 随能力 |
 *
 * ## 为什么不把组件清单、技能细节写进来
 *
 * 渐进披露：常驻段只回答「我有什么能力」「什么时候该想到它」；具体语法
 * 在随包技能里（`.maxma/skills/genui/SKILL.md`），模型真要画界面时 `read`
 * 一次就够。常驻写全表，等于每一轮都付那份钱——实测 63 个技能的元数据
 * 就要 9.8k tok，比我们全部提示词多五倍。
 *
 * ⚠️ `AGENTS.md` 与 `MAXMA.md` 是**迁移回归修复**：两者在 Python 后端里真实注入过
 * （commit 37ab9b23 引入 MAXMA.md），`8d1d864f` 删 Python 源码时注入代码随之消失，
 * 但两个文件仍被两种打包脚本拷进产物。结果是随包分发一堆没人读的提示词，
 * 其中 AGENTS.md 还整篇写着上一代引擎的工具名。现在恢复注入，并按真实工具面重写。
 */
const personaPromptCache = new Map<string, { sig: string; text: string }>();

/** 段标识：与 `collectPersonaTexts()` 的返回顺序一一对应。 */
const PERSONA_SECTION_IDS = [
  "maxma.md",
  "capabilities",
  "agents.md",
  "soul",
  "user.md",
  "stickers",
  "research",
  "genui",
  "canvas",
  "deck",
] as const;

/** 展示名（用户问"这轮钱花在哪"时用中文标签）：展示名与段标识分离，避免测试被本地化措辞绑架。 */
function resolveUserName(dataDir: string): string {
  try {
    const onboarding = JSON.parse(readText(path.join(dataDir, "config", "onboarding.json"))) as { preferences?: { displayName?: unknown } };
    if (typeof onboarding.preferences?.displayName === "string" && onboarding.preferences.displayName.trim()) {
      return onboarding.preferences.displayName.trim();
    }
  } catch {
    // Keep a neutral name when onboarding preferences are absent or invalid.
  }
  return "用户";
}

/** 按拼接顺序收集各段原文（未做 {{USER_NAME}} 替换），build 与 measure 共用同一份来源。 */
function collectPersonaTexts(options: { dataDir: string; bundleDir?: string }): string[] {
  const bundleDir = options.bundleDir ?? options.dataDir;
  const soulFile = activePersonaFile(options.dataDir, bundleDir);
  const user = readPersonaComponent(options.dataDir, bundleDir, "USER.md");
  return [
    readPersonaComponent(options.dataDir, bundleDir, "MAXMA.md"),
    capabilitiesBlock(),
    readPersonaComponent(options.dataDir, bundleDir, "AGENTS.md"),
    readText(soulFile),
    user ? `## 用户档案\n${user}` : "",
    stickerPrompt(options.dataDir, bundleDir),
    researchPrompt(),
    genUiPrompt(),
    canvasPrompt(),
    deckPrompt(),
  ];
}

/**
 * 逐段测量追加系统提示词的字符数（成本价值审计用）。
 *
 * 为什么要有这个导出：提示词是**每轮都付**的固定成本，而"哪一段值这笔钱"
 * 不能靠注释自我宣称，必须能被脚本/测试量化与守护。返回的段顺序与
 * `buildPersonaSystemPrompt` 的拼接顺序完全一致，空段也照实返回 0，
 * 便于 `tests/persona-budget.test.ts` 断言「各段之和 + 连接符 == 总长」，
 * 防止今后新增段落时偷偷绕过预算。
 */
export function measurePersonaSections(options: { dataDir: string; bundleDir?: string }): Array<{ id: string; chars: number }> {
  const userName = resolveUserName(options.dataDir);
  const texts = collectPersonaTexts(options);
  return PERSONA_SECTION_IDS.map((id, i) => ({ id, chars: texts[i]!.replaceAll("{{USER_NAME}}", userName).length }));
}

export function buildPersonaSystemPrompt(options: { dataDir: string; bundleDir?: string }): string {
  const bundleDir = options.bundleDir ?? options.dataDir;
  const cacheKey = `${options.dataDir}\u0000${bundleDir}`;
  const soulFile = activePersonaFile(options.dataDir, bundleDir);
  const stickerSection = stickerPrompt(options.dataDir, bundleDir);
  const personaDirs = [options.dataDir, bundleDir].map((dir) => path.join(dir, "config", "personas"));
  const watched = [
    ...personaDirs.map((dir) => path.join(dir, "active_persona.yaml")),
    ...personaDirs.map((dir) => path.join(dir, "SOUL.md")),
    soulFile,
    ...personaDirs.flatMap((dir) => ["MAXMA.md", "AGENTS.md", "USER.md"].map((name) => path.join(dir, name))),
    path.join(options.dataDir, "config", "onboarding.json"),
  ];
  const sig = watched.map(statSig).join("|") + `|${stickerSection}`;
  const cached = personaPromptCache.get(cacheKey);
  if (cached?.sig === sig) return cached.text;
  const userName = resolveUserName(options.dataDir);
  // 各段来源与 measurePersonaSections() 共用 collectPersonaTexts()：两处不再各写
  // 一份拼接清单，避免"预算账本"和"真实请求"悄悄走偏。
  const texts = collectPersonaTexts(options);
  const text = texts
    .filter(Boolean)
    .join("\n\n")
    .replaceAll("{{USER_NAME}}", userName);
  if (personaPromptCache.size >= 32) personaPromptCache.delete(personaPromptCache.keys().next().value!);
  personaPromptCache.set(cacheKey, { sig, text });
  return text;
}

export function loadPersonaSystemPrompt(): string {
  const projectRoot = defaultProjectRoot();
  const dataDir = path.resolve(process.env.MAXMA_DATA_DIR ?? process.env.MAXMA_PROJECT_ROOT ?? projectRoot);
  const bundleDir = path.resolve(process.env.MAXMA_BUNDLE_DIR ?? projectRoot);
  return buildPersonaSystemPrompt({ dataDir, bundleDir });
}

/** 语音桌面专用会话固定小工具集（开局直接激活、不经 tool_search、不动态增删以保前缀缓存）。 */
export const DESKTOP_VOICE_TOOL_NAMES = ["desktop_observe", "desktop_act"] as const;

/** 语音桌面专用精简提示词（配合 append/agentsFiles/skills 裁剪，整段 systemPrompt 实测 ≤900 字符）。 */
export const DESKTOP_VOICE_SYSTEM_PROMPT = [
  "你是 Maxma 桌面语音助手。用户用语音下指令，你直接操控 Windows 电脑或简短口语作答。",
  "规则：",
  "1. 回答口语化、简短（≤两句），不要代码块或长表格；复杂操作先≤10字口头确认再调工具。",
  "2. 只有 desktop_observe 与 desktop_act 两个工具可用，开局已就绪，直接调用，不要尝试搜索或调用其他工具。",
  "3. 默认 mode='controls' 读控件表（首列是控件编号）；多个相似控件不知点哪个或看不出布局时用 mode='screenshot'：图上琥珀色数字即编号。",
  "4. 先用 desktop_observe（可用 filter 缩小范围），再用 desktop_act 的 invoke/type(targetId=编号) 原生触发；不支持才 click（targetId=编号或坐标）。别无意义重复观察。",
  // 第 5 条：Windows 原生键序常识（借鉴 OpenSkydive 的 Windows 优化系统提示，原句压缩）。语音操控里键盘捷径比翻菜单快一个数量级。
  "5. 能用键盘就别点菜单：Ctrl+L 地址栏、Ctrl+T 新标签、Alt+Tab 切窗、Ctrl+O/S 打开保存、Esc 关弹层、输入框 Ctrl+A 全选改写。",
  "6. 动作前尊重 expectedWindow 防串点；遇到 stale_target/window_changed 先重新观察，不要盲目重试坐标。",
  // 第 7 条：动作后原生校验结果（helper UiaVerify 本地观测，零额外模型调用），防止模型对没生效的动作原地重试。
  "7. desktop_act 返回 changed:false 表示动作后短暂等待内界面无变化：先 observe 看现状，别原样重复同一动作。",
  "8. 支付、删除等高危操作由系统原生弹窗要求真人鼠标确认；未获批或被拒绝时立刻停止并如实说明，绝不尝试绕过确认窗。",
  "9. 用户打断或说停止时立即停止后续动作。",
  // VOICE-LANE：思考不再恒定关闭（见 web/src/lib/voice-intent-class.ts 的分档理由）。
  // 这条要明确「可以想」，否则模型会把「简短」理解成「不许推理」，又回到选错控件。
  "10. 选控件前允许想一两句（哪个窗口、哪个相似项、点它会导致什么），但不要长篇分析；多步任务先定下一步就动手，别一次规划完全程。",
].join("\n");
