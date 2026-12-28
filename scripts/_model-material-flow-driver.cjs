/* Real Electron + UI composer driver for model-driven R13 verification. Never invokes workbench tools directly. */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const BASE = String(process.env.DRIVE_BASE).replace(/\/$/, "");
const SESSION_ID = process.env.DRIVE_SESSION_ID;
const PROVIDER_ID = process.env.DRIVE_PROVIDER;
const MODEL_NAME = process.env.DRIVE_MODEL;
const DATA_DIR = process.env.DRIVE_DATA_DIR;
const CTRL_URL = process.env.DRIVE_CTRL_URL;
const CTRL_KEY = process.env.DRIVE_CTRL_KEY;
const PRELOAD = path.join(__dirname, "..", "desktop", "electron", "preload.cjs");

fs.mkdirSync(path.join(DATA_DIR, "electron"), { recursive: true });
app.setPath("userData", path.join(DATA_DIR, "electron"));

ipcMain.handle("maxma:pick-path", async () => null);
ipcMain.handle("maxma:reveal-path", async () => undefined);
ipcMain.handle("maxma:notify", async () => undefined);
ipcMain.handle("maxma:backup:restored-browser", async () => null);
ipcMain.handle("maxma:companion:broadcast-session", async () => undefined);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function js(win, code) {
  return win.webContents.executeJavaScript(code);
}

async function ctrl(pathname, init) {
  const response = await fetch(CTRL_URL + pathname, {
    ...init,
    headers: { "content-type": "application/json", "x-drive-key": CTRL_KEY, ...(init?.headers || {}) },
  });
  if (!response.ok) throw new Error(`control HTTP ${response.status}`);
  return response.json();
}

