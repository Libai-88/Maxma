/**
 * scripts/verify-ui-visual.mjs — 关键页面截图存证（真实 Electron 窗口验收）。
 *
 * 启动真实后端与 Electron 窗口，按 PAGES 清单逐页截图，并输出尺寸、平均亮度、
 * 落点路由与 console error 检查结果。chat-session 通过本地假模型灌入真实轮次，
 * chat-empty 指向独立的空会话；宽屏与 960×720 窄窗各跑一趟。
 *
 * 用法：
 *   bun scripts/verify-ui-visual.mjs                    # 写到 artifacts/visual/<今天>/
 *   bun scripts/verify-ui-visual.mjs --update-baseline  # 覆盖 artifacts/visual/baseline/
 *   VISUAL_SEED=0 bun scripts/verify-ui-visual.mjs      # 不灌会话
 *
 * 输出目录已被 .gitignore 忽略。退出码 0 = 所有页面都截到了图，且没有高等级 console error。
 * 新增页面只需要在 PAGES 里加一行 `{ name, path }`，通用检查会自动覆盖。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn } from "node:child_process";
import { requireBun } from "./_bun-bin.mjs";

const REPO = path.resolve(import.meta.dir, "..");
const BACKEND_PORT = Number(process.env.BACKEND_PORT ?? 8133);
const STUB_PORT = Number(process.env.VISUAL_STUB_PORT ?? 8135);
const PROVIDER_ID = "visual-stub";
const MODEL_ID = "visual-stub-model";
const base = process.env.BASE ?? `http://127.0.0.1:${BACKEND_PORT}`;

/** 灌会话后给会话起的名字：页头标题应当**就是**它（以前只认 const_name，恒显示 id）。 */
const SEED_NAME = "排版与空态的收口";

/**
 * 截完图之后跑的一段交互（不影响基线图）：打开「更多会话操作」→ 在「会话名称」里
 * 输入新名字 → 点保存 → 读回页头标题。以前会话名的 PUT 路由存在、前端没有入口，
 * 光看截图看不出这条链路通不通，所以用一次真实的点按来验收。
 */
const RENAME_PROBE = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
const currentTitle = () => {
  const heading = (document.querySelector('header h1')?.textContent ?? '').trim();
  if (heading) return heading;
  const tab = document.querySelector('[aria-label="并行会话"] [role="tab"][aria-selected="true"]');
  return (tab?.getAttribute('title') || tab?.textContent || '').trim();
};

// 一、会话抽屉的键盘路径：打开 → 搜一个会话名 → 读「匹配 N / 共 M」 → 回车打开并收起。
//    只验鼠标点击证明不了「不用鼠标」这条路。
let drawer = { ok: false, why: 'skipped' };
const opener = document.querySelector('button[aria-label="会话列表"]');
if (!opener) drawer = { ok: false, why: 'no-drawer-button' };
else {
  opener.click();
  await sleep(500);
  const panel = document.querySelector('div[aria-label="会话列表"]');
  const search = panel?.querySelector('input[aria-label="搜索会话"]');
  // 打开抽屉就该能直接按 ↑↓：光标要已经在搜索框里，而不是等人先用鼠标点一下。
  const focusedOnOpen = !!search && document.activeElement === search;
  if (!panel || !search) drawer = { ok: false, why: 'drawer-not-open' };
  else {
    setter.call(search, ${JSON.stringify(SEED_NAME)});
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(400);
    const countText = (panel.textContent || '').match(/匹配\\s*(\\d+)\\s*\\/\\s*已加载\\s*(\\d+)/);
    const matched = countText ? Number(countText[1]) : -1;
    const total = countText ? Number(countText[2]) : -1;
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(900);
    const stillOpen = !!document.querySelector('div[aria-label="会话列表"]');
    drawer = { ok: matched === 1 && total >= 2 && !stillOpen && focusedOnOpen, matched, total, stillOpen, focusedOnOpen };
  }
}

// 二、重命名：打开「更多会话操作」→ 在「会话名称」里输入新名字 → 点保存 → 读回页头标题。
const open = document.querySelector('[aria-label="更多会话操作"]');
if (!open) return { ok: false, why: 'no-more-button', drawer };
open.click();
await sleep(600);
const nameInput = document.querySelector('#session-name-input');
if (!nameInput) return { ok: false, why: 'no-name-input', drawer };
const before = currentTitle();
setter.call(nameInput, '重命名自检');
nameInput.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(300);
const save = Array.from(document.querySelectorAll('[role="menu"] button')).find((b) => (b.textContent ?? '').trim() === '保存');
if (!save) return { ok: false, why: 'no-save-button', before, drawer };
save.click();
await sleep(1500);
const after = currentTitle();

// 三、输入框的斜杠菜单：以前候选只会跟着鼠标高亮，方向键在输入框里什么都不做。
//    打一个斜杠 → ↑↓ 应当真的移动选中项 → Esc 收起菜单但保留已经打下的字。
const ta = document.querySelector('#composer-textarea');
let composerMenu = { ok: false, why: 'no-textarea' };
if (ta) {
  // textarea 的 value setter 在 HTMLTextAreaElement 上，拿 input 那个会报 Illegal invocation。
  const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  const setV = (v) => { taSetter.call(ta, v); ta.dispatchEvent(new Event('input', { bubbles: true })); };
  setV('/');
  await sleep(600);
  const list = document.getElementById('composer-slash-list');
  const firstId = ta.getAttribute('aria-activedescendant');
  const count = list ? list.querySelectorAll('[role="option"]').length : -1;
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await sleep(150);
  const oneDown = ta.getAttribute('aria-activedescendant');
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await sleep(150);
  const twoDown = ta.getAttribute('aria-activedescendant');
  const selectedNow = document.getElementById(twoDown ?? '')?.getAttribute('aria-selected');
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(300);
  const closed = !document.getElementById('composer-slash-list');
  const textKept = ta.value;
  setV('');
  composerMenu = {
    ok: count > 2 && firstId === 'composer-slash-0' && oneDown === 'composer-slash-1'
      && twoDown === 'composer-slash-2' && selectedNow === 'true' && closed && textKept === '/',
    count, firstId, oneDown, twoDown, selectedNow, closed, textKept,
  };
}

