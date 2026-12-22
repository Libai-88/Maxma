#!/usr/bin/env node
/**
 * scripts/gen-deck-templates.mjs — 把 ppt-master 的手写版式结构稿编译成演示模板 JSON。
 *
 * 源文件在 dev_docs/deck-template-source/<pack>/*.svg（来自 hugohe3/ppt-master，MIT）。
 * 这些 SVG 是人工绘制的版式系统，用 data-pptx-placeholder 标出可编辑槽位、
 * 用 {{TOKEN}} 标出待填文本。本脚本只做结构翻译，不发明任何视觉：
 *   rect   -> shape(rect|roundRect)      line   -> shape(line)
 *   circle -> shape(ellipse)             text   -> text
 *   image  -> image（统一占位图）
 *
 * 颜色在这里被换成语义 token（@background/@surface/@text…），运行时再按主题解析，
 * 所以同一套模板在五套主题下都成立。渐变遮罩、metadata、defs 等不可表达对象跳过。
 *
 * 用法：node scripts/gen-deck-templates.mjs
 */
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = path.join(ROOT, "dev_docs", "deck-template-source");
const OUT_DIR = path.join(ROOT, "web", "src", "lib", "deckTemplates");

const REPO = "hugohe3/ppt-master";
const LICENSE = "MIT";
const SOURCE_ROOT = "skills/ppt-master/templates/layouts";

/** 三套要随包分发的版式系统。 */
const PACKS = [
  {
    id: "report_core",
    name: "报告核心",
    summary: "带页眉页脚与页码的报告版式，适合周报、复盘、评审材料。",
    themeId: "paper",
    dir: "report_core",
    sourcePath: `${SOURCE_ROOT}/report_core`,
  },
  {
    id: "presentation_core",
    name: "演示核心",
    summary: "通用 16:9 版式，覆盖封面、目录、对比、KPI、流程、图表与表格。",
    themeId: "midnight",
    dir: "presentation_core",
    sourcePath: `${SOURCE_ROOT}/presentation_core`,
  },
  {
    id: "presentation_core_43",
    name: "演示核心 4:3",
    summary: "面向投影仪与会议室的 4:3 版式，适合课堂与学术汇报。",
    themeId: "ink",
    dir: "presentation_core_43",
    sourcePath: `${SOURCE_ROOT}/presentation_core_43`,
  },
];

/** 槽位 token 的可读占位文案；缺省用 token 本身。 */
const TOKEN_TEXT = {
  TITLE: "演示标题",
  SUBTITLE: "副标题或一句话说明",
  PAGE_TITLE: "页面标题",
  KEY_MESSAGE: "关键结论",
  CONTENT_AREA: "正文内容",
  BODY_TEXT: "正文内容",
  TOP_CONTENT: "上方内容",
  BOTTOM_CONTENT: "下方内容",
  LEFT_CONTENT: "左侧内容",
  RIGHT_CONTENT: "右侧内容",
  LEFT_TITLE: "左侧标题",
  RIGHT_TITLE: "右侧标题",
  LEFT_CAPTION: "左图说明",
  RIGHT_CAPTION: "右图说明",
  CAPTION: "图注说明",
  FOOTER_NOTE: "页脚说明",
  PAGE_NUM: "1",
  DATE: "2026",
  SOURCE: "资料来源",
  ANNOTATION: "批注说明",
  CLOSING_MESSAGE: "谢谢",
  CONTACT_LINE: "联系方式",
  CHAPTER_NUM: "01",
  CHAPTER_TITLE: "章节标题",
  CHAPTER_DESC: "章节说明",
  X_AXIS: "横轴",
  Y_AXIS: "纵轴",
  BLOCK_1: "区块一",
  BLOCK_2: "区块二",
  BLOCK_3: "区块三",
  CARD_1: "卡片一",
  CARD_2: "卡片二",
  CARD_3: "卡片三",
  ITEM_1: "要点一",
  ITEM_2: "要点二",
  ITEM_3: "要点三",
  ITEM_4: "要点四",
  ITEM_5: "要点五",
  KPI_1: "指标一",
  KPI_2: "指标二",
  KPI_3: "指标三",
  KPI_4: "指标四",
  STEP_1: "步骤一",
  STEP_2: "步骤二",
  STEP_3: "步骤三",
  STEP_4: "步骤四",
  QUADRANT_1: "象限一",
  QUADRANT_2: "象限二",
  QUADRANT_3: "象限三",
  QUADRANT_4: "象限四",
};

