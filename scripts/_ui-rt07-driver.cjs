/**
 * scripts/_ui-rt07-driver.cjs — RT-07 真实前端界面 E2E 驱动（Electron Chromium 加载后端托管页面）。
 * 由 `scripts/verify-codex-ux-rt07.mjs` 拉起。通过裸模块名 require("electron")，调用前清掉 ELECTRON_RUN_AS_NODE。
 * 只做真实 DOM 操作（点击按钮、确认弹窗），文件内容与后端消息数由外层父进程独立复核，防界面假报。
 */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow } = require("electron");
const path = require("node:path");

const BASE = process.env.DRIVE_BASE;
const TOKEN = process.env.DRIVE_TOKEN;
const SESSION_ID = process.env.DRIVE_SESSION_ID;
const PROVIDER_ID = process.env.DRIVE_PROVIDER;
const MODEL_NAME = process.env.DRIVE_MODEL;
const REPLY1 = process.env.DRIVE_REPLY1;
const REPLY2 = process.env.DRIVE_REPLY2;
const MSG_ONE = process.env.DRIVE_MSG_ONE;
const MSG_TWO = process.env.DRIVE_MSG_TWO;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getBackendUserTurns() {
  try {
    const res = await fetch(`${BASE}/api/sessions/${SESSION_ID}/messages?limit=50`, { headers: { "x-maxma-token": TOKEN } });
    const j = await res.json();
    const msgs = Array.isArray(j.messages) ? j.messages : [];
    return { ok: res.ok, count: msgs.length, roles: msgs.map((m) => m.role), userCount: msgs.filter((m) => m.role === "human" || m.role === "user").length };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 960,
    webPreferences: {
      sandbox: false,
      contextIsolation: true,
      preload: path.join(__dirname, "..", "desktop", "electron", "preload.cjs"),
    },
  });
  const logs = [];
  win.webContents.on("console-message", (_e, level, message) => { if (level >= 2) logs.push(message); });
  const result = { ok: false, stage: "init", consoleErrors: logs };
  const exec = (code) => win.webContents.executeJavaScript(code);

  try {
    await win.webContents.session.clearCache();
    await win.loadURL(BASE + "/");
    await exec(`(() => {
      localStorage.setItem('maxma_session_id', ${JSON.stringify(SESSION_ID)});
      localStorage.setItem('maxma_selected_provider', ${JSON.stringify(PROVIDER_ID)});
      localStorage.setItem('maxma_selected_model', ${JSON.stringify(MODEL_NAME)});
      localStorage.setItem('maxmahere.workbench-ui.v2', JSON.stringify({ version: 3, isOpen: false, activeTab: 'changes' }));
      return true;
    })()`);
    await win.webContents.reload();
    await sleep(3500);
    result.stage = "reloaded";

    // 等聊天输入框出现
    let inputOk = false;
    for (let i = 0; i < 80; i++) {
      inputOk = await exec(`!!document.querySelector('[data-slot="composer"] textarea')`).catch(() => false);
      if (inputOk) break;
      await sleep(400);
    }
    if (!inputOk) throw new Error("聊天输入框未出现");

    const sendTurn = async (text, replyText) => {
      await exec(`(() => {
        const ta = document.querySelector('[data-slot="composer"] textarea');
        ta.focus();
        Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(text)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      let sendReady = false;
      for (let i = 0; i < 40; i++) {
        sendReady = await exec(`(() => {
          const b = document.querySelector('[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]');
          return Boolean(b && !b.disabled);
        })()`);
        if (sendReady) break;
        await sleep(250);
      }
      if (!sendReady) throw new Error("发送按钮不可用：" + text);
      await exec(`(() => {
        const b = document.querySelector('[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]');
        b.click(); return true;
      })()`);
      for (let i = 0; i < 120; i++) {
        const seen = await exec(`document.body.innerText.includes(${JSON.stringify(replyText)})`);
        if (seen) return true;
        await sleep(500);
      }
      throw new Error("未在界面等到模型回复：" + replyText);
    };

    await sendTurn(MSG_ONE, REPLY1);
    await sendTurn(MSG_TWO, REPLY2);
    result.turnsBefore = await getBackendUserTurns();
    result.uiTwoRepliesBefore = await exec(`document.body.innerText.includes(${JSON.stringify(REPLY1)}) && document.body.innerText.includes(${JSON.stringify(REPLY2)})`);

    // ── 1) 消息旁「回退到本轮之前」按钮 → 真实确认弹窗 → 服务端 undo → 界面刷新 ──
    result.rollbackBtnCount = await exec(`document.querySelectorAll('button[aria-label="回退到本轮之前"]').length`);
    if (!result.rollbackBtnCount || result.rollbackBtnCount < 2) throw new Error("消息旁未渲染「回退到本轮之前」按钮");
    await exec(`document.querySelectorAll('button[aria-label="回退到本轮之前"]')[0].click()`);
    let dialogInfo = null;
    for (let i = 0; i < 30; i++) {
      dialogInfo = await exec(`(() => {
        const dlg = document.querySelector('[role="alertdialog"]');
        if (!dlg) return null;
        return { text: dlg.innerText, buttons: [...dlg.querySelectorAll('button')].map((b) => b.textContent.trim()) };
      })()`);
      if (dialogInfo) break;
      await sleep(200);
    }
    result.rollbackDialog = dialogInfo;
    if (!dialogInfo || !dialogInfo.text.includes("只回退对话记录")) throw new Error("回退确认弹窗未出现或缺少诚实粒度说明");
    await exec(`(() => {
      const dlg = document.querySelector('[role="alertdialog"]');
      const b = [...dlg.querySelectorAll('button')].find((x) => x.textContent.trim() === '回退对话');
      b.click(); return true;
    })()`);

    let afterBody = "";
    let uiCleared = false;
    for (let i = 0; i < 40; i++) {
      afterBody = await exec("document.body.innerText");
      uiCleared = !afterBody.includes(REPLY1) && !afterBody.includes(REPLY2) && !afterBody.includes(MSG_ONE) && !afterBody.includes(MSG_TWO);
      if (uiCleared) break;
      await sleep(400);
    }
    result.rollbackUiCleared = uiCleared;
    result.turnsAfter = await getBackendUserTurns();
    if (!uiCleared || result.turnsAfter.userCount !== 0) throw new Error("回退后界面或服务端消息未清空：" + JSON.stringify({ uiCleared, after: result.turnsAfter }));
    result.stage = "turn-rollback-ok";

    // ── 2) 变更面板「回退」按钮 → 确认弹窗（明示整文件粒度）→ 后端 git 回退 + 界面刷新 ──
    if (!await exec(`!!document.querySelector('[aria-label="变更面板工作区"]')`)) {
      if (!await exec(`document.querySelector('[aria-label="工作台"]')?.getAttribute('aria-expanded') === 'true'`)) {
        await exec(`(() => { document.querySelector('button[aria-label="工作台"]')?.click(); return true; })()`);
      }
      await sleep(800);
      let palOpen = false;
      for (let i = 0; i < 20; i++) {
        await exec(`(() => { document.querySelector('button[aria-label="命令面板"]')?.click(); return true; })()`);
        await sleep(400);
        palOpen = await exec(`[...document.querySelectorAll('button, [role="option"], [cmdk-item], li, div')].some((el) => el.textContent.trim().startsWith('切到变更') && el.querySelectorAll('*').length < 12)`);
        if (palOpen) break;
      }
      if (palOpen) {
        await exec(`(() => {
          const els = [...document.querySelectorAll('button, [role="option"], [cmdk-item]')].filter((el) => el.textContent.includes('切到变更'));
          const target = els[0] || [...document.querySelectorAll('button, [role="option"]')].find((el) => el.textContent.trim().includes('切到变更'));
          if (target) target.click();
          return Boolean(target);
        })()`);
      }
    }
    let paneReady = false;
    for (let i = 0; i < 50; i++) {
      paneReady = await exec(`!!document.querySelector('[aria-label="变更面板工作区"]')`);
      if (paneReady) break;
      await sleep(400);
    }
    if (!paneReady) throw new Error("工作台变更面板未打开");

    // 等文件列表出现 notes.txt
    let rowReady = false;
    for (let i = 0; i < 50; i++) {
      rowReady = await exec(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('notes.txt') && b.textContent.includes('notes.txt'))`);
      if (rowReady) break;
      await sleep(300);
    }
    if (!rowReady) throw new Error("变更列表未出现 notes.txt");
    result.untrackedRevertBtnAbsent = await exec(`!document.querySelector('button[aria-label="回退工作区改动 untracked.txt"]')`);

    // 点开 diff
    await exec(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === null && x.textContent.includes('notes.txt') && x.textContent.trim().startsWith('工作区'));
      (b || [...document.querySelectorAll('button')].find((x) => x.textContent.includes('notes.txt'))).click(); return true;
    })()`);
    let diffSeen = false;
    for (let i = 0; i < 30; i++) {
      diffSeen = await exec(`document.body.innerText.includes('modified-by-agent')`);
      if (diffSeen) break;
      await sleep(300);
    }
    result.diffShownBefore = diffSeen;

    const hasRevertBtn = await exec(`!!document.querySelector('button[aria-label="回退工作区改动 notes.txt"]')`);
    if (!hasRevertBtn) throw new Error("未找到「回退工作区改动 notes.txt」按钮");
    await exec(`document.querySelector('button[aria-label="回退工作区改动 notes.txt"]').click()`);
    let fileDlg = null;
    for (let i = 0; i < 30; i++) {
      fileDlg = await exec(`(() => {
        const dlg = document.querySelector('[role="alertdialog"]');
        if (!dlg) return null;
        return { text: dlg.innerText, hasConfirm: [...dlg.querySelectorAll('button')].some((b) => b.textContent.trim() === '回退此文件') };
      })()`);
      if (fileDlg) break;
      await sleep(200);
    }
    result.fileDialog = fileDlg;
    if (!fileDlg || !fileDlg.text.includes("整文件") || !fileDlg.hasConfirm) throw new Error("文件回退弹窗未标注整文件粒度");
    await exec(`(() => {
      const dlg = document.querySelector('[role="alertdialog"]');
      [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === '回退此文件').click(); return true;
    })()`);

    let noticeSeen = false;
    for (let i = 0; i < 40; i++) {
      noticeSeen = await exec(`document.body.innerText.includes('已回退 notes.txt 的工作区改动')`);
      if (noticeSeen) break;
      await sleep(300);
    }
    result.fileRevertNoticeSeen = noticeSeen;
    result.ok = Boolean(result.rollbackUiCleared && result.turnsAfter.userCount === 0 && noticeSeen && result.untrackedRevertBtnAbsent);
    result.stage = "done";
  } catch (e) {
    result.error = e && e.message ? e.message : String(e);
  } finally {
    result.pageSnippet = await exec("document.body.innerText.slice(0, 900)").catch(() => "");
    console.log("DRIVE_RESULT " + JSON.stringify(result));
    app.exit(result.ok ? 0 : 1);
  }
});
