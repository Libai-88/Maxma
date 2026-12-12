/**
 * scripts/_ui-ws-outage-driver.cjs — 断线重连的真实界面驱动。
 *
 * 由 `scripts/verify-ws-outage.mjs` 启动；随仓库分发，不是临时文件。
 *
 * 输入（环境变量）：
 *   DRIVE_PROXY_BASE  代理地址（HTTP 与 WS 都走它）
 *   DRIVE_REPLY       假模型完整回复正文（第二轮必须原样出现）
 *   DRIVE_SESSION_ID  已建好的会话 id
 *   DRIVE_PROVIDER    假渠道 id
 *   DRIVE_MODEL       假模型名
 *   DRIVE_SCENARIO    single（默认）| two-window
 *   DRIVE_SHOT_DIR    可选，截图落盘目录
 *
 * 输出：stdout 一行 `DRIVE_RESULT {json}`；退出码 0 = 本场景通过。
 *
 * ## 为什么用代理断 WS，不用 CDP offline
 *
 * CDP 的 `Network.emulateNetworkConditions(offline=true)` 会把 HTTP 一起断掉，
 * 页面本身也加载不了，分不清「页面加载失败」和「只有 WS 断线」。代理只拒绝
 * WS upgrade / 踢掉上游 WS，HTTP 仍 200，正好复现「后端活着、只有 WS 不通」。
 */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

const PROXY = process.env.DRIVE_PROXY_BASE;
const REPLY = process.env.DRIVE_REPLY || "";
const SESSION_ID = process.env.DRIVE_SESSION_ID || "";
const PROVIDER_ID = process.env.DRIVE_PROVIDER || "";
const MODEL_NAME = process.env.DRIVE_MODEL || "";
const SCENARIO = process.env.DRIVE_SCENARIO || "single";
const SHOT_DIR = process.env.DRIVE_SHOT_DIR || "";