/** 页面版式名 -> 中文标签。 */
const PAGE_LABEL = {
  cover: "封面",
  title_slide: "封面",
  title_content: "标题与正文",
  title_only: "仅标题",
  section_header: "章节页",
  section_divider: "章节页",
  two_content: "双栏正文",
  comparison: "对比",
  content_caption: "正文与图注",
  picture_caption: "图片与图注",
  hero_statement: "主视觉宣言",
  editorial_split: "图文分栏",
  three_card: "三卡",
  kpi_dashboard: "指标看板",
  kpi_row: "指标行",
  kpi_grid: "指标网格",
  process_timeline: "流程时间轴",
  data_story: "数据叙事",
  title_picture: "标题与图片",
  two_picture_caption: "双图与图注",
  screenshot_focus: "截图聚焦",
  chart_insight: "图表洞察",
  table_summary: "表格汇总",
  agenda: "目录",
  three_block: "三区块",
  matrix_2x2: "四象限",
  appendix: "附录",
  closing: "结尾",
  blank: "空白",
  stacked_split: "上下分栏",
};

/** 版式 -> 页面角色，供模板画廊分组。 */
const PAGE_ROLE = {
  cover: "cover",
  title_slide: "cover",
  section_header: "section",
  section_divider: "section",
  agenda: "section",
  closing: "closing",
  blank: "blank",
  kpi_dashboard: "data",
  kpi_row: "data",
  kpi_grid: "data",
  chart_insight: "data",
  data_story: "data",
  table_summary: "data",
  matrix_2x2: "data",
  process_timeline: "content",
  picture_caption: "image",
  title_picture: "image",
  two_picture_caption: "image",
  screenshot_focus: "image",
  hero_statement: "image",
  editorial_split: "image",
};

