/**
 * scripts/_ui-theme-driver.cjs — 全部主题首帧与最终态截图驱动。
 *
 * 由 `scripts/verify-theme-first-paint.mjs` 启动；随仓库分发。
 *
 * 关键点：用 CDP `Page.addScriptToEvaluateOnNewDocument` 在**页面脚本之前**
 * 注入一个观察器，记录 theme-boot.js 第一次把 `data-theme` / `data-boot-tone`
 * 贴到 <html> 的瞬间。这样验的是首帧，而不是等 React 渲染完再补看。
 */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const BASE = process.env.DRIVE_BASE;
const THEMES = JSON.parse(process.env.DRIVE_THEMES || "[]");
const SHOT_DIR = process.env.DRIVE_SHOT_DIR || "";

const RECORDER = `(() => {
  window.__themeBoot = null;
  window.__themeDomReady = null;
  const captureBoot = () => {
    const de = document.documentElement;
    if (!de || window.__themeBoot || !de.getAttribute('data-theme')) return;
    const cs = getComputedStyle(de);
    window.__themeBoot = {
      theme: de.getAttribute('data-theme'),
      bootTone: de.getAttribute('data-boot-tone'),
      dark: de.classList.contains('dark'),
      htmlBg: cs.backgroundColor,
      htmlColor: cs.color,
      bootBgVar: cs.getPropertyValue('--boot-bg').trim(),
      readyState: document.readyState,
      at: performance.now(),
    };
  };
  const start = () => {
    const de = document.documentElement;
    if (!de) { setTimeout(start, 0); return; }
    captureBoot();
    new MutationObserver(captureBoot).observe(de, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-boot-tone', 'class'],
    });
    document.addEventListener('DOMContentLoaded', () => {
      const root = document.documentElement;
      const cs = getComputedStyle(root);
      window.__themeDomReady = {
        theme: root.getAttribute('data-theme'),
        bootTone: root.getAttribute('data-boot-tone'),
        dark: root.classList.contains('dark'),
        htmlBg: cs.backgroundColor,
        htmlColor: cs.color,
        bodyBg: document.body ? getComputedStyle(document.body).backgroundColor : null,
        bodyColor: document.body ? getComputedStyle(document.body).color : null,
        loading: !!document.getElementById('app-loading'),
        readyState: document.readyState,
        at: performance.now(),
      };
    }, { once: true });
  };
  start();
})();`;

function js(win, code) {
  return win.webContents.executeJavaScript(code, true);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch { /* 重载期间忽略 */ }
    await sleep(200);
  }
  throw new Error(`等待超时：${label}（${timeoutMs}ms）`);
}

async function readFinal(win) {
  return js(win, `(() => {
    const de = document.documentElement;
    const cs = getComputedStyle(de);
    const body = document.body;
    return {
      theme: de.getAttribute('data-theme'),
      bootTone: de.getAttribute('data-boot-tone'),
      dark: de.classList.contains('dark'),
      htmlBg: cs.backgroundColor,
      htmlColor: cs.color,
      bodyBg: body ? getComputedStyle(body).backgroundColor : null,
      bodyColor: body ? getComputedStyle(body).color : null,
      grid: !!document.querySelector('.appearance-grid'),
      loading: !!document.getElementById('app-loading'),
      readyState: document.readyState,
      boot: window.__themeBoot,
      domReady: window.__themeDomReady,
    };
  })()`);
}