const SEL = {
  input: '[data-slot="composer"] textarea',
  send: '[data-slot="composer"] button[aria-label="Send"]',
  stop: '[data-slot="composer"] button[aria-label="Stop"]',
  notice: '[data-slot="connection-notice"]',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 调代理控制面：set=allow|block、close=1、closeOldest=1。 */
function ctl(query) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${PROXY}/__ctl?${query}`, (res) => {
      let body = "";
      res.on("data", (c) => { body += String(c); });
      res.on("end", () => {
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("代理控制面超时")));
  });
}

function js(win, code) {
  return win.webContents.executeJavaScript(code, true);
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch { /* 页面切换/重载期间忽略 */ }
    await sleep(250);
  }
  throw new Error(`等待超时：${label}（${timeoutMs}ms）`);
}

async function readState(win) {
  return js(win, `(() => {
    const notice = document.querySelector('${SEL.notice}');
    const stop = document.querySelector('${SEL.stop}');
    const send = document.querySelector('${SEL.send}');
    const input = document.querySelector('${SEL.input}');
    return {
      notice: notice ? notice.innerText : null,
      streaming: !!stop,
      sendDisabled: send ? send.disabled : null,
      hasInput: !!input,
      body: document.body ? document.body.innerText.slice(0, 8000) : "",
    };
  })()`).catch(() => ({ notice: null, streaming: false, sendDisabled: null, hasInput: false, body: "" }));
}

async function openWindow(label) {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: { sandbox: true, contextIsolation: true },
  });

  const logs = [];
  win.webContents.on("console-message", (_e, level, message) => {
    // 只收 error（3）；断线时前端会打 [chat] warn，是预期噪声，不能当失败。
    if (level >= 3) logs.push(message);
  });
  win.webContents.on("render-process-gone", (_e, detail) => {
    logs.push("render-process-gone: " + JSON.stringify(detail));
  });

  await win.loadURL(PROXY + "/");
  if (SESSION_ID) {
    await js(win, `(() => {
      localStorage.setItem('maxma_session_id', ${JSON.stringify(SESSION_ID)});
      ${PROVIDER_ID ? `localStorage.setItem('maxma_selected_provider', ${JSON.stringify(PROVIDER_ID)});` : ""}
      ${MODEL_NAME ? `localStorage.setItem('maxma_selected_model', ${JSON.stringify(MODEL_NAME)});` : ""}
      return true;
    })()`).catch(() => null);
    await win.webContents.reload();
    await sleep(2500);
    logs.length = 0;
  }

  await waitFor(async () => (await readState(win)).hasInput, 60_000, `${label} 聊天输入框`);
  // 给 WS 一点时间完成握手；后面要读「没有断线提示」的初始态。
  await sleep(1200);
  return { win, logs };
}

async function typeAndSend(win, text) {
  await js(win, `(() => {
    const ta = document.querySelector('${SEL.input}');
    if (!ta) return false;
    ta.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return ta.value;
  })()`);

  await waitFor(async () => (await readState(win)).sendDisabled === false, 20_000, "发送按钮可用");
  const clicked = await js(win, `(() => {
    const btn = document.querySelector('${SEL.send}');
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`);
  if (!clicked) throw new Error("发送按钮点击失败");
}

async function shot(win, name) {
  if (!SHOT_DIR) return null;
  try {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const file = path.join(SHOT_DIR, name);
    const image = await win.webContents.capturePage();
    fs.writeFileSync(file, image.toPNG());
    return file;
  } catch (err) {
    return "shot-error: " + String(err && err.message ? err.message : err);
  }
}

async function runSingle() {
  const { win, logs } = await openWindow("single");
  const result = {
    scenario: "single",
    stage: "start",
    initialConnected: false,
    noticeSeen: false,
    streamingStopped: false,
    interrupted: false,
    reconnected: false,
    secondReplySeen: false,
    consoleErrors: logs,
  };

  try {
    const before = await readState(win);
    result.initialConnected = before.notice === null;
    if (!result.initialConnected) throw new Error("初始状态就有断线提示");

    await typeAndSend(win, "请输出一段较长的验证语");
    result.stage = "first-sent";
    await waitFor(async () => (await readState(win)).streaming, 15_000, "第一轮流式开始");
    // 让第一个 token 真正落到界面，再掐断；否则可能在请求还没出站时就断了。
    await sleep(700);
    result.stage = "first-streaming";
    result.streamingShot = await shot(win, "01-streaming.png");

    result.cut = await ctl("set=block&close=1");
    await waitFor(async () => {
      const s = await readState(win);
      return !!s.notice && s.notice.includes("连接已断开");
    }, 12_000, "断线提示");
    result.noticeSeen = true;
    result.noticeText = (await readState(win)).notice;

    await waitFor(async () => (await readState(win)).streaming === false, 10_000, "流式停止");
    result.streamingStopped = true;
    await waitFor(async () => (await readState(win)).body.includes("连接中断"), 10_000, "中断轮次标记");
    result.interrupted = true;
    result.interruptedText = (await readState(win)).body.includes("回复未完成");
    result.disconnectedShot = await shot(win, "02-disconnected.png");

    await ctl("set=allow");
    await waitFor(async () => (await readState(win)).notice === null, 30_000, "自动重连");
    result.reconnected = true;
    result.stage = "reconnected";
    await sleep(800);

    await typeAndSend(win, "请再输出一次验证语");
    await waitFor(async () => (await readState(win)).body.includes(REPLY), 45_000, "第二轮完整回复");
    result.secondReplySeen = true;
    result.reconnectedShot = await shot(win, "03-reconnected.png");
    result.stage = "done";
  } catch (err) {
    result.error = String(err && err.message ? err.message : err);
    result.pageText = (await readState(win)).body;
  }

  result.consoleErrors = logs;
  result.ok = !!(result.initialConnected && result.noticeSeen && result.streamingStopped &&
    result.interrupted && result.reconnected && result.secondReplySeen);
  return result;
}

async function runTwoWindow() {
  const a = await openWindow("A");
  // 等 A 的 WS 先建立，确保 closeOldest 踢的是 A 而不是 B。
  await sleep(1500);
  const b = await openWindow("B");
  await sleep(1500);

  const result = {
    scenario: "two-window",
    stage: "start",
    initialBothConnected: false,
    oldestNoticed: false,
    otherStayedConnected: false,
    oldestReconnected: false,
    bothConnectedAfter: false,
    consoleErrors: [...a.logs, ...b.logs],
  };

  try {
    const sa = await readState(a.win);
    const sb = await readState(b.win);
    result.initialBothConnected = sa.notice === null && sb.notice === null;
    if (!result.initialBothConnected) throw new Error("初始状态并非两个窗口都已连接");

    result.close = await ctl("closeOldest=1");
    await waitFor(async () => {
      const s = await readState(a.win);
      return !!s.notice && s.notice.includes("连接已断开");
    }, 12_000, "A 窗口断线提示");
    result.oldestNoticed = true;

    // B 在 A 重连期间必须一直干净；多观察 3 秒，避免只扫到一个瞬间。
    for (let i = 0; i < 12; i++) {
      const sbDuring = await readState(b.win);
      if (sbDuring.notice !== null) {
        result.otherNoticeText = sbDuring.notice;
        throw new Error(`B 窗口被误伤：${sbDuring.notice}`);
      }
      await sleep(250);
    }
    result.otherStayedConnected = true;

    await waitFor(async () => (await readState(a.win)).notice === null, 30_000, "A 自动重连");
    result.oldestReconnected = true;
    const saEnd = await readState(a.win);
    const sbEnd = await readState(b.win);
    result.bothConnectedAfter = saEnd.notice === null && sbEnd.notice === null;
    result.stage = "done";
  } catch (err) {
    result.error = String(err && err.message ? err.message : err);
    result.pageTextA = (await readState(a.win)).body;
    result.pageTextB = (await readState(b.win)).body;
  }

  result.consoleErrors = [...a.logs, ...b.logs];
  result.ok = !!(result.initialBothConnected && result.oldestNoticed &&
    result.otherStayedConnected && result.oldestReconnected && result.bothConnectedAfter);
  return result;
}

app.whenReady().then(async () => {
  let result;
  try {
    result = SCENARIO === "two-window" ? await runTwoWindow() : await runSingle();
  } catch (err) {
    result = {
      scenario: SCENARIO,
      stage: "fatal",
      ok: false,
      error: String(err && err.stack ? err.stack : err),
    };
  }
  process.stdout.write("DRIVE_RESULT " + JSON.stringify(result) + "\n");
  setTimeout(() => app.exit(result.ok ? 0 : 1), 80);
});
