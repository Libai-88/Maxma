#!/usr/bin/env node
/**
 * scripts/check-accent-text.mjs — 「主色只做填充」的回归锁。
 *
 * 为什么需要:2026-12 把藤紫家族的主色换成青柠 #91C53A 之后,主色不再是"能当字看的颜色"
 * ——它在浅纸上当文字只有 1.8:1,当填充配墨字是 8.3:1。整套主题因此分成两个出口:
 * 填充走 `--primary`(按钮、选中底色、指示点),文字走 `--link`(守卫钉死 ≥4.5:1)。
 *
 * 这条锁把分工固定在代码层:任何 `text-primary` / `border-primary` / `ring-primary` /
 * `outline-primary`(以及 CSS 里的 `color: var(--primary)`)都会被拦下——它们要的是
 * 可读性,应该写 `-link`。`text-primary-foreground` 不在此列:那是压在填充上的字。
 *
 * 退出码 0 = 没有把主色当文字用;1 = 命中或读不到文件。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.join(path.resolve(HERE, ".."), "web", "src");

const UTILITY = /\b(?:text|border|ring|outline|decoration|fill|stroke)-primary(?!-foreground)\b/;
const CSS_COLOR = /(?:^|[;{\s])color:\s*var\(--primary\)/;

/** 递归收集要查的文件。 */
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const hits = [];
let scanned = 0;
for (const file of walk(WEB_SRC)) {
  const isCss = file.endsWith(".css");
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  scanned++;
  lines.forEach((line, i) => {
    // 注释行不判:说明文字里出现 token 名是正常的
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
    if (isCss ? CSS_COLOR.test(line) : UTILITY.test(line)) {
      hits.push(`${path.relative(process.cwd(), file)}:${i + 1}: ${trimmed.slice(0, 120)}`);
    }
  });
}

if (hits.length > 0) {
  console.error("✗ 主色被当成文字/线条色用了(应改 -link):");
  for (const h of hits) console.error(`  ${h}`);
  process.exit(1);
}
console.log(`✓ 主色只做填充:${scanned} 个 tsx/css 文件里没有 text/border/ring/outline-primary`);