// 四、删掉当前会话，标签栏里属于它的那一条也得消失。
//    以前 deleteSession 只动会话列表，标签栏只认 id，删完那条还挂着；点上去只会得到一块空白。
//    这里用刚改过名的会话，名字唯一，不会误点到同名的空会话。
const tabBar = document.querySelector('[aria-label="并行会话"]');
let deadTab = { ok: false, why: 'no-tabbar' };
if (tabBar) {
  const titlesOf = () => Array.from(tabBar.querySelectorAll('[role="tab"]')).map((t) => (t.textContent ?? '').trim());
  const before = titlesOf();
  document.querySelector('button[aria-label="会话列表"]')?.click();
  await sleep(700);
  const del = document.querySelector('[aria-label="删除会话 重命名自检"]');
  if (!del) deadTab = { ok: false, why: 'no-delete-button', before };
  else {
    del.click();
    await sleep(700);
    const confirm = Array.from(document.querySelectorAll('[role="alertdialog"] button')).find(
      (b) => (b.textContent ?? '').trim() === '删除',
    );
    confirm?.click();
    await sleep(2200);
    const after = titlesOf();
    deadTab = { ok: before.includes('重命名自检') && !after.includes('重命名自检') && after.length >= 1, before, after };
  }
}

return { ok: after === '重命名自检', before, after, draft: nameInput.value, drawer, composerMenu, deadTab };
`;

/**
 * 扩展页的 MCP 表单：表单是从 `ExtensionView.tsx` 搬到 `McpFormPanel.tsx` 的，
 * 纯搬家最容易出的错是「页面还在、按钮点开是空的」，或者搬完把 stdio / HTTP
 * 两套字段的条件渲染弄丢一半。所以真点一次：读字段名、切连接方式、再退回去。
 */
const EXTENSIONS_FORM_PROBE = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const byText = (tag, text) => Array.from(document.querySelectorAll(tag)).find((n) => (n.textContent ?? '').trim() === text);
const labelTexts = () => Array.from(document.querySelectorAll('label')).map((n) => (n.textContent ?? '').trim());
const has = (list, needle) => list.some((t) => t.includes(needle));
// 页面上有「工具 / Skills / MCP 服务 / 用户扩展」四个分栏，表单在「MCP 服务」里。
const mcpTab = Array.from(document.querySelectorAll('[role="tab"], button')).find((n) => (n.textContent ?? '').trim() === 'MCP 服务');
if (!mcpTab) return { ok: false, why: 'no-mcp-tab' };
mcpTab.click();
await sleep(500);
const add = Array.from(document.querySelectorAll('button')).find((n) => (n.textContent ?? '').includes('添加 MCP'));
if (!add) return { ok: false, why: 'no-add-button', buttons: Array.from(document.querySelectorAll('button')).map((n) => (n.textContent ?? '').trim()).slice(0, 30) };
add.click();
await sleep(400);
const labelsStdio = labelTexts();
const stdio = has(labelsStdio, '服务器 ID') && has(labelsStdio, '连接方式') && has(labelsStdio, '命令') && has(labelsStdio, '参数（每行一个）') && has(labelsStdio, '环境变量（每行 KEY=VALUE）');
const select = document.querySelector('select');
const options = select ? select.options.length : 0;
if (select) {
  const setSelect = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setSelect.call(select, 'streamable_http');
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(300);
}
const labelsHttp = labelTexts();
const http = has(labelsHttp, 'URL') && has(labelsHttp, '超时（毫秒，可选）') && has(labelsHttp, '请求头（每行 KEY=VALUE）') && has(labelsHttp, 'TLS 证书') && !has(labelsHttp, '命令');
const stdioGone = !has(labelsHttp, '命令');
const save = byText('button', '创建服务器');
const back = byText('button', '返回列表');
if (back) back.click();
await sleep(400);
const closed = !has(labelTexts(), '服务器 ID') && !!byText('button', '添加 MCP 服务器');
return {
  ok: stdio && options === 2 && http && stdioGone && !!save && closed,
  stdio,
  options,
  http,
  stdioGone,
  hasSave: !!save,
  closed,
};
`;

/**
 * 窄窗（960 宽）下的输入区键盘路径。
 *
 * 宽屏那趟的 RENAME_PROBE 会改名、会删会话，跑在窄窗上会把后面宽屏那趟的会话毁掉；
 * 所以窄窗单独一支只读的：抽屉开合、`/` 菜单、`@` 菜单。顺带补上一个一直没验过的
 * 入口——`@` 菜单的方向键与 Tab 采用（批次二只验了 `/`）。
 */
const NARROW_CHAT_PROBE = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setTextarea = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const box = document.querySelector('textarea') || document.querySelector('[role="textbox"]');
if (!box) return { ok: false, why: 'no-composer' };

// 1) 会话抽屉：打开即聚焦搜索框；Esc 是两级——先清搜索词，词空了才收起。
//    抽屉不是 role=dialog（它是布局里的侧栏面板，div[aria-label="会话列表"]）；
//    注意侧栏那个「打开抽屉」的按钮用同一个 aria-label，选择器必须带 div/button 前缀。
const drawerBtn = document.querySelector('button[aria-label="会话列表"]');
let drawer = { ok: false, why: 'no-drawer-button' };
if (drawerBtn) {
  drawerBtn.click();
  await sleep(600);
  const panel = document.querySelector('div[aria-label="会话列表"]');
  const search = panel?.querySelector('input[aria-label="搜索会话"]');
  const opened = !!panel;
  const focused = !!search && document.activeElement === search;
  let firstEsc = { keptOpen: false, cleared: false };
  let closedByEsc = false;
  if (search) {
    const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setInput.call(search, '重命名');
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(300);
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
    firstEsc = {
      keptOpen: !!document.querySelector('div[aria-label="会话列表"]'),
      cleared: (document.querySelector('input[aria-label="搜索会话"]')?.value ?? 'x') === '',
    };
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(500);
    closedByEsc = !document.querySelector('div[aria-label="会话列表"]');
  }
  if (document.querySelector('div[aria-label="会话列表"]')) {
    document.querySelector('button[aria-label="关闭会话列表"]')?.click();
    await sleep(600);
  }
  const closed = !document.querySelector('div[aria-label="会话列表"]');
  drawer = { ok: opened && focused && firstEsc.keptOpen && firstEsc.cleared && closedByEsc, opened, focused, firstEsc, closedByEsc, closed };
}

