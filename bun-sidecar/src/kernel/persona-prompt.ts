import * as fs from "node:fs";
import * as path from "node:path";

import { MemesStore, scanPacks } from "../../../bun-shared/dsh-meme/memes";
import {
  GENERATED_CONDITIONAL_TOOLS,
  GENERATED_CUSTOM_TOOLS,
  GENERATED_ENABLED_TOOLS,
  GENERATED_EXTRA_TOOLS,
  GENERATED_PANES,
} from "./capabilities.generated";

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
    "要给出**数据、对照、清单或选项**时，用结构化形式一次给完（表格或界面），不要拆成多条短句。",
    "界面比表格更适合：三项以上要比较、有数量级差异、或要用户点选时——用 `read` 读技能 `genui` 拿组件清单，再用 ```openui 围栏内嵌。",
    "**写围栏前先 `read` 技能 `genui`**（技能文件是只读的，直接读，不要先问用户要不要读）：组件名、参数形状、动作白名单只在那里有；凭记忆写会用到不存在的组件或自创动作，整块白屏。",
    "围栏里只写 OpenUI Lang 源码（`root = Stack([...])`），**不要写 JSON**——`{\"root\":\"card\",\"elements\":{...}}` 那种形状解析不了。",
    "结构之外的话照常用人设的口吻说；两列以内的简单对照用文字或表格就够。",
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
    "用户要**做出来一张图**——海报、封面、配图、banner、社媒图、视觉稿、排版样张——时，右侧画布就是交付物，不要只在聊天里描述。",
    "**先 `read` 技能 `canvas`**（技能文件是只读的，直接读，不要先问用户要不要读）：操作清单、渐变参数、字号与边距尺度只在那里有。然后用 `canvas_read` 拿画板尺寸，把完整构图合并成**一次** `canvas_apply`，最后 `canvas_export` 看图确认没被裁、没重叠。",
    "只是解释概念、画流程或给数据图表时不要用画布：流程用 mermaid，数据图表用生成式界面。",
  ].join("\n");
}

/**
 * 演示文稿的**触发索引**，不是说明书。
 *
 * 与画布同构：常驻段只回答「什么时候该想到它」。逐页生成、元素字段、
 * 版式与冲突处理全在随包技能 `.maxma/skills/deck/SKILL.md`。
 */
function deckPrompt(): string {
  return [
    "## 工作台演示文稿",
    "用户要**做一份 PPT / 演示文稿 / 汇报材料**时，右侧「演示」面板就是交付物，不要只在聊天里给大纲，也不要直接写 .pptx 文件。",
    "流程固定：先 `read` 技能 `deck`（直接读，不要先问），再 `deck_create` 建封面，然后用 `deck_apply` 的 `add_slide` **每次只加一页**逐页生成——用户能实时看到页面出现，也就能在中途喊停或改方向。",
    "修改已有页面/元素前先 `deck_read` 拿 `slideId` 与 `elementId`，不要猜 ID；编辑已有内容时把上次返回的 `revision` 作为 `baseRevision` 传回，冲突会报错，重新 `deck_read` 后再改。",
    "最后一页做完再 `deck_export` 导出 .pptx 交付；用户要导入已有 PPT 时用 `deck_import`。",
    "用户要**正式/对外/有设计感**的成套材料时，先 `deck_templates` 看内置模板，挑一套把 id 传给 `deck_create` 的 `templateId`——比从空白封面逐页拼更接近可用成品。模板自带版式与配色，之后照常用 `deck_apply` 逐页填内容。",
    "只是解释概念、写大纲或做流程图时不要占用演示面板。",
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
  const tools = [
    ...GENERATED_ENABLED_TOOLS,
    ...GENERATED_CUSTOM_TOOLS,
    ...GENERATED_CONDITIONAL_TOOLS,
    ...GENERATED_EXTRA_TOOLS,
  ].join(", ");
  return [
    "## 本机实际能力（由代码生成，以此为准）",
    "",
    "工作台面板（右侧可直接打开）：",
    panes,
    "",
    `可用工具：${tools}`,
    "",
    "以上清单就是你能做的事。不要在清单之外声称有能力，也不要否认清单里已有的能力——",
    "用户会直接验证，说错就是错的。",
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
  const soul = readText(soulFile);
  const maxmaIdentity = readPersonaComponent(options.dataDir, bundleDir, "MAXMA.md");
  const behaviorRules = readPersonaComponent(options.dataDir, bundleDir, "AGENTS.md");
  const user = readPersonaComponent(options.dataDir, bundleDir, "USER.md");
  let userName = "用户";
  try {
    const onboarding = JSON.parse(readText(path.join(options.dataDir, "config", "onboarding.json"))) as { preferences?: { displayName?: unknown } };
    if (typeof onboarding.preferences?.displayName === "string" && onboarding.preferences.displayName.trim()) {
      userName = onboarding.preferences.displayName.trim();
    }
  } catch {
    // Keep a neutral name when onboarding preferences are absent or invalid.
  }
  const text = [
    maxmaIdentity,
    capabilitiesBlock(),
    behaviorRules,
    soul,
    user ? `## 用户档案\n${user}` : "",
    stickerSection,
    genUiPrompt(),
    canvasPrompt(),
    deckPrompt(),
  ]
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
