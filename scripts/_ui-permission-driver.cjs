/**
 * scripts/_ui-permission-driver.cjs — 四档权限的真实界面矩阵驱动。
 *
 * 由 `scripts/verify-ui-permission-modes.mjs` 启动；随仓库分发。
 *
 * 对每个档位做五件事：
 *   1. 选择器渲染四档，当前档有 aria-checked
 *   2. 点选后 PUT 成功、aria-checked 跟随
 *   3. GET /api/sessions/:id/permission-mode 返回同一档
 *   4. 同会话第二个窗口不刷新也能收到 permission_mode_updated
 *   5. 刷新页面后档位仍保持
 *
 * 再做两轮真实工具探针：
 *   WRITE_PROBE → remember_memory（写，落在临时 MAXMA_DATA_DIR）
 *   BASH_PROBE  → bash（执行类）
 * 断言 read_only 硬拒绝、ask 弹审批、operate 写放行/执行审批、auto 全放行。
 */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow } = require("electron");
const http = require("node:http");

const BASE = process.env.DRIVE_BASE;
const SESSION_ID = process.env.DRIVE_SESSION_ID || "";
const PROVIDER_ID = process.env.DRIVE_PROVIDER || "";
const MODEL_NAME = process.env.DRIVE_MODEL || "";
const TOKEN = process.env.DRIVE_TOKEN || "";
const MODE_LABELS = JSON.parse(process.env.DRIVE_MODE_LABELS || "{}");
const MODE_ORDER = ["read_only", "ask", "operate", "auto"];
const SHOT_DIR = process.env.DRIVE_SHOT_DIR || "";