// 2) 斜杠菜单：↑↓ 移动选中项，Esc 收起但字还在
box.focus();
setTextarea(box, '/');
await sleep(450);
const slashOptions = Array.from(document.querySelectorAll('#composer-slash-list [role="option"]'));
const slashId = () => box.getAttribute('aria-activedescendant');
const slash0 = slashId();
box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
await sleep(120);
box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
await sleep(120);
const slash2 = slashId();
const slashSelected = (document.getElementById(slash2 ?? '')?.getAttribute('aria-selected')) === 'true';
box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await sleep(300);
const slash = {
  ok: slashOptions.length > 2 && slash0 === 'composer-slash-0' && slash2 === 'composer-slash-2' && slashSelected && !document.querySelector('#composer-slash-list') && box.value === '/',
  count: slashOptions.length,
  slash0,
  slash2,
  slashSelected,
  text: box.value,
};

// 3) @ 菜单：↑↓ 走到第二项，Tab 采用（把工具名写进输入框）
setTextarea(box, '');
await sleep(150);
setTextarea(box, '@');
await sleep(900);
const atOptions = Array.from(document.querySelectorAll('#composer-at-list [role="option"]'));
let at = { ok: false, why: 'no-at-menu', count: atOptions.length };
if (atOptions.length > 1) {
  const at0 = box.getAttribute('aria-activedescendant');
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await sleep(150);
  const at1 = box.getAttribute('aria-activedescendant');
  const label = (document.getElementById(at1 ?? '')?.textContent ?? '').trim();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  await sleep(350);
  at = {
    // 采用后是「@工具名 + 一个空格」：@ 是提及语法本身，不能被吃掉。
    ok: at0 === 'composer-at-0' && at1 === 'composer-at-1' && !document.querySelector('#composer-at-list') && box.value.trim().startsWith('@') && box.value.trim().length > 1 && box.value.endsWith(' '),
    count: atOptions.length,
    at0,
    at1,
    label: label.slice(0, 24),
    adopted: box.value.trim().slice(0, 24),
  };
}
setTextarea(box, '');
return { ok: drawer.ok && slash.ok && at.ok, drawer, slash, at };
`;

/**
 * 空会话自检：在**已经是空会话**的界面上连点「+ 新会话」、再按 Ctrl+N，
 * 标签数量都不应增加，且提示只应出现一条（同一句话不再叠两条）。
 * 以前这里会并排堆出好几个同名标签，Ctrl+N 更是完全绕过「空着就复用」；
 * 单测只覆盖了纯函数，入口是否真的接上、提示会不会重复，只有真按一次才知道。
 */
const EMPTY_TAB_PROBE = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bar = document.querySelector('[aria-label="并行会话"]');
if (!bar) return { ok: false, why: 'no-tabbar' };
const tabsBefore = bar.querySelectorAll('[role="tab"]').length;
const plus = bar.closest('header')?.querySelector('button[aria-label="新建会话"]');
if (!plus) return { ok: false, why: 'no-new-session-button', tabsBefore };
plus.click();
await sleep(250);
window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }));
await sleep(450);
plus.click();
await sleep(900);
const tabsAfter = bar.querySelectorAll('[role="tab"]').length;
const toasts = Array.from(document.querySelectorAll('[data-sonner-toast]')).map((n) => (n.innerText || '').trim());
const hintCount = toasts.filter((t) => /还没开始/.test(t)).length;
return {
  ok: tabsBefore === tabsAfter && hintCount === 1,
  tabsBefore,
  tabsAfter,
  hintCount,
  toasts,
};
`;

/**
 * 命令面板的「最近使用」：打开面板 → 搜「运行指标」→ 回车执行 → 再打开面板，
 * 第一组必须是「最近使用」，且第一条就是刚执行的命令。纯函数单测管不到
 * 「执行完有没有记账」和「重开面板有没有读回来」这两步。
 */
const PALETTE_RECENTS_PROBE = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const openPalette = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
// 先把焦点放到一个已知元素上：等一下要验「关掉面板，焦点回得来」。
const origin = document.querySelector('main');
origin?.focus();
openPalette();
await sleep(700);
const input = document.querySelector('[aria-label="搜索页面或操作"]');
if (!input) return { ok: false, why: 'no-palette' };
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
setter.call(input, '运行指标');
input.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(400);
input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
await sleep(1500);
openPalette();
await sleep(800);
const groups = Array.from(document.querySelectorAll('#global-command-list [role="group"]')).map((g) => g.getAttribute('aria-label'));
const first = (document.querySelector('#global-command-list [role="option"]')?.textContent ?? '').trim();

