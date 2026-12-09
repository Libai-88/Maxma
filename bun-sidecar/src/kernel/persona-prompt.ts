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
 * 生成式 UI 协议说明。
 *
 * 只教「怎么把 UI 包进围栏」这一件事：组件清单、语法规则由前端的
 * `genUiSystemPrompt`（OpenUI 的 `library.prompt()`）维护，这里不复述——
 * 两处各写一份正是本仓反复在修的「同一个事实抄多份、改不完」。
 *
 * 不注入组件细节还有一个好处：提示词不随组件增减膨胀，模型只在真的
 * 要出界面时才需要那些细节（届时它已经知道有这条路）。
 */
function genUiPrompt(): string {
  return [
    "## 生成式界面",
    "需要展示表格、指标、对比、清单，或需要用户点选时，可以在回复里插入一段 UI：",
    "用 ```openui 围栏包住 OpenUI Lang 程序，围栏外的文字照常是聊天内容。",
    "示例：",
    "```openui",
    'root = Stack([m1])',
    'm1 = Metric("构建耗时", "12.4s", "-18%")',
    "```",
    "界面里的按钮点击、数据刷新由运行时代为执行，不会回到你这里。",
    "不确定语法时就别用围栏，用普通文字回答——围栏内语法错误会渲染失败。",
  ].join("\n");
}

function stickerPrompt(dataDir: string, bundleDir: string): string {
  let settings: {
    promptEnabled?: boolean;
    enabledPacks?: string[];
    sendGear?: string;
  } = {};
  try {
    settings = JSON.parse(fs.readFileSync(path.join(dataDir, "stickers", "settings.json"), "utf8")) as typeof settings;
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
  return [
    "## 表情贴纸",
    "默认直接写情绪标签：[表情: 开心]。系统会按情绪从对应图库稳定挑一张，这是最省事的路径。",
    "只有需要**某张特定的图**时，才调用 send_meme 拿候选，把候选里的 [表情: 描述] 原样抄回来（不要自己编描述）。",
    "标记用半角冒号：[表情: 描述]。不要把图片路径贴进回复，也不要写 markdown 图片。",
    "用户只是发表情不算收藏请求；只有明确要求收藏/收录图片时才调用 learn_meme。",
    "可用分类：" + (tags || "happy angry sad shy confused daily"),
    "中文情绪词会按同义词归到上面六类（如 撒娇/得意/爱心→happy，委屈/无语→sad，惊讶/尴尬→confused），直接用中文写即可。",
    gearLine,
  ].join("\n");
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
 * 顺序对齐 Python 后端时代的 `agent/prompts.py`（稳定内容在前，利于 prompt cache）：
 *   Maxma 自述（MAXMA.md）→ 行为规则（AGENTS.md）→ 人设（SOUL）→ 用户档案 → 贴纸指引
 *
 * ⚠️ `AGENTS.md` 与 `MAXMA.md` 是**迁移回归修复**：两者在 Python 后端里真实注入过
 * （commit 37ab9b23 引入 MAXMA.md），`8d1d864f` 删 Python 源码时注入代码随之消失，
 * 但两个文件仍被两种打包脚本拷进产物。结果是随包分发一堆没人读的提示词，
 * 其中 AGENTS.md 还整篇写着上一代引擎的工具名。现在恢复注入，并按真实工具面重写。
 */
export function buildPersonaSystemPrompt(options: { dataDir: string; bundleDir?: string }): string {
  const bundleDir = options.bundleDir ?? options.dataDir;
  const soul = readText(activePersonaFile(options.dataDir, bundleDir));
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
  return [
    maxmaIdentity,
    capabilitiesBlock(),
    behaviorRules,
    soul,
    user ? `## 用户档案\n${user}` : "",
    stickerPrompt(options.dataDir, bundleDir),
    genUiPrompt(),
  ]
    .filter(Boolean)
    .join("\n\n")
    .replaceAll("{{USER_NAME}}", userName);
}

export function loadPersonaSystemPrompt(): string {
  const projectRoot = defaultProjectRoot();
  const dataDir = path.resolve(process.env.MAXMA_DATA_DIR ?? process.env.MAXMA_PROJECT_ROOT ?? projectRoot);
  const bundleDir = path.resolve(process.env.MAXMA_BUNDLE_DIR ?? projectRoot);
  return buildPersonaSystemPrompt({ dataDir, bundleDir });
}