async function makeContactSheet(files, label, columns = 5) {
  if (!SHOT_DIR || files.length === 0) return null;
  try {
    const cards = files.map((file) => {
      const img = nativeImage.createFromPath(file).resize({ width: 300 });
      const label = path.basename(file, ".png");
      return `<figure><img src="${img.toDataURL()}" /><figcaption>${label}</figcaption></figure>`;
    }).join("");
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:24px;background:#171717;color:#eee;font:13px/1.4 system-ui,sans-serif}
      h1{font-size:16px;margin:0 0 16px;font-weight:600}
      main{display:grid;grid-template-columns:repeat(${columns},1fr);gap:12px}
      figure{margin:0;background:#222;border:1px solid #333;border-radius:8px;overflow:hidden}
      img{display:block;width:100%;height:auto}
      figcaption{padding:5px 7px;font-family:ui-monospace,monospace;color:#bbb;font-size:11px}
    </style><h1>Maxma 主题总览 · ${label}（${files.length} 个 ID）</h1><main>${cards}</main>`;
    const sheet = new BrowserWindow({
      show: false,
      width: 1600,
      height: 900,
      frame: false,
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    await sheet.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    await sleep(700);
    const image = await sheet.webContents.capturePage();
    const out = path.join(SHOT_DIR, `contact-sheet-${label}.png`);
    fs.writeFileSync(out, image.toPNG());
    sheet.destroy();
    return out;
  } catch (err) {
    return "contact-sheet-error: " + String(err && err.message ? err.message : err);
  }
}

async function makeContactSheets(files) {
  const light = files.filter((file) => path.basename(file).includes("-light"));
  const dark = files.filter((file) => path.basename(file).includes("-dark"));
  return [
    await makeContactSheet(light, "浅色"),
    await makeContactSheet(dark, "深色"),
  ];
}

app.whenReady().then(async () => {
  const result = { ok: false, stage: "start", themes: [], consoleErrors: [] };
  let win = null;
  let shots = [];
  try {
    if (!Array.isArray(THEMES) || THEMES.length < 2 || THEMES.length % 2 !== 0) {
      throw new Error(`主题清单不是成对的家族：${THEMES.length}`);
    }
    if (!SHOT_DIR) throw new Error("缺少 DRIVE_SHOT_DIR，无法落盘截图");
    fs.mkdirSync(SHOT_DIR, { recursive: true });

    win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    const logs = [];
    win.webContents.on("console-message", (_e, level, message) => {
      if (level >= 3) logs.push(message);
    });
    win.webContents.on("render-process-gone", (_e, detail) => {
      logs.push("render-process-gone: " + JSON.stringify(detail));
    });

    await win.loadURL(BASE + "/appearance");
    await waitFor(async () => js(win, `!!document.querySelector('.appearance-grid')`).catch(() => false), 60_000, "外观页");
    await js(win, `localStorage.setItem('maxma.theme', 'flexoki-dark')`);

    win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Page.enable");
    await win.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });

    let index = 0;
    for (const theme of THEMES) {
      index += 1;
      const mode = theme.endsWith("-dark") ? "dark" : "light";
      const row = { theme, mode, boot: null, domReady: null, final: null, shot: null };

      await js(win, `localStorage.setItem('maxma.theme', ${JSON.stringify(theme)})`);
      await win.webContents.reload();

      await waitFor(async () => {
        const b = await js(win, "window.__themeBoot").catch(() => null);
        return b && b.theme === theme;
      }, 20_000, `${theme} 首帧 data-theme`);

      await waitFor(async () => {
        const f = await readFinal(win).catch(() => null);
        return f && f.grid;
      }, 60_000, `${theme} 外观页渲染`);

      // 等 DOMContentLoaded 观察器和一帧稳定；截图只截最终态，首帧用上面的记录断言。
      await sleep(500);
      const final = await readFinal(win);
      row.boot = final.boot;
      row.domReady = final.domReady;
      row.final = {
        theme: final.theme,
        bootTone: final.bootTone,
        dark: final.dark,
        htmlBg: final.htmlBg,
        bodyBg: final.bodyBg,
        bodyColor: final.bodyColor,
        loading: final.loading,
      };

      if (final.theme !== theme) throw new Error(`${theme} 最终态是 ${final.theme}`);
      if (!row.boot || row.boot.theme !== theme) throw new Error(`${theme} 首帧没有贴上目标主题`);
      if (row.boot.bootTone !== mode) throw new Error(`${theme} 首帧 bootTone=${row.boot.bootTone}`);
      if (row.boot.dark !== (mode === "dark")) throw new Error(`${theme} 首帧 dark class 不匹配`);
      if (!row.domReady || row.domReady.theme !== theme) throw new Error(`${theme} DOMContentLoaded 时主题不符`);

      const name = `${String(index).padStart(2, "0")}-${theme}.png`;
      win.setSkipTaskbar(true);
      win.setOpacity(0.01);
      win.show();
      await sleep(350);
      const image = await win.webContents.capturePage();
      win.hide();
      win.setOpacity(1);
      const file = path.join(SHOT_DIR, name);
      fs.writeFileSync(file, image.toPNG());
      row.shot = file;
      shots.push(file);
      result.themes.push(row);
      console.log(`[${index}/${THEMES.length}] ${theme} ${row.boot.bootTone} ${row.final.bodyBg} -> ${name}`);
    }

    result.contactSheets = await makeContactSheets(shots);
    result.consoleErrors = logs;
    // 启动期 `/api/sessions` 可能撞上后端刚起、sidecar 未就绪，前端会自己重试；
    // 这类 Failed to fetch 是既有噪声（verify-ui-visual 同样过滤），不是主题回归。
    const unexpected = logs.filter((line) =>
      !/WebSocket|ws:\/\/|Failed to fetch|ERR_CONNECTION/i.test(line),
    );
    result.consoleErrorSample = unexpected.slice(0, 8);
    result.ok = result.themes.length === THEMES.length && result.themes.every((t) =>
      t.boot && t.boot.theme === t.theme && t.boot.bootTone === t.mode &&
      t.boot.readyState === "loading" &&
      t.domReady && t.domReady.theme === t.theme &&
      t.domReady.htmlBg === t.final.htmlBg &&
      t.domReady.bodyBg === t.final.bodyBg &&
      t.final && t.final.theme === t.theme,
    ) && unexpected.length === 0;
    result.stage = "done";
  } catch (err) {
    result.error = String(err && err.message ? err.message : err);
    if (win) result.pageText = await js(win, "document.body ? document.body.innerText.slice(0, 1200) : ''").catch(() => "");
  }

  process.stdout.write("DRIVE_RESULT " + JSON.stringify(result) + "\n");
  setTimeout(() => app.exit(result.ok ? 0 : 1), 80);
});