// 键盘闭环：读屏要能念出当前选中的是哪条（aria-activedescendant），
// Tab 不能把焦点漏到面板后面的页面上，Esc 之后光标要回到按 Ctrl+K 之前的位置。
// 注意：执行一次命令后旧面板已卸载，必须重新取节点——对着脱离文档的 input 派发事件等于没按。
const kbInput = document.querySelector('[aria-label="搜索页面或操作"]');
if (!kbInput) return { ok: false, why: 'palette-not-reopened', groups, first };
const idAt = () => kbInput.getAttribute('aria-activedescendant');
const focusInside = () => document.activeElement === kbInput;
const startId = idAt();
const startFocused = focusInside();
kbInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
await sleep(150);
const afterDown = idAt();
kbInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
await sleep(150);
const afterTab = idAt();
let escaped = false;
for (let i = 0; i < 12; i++) {
  kbInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  await sleep(40);
  if (!focusInside()) { escaped = true; break; }
}
const selectedText = (document.getElementById(idAt() ?? '')?.textContent ?? '').trim();
kbInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await sleep(400);
const focusBack = document.activeElement === origin;
const paletteGone = !document.querySelector('[aria-label="搜索页面或操作"]');
return {
  ok: groups[0] === '最近使用' && first.includes('运行指标'),
  groups,
  first,
  keyboard: {
    ok: startFocused && !!startId && startId !== afterDown && afterDown !== afterTab && !escaped && focusBack && paletteGone,
    startId,
    afterDown,
    afterTab,
    startFocused,
    escaped,
    selectedText,
    focusBack,
    paletteGone,
  },
};
`;

const updateBaseline = process.argv.includes("--update-baseline");
const stamp = new Date().toISOString().slice(0, 10);
const outDir = updateBaseline
  ? path.join(REPO, "artifacts", "visual", "baseline")
  : path.join(REPO, "artifacts", "visual", stamp);

/**
 * 六个页面：空对话、有会话的对话、指标、设置、扩展、外观。
 *
 * `session` 决定驱动在截这一页前怎么处理 localStorage 的会话键：
 * - `true`  = 指向灌好消息的会话（DRIVE_SESSION_ID）；
 * - `"empty"` = 指向一个**刚建的空会话**。不能只删键——会话 store 在没有本地记录时
 *   会"默认续上最近一次对话"（`stores/session.ts` initIfNeeded），删键反而拿到有消息的那条，
 *   两张图就又是一样的。
 */
const PAGES = process.env.VISUAL_PAGES
  ? JSON.parse(process.env.VISUAL_PAGES)
  : [
    { name: "chat-empty", path: "/", session: "empty", probeAfter: EMPTY_TAB_PROBE },
    { name: "chat-session", path: "/", session: true, probeAfter: RENAME_PROBE },
    { name: "metrics", path: "/metrics", probeAfter: PALETTE_RECENTS_PROBE },
    { name: "settings", path: "/settings" },
    { name: "extensions", path: "/extensions", probeAfter: EXTENSIONS_FORM_PROBE },
    { name: "appearance", path: "/appearance" },
    // 2026-12-10：此前只截 6 页，其余 18 个页面从未在真机上跑过——Cowork、
    // 记忆、提供商、插件这些"主力页"改坏了没人知道。下面补齐，每页只做同一套
    // 通用检查（落点路由 / 宽高比 / 平均亮度 / 高等级 console error），不写
    // 页面专属探针：先保证"打得开、不是白屏、不报错"，再谈细节。
    //
    // 需要会话的页带 session: true，复用一个已灌入内容的会话。
    { name: "cowork", path: "/cowork" },
    { name: "memory", path: "/memory" },
    { name: "evolution", path: "/evolution" },
    { name: "news", path: "/news" },
    { name: "help", path: "/help" },
    { name: "providers", path: "/providers" },
    { name: "soul", path: "/soul" },
    { name: "user", path: "/user" },
    { name: "maxma-blocker", path: "/maxma-blocker" },
    { name: "privacy", path: "/privacy" },
    { name: "plugins", path: "/plugins" },
    { name: "capabilities", path: "/capabilities" },
    { name: "activity", path: "/activity" },
    { name: "collab", path: "/collab", session: true },
    { name: "rules", path: "/rules" },
  ];

/**
 * 截图用的三个回合：问题与回答都写成人话，并带 Markdown 结构（标题/列表/行内代码），
 * 这样"有会话的对话页"才真的看得出排版：气泡、执行步骤、回答卡与代码行。
 */
const SEED_ROUNDS = [
  {
    ask: "帮我看下指标页的空态，现在只有一行「无数据」，太光了",
    reply: [
      "「无数据」这三个字承担不了空态——它只说明**这里空**，没说**为什么空**、**能做什么**。",
      "",
      "拆成三句话就够：",
      "",
      "1. 说清对象：这片区域统计的是 `HTTP 请求`，还是 `工具调用`；",
      "2. 说清原因：还没开始跑、已经跑过但没有样本、或者采样窗口为空；",
      "3. 给出下一步：一个能点的动作，比如「刷新」或「发起一次对话」。",
      "",
      "```tsx",
      "<EmptyState title=\"还没有请求样本\" hint=\"发起一次对话后再回来看\" action={{ label: \"刷新\", onClick: reload }} />",
      "```",
    ].join("\n"),
  },
  {
    ask: "字号也顺手统一一下，我看有的地方 13px 有的 14px",
    reply: [
      "已经统一过了，现在全站只有六级：`caption 11` / `meta 12` / `ui 13` / `body 14` / `subtitle 16` / `display 22`。",
      "",
      "如果你还看到参差，多半是这三类：",
      "",
      "- **行内数字**用了 `tabular-nums` 但字号没跟 body；",
      "- 表格里的次级说明还在用 12.5px 这类半像素档；",
      "- 自绘卡片里写了 `text-[13px]` 这种任意值。",
      "",
      "跑一次 `node scripts/check-type-scale.mjs`，它会把这些逐条点名。",
    ].join("\n"),
  },
  {
    ask: "好，那就按这个来。先记一笔，别又改回去了",
    reply: [
      "记好了，落在三个地方，不靠人记：",
      "",
      "- `web/scripts/check-type-scale.mjs`：任意字号与缺时长的 `transition` 直接红；",
      "- `scripts/check-contrast.mjs`：次要文字的对比度按 WCAG 算比值，不靠目测；",
      "- `scripts/verify-ui-visual.mjs`：六页截图存证，观感回退能一眼看出来。",
      "",
      "守卫红的时候改 token，不要改守卫——这条也写进 `dev_docs/design-system.md` 了。",
    ].join("\n"),
  },
];

let backend = null;
let stub = null;
let dataDir = process.env.MAXMA_DATA_DIR ?? "";
/** 驱动每次启动新建的 Electron profile（约 17MB），退出时统一删。 */
const profileDirs = [];
const failures = [];