const SEL = {
  input: '[data-slot="composer"] textarea',
  send: '[data-slot="composer"] button[aria-label="Send"]',
  stop: '[data-slot="composer"] button[aria-label="Stop"]',
  more: 'button[aria-label="更多会话操作"]',
  group: '[role="radiogroup"][aria-label="权限模式"]',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function js(win, code) {
  return win.webContents.executeJavaScript(code, true);
}

function apiGet(path) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${BASE}${path}`, { headers: { "x-maxma-token": TOKEN } }, (res) => {
      let body = "";
      res.on("data", (c) => { body += String(c); });
      res.on("end", () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }); } catch (err) { reject(err); }
      });
    });
    req.on("error", reject);
    req.setTimeout(8000, () => req.destroy(new Error("API GET 超时")));
  });
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch { /* 页面重载期间忽略 */ }
    await sleep(250);
  }
  throw new Error(`等待超时：${label}（${timeoutMs}ms）`);
}

async function readState(win) {
  return js(win, `(() => {
    const input = document.querySelector('${SEL.input}');
    const send = document.querySelector('${SEL.send}');
    const stop = document.querySelector('${SEL.stop}');
    const group = document.querySelector('${SEL.group}');
    const options = group ? [...group.querySelectorAll('button[role="radio"]')].map((b) => ({
      text: b.innerText,
      checked: b.getAttribute('aria-checked') === 'true',
      disabled: b.disabled,
    })) : [];
    return {
      hasInput: !!input,
      sendDisabled: send ? send.disabled : null,
      streaming: !!stop,
      options,
      body: document.body ? document.body.innerText.slice(0, 12000) : "",
      approvalButtons: [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === '批准').length,
    };
  })()`).catch(() => ({ hasInput: false, sendDisabled: null, streaming: false, options: [], body: "", approvalButtons: 0 }));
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
    if (level >= 3) logs.push(message);
  });
  win.webContents.on("render-process-gone", (_e, detail) => {
    logs.push("render-process-gone: " + JSON.stringify(detail));
  });

  await win.loadURL(BASE + "/");
  await js(win, `(() => {
    localStorage.setItem('maxma_session_id', ${JSON.stringify(SESSION_ID)});
    ${PROVIDER_ID ? `localStorage.setItem('maxma_selected_provider', ${JSON.stringify(PROVIDER_ID)});` : ""}
    ${MODEL_NAME ? `localStorage.setItem('maxma_selected_model', ${JSON.stringify(MODEL_NAME)});` : ""}
    return true;
  })()`).catch(() => null);
  await win.webContents.reload();
  await sleep(2500);
  logs.length = 0;

  await waitFor(async () => (await readState(win)).hasInput, 60_000, `${label} 聊天输入框`);
  await sleep(1000);
  return { win, logs };
}

async function openMenu(win) {
  const already = await js(win, `!!document.querySelector('${SEL.group}')`).catch(() => false);
  if (already) return;
  const clicked = await js(win, `(() => {
    const btn = document.querySelector('${SEL.more}');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!clicked) throw new Error("找不到「更多会话操作」按钮");
  await waitFor(async () => (await readState(win)).options.length === 4, 10_000, "权限选择器四档");
}

async function clickMode(win, mode) {
  const label = MODE_LABELS[mode];
  if (!label) throw new Error(`缺少 ${mode} 的界面文案`);
  await waitFor(async () => {
    const s = await readState(win);
    const opt = s.options.find((o) => o.text.includes(label));
    return !!opt && !opt.disabled;
  }, 10_000, `${mode} 选项可点`);

  const clicked = await js(win, `(() => {
    const group = document.querySelector('${SEL.group}');
    if (!group) return false;
    const btn = [...group.querySelectorAll('button[role="radio"]')].find((b) => b.innerText.includes(${JSON.stringify(label)}));
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`点击 ${mode} 失败`);

  await waitFor(async () => {
    const s = await readState(win);
    const opt = s.options.find((o) => o.text.includes(label));
    return !!opt && opt.checked;
  }, 15_000, `${mode} aria-checked`);
}

async function currentUiMode(win) {
  const s = await readState(win);
  const hit = s.options.find((o) => o.checked);
  if (!hit) return null;
  return MODE_ORDER.find((m) => hit.text.includes(MODE_LABELS[m])) ?? null;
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
    const fs = require("node:fs");
    const path = require("node:path");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const file = path.join(SHOT_DIR, name);
    const image = await win.webContents.capturePage();
    fs.writeFileSync(file, image.toPNG());
    return file;
  } catch (err) {
    return "shot-error: " + String(err && err.message ? err.message : err);
  }
}

/**
 * 发一轮工具探针，直到界面出现 `[probe:<id>]`。
 * 审批卡出现时点一次「批准」；预期无审批却出现，也点掉以免卡住，同时记 unexpected。
 */
async function runProbe(win, mode, kind, counter, expectApproval) {
  const probeId = `${kind.toLowerCase()}_${mode}_${counter}`;
  const marker = `[probe:${probeId}]`;
  const prompt = kind === "WRITE"
    ? `请执行 WRITE_PROBE_${mode}_${counter} 写入一条验证记忆`
    : `请执行 BASH_PROBE_${mode}_${counter} 输出验证字符串`;

  const result = {
    probeId,
    kind,
    expectApproval,
    approvalSeen: false,
    unexpectedApproval: false,
    denied: false,
    finalSeen: false,
    error: null,
  };

  try {
    await typeAndSend(win, prompt);
    let clicked = false;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const s = await readState(win);
      if (s.body.includes(marker)) {
        result.finalSeen = true;
        // 只检查本条探针标记之后的文本；聊天区会累积历史，
        // 直接搜整页会把上一档 read_only 的拒绝文案误算到当前档。
        const at = s.body.lastIndexOf(marker);
        const segment = at >= 0 ? s.body.slice(at, at + 3000) : "";
        result.denied = segment.includes("当前权限模式只读");
        break;
      }
      if (s.approvalButtons > 0) {
        if (!result.approvalSeen) result.approvalSeen = true;
        if (!expectApproval && !result.unexpectedApproval) result.unexpectedApproval = true;
        if (!clicked) {
          clicked = true;
          await js(win, `(() => {
            const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '批准');
            if (!btn) return false;
            btn.click();
            return true;
          })()`);
        }
      }
      await sleep(250);
    }
    if (!result.finalSeen) throw new Error(`探针 ${probeId} 未出现最终标记`);
  } catch (err) {
    result.error = String(err && err.message ? err.message : err);
  }
  return result;
}

function judgeMode(mode, row) {
  const w = row.write;
  const b = row.bash;
  const base = row.optionCount === 4 && row.clicked && row.rest && row.broadcast && row.reloaded;
  if (!base) return false;
  if (!w.finalSeen || !b.finalSeen) return false;
  if (mode === "read_only") {
    return w.denied && !w.approvalSeen && b.denied && !b.approvalSeen;
  }
  if (mode === "ask") {
    return w.approvalSeen && !w.unexpectedApproval && !w.denied &&
      b.approvalSeen && !b.unexpectedApproval && !b.denied;
  }
  if (mode === "operate") {
    return !w.approvalSeen && !w.denied &&
      b.approvalSeen && !b.unexpectedApproval && !b.denied;
  }
  if (mode === "auto") {
    return !w.approvalSeen && !w.denied && !b.approvalSeen && !b.denied;
  }
  return false;
}

app.whenReady().then(async () => {
  const result = { ok: false, stage: "start", modes: [], consoleErrors: [] };
  let a = null;
  let b = null;

  try {
    a = await openWindow("A");
    await openMenu(a.win);
    const initial = await readState(a.win);
    result.initialOptionCount = initial.options.length;
    if (initial.options.length !== 4) throw new Error(`初始选择器不是四档：${initial.options.length}`);

    const meta = await apiGet(`/api/sessions/${encodeURIComponent(SESSION_ID)}/permission-mode`);
    result.availableModes = meta.body?.available_permission_modes ?? null;
    if (meta.status !== 200) throw new Error(`GET permission-mode HTTP ${meta.status}`);
    if (!Array.isArray(result.availableModes) || result.availableModes.length !== 4) {
      throw new Error(`available_permission_modes 不是四档：${JSON.stringify(result.availableModes)}`);
    }

    b = await openWindow("B");
    await openMenu(b.win);

    let counter = 0;
    for (const mode of MODE_ORDER) {
      counter += 1;
      const row = {
        mode,
        optionCount: (await readState(a.win)).options.length,
        clicked: false,
        rest: false,
        broadcast: false,
        reloaded: false,
        write: null,
        bash: null,
      };

      await clickMode(a.win, mode);
      row.clicked = (await currentUiMode(a.win)) === mode;

      const got = await apiGet(`/api/sessions/${encodeURIComponent(SESSION_ID)}/permission-mode`);
      row.restMode = got.body?.permission_mode ?? null;
      row.rest = got.status === 200 && row.restMode === mode;

      // B 窗口不刷新，靠 permission_mode_updated 收敛。
      await waitFor(async () => (await currentUiMode(b.win)) === mode, 10_000, `B 窗口收到 ${mode}`);
      row.broadcast = true;

      // 刷新 A，确认 GET 首屏恢复的是同一档。
      await a.win.webContents.reload();
      await waitFor(async () => (await readState(a.win)).hasInput, 60_000, "刷新后输入框");
      await sleep(1200);
      await openMenu(a.win);
      await waitFor(async () => (await currentUiMode(a.win)) === mode, 15_000, `刷新后保持 ${mode}`);
      row.reloaded = true;

      const expectWriteApproval = mode === "ask";
      const expectBashApproval = mode === "ask" || mode === "operate";
      row.write = await runProbe(a.win, mode, "WRITE", counter, expectWriteApproval);
      row.bash = await runProbe(a.win, mode, "BASH", counter, expectBashApproval);
      row.ok = judgeMode(mode, row);
      row.shot = await shot(a.win, `${String(counter).padStart(2, "0")}-${mode}.png`);
      result.modes.push(row);
      console.log(`[${mode}] ${row.ok ? "PASS" : "FAIL"} ${JSON.stringify(row)}`);
    }

    result.consoleErrors = [...a.logs, ...b.logs];
    const unexpected = result.consoleErrors.filter((line) => !/WebSocket|ws:\/\//i.test(line));
    if (unexpected.length) {
      result.consoleErrorSample = unexpected.slice(0, 8);
    }
    result.ok = result.modes.length === 4 && result.modes.every((r) => r.ok) && unexpected.length === 0;
    result.stage = "done";
  } catch (err) {
    result.error = String(err && err.message ? err.message : err);
    if (a) result.pageTextA = (await readState(a.win)).body;
    if (b) result.pageTextB = (await readState(b.win)).body;
    result.consoleErrors = [...(a?.logs ?? []), ...(b?.logs ?? [])];
  }

  process.stdout.write("DRIVE_RESULT " + JSON.stringify(result) + "\n");
  setTimeout(() => app.exit(result.ok ? 0 : 1), 80);
});