async function sendPrompt(win, text) {
  const readyDeadline = Date.now() + 90_000;
  while (Date.now() < readyDeadline) {
    const ok = await js(win, `Boolean(document.querySelector('[data-slot="composer"] textarea'))`).catch(() => false);
    if (ok) break;
    await sleep(500);
  }
  await js(win, `(() => {
    const ta = document.querySelector('[data-slot="composer"] textarea');
    ta.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const sendDeadline = Date.now() + 60_000;
  while (Date.now() < sendDeadline) {
    const st = await js(win, `(() => {
      const btn = document.querySelector('[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]');
      const stop = document.querySelector('[data-slot="composer"] button[aria-label="停止生成"], [data-slot="composer"] button[aria-label="停止命令"]');
      return { hasBtn: !!btn, disabled: btn ? btn.disabled : null, streaming: !!stop };
    })()`);
    if (st.hasBtn && !st.disabled && !st.streaming) {
      return js(win, `(() => {
        const btn = document.querySelector('[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]');
        btn.click();
        return { clicked: true, at: Date.now() };
      })()`);
    }
    await sleep(500);
  }
  throw new Error("composer send button stayed disabled");
}

async function collect(win) {
  return js(win, `(() => {
    const visible = (el) => Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
    const deck = document.querySelector('[data-deck-pane="true"]');
    const canvas = document.querySelector('[data-design-canvas="true"]');
    return {
      deckPaneVisible: visible(deck),
      canvasPaneVisible: visible(canvas),
      artifactIdentifiers: [...document.querySelectorAll('[data-artifact-identifiers]')].map((n) => n.getAttribute('title') || n.textContent || ''),
      taskRunbooks: [...document.querySelectorAll('[data-task-runbook]')].map((n) => ({ kind: n.getAttribute('data-task-runbook'), text: (n.innerText || '').slice(0, 1500) })),
      interactions: window.__modelTestClicks || [],
      pageExcerpt: (document.body.innerText || '').slice(-1800),
    };
  })()`);
}

async function verifyEvidence(win, command) {
  async function until(expression, label) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (await js(win, expression)) return;
      await sleep(250);
    }
    const current = await js(win, `document.querySelector('[role="dialog"]')?.textContent.trim().slice(0, 250) ?? ""`).catch(() => "");
    throw new Error("证据界面验证失败：" + label + (current ? "。当前预览：" + current : ""));
  }
  const click = (expression, label) => until(
    `(() => { const button = ${expression}; if (!button || button.disabled || !button.getClientRects().length) return false; button.click(); return true; })()`,
    label,
  );
  const button = (text, root = "document") =>
    `[...${root}.querySelectorAll('button')].find((node) => node.textContent.trim() === ${JSON.stringify(text)})`;
  if (command.stage === "open") {
    if (!(await js(win, `!!document.querySelector('[data-workbench-pane-switcher="true"]')`))) {
      await click(`document.querySelector('button[aria-label="工作台"]')`, "打开工作台");
    }
    await click(`document.querySelector('[data-workbench-pane-switcher="true"]')`, "面板菜单");
    await click(`document.querySelector('[role="dialog"] [data-workbench-pane="materials"]')`, "资料工作台");
    await click(button("证据核验"), "打开证据核验");
  } else {
    const notice = `[...document.querySelectorAll('[role="status"] button')].find((node) => node.textContent.includes("sales.xlsx 已更新 · 1 条结论待重查"))`;
    await click(notice, "表格重查提醒");
    await until(`document.querySelectorAll('[data-evidence-claim]').length === 1`, "仅显示受影响结论");
  }
  for (const { id, kind, quote } of command.claims) {
    const claim = `document.querySelector('[data-evidence-claim="${id}"]')`;
    await click(`${claim}?.querySelector('button.underline')`, "打开 " + kind + " 引用");
    const highlight = `[...document.querySelectorAll('[role="dialog"] [data-evidence-highlight="true"]')].map((node) => node.textContent).join('').replace(/\\s/g, '')`;
    const expected = command.stage === "changed" ? "94" : kind === "xlsx" ? "86" : kind === "pdf" ? quote.replace(/\s/g, "") : "暂缓扩大试点";
    await until(`(${highlight}).includes(${JSON.stringify(expected)})`, "高亮原文：" + kind);
    await click(`document.querySelector('[role="dialog"] [data-slot="dialog-close"]')`, "关闭原文");
    if (command.stage === "changed") {
      await until(`${claim}?.innerText.includes("86") && ${claim}?.innerText.includes("94")`, "对照旧值和当前值");
    }
    await click(button("确认已核对", `(${claim} ?? document.createElement('div'))`), "确认已核对");
  }
}

async function verifyDeckEvidence(win, command) {
  async function until(code, label) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (await js(win, code).catch(() => false)) return;
      await sleep(250);
    }
    const detail = await js(win, `document.body.innerText.slice(-950)`).catch(() => "");
    throw new Error("演示证据：" + label + "。当前内容：" + detail);
  }
  const click = (code, label) => until(
    `(() => { const node = ${code}; if (!node || node.disabled || !node.getClientRects().length) return false; node.click(); return true; })()`, label,
  );
  const selector = (query) => `document.querySelector(${JSON.stringify(query)})`;
  const button = (label, query = "button") =>
    `[...document.querySelectorAll(${JSON.stringify(query)})].find((node) => node.textContent.trim() === ${JSON.stringify(label)})`;
  const close = () => click(selector('[role="dialog"] [data-slot="dialog-close"]'), "关闭对话框");
  const dialogTitle = (text) => `document.querySelector('[role="dialog"] [data-slot="dialog-title"]')?.textContent.includes(${JSON.stringify(text)})`;
  if (command.stage === "open" || command.stage === "capture") {
    if (!(await js(win, `!!document.querySelector('[data-workbench-pane-switcher="true"]')`))) {
      await click(selector('button[aria-label="工作台"]'), "打开工作台");
    }
    if (!(await js(win, `!!document.querySelector('[data-deck-pane=true]')?.getClientRects().length`))) {
      await click(selector('[data-workbench-pane-switcher="true"]'), "面板菜单");
      await click(selector('[role="dialog"] [data-workbench-pane="deck"]'), "演示工作台");
    }
    const captures = [];
    for (const page of command.pages ?? command.slides.map((slideId, index) => ({ slideId, number: index + 1 }))) {
      const thumbnail = `document.querySelector('[role="option"] [data-deck-slide="${page.slideId}"]')?.closest('[role="option"]')`;
      await click(thumbnail, "打开第 " + page.number + " 页");
      if (page.elementId) {
        const element = `document.querySelector('[data-deck-stage] [data-deck-element="${page.elementId}"]') ??
          document.querySelector('[data-deck-element="${page.elementId}"]:not([role="option"] *)')`;
        await until(`(() => {
          const node = ${element};
          if (!node) return false;
          node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          return true;
        })()`, "选中差值对象");
      }
      if (command.stage === "capture") {
        const node = `document.querySelector('[data-deck-pane=true] [data-deck-slide="${page.slideId}"]:not([role="option"] *)')`;
        await until(`${node}?.getBoundingClientRect().width >= 200`, "等待舞台");
        const rect = await js(win, `(() => { const r = ${node}.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; })()`);
        captures.push((await win.webContents.capturePage(rect)).toPNG().toString("base64"));
        continue;
      }
      await click(button("查看原文", '[data-deck-pane="true"] button'), "打开本页证据");
      for (const item of page.items) {
        const row = `[data-deck-evidence-item=${JSON.stringify(item.point ?? "statement")}]`;
        const link = item.path ? `[...document.querySelectorAll(${JSON.stringify(row + " button")})]
          .find((node) => node.textContent.includes(${JSON.stringify(item.path)}))` : selector(row + " button");
        const expected = item.expected.replace(/\s/g, "");
        const pdf = item.path?.endsWith(".pdf");
        const repeat = pdf && page.number === 1 ? command.pdfRepeat ?? 1 : 1;
        for (let attempt = 0; attempt < repeat; attempt++) {
          await click(link, "跳回原文 " + (item.point ?? page.number));
          await until(`[...document.querySelectorAll('[role="dialog"] [data-evidence-highlight="true"]')].map((n) => n.textContent).join('').replace(/\\s/g, '').includes(${JSON.stringify(expected)})`, "高亮原文 " + expected);
          if (pdf) await until(`(() => {
            const canvas = document.querySelector('[role="dialog"] canvas');
            if (!canvas || !canvas.width || !canvas.height) return false;
            const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
            return data.some((value, index) => index % 4 === 0 && value < 200 && data[index + 3] > 0);
          })()`, "PDF 画布像素可见");
          await close();
          await until(dialogTitle("本页证据"), "返回本页证据");
        }
      }
      await close();
    }
    if (command.stage === "capture") return captures;
  } else {
    const marks = `[...document.querySelectorAll('[data-deck-evidence-pending]')].map((node) => node.dataset.deckEvidencePending).join(',')`;
    if (command.stage === "undo" || command.stage === "redo") {
      const undo = command.stage === "undo";
      await click(selector(`button[aria-label="${undo ? "撤销" : "重做"}"]`), undo ? "撤销图表更新" : "重做图表更新");
      await until(`${marks} === '${undo ? "2,4" : "4"}'`, "更新待重查页");
      return;
    }
    if (command.stage === "materials") {
      await click(selector('[data-workbench-pane-switcher="true"]'), "面板菜单");
      await click(selector('[role="dialog"] [data-workbench-pane="materials"]'), "打开资料");
      await click(button("查看受影响页", '[role="status"] button'), "从资料提醒直达受影响页");
      await until(dialogTitle("本页证据"), "直接打开本页证据");
    }
    await until(`${marks} === '2,4' && document.querySelectorAll('[data-deck-evidence-notice]').length === 1`, "只标记第 2、4 页且合并提醒");
    const pendingImage = command.capture ? (await win.webContents.capturePage()).toPNG().toString("base64") : undefined;
    if (command.stage !== "materials") await click(button("第 2 页待重查", "[data-deck-evidence-notice] button"), "从提醒进入第 2 页");
    const row = `document.querySelector('[data-deck-evidence-item="试点"]')`;
    await until(`${row}?.textContent.includes('86') && ${row}?.textContent.includes('94')`, "显示 86 与 94");
    await click(`${row}.querySelector('button')`, "打开更新后的 XLSX 原文");
    await until(`document.querySelector('[role="dialog"] [data-evidence-highlight="true"]')?.textContent.includes('94')`, "原文单元格高亮 94");
    await close();
    await click(button("采用当前值 94", '[role="dialog"] button'), "更新图表数据点");
    await click(button("确认本页已重查", '[role="dialog"] button'), "确认第 2 页已重查");
    await until(`${marks} === '4'`, "只清除第 2 页的重查");
    return pendingImage;
  }
}

async function verifyOfficeEdit(win, command) {
  const selector = (query) => `document.querySelector(${JSON.stringify(query)})`;
  const label = (value, query = 'button') => `[...document.querySelectorAll(${JSON.stringify(query)})].find(node => node.textContent.trim() === ${JSON.stringify(value)})`;
  async function until(expression, name) {
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline) {
      if (await js(win, expression).catch(() => false)) return;
      await sleep(200);
    }
    const message = await js(win, `[...document.querySelectorAll('[role="alert"], [aria-label="Pi 局部改稿"]')].map(node => node.innerText).join(' | ') || document.body.innerText.slice(0, 950)`).catch(() => '');
    throw new Error(`Office ${name}: ${message}`);
  }
  function click(expression, name) {
    return until(`(() => { const node = ${expression}; if (!node || node.disabled || !node.getClientRects().length) return false; node.click(); return true; })()`, name);
  }
  const cell = selector(`[data-office-cell="${command.cell}"]`);
  const content = command.format === 'docx' ? `${selector('.office-docx')}?.innerText` : `${cell}?.textContent`;
  const has = (value) => `${content}?.includes(${JSON.stringify(value)})`;
  const undo = label('撤销本次 Office 改稿');
  if (command.action === 'office_undo') {
    await click(undo, '撤销');
    await until(command.conflict ? `document.querySelector('p[role="alert"]')?.textContent.includes('外部修改')` : has(command.before),
      command.conflict ? '外部修改冲突' : '原稿回读');
    return;
  }
  const pane = selector('[data-workbench-pane-switcher="true"]');
  if (!(await js(win, `!!${pane}`))) await click(selector('button[aria-label="工作台"]'), '打开工作台');
  if (!(await js(win, `!!document.querySelector('[role="tree"]')?.getClientRects().length`))) {
    await click(pane, '面板菜单');
    await click(selector('[role="dialog"] [data-workbench-pane="files"]'), '文件面板');
  }
  const file = `[...document.querySelectorAll('[role="treeitem"]')].find(node => [...node.children].some(child => child.textContent.trim() === ${JSON.stringify(command.file)}))`;
  await click(file, '打开 ' + command.file);
  if (command.nextRows && !(await js(win, `!!${cell}`))) {
    await click(selector('button[aria-label="下一组行"]'), '下一组行');
  }
  await until(has(command.before), '读到原文');
  if (command.format === 'docx') {
    await until(`(() => {
      const host = ${selector('.office-docx')};
      const target = [...host.querySelectorAll('p')].find(node => node.textContent.includes(${JSON.stringify(command.before)}));
      if (!target) return false;
      const range = document.createRange(); range.selectNodeContents(target);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      host.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return true;
    })()`, 'Word 选区');
  } else await click(cell, 'Excel 单元格');
  await click(label('Pi 局部改稿'), '打开改稿');
  if (command.source) {
    const source = selector('select[aria-label="选用 PDF 原文"]');
    await until(`(() => {
      const select = ${source};
      const option = [...(select?.options ?? [])].find(item => item.textContent.startsWith(${JSON.stringify(command.source)} + ' · '));
      if (!option) return false;
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, '选择 PDF 原文');
  }
  const instruction = selector('textarea[aria-label="Office 改稿要求"]');
  await until(`(() => {
    const box = ${instruction}; if (!box) return false;
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(box,'改为指定值');
    box.dispatchEvent(new Event('input',{bubbles:true})); return true;
  })()`, '填入改稿要求');
  await click(label('生成改稿预览'), '生成预览');
  await click(label('确认写入'), '确认写入 ' + command.format);
  await until(has(command.after), '改稿回读');
  await until(`!!${undo}`, '撤销入口');
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: true,
    width: 1360,
    height: 900,
    webPreferences: {
      preload: PRELOAD,
      partition: `maxma-model-r13-${process.pid}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const consoleErrors = [];
  const consoleWarnings = [];
  win.webContents.on("console-message", (_e, level, message) => {
    if (String(message).startsWith("ResizeObserver loop")) return;
    // Electron console-message level：2=warning，3=error。
    if (level >= 3) consoleErrors.push(String(message));
    else if (level === 2) consoleWarnings.push(String(message));
  });


  await win.loadURL(BASE + "/");
  await js(win, `(() => {
    localStorage.setItem('maxma_session_id', ${JSON.stringify(SESSION_ID)});
    localStorage.setItem('maxma_selected_provider', ${JSON.stringify(PROVIDER_ID)});
    localStorage.setItem('maxma_selected_model', ${JSON.stringify(MODEL_NAME)});
    window.__modelTestClicks = [];
    return true;
  })()`);
  await win.webContents.reload();
  await sleep(5000);
  win.show();
  win.focus();

  // Click real confirmation buttons in the UI; never execute workbench tools.
  const clicker = setInterval(() => {
    js(win, `(() => {
      window.__modelTestClicks = window.__modelTestClicks || [];
      const cards = [...document.querySelectorAll('[data-slot="ask-card"], [data-slot="approval-dock"]')].filter((n) => visible(n) && n.getAttribute('aria-busy') !== 'true');
      function visible(el) { return el && el.getClientRects().length > 0; }
      for (const card of cards) {
        const question = (card.querySelector('.pending-dock-question')?.textContent || '').slice(0, 240);
        if (card.getAttribute('data-slot') === 'approval-dock') {
          const btn = [...card.querySelectorAll('button')].find((b) => !b.disabled && b.textContent.trim() === '批准');
          if (btn) { window.__modelTestClicks.push({ kind: 'approval', question, choice: '批准' }); btn.click(); }
          continue;
        }
        const buttons = [...card.querySelectorAll('.pending-dock-option-button')].filter((b) => !b.disabled);
        if (!buttons.length) continue;
        const preferred = buttons.find((b) => /按大纲开始制作|按方案开始制作/.test(b.textContent)) || buttons[0];
        window.__modelTestClicks.push({ kind: 'choice', question, choice: (preferred.textContent || '').trim().slice(0, 120) });
        preferred.click();
      }
      return true;
    })()`).catch(() => {});
  }, 1500);

  let lastSeq = 0;
  try {
    while (true) {
      const { command } = await ctrl(`/command?after=${lastSeq}`);
      if (!command) { await sleep(400); continue; }
      lastSeq = command.seq;
      try {
        let data = null;
        if (command.action === "send_prompt") data = await sendPrompt(win, command.text);
        else if (command.action === "collect") data = { ...(await collect(win)), consoleErrors: [...consoleErrors], consoleWarnings: [...consoleWarnings] };
        else if (command.action === "evidence_verify") await verifyEvidence(win, command);
        else if (command.action === "deck_evidence_verify") data = await verifyDeckEvidence(win, command);
        else if (command.action === "office_edit" || command.action === "office_undo") await verifyOfficeEdit(win, command);
        else if (command.action === "deck_draft_capture") data = await verifyDeckEvidence(win, { ...command, stage: "capture" });
        await ctrl("/result", { method: "POST", body: JSON.stringify({ seq: command.seq, ok: true, data }) });
        if (command.action === "finish") {
          clearInterval(clicker);
          setTimeout(() => app.exit(0), 300);
          return;
        }
      } catch (error) {
        await ctrl("/result", { method: "POST", body: JSON.stringify({ seq: command.seq, ok: false, error: String(error?.message || error) }) }).catch(() => {});
        if (command.action === "finish") { app.exit(1); return; }
      }
    }
  } catch (error) {
    clearInterval(clicker);
    process.stderr.write(`driver fatal: ${String(error?.message || error)}\n`);
    app.exit(1);
  }
});