/** 假 OpenAI 兼容服务：按第几次请求回不同正文，让三个回合各不相同。 */
function startStub() {
  let hits = 0;
  return Bun.serve({
    port: STUB_PORT,
    async fetch(req) {
      const pathname = new URL(req.url).pathname;
      if (pathname.endsWith("/models")) {
        return Response.json({ object: "list", data: [{ id: MODEL_ID, object: "model" }] });
      }
      if (!pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
      const answer = SEED_ROUNDS[Math.min(hits, SEED_ROUNDS.length - 1)].reply;
      hits += 1;
      const usage = { prompt_tokens: 24, completion_tokens: [...answer].length, total_tokens: 0 };
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      const chunk = (p) => `data: ${JSON.stringify(p)}\n\n`;
      const deltas = [...answer].map((t) =>
        chunk({ id: "c1", object: "chat.completion.chunk", model: MODEL_ID, choices: [{ index: 0, delta: { content: t } }] }),
      );
      const tail = chunk({
        id: "c1", object: "chat.completion.chunk", model: MODEL_ID,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage,
      });
      return new Response(new Blob([...deltas, tail, "data: [DONE]\n\n"]).stream(), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
}

/** 用 WS 真发一个回合，等 done / error；超时就当失败，不静默继续。 */
async function sendRound(sessionId, message, token) {
  const ws = new WebSocket(base.replace(/^http/, "ws") + `/ws/chat/${sessionId}`, [token]);
  const settled = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { ws.close(); } catch { /* 已关 */ } reject(new Error("回合超时")); }, 60_000);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "chat", payload: { message, provider_id: PROVIDER_ID, model_name: MODEL_ID } }));
    }, { once: true });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.type === "done" || msg.type === "error") {
        clearTimeout(timer);
        try { ws.close(); } catch { /* 已关 */ }
        resolve(msg.type);
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("WS 连接失败")); }, { once: true });
  });
  return settled;
}

async function waitHealth(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) return true;
    } catch { /* 未就绪 */ }
    await Bun.sleep(400);
  }
  return false;
}

