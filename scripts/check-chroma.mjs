/**
 * scripts/check-chroma.mjs — 强调色饱和度上限守卫（“颜色不能太鲜艳”的回归锁）。
 *
 * 为什么需要：无紫守卫只拦色相，对比度守卫只拦“看不清”。中间那一格没人守——
 * 一个 S 99% 的荧光橄榄（#8DA101）和 S 84% 的霓虹粉（#F15FB4）都能同时通过
 * 那两道闸门，却在屏幕上刺眼。这条守卫把“太鲜艳”变成可判定的数。
 *
 * 判据：用 **OKLCH chroma**，不用 HSL 饱和度。HSL 的 S 在浅色上会误报——
 * 一枚淡樱粉 #EAB8C0 的 HSL S 是 54%，但 OKLCH chroma 只有 0.058，肉眼是柔和的。
 * chroma 才对应“鲜艳感”。上限 0.12（不含）：五套主题里最饱和的青 #24837B 是
 * 0.086，粉 #F15FB4 是 0.199，一条线正好把两者分开。
 *
 * 只查**强调色**（primary / brand / link / ring / destructive 与同名派生）：
 * 页面底色、纸面、前景是中性或大面积低饱和，不在此列。
 *
 * 退出码 0 = 全部强调色都在上限内；1 = 命中或读不到文件（不让守卫静默空转）。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.join(path.resolve(HERE, ".."), "web", "src");
// 扫全部 CSS，而不是点名两个文件：2026-12-07 加 liquid-glass.css 时发现
// 点名单只覆盖 solid-glass / theme-palettes，night-desk 与新材料层从未被检查过。
// 新文件一律自动纳入，不再需要每加一个样式表就回来改这里。
const FILES = fs
  .readdirSync(WEB_SRC)
  .filter((name) => name.endsWith(".css"))
  .map((name) => path.join(WEB_SRC, name));

const MAX_CHROMA = 0.12; // OKLCH

/** 只查这些“强调色” token；其余（背景、纸、前景）不在此列。 */
const ACCENT_TOKEN = /^--(primary|brand|link|ring|destructive|sidebar-primary|sidebar-ring|code-inline|syn-[a-z]+|status-done|status-interrupted|success|clash)$/;

function srgbToLinear(v) {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** hex → OKLCH chroma。 */
function hexChroma(hex) {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (h.length !== 6) return null;
  const [r, g, b] = [0, 2, 4].map((i) => srgbToLinear(parseInt(h.slice(i, i + 2), 16) / 255));
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const [l_, m_, s_] = [l, m, s].map((v) => Math.cbrt(v));
  const A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  return Math.hypot(A, B);
}

const violations = [];
let scanned = 0;
let checked = 0;

for (const file of FILES) {
  let css;
  try {
    css = fs.readFileSync(file, "utf8");
  } catch (err) {
    console.error(`✗ 读不到 ${file}：${err.message}`);
    process.exit(1);
  }
  scanned++;
  const rel = path.relative(path.resolve(HERE, ".."), file);

  for (const match of css.matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)) {
    const name = match[1];
    if (!ACCENT_TOKEN.test(name)) continue;
    const value = match[2].trim();

    const hex = value.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/);
    if (hex) {
      const chroma = hexChroma(hex[0]);
      if (chroma !== null) {
        checked++;
        if (chroma > MAX_CHROMA) {
          violations.push(`${rel}: ${name} = ${hex[0]} chroma ${chroma.toFixed(3)}（上限 ${MAX_CHROMA}）`);
        }
      }
      continue;
    }

    const oklch = value.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
    if (oklch) {
      const chroma = Number(oklch[2]);
      checked++;
      if (chroma > MAX_CHROMA) {
        violations.push(`${rel}: ${name} = ${value} chroma ${chroma}（上限 ${MAX_CHROMA}）`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`✗ 发现过艳的强调色（OKLCH chroma > ${MAX_CHROMA}）：`);
  for (const line of violations) console.error(`  ${line}`);
  process.exit(1);
}

console.log(`✓ 饱和度守卫通过：${scanned} 个 CSS 文件，${checked} 个强调色 chroma 均 ≤ ${MAX_CHROMA}`);
