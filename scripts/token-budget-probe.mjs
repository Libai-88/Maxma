#!/usr/bin/env bun
/**
 * scripts/token-budget-probe.mjs — 量测常驻上下文体量（由 check-token-budget.mjs 用 bun 运行）。
 *
 * 输出一份纯 JSON：每项数值都是「会随请求发给模型」或「限制注入量」的真实数字，
 * 不依赖本机用户数据（用临时数据目录与只含随包模板的临时 bundle 目录）。
 *
 * 度量口径：
 *   - tool.*          常驻声明给模型的工具（exposure 为 direct/model-only）name+description+parameters JSON 字符数
 *   - tool.deferred.* 按需加载（deferred）的工具体量：只有 tool_search 命中后才进入活动集，同样要受预算约束
 *   - systemPrompt    buildPersonaSystemPrompt 在干净随包人格下的字符数
 *   - injection.*     代码里对注入上下文的硬上限（引用条数/单条文本、批注、行为偏好）
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-token-probe-"));

try {
  const dataDir = path.join(tmp, "data");
  const bundleDir = path.join(tmp, "bundle");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(bundleDir, "config", "personas"), { recursive: true });
  // 只放随包且已入库的人格模板：不读本机 SOUL.md / USER.md，保证跨机器结果一致。
  for (const name of ["MAXMA.md", "AGENTS.md"]) {
    fs.copyFileSync(
      path.join(ROOT, "config", "personas", name),
      path.join(bundleDir, "config", "personas", name),
    );
  }
  fs.copyFileSync(
    path.join(ROOT, "config", "personas", "SOUL.example.md"),
    path.join(bundleDir, "config", "personas", "SOUL.md"),
  );

  // 在导入前指向空数据目录：浏览器/贴纸等条件工具与配置均按「干净首次启动」计算。
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = bundleDir;

  const { buildPiCustomTools } = await import("../bun-sidecar/src/kernel/tools.ts");
  const { buildPersonaSystemPrompt } = await import("../bun-sidecar/src/kernel/persona-prompt.ts");

  const session = { sessionId: "token-probe", sendEvent: async () => {} };
  const tools = buildPiCustomTools(ROOT, [], session, {
    writeRoots: [ROOT],
    cowork: session,
  });

  const toolSize = (tool) =>
    JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }).length;
  const isResident = (tool) =>
    tool.exposure === undefined || tool.exposure === "direct" || tool.exposure === "model-only";
  const residentTools = tools.filter(isResident);
  const deferredTools = tools.filter((tool) => tool.exposure === "deferred");

  let totalChars = 0;
  let maxToolChars = 0;
  let maxToolName = "";
  let maxDescriptionChars = 0;
  let maxDescriptionTool = "";
  for (const tool of residentTools) {
    const size = toolSize(tool);
    const descriptionChars = typeof tool.description === "string" ? tool.description.length : 0;
    totalChars += size;
    if (size > maxToolChars) {
      maxToolChars = size;
      maxToolName = String(tool.name);
    }
    if (descriptionChars > maxDescriptionChars) {
      maxDescriptionChars = descriptionChars;
      maxDescriptionTool = String(tool.name);
    }
  }

  let deferredChars = 0;
  let deferredMaxToolChars = 0;
  let deferredMaxToolName = "";
  for (const tool of deferredTools) {
    const size = toolSize(tool);
    deferredChars += size;
    if (size > deferredMaxToolChars) {
      deferredMaxToolChars = size;
      deferredMaxToolName = String(tool.name);
    }
  }

  const systemPromptChars = buildPersonaSystemPrompt({ dataDir, bundleDir }).length;

  function readNumericConst(file, name) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    const match = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*=\\s*([0-9][0-9_]*)`).exec(source);
    if (!match) throw new Error(`找不到常量 ${name}（${file}）`);
    return Number(match[1].replace(/_/g, ""));
  }

  const metrics = {
    "tool.count": residentTools.length,
    "tool.totalChars": totalChars,
    "tool.maxToolChars": maxToolChars,
    "tool.maxDescriptionChars": maxDescriptionChars,
    "tool.deferredChars": deferredChars,
    "tool.deferredMaxToolChars": deferredMaxToolChars,
    "systemPrompt.chars": systemPromptChars,
    "injection.contextItems": readNumericConst("web/src/context/contextItems.ts", "MAX_CONTEXT_ITEMS"),
    "injection.contextTextChars": readNumericConst("web/src/context/contextItems.ts", "MAX_CONTEXT_TEXT"),
    "injection.annotationCommentChars": readNumericConst("web/src/context/annotations.ts", "MAX_ANNOTATION_COMMENT"),
    "injection.annotationQuoteChars": readNumericConst("web/src/context/annotations.ts", "MAX_ANNOTATION_QUOTE"),
    "injection.evolutionRules": readNumericConst("bun-backend/src/evolution-ledger.ts", "MAX_CONTEXT_RULES"),
    "injection.evolutionContextChars": readNumericConst("bun-backend/src/evolution-ledger.ts", "MAX_CONTEXT_CHARS"),
  };

  process.stdout.write(`${JSON.stringify({
    metrics,
    detail: {
      maxToolName,
      maxDescriptionTool,
      deferredMaxToolName,
      deferredTools: deferredTools.map((tool) => tool.name),
    },
  })}\n`);
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 清理临时目录失败不影响量测结果 */
  }
}