try {
  if (!process.env.BASE) {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-uivisual-"));
    backend = spawn(requireBun({ root: REPO, what: "界面截图存证" }), ["run", path.join(REPO, "bun-backend", "src", "server.ts")], {
      cwd: path.join(REPO, "bun-backend"),
      env: {
        ...process.env,
        MAXMA_DATA_DIR: dataDir,
        MAXMA_BUNDLE_DIR: REPO,
        MAXMA_EXE_DIR: REPO,
        MAXMA_BUN_PORT: String(BACKEND_PORT),
        MAXMA_API_PORT: String(BACKEND_PORT),
        MAXMA_BUN_HOST: "127.0.0.1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  if (!(await waitHealth())) throw new Error(`后端未就绪（${base}）`);
  console.log(`后端就绪：${base}`);

  const tokenProbe = await fetch(base + "/api/auth/token").catch(() => null);
  if (!tokenProbe?.ok) {
    throw new Error(`端口 ${BACKEND_PORT} 上已有别的进程在监听（很可能是上一轮残留的后端），请先结束它或换 BACKEND_PORT。`);
  }
  const token = (await (await fetch(base + "/api/auth/token")).json()).token;
  const H = { "x-maxma-token": token, "content-type": "application/json" };

  await fetch(base + "/api/onboarding/state", {
    method: "PUT",
    headers: H,
    body: JSON.stringify({ completed: true, preferences: { displayName: "验证用", language: "zh-CN", workspace: "personal" } }),
  });
  if (process.env.VISUAL_FRONTEND && ["kanna", "classic"].includes(process.env.VISUAL_FRONTEND)) {
    const res = await fetch(base + "/api/ui-preferences", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ frontend: process.env.VISUAL_FRONTEND }),
    });
    if (!res.ok) throw new Error(`写入界面偏好失败 HTTP ${res.status}`);
  }

  const sessRes = await fetch(base + "/api/sessions", { method: "POST", headers: H });
  const sessBody = await sessRes.json().catch(() => ({}));
  const sessionId = sessBody.session_id ?? "";
  if (!sessionId) failures.push("建新会话失败：截图里的对话页会停在空态");

  // 空态页要一个**独立的新会话**：会话 store 在没有本地记录时会自动续上最近一次对话，
  // 所以"删掉 localStorage 键"并不能得到空态（这一版真踩过：两张图字节数完全相同）。
  let emptySessionId = "";
  const emptyRes = await fetch(base + "/api/sessions", { method: "POST", headers: H });
  const emptyBody = await emptyRes.json().catch(() => ({}));
  emptySessionId = emptyBody.session_id ?? "";

  // 灌会话：只对**本脚本自己起的**后端做（`BASE` 指向别人的实例时不动人家的数据）。
  // 没有这一步，"chat-session" 那张图和空态一模一样——存证等于没做。
  const seedEnabled = process.env.VISUAL_SEED !== "0" && !process.env.BASE && !!sessionId;
  if (seedEnabled) {
    try {
      stub = startStub();
      const reg = await fetch(base + "/api/providers", {
        method: "POST",
        headers: H,
        body: JSON.stringify({
          id: PROVIDER_ID,
          label: "截图用本地假模型",
          base_url: `http://127.0.0.1:${STUB_PORT}/v1`,
          provider_type: "openai-completions",
          api_key: "stub-key",
          models: [MODEL_ID],
          enabled: true,
        }),
      });
      if (!reg.ok) throw new Error(`注册假模型渠道失败 HTTP ${reg.status}`);
      for (const round of SEED_ROUNDS) {
        const state = await sendRound(sessionId, round.ask, token);
        if (state !== "done") throw new Error(`回合未正常结束：${state}（${round.ask.slice(0, 12)}…）`);
      }
      // 回读一次，确认消息真的落进会话（否则截图只会拍到一个"正在输入"）。
      const msgs = await fetch(`${base}/api/sessions/${sessionId}/messages?limit=50`, { headers: H });
      const body = await msgs.json().catch(() => ({}));
      const count = Array.isArray(body.messages) ? body.messages.length : 0;
      if (count < SEED_ROUNDS.length * 2) {
        failures.push(`灌会话只落 ${count} 条消息（期望 ≥ ${SEED_ROUNDS.length * 2}）`);
      } else {
        console.log(`会话已灌入 ${count} 条消息（${SEED_ROUNDS.length} 个回合）`);
      }
      // 会话没有名字时标题会退化成「会话 <id 前 8 位>」，截图里不好看也不好认。
      await fetch(`${base}/api/sessions/${sessionId}/name`, {
        method: "PUT",
        headers: H,
        body: JSON.stringify({ name: SEED_NAME }),
      }).catch(() => null);
    } catch (err) {
      failures.push(`灌会话失败：${err?.message ?? err}`);
    }
  } else if (!process.env.BASE) {
    console.log("VISUAL_SEED=0：不灌会话，chat-session 会是空态");
  }

  const driverPath = path.join(REPO, "scripts", "_ui-visual-driver.cjs");
  if (!fs.existsSync(driverPath)) throw new Error(`缺少截图驱动脚本：${driverPath}`);

  /**
   * 起一次驱动，跑一趟页面（截图 + 探针都在驱动里完成）。
   * 抽出成函数是为了能跑第二趟：宽屏绿了不代表 960 宽不挤，两趟共用同一套页面描述。
   */
  async function launchDriver(pages, width, height) {
    const driverEnv = {
      ...process.env,
      DRIVE_BASE: base,
      DRIVE_OUT: outDir,
      DRIVE_SESSION_ID: sessionId,
      DRIVE_EMPTY_SESSION_ID: emptySessionId,
      DRIVE_PAGES: JSON.stringify(pages),
      DRIVE_WIDTH: String(width),
      DRIVE_HEIGHT: String(height),
      // profile 由驱动自己建、父进程负责删：驱动被超时强杀时它来不及清理，
      // 而父进程的 finally 一定会跑。
      DRIVE_PROFILE_DIR: path.join(os.tmpdir(), `maxma-visual-profile-${process.pid}-${profileDirs.length}`),
      DRIVE_THEME: process.env.VISUAL_THEME ?? "",
      DRIVE_DENSITY: process.env.VISUAL_DENSITY ?? "",
    };
    delete driverEnv.ELECTRON_RUN_AS_NODE;
    delete driverEnv.ELECTRON_NO_ATTACH_CONSOLE;
    profileDirs.push(driverEnv.DRIVE_PROFILE_DIR);

    const driver = spawn(path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe"), [driverPath], {
      env: driverEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let out = "";
    driver.stdout.on("data", (c) => { out += String(c); });
    driver.stderr.on("data", (c) => { out += String(c); });

    const code = await new Promise((res) => {
      const timer = setTimeout(() => { try { driver.kill(); } catch { /* */ } res(-1); }, Number(process.env.UI_TIMEOUT_MS ?? 240_000));
      driver.on("exit", (c) => { clearTimeout(timer); res(c ?? -1); });
    });

    const line = out.split("\n").find((l) => l.includes("VISUAL_RESULT "));
    const result = line ? JSON.parse(line.slice(line.indexOf("VISUAL_RESULT ") + "VISUAL_RESULT ".length)) : null;
    return { code, out, result };
  }

  const mainWidth = Number(process.env.DRIVE_WIDTH ?? 1280);
  const mainHeight = Number(process.env.DRIVE_HEIGHT ?? 800);

  // 窄窗口巡检（960×720）：宽屏六页全绿，不代表 960 宽也不挤——侧栏、表格、
  // 页头在窄窗里是否有横向溢出，此前一次都没验过。
  // 必须跑在宽屏那趟**之前**：宽屏那趟的探针会删会话、改标题，跑在后面时
  // 灌入的会话已经没了，两张对话图会一模一样（本轮真踩到过，字节数完全相同）。
  // 这一趟不跑探针（探针要点击、会改状态，宽屏那趟已经验过），只做结构检查。
  if (process.env.VISUAL_NARROW !== "0") {
    const narrowW = Number(process.env.VISUAL_NARROW_WIDTH ?? 960);
    const narrowH = Number(process.env.VISUAL_NARROW_HEIGHT ?? 720);
    // 探针照跑，但把这支会改名/删会话的换掉——否则宽屏那趟的会话就没了。
    const narrowPages = PAGES.map((p) => ({
      ...p,
      name: `${p.name}-narrow`,
      probeAfter: p.name === "chat-session" ? NARROW_CHAT_PROBE : p.probeAfter,
    }));
    const narrow = await launchDriver(narrowPages, narrowW, narrowH);
    console.log(`\n窄窗巡检（${narrowW}×${narrowH}）：`);
    if (!narrow.result) {
      failures.push(`窄窗驱动没有返回结果（exit ${narrow.code}）：${narrow.out.slice(-300)}`);
    } else if (narrow.result.stage !== "done") {
      failures.push(`窄窗截图失败：${narrow.result.error ?? "unknown"}`);
    } else {
      const narrowRatio = narrowW / narrowH;
      for (const r of narrow.result.results) {
        const ratio = r.width / r.height;
        console.log(`  ${r.name.padEnd(21)} ${r.width}x${r.height}  ${(r.bytes / 1024).toFixed(1)}KB  luma ${r.meanLuma}  轮次 ${r.turns ?? "-"}  横向溢出 ${r.overflowX ?? "-"}px  文字 ${String(r.text ?? "").slice(0, 24)}`);
        if (r.landed !== r.path) failures.push(`${r.name} 没有落到 ${r.path}（实际 ${r.landed}）`);
        if (Math.abs(ratio / narrowRatio - 1) > 0.03) failures.push(`${r.name} 宽高比异常：${r.width}x${r.height}`);
        if (r.meanLuma < 4 || r.meanLuma > 253) failures.push(`${r.name} 平均亮度异常：${r.meanLuma}`);
        if (!r.text || r.text.length < 12) failures.push(`${r.name} 页面上几乎没有文字：${r.text ?? ""}`);
        if (typeof r.overflowX === "number" && r.overflowX > 1) {
          failures.push(`${r.name} 在 ${narrowW} 宽下横向溢出 ${r.overflowX}px`);
        }
        // 窄窗这两页更要点名验轮次：会话键失效时两张图会一模一样，
        // 只看亮度和字节数抓不到（本轮就是这么被骗过一次）。
        if (r.name === "chat-session-narrow" && !(r.turns >= SEED_ROUNDS.length)) {
          failures.push(`chat-session-narrow 只有 ${r.turns ?? 0} 个轮次（期望 ≥ ${SEED_ROUNDS.length}）`);
        }
        if (r.name === "chat-empty-narrow" && r.turns !== 0) {
          failures.push(`chat-empty-narrow 出现了 ${r.turns} 个轮次（期望 0）`);
        }
        // 窄窗也要能只靠键盘走完：抽屉 / 斜杠菜单 / @ 菜单
        if (r.name === "chat-session-narrow" && r.extra) {
          const e = r.extra;
          if (!e.ok) failures.push(`窄窗输入区键盘路径没走通：${JSON.stringify(e)}`);
          else console.log(`  窄窗键盘自检：抽屉${e.drawer.ok ? "开合正常、打开即聚焦、Esc 两级" : "异常"}；斜杠 ${e.slash.count} 条候选、↑↓ 到 ${e.slash.slash2}；@ 菜单 ${e.at.count} 条、Tab 采用「${e.at.adopted}」`);
        }
        if (r.name === "chat-empty-narrow" && r.extra && !r.extra.ok) {
          failures.push(`窄窗空会话「+ 新会话 / Ctrl+N」没守住：${JSON.stringify(r.extra)}`);
        }
        if (r.name === "metrics-narrow" && r.extra) {
          if (!r.extra.ok) failures.push(`窄窗命令面板「最近使用」没接上：${JSON.stringify(r.extra)}`);
          if (r.extra.keyboard && !r.extra.keyboard.ok) failures.push(`窄窗命令面板键盘闭环没走通：${JSON.stringify(r.extra.keyboard)}`);
        }
        if (r.name === "extensions-narrow" && r.extra && !r.extra.ok) {
          failures.push(`窄窗 MCP 表单没接上：${JSON.stringify(r.extra)}`);
        }
      }
      const narrowErrors = (narrow.result.consoleErrors ?? []).filter((m) => !/favicon|Failed to fetch|WebSocket/i.test(m));
      if (narrowErrors.length) failures.push(`窄窗页面 console error ${narrowErrors.length} 条：${narrowErrors.slice(0, 3).join(" | ")}`);
      if (narrow.result.results.length !== PAGES.length) {
        failures.push(`窄窗只截到 ${narrow.result.results.length} / ${PAGES.length} 页`);
      }
    }
  }

  const { code, out, result } = await launchDriver(PAGES, mainWidth, mainHeight);

  if (!result) throw new Error(`驱动没有返回结果（exit ${code}）：\n${out.slice(-600)}`);
  if (result.stage !== "done") throw new Error(`截图失败：${result.error ?? "unknown"}`);

  console.log(`\n截图目录：${path.relative(REPO, outDir)}`);
  // 窗口尺寸是 DIP，截图是物理像素：Windows 150% 缩放时 1280×800 会变成 1920×1203。
  // 所以按「宽高比 + 一页渲染出文字」判定，而不是钉死像素。
  const viewportW = mainWidth;
  const viewportH = mainHeight;
  const expectedRatio = viewportW / viewportH;
  const chatSessionProbe = PAGES.find((page) => page.name === "chat-session")?.probeAfter;
  for (const r of result.results) {
    const ratio = r.width / r.height;
    console.log(`  ${r.name.padEnd(14)} ${r.width}x${r.height}  ${(r.bytes / 1024).toFixed(1)}KB  luma ${r.meanLuma}  轮次 ${r.turns ?? "-"}  页头 ${JSON.stringify(r.header ?? "")}  路由 ${r.landed}  文字 ${String(r.text ?? "").slice(0, 40)}`);
    if (r.landed !== r.path) failures.push(`${r.name} 没有落到 ${r.path}（实际 ${r.landed}）`);
    if (Math.abs(ratio / expectedRatio - 1) > 0.03) failures.push(`${r.name} 宽高比异常：${r.width}x${r.height}（${viewportW}×${viewportH} 经 DPI 缩放应约为 ${expectedRatio.toFixed(3)}）`);
    if (r.meanLuma < 4 || r.meanLuma > 253) failures.push(`${r.name} 平均亮度异常：${r.meanLuma}（页面可能是空白或全黑）`);
    if (typeof r.overflowX === "number" && r.overflowX > 1) {
      failures.push(`${r.name} 横向溢出 ${r.overflowX}px（整页被撑出横向滚动条，多出来的部分在画面外）`);
    }
    if (!r.text || r.text.length < 12) failures.push(`${r.name} 页面上几乎没有文字：${r.text ?? ""}`);
    // 这两页都挂在 "/"，唯一的区别是有没有会话内容：只靠亮度和文字长度判不出来
    //（这一版真出过两张图字节数完全相同）。所以直接按轮次数断言，堵住"假绿"。
    // 注意 `article` 是**一个回合一个**（用户气泡 + 回答在同一块里），
    // 灌 3 个回合就该有 3 个轮次，不是 6。
    if (r.name === "chat-session" && !(r.turns >= SEED_ROUNDS.length)) {
      failures.push(`chat-session 只有 ${r.turns ?? 0} 个轮次（期望 ≥ ${SEED_ROUNDS.length}，多半是灌会话没生效）`);
    }
    if (r.name === "chat-empty" && r.turns !== 0) {
      failures.push(`chat-empty 出现了 ${r.turns} 个轮次（期望 0，空态页拿错会话了）`);
    }
    // 空会话连点「+ 新会话」+ Ctrl+N：标签数必须不变，提示只该有一条（纯函数单测管不到入口）。
    if (r.name === "chat-empty" && r.extra && !r.extra.ok) {
      failures.push(`空会话「+ 新会话 / Ctrl+N」没守住：${JSON.stringify(r.extra)}`);
    } else if (r.name === "chat-empty" && r.extra?.ok) {
      console.log(`  空会话自检：标签 ${r.extra.tabsBefore} → ${r.extra.tabsAfter}，同名提示 ${r.extra.hintCount} 条`);
    }
    // 会话抽屉的键盘路径：搜出 1 条、给出「匹配 N / 共 M」、回车直接打开并收起抽屉。
    if (r.name === "chat-session" && r.extra?.drawer) {
      if (!r.extra.drawer.ok) failures.push(`会话抽屉键盘路径没走通：${JSON.stringify(r.extra.drawer)}`);
      else console.log(`  会话抽屉键盘自检：打开即聚焦「${r.extra.drawer.focusedOnOpen ? "是" : "否"}」，匹配 ${r.extra.drawer.matched} / 共 ${r.extra.drawer.total}，回车后抽屉${r.extra.drawer.stillOpen ? "仍在" : "已收起"}`);
    }
    // 命令面板「最近使用」：执行过一次后重开，第一组必须是「最近使用」。
    if (r.name === "metrics" && r.extra && !r.extra.ok) {
      failures.push(`命令面板「最近使用」没接上：${JSON.stringify(r.extra)}`);
    } else if (r.name === "metrics" && r.extra?.ok) {
      console.log(`  命令面板「最近使用」自检：首组「${r.extra.groups?.[0]}」，首条「${r.extra.first}」`);
    }
    // 命令面板的键盘闭环：选中项有 activedescendant、Tab 不漏焦点、Esc 后焦点回原处。
    if (r.name === "metrics" && r.extra?.keyboard) {
      const kb = r.extra.keyboard;
      if (!kb.ok) failures.push(`命令面板键盘闭环没走通：${JSON.stringify(kb)}`);
      else console.log(`  命令面板键盘自检：选中「${kb.selectedText}」，Tab 未漏焦点，Esc 后焦点已回到原处`);
    }
    // 标题链路（name → 首条消息 → id）的端到端证据：页头必须等于灌会话时起的名字。
    // 以前这里恒为「会话 <id 前 8 位>」，因为后端没暴露 name、页头也不读它。
    if (seedEnabled && r.name === "chat-session" && r.header !== SEED_NAME) {
      failures.push(`chat-session 页头是「${r.header ?? ""}」，期望「${SEED_NAME}」（会话名没传到界面）`);
    }
    // 空会话不该顶着「会话 <id>」的标题：没有内容就叫「新会话」。
    if (seedEnabled && r.name === "chat-empty" && r.header !== "新会话") {
      failures.push(`chat-empty 页头是「${r.header ?? ""}」，期望「新会话」`);
    }
    // 重命名入口：截图之后再点一次真实的保存，读回页头。
    if (seedEnabled && r.name === "chat-session" && chatSessionProbe && r.extra?.ok !== true) {
      failures.push(`重命名入口未生效：${JSON.stringify(r.extra)}`);
    }
    // 斜杠菜单的键盘路径：↑↓ 必须真的移动选中项，Esc 收起菜单但不吃掉已打的字。
    if (seedEnabled && r.name === "chat-session" && r.extra?.composerMenu) {
      const cm = r.extra.composerMenu;
      if (!cm.ok) failures.push(`输入框斜杠菜单键盘路径没走通：${JSON.stringify(cm)}`);
      else console.log(`  斜杠菜单键盘自检：${cm.count} 条候选，↑↓ 走到 ${cm.twoDown}，Esc 后菜单已收起、字还在（${JSON.stringify(cm.textKept)}）`);
    }
    // 删会话后标签栏收尾：删掉的那条不能还挂在标签上（点上去只会是一块空白）。
    if (seedEnabled && r.name === "chat-session" && r.extra?.deadTab) {
      const dt = r.extra.deadTab;
      if (!dt.ok) failures.push(`删除会话后标签栏没收回：${JSON.stringify(dt)}`);
      else console.log(`  删会话标签自检：删除后标签 ${JSON.stringify(dt.after)}，里面已经没有「重命名自检」`);
    }
    // 扩展页表单：拆出去的 McpFormPanel 必须还能打开、两套字段都在、能退回列表。
    if (r.name === "extensions" && r.extra) {
      if (!r.extra.ok) failures.push(`MCP 表单没接上：${JSON.stringify(r.extra)}`);
      else console.log(`  MCP 表单自检：stdio 字段齐（${r.extra.stdio}），连接方式 ${r.extra.options} 项，切 HTTP 后专属字段齐（${r.extra.http}）且 stdio 字段已收（${r.extra.stdioGone}），返回列表已收起（${r.extra.closed}）`);
    }
  }

  // 截图过程中的 console error 是产品缺陷，不是脚本噪声：这类页面不该报错。
  const errors = (result.consoleErrors ?? []).filter((m) => !/favicon|Failed to fetch|WebSocket/i.test(m));
  if (errors.length) failures.push(`页面 console error ${errors.length} 条：${errors.slice(0, 3).join(" | ")}`);

  if (code !== 0) failures.push(`驱动退出码 ${code}`);

  if (failures.length) {
    console.error("\n失败：");
    for (const f of failures) console.error("  ✗ " + f);
    process.exitCode = 1;
  } else {
    console.log(`\n✓ ${result.results.length} 个页面均已截图（尺寸/亮度正常，无高等级 console error）`);
  }
} catch (err) {
  console.error(`\n✗ ${err.message}`);
  process.exitCode = 1;
} finally {
  if (backend) {
    try { backend.kill(); } catch { /* */ }
  }
  if (stub) {
    try { stub.stop(true); } catch { /* */ }
  }
  for (const dir of profileDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 句柄未释放就让系统回收 */ }
  }
  // 启动器退出后 Chromium 写 profile 的句柄不在了，但短暂的落盘延迟仍可能撞上；
  // 成功后删、失败时留现场。
  if (dataDir && process.exitCode === 0) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch { /* Windows 上句柄偶尔晚释放，交给系统临时目录回收 */ }
  } else if (dataDir) {
    console.error(`临时数据目录保留供排查：${dataDir}`);
  }
}