/** 图片槽占位图：浅灰底 + 相框轮廓，任何主题下都不抢戏。 */
const IMAGE_PLACEHOLDER = (() => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450">`
    + `<rect width="800" height="450" fill="#EEF2F6"/>`
    + `<g fill="none" stroke="#CBD5E1" stroke-width="6" stroke-linejoin="round">`
    + `<rect x="316" y="168" width="168" height="118" rx="10"/>`
    + `<path d="M316 250l44-44 42 42 32-32 50 50"/></g>`
    + `<circle cx="382" cy="204" r="13" fill="#CBD5E1"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
})();

/** 按用途分类的色值 -> 语义 token。 */
const FILL_TOKENS = {
  "#0F172A": "@inverse",
  "#1E293B": "@inverse",
  "#334155": "@inverseSoft",
  "#FFFFFF": "@surface",
  "#F8FAFC": "@surfaceAlt",
  "#F4F6F8": "@surfaceAlt",
  "#EEF2F6": "@imageSlot",
  "#E2E8F0": "@border",
  "#D6DCE3": "@border",
  "#CBD5E1": "@borderStrong",
  "#94A3B8": "@muted",
  "#64748B": "@muted",
};

const TEXT_TOKENS = {
  "#FFFFFF": "@inverseText",
  "#F8FAFC": "@inverseText",
  "#E2E8F0": "@inverseSoftText",
  "#CBD5E1": "@inverseSoftText",
  "#94A3B8": "@muted",
  "#64748B": "@muted",
  "#475569": "@textSoft",
  "#334155": "@text",
  "#1E293B": "@text",
  "#111111": "@text",
};

function attr(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return match ? match[1] : "";
}

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function xmlText(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function tokenColor(hex, table, fallback) {
  const key = String(hex || "").trim().toUpperCase();
  if (!key || key === "NONE" || key === "TRANSPARENT") return "transparent";
  return table[key] || fallback || "transparent";
}

/** 把 {{TOKEN}} 换成可读占位文案；未登记的 token 直接去掉花括号。 */
function fillTokens(text) {
  return text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_all, token) => TOKEN_TEXT[token] || token);
}

function round(value) {
  return Math.round(value * 100) / 100;
}

/** 收集 <defs>…</defs> 覆盖的字符区间，避免把渐变 stop 当成可见元素。 */
function defsRanges(xml) {
  const ranges = [];
  for (const match of xml.matchAll(/<defs\b[\s\S]*?<\/defs>/g)) {
    ranges.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
  }
  return ranges;
}

function insideRanges(index, ranges) {
  return ranges.some(([start, end]) => index >= start && index < end);
}

function parseSvg(xml, scale) {
  const viewBox = /viewBox="([^"]+)"/.exec(xml);
  const box = viewBox ? viewBox[1].trim().split(/[\s,]+/).map(Number) : [0, 0, 1280, 720];
  const canvasWidth = Number.isFinite(box[2]) && box[2] > 0 ? box[2] : 1280;
  const canvasHeight = Number.isFinite(box[3]) && box[3] > 0 ? box[3] : 720;
  const layout = attr(/data-pptx-layout="[^"]*"/.exec(xml)?.[0] ?? "", "data-pptx-layout");
  const layoutName = attr(/data-pptx-layout-name="[^"]*"/.exec(xml)?.[0] ?? "", "data-pptx-layout-name");
  const defs = defsRanges(xml);

  // 背景：id="master-background" 的 rect 抬升为整页底色，不重复成元素。
  let background = "@background";
  const bgMatch = /<rect\b[^>]*id="master-background"[^>]*>/.exec(xml);
  if (bgMatch) {
    background = tokenColor(attr(bgMatch[0], "fill"), FILL_TOKENS, "@background");
    if (background === "@inverse") background = "@inverse";
  }

  // 槽位边界：<g data-pptx-bounds="x y w h"> 包住的 <text>/<image> 用它定位，
  // 因为 SVG 的 x/y 是基线锚点，直接拿来当元素左上角会整体上浮。
  const slots = [];
  for (const match of xml.matchAll(/<g\b[^>]*data-pptx-bounds="([^"]+)"[^>]*>([\s\S]*?)<\/g>/g)) {
    const bounds = match[1].trim().split(/[\s,]+/).map(Number);
    if (bounds.length !== 4 || bounds.some((value) => !Number.isFinite(value))) continue;
    const start = match.index ?? 0;
    slots.push({
      start,
      end: start + match[0].length,
      placeholder: attr(match[0].slice(0, match[0].indexOf(">") + 1), "data-pptx-placeholder"),
      bounds: { x: bounds[0], y: bounds[1], width: bounds[2], height: bounds[3] },
    });
  }
  const slotAt = (index) => slots.find((slot) => index >= slot.start && index < slot.end) || null;

  const elements = [];

  // rect：装饰底板、卡片、分隔线、色块。
  for (const match of xml.matchAll(/<rect\b[^>]*>/g)) {
    const tag = match[0];
    if (insideRanges(match.index ?? 0, defs)) continue;
    if (attr(tag, "id") === "master-background") continue;
    const fillRaw = attr(tag, "fill");
    if (fillRaw.startsWith("url(")) continue; // 渐变遮罩：DeckElement 无渐变表达能力
    const width = num(attr(tag, "width"));
    const height = num(attr(tag, "height"));
    if (width <= 0 || height <= 0) continue;
    const radius = num(attr(tag, "rx"));
    const stroke = attr(tag, "stroke");
    const strokeWidth = num(attr(tag, "stroke-width"));
    elements.push({
      type: "shape",
      role: "decoration",
      shape: radius > 0 ? "roundRect" : "rect",
      x: round(num(attr(tag, "x")) * scale),
      y: round(num(attr(tag, "y")) * scale),
      width: round(width * scale),
      height: round(height * scale),
      ...(radius > 0 ? { radius: round(radius * scale) } : {}),
      fill: tokenColor(fillRaw, FILL_TOKENS, "@surfaceAlt"),
      stroke: stroke && stroke !== "none" ? tokenColor(stroke, FILL_TOKENS, "@border") : "transparent",
      strokeWidth: strokeWidth > 0 ? round(strokeWidth * scale) : 0,
    });
  }

  // line：页眉/页脚分隔线。
  for (const match of xml.matchAll(/<line\b[^>]*>/g)) {
    const tag = match[0];
    if (insideRanges(match.index ?? 0, defs)) continue;
    const x1 = num(attr(tag, "x1"));
    const y1 = num(attr(tag, "y1"));
    const x2 = num(attr(tag, "x2"));
    const y2 = num(attr(tag, "y2"));
    const stroke = attr(tag, "stroke");
    elements.push({
      type: "shape",
      role: "decoration",
      shape: "line",
      x: round(Math.min(x1, x2) * scale),
      y: round(Math.min(y1, y2) * scale),
      width: round(Math.max(1, Math.abs(x2 - x1)) * scale),
      height: round(Math.max(1, Math.abs(y2 - y1)) * scale),
      fill: "transparent",
      stroke: tokenColor(stroke, FILL_TOKENS, "@border"),
      strokeWidth: Math.max(1, round(num(attr(tag, "stroke-width"), 1) * scale)),
    });
  }

  // circle：浏览器窗口圆点、状态点。
  for (const match of xml.matchAll(/<circle\b[^>]*>/g)) {
    const tag = match[0];
    if (insideRanges(match.index ?? 0, defs)) continue;
    const r = num(attr(tag, "r"));
    if (r <= 0) continue;
    elements.push({
      type: "shape",
      role: "decoration",
      shape: "ellipse",
      x: round((num(attr(tag, "cx")) - r) * scale),
      y: round((num(attr(tag, "cy")) - r) * scale),
      width: round(r * 2 * scale),
      height: round(r * 2 * scale),
      fill: tokenColor(attr(tag, "fill"), FILL_TOKENS, "@borderStrong"),
      stroke: "transparent",
      strokeWidth: 0,
    });
  }

  // image：图片槽统一换成占位图，用户选中后直接换 src。
  for (const match of xml.matchAll(/<image\b[^>]*>/g)) {
    const tag = match[0];
    if (insideRanges(match.index ?? 0, defs)) continue;
    const slot = slotAt(match.index ?? 0);
    const raw = slot ? slot.bounds : {
      x: num(attr(tag, "x")),
      y: num(attr(tag, "y")),
      width: num(attr(tag, "width")),
      height: num(attr(tag, "height")),
    };
    if (raw.width <= 0 || raw.height <= 0) continue;
    elements.push({
      type: "image",
      role: "picture",
      name: "图片占位",
      x: round(raw.x * scale),
      y: round(raw.y * scale),
      width: round(raw.width * scale),
      height: round(raw.height * scale),
      src: IMAGE_PLACEHOLDER,
      alt: "图片占位",
      fit: "cover",
    });
  }

  // text：位置取外层槽位的 bounds，字号按画布缩放。
  for (const match of xml.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    if (insideRanges(match.index ?? 0, defs)) continue;
    const content = fillTokens(xmlText(match[1] ?? "")).trim();
    if (!content) continue;
    const slot = slotAt(match.index ?? 0);
    const fontSize = Math.max(8, round(num(attr(tag, "font-size"), 22) * scale));
    const anchor = attr(tag, "text-anchor");
    const align = anchor === "middle" ? "center" : anchor === "end" ? "right" : "left";
    const box = slot ? slot.bounds : {
      x: num(attr(tag, "x")),
      y: num(attr(tag, "y")) - num(attr(tag, "font-size"), 22),
      width: canvasWidth - num(attr(tag, "x")),
      height: num(attr(tag, "font-size"), 22) * 2,
    };
    if (box.width <= 0 || box.height <= 0) continue;
    const weight = num(attr(tag, "font-weight"), 400);
    const placeholder = slot ? slot.placeholder : "";
    const role = placeholder === "title"
      ? "title"
      : placeholder === "subtitle" ? "subtitle"
        : placeholder === "body" || placeholder === "object" ? "body"
          : placeholder === "footer" ? "footer"
            : placeholder === "slide-number" ? "pagenum"
              : placeholder === "date" ? "date" : "text";
    // 单行槽位垂直居中更接近原稿的基线摆放；多行槽位从顶部起排。
    const valign = box.height <= fontSize * 2.2 ? "middle" : "top";
    elements.push({
      type: "text",
      role,
      name: content.slice(0, 24),
      x: round(box.x * scale),
      y: round(box.y * scale),
      width: round(box.width * scale),
      height: round(box.height * scale),
      text: content,
      fontSize,
      fontWeight: weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400,
      fontFamily: "sans",
      color: tokenColor(attr(tag, "fill"), TEXT_TOKENS, "@text"),
      align,
      valign,
      lineHeight: 1.3,
      letterSpacing: 0,
    });
  }

  return {
    layout,
    name: PAGE_LABEL[layout] || layoutName || layout,
    role: PAGE_ROLE[layout] || "content",
    background,
    elements,
  };
}

function main() {
  if (!existsSync(SRC_DIR)) {
    console.error(`找不到模板源目录：${SRC_DIR}`);
    process.exit(1);
  }
  mkdirSync(OUT_DIR, { recursive: true });

  const manifest = [];
  for (const pack of PACKS) {
    const dir = path.join(SRC_DIR, pack.dir);
    if (!existsSync(dir)) {
      console.error(`跳过 ${pack.id}：缺少 ${dir}`);
      continue;
    }
    const files = readdirSync(dir).filter((name) => name.endsWith(".svg")).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const pages = [];
    for (const file of files) {
      const xml = readFileSync(path.join(dir, file), "utf8");
      const viewBox = /viewBox="([^"]+)"/.exec(xml);
      const box = viewBox ? viewBox[1].trim().split(/[\s,]+/).map(Number) : [0, 0, 1280, 720];
      const canvasWidth = box[2] || 1280;
      // 4:3 源稿是 1024×768，Deck 的 4:3 舞台是 1280×960，按宽度统一缩放到 1280。
      const scale = 1280 / canvasWidth;
      const page = parseSvg(xml, scale);
      // 空白版式是有意留白（layout=blank），照样收录；只有解析不出任何结构时才丢弃。
      if (page.elements.length === 0 && page.layout !== "blank") continue;
      pages.push({ ...page, source: file });
    }
    const data = {
      id: pack.id,
      name: pack.name,
      summary: pack.summary,
      aspect: pack.aspect || (pack.id.endsWith("_43") ? "4:3" : "16:9"),
      themeId: pack.themeId,
      source: { repo: REPO, license: LICENSE, path: pack.sourcePath },
      pages,
    };
    writeFileSync(path.join(OUT_DIR, `${pack.id}.json`), `${JSON.stringify(data)}\n`, "utf8");
    manifest.push({
      id: pack.id,
      name: pack.name,
      summary: pack.summary,
      aspect: data.aspect,
      themeId: pack.themeId,
      pageCount: pages.length,
      pages: pages.map((page, index) => ({ index, layout: page.layout, name: page.name, role: page.role })),
    });
  }

  // 后端只读清单：Agent 侧据此决定要不要用模板建演示，不必解析整份模板 JSON。
  const manifestPath = path.join(ROOT, "bun-sidecar", "src", "tools", "deck-templates.json");
  writeFileSync(manifestPath, `${JSON.stringify({ source: REPO, license: LICENSE, packs: manifest }, null, 2)}\n`, "utf8");

  console.log(manifest.map((item) => `${item.id.padEnd(24)} ${String(item.pageCount).padStart(3)} 页`).join("\n"));
}

main();
