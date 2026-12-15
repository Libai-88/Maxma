/**
 * scripts/_ui-chat-driver.cjs — 用 Electron 驱动真实前端界面的最小主进程。
 *
 * 由 `scripts/verify-ui-chat-roundtrip.mjs` 启动；**不是**给人单独跑的脚本，
 * 但它随仓库分发（不是临时文件）—— 原因见 `verify-ui-chat-roundtrip.mjs` 里的注释：
 * 内联成模板字符串要在 `String.raw` 里再转义反引号，实测极易写错。
 *
 * 输入（环境变量）：`DRIVE_BASE`（后端地址）、`DRIVE_REPLY`（期望在界面上出现的正文）。
 * 输出：stdout 一行 `DRIVE_RESULT {json}`，退出码 0 = 界面出现回复。
 *
 * ## ⚠️⚠️ 关于 `require("electron")`：必须写**裸模块名**，不能写路径
 *
 * Electron 运行时对 `require("electron")` 做了**特殊接管**：它返回的是 Electron 的
 * 主进程 API（`app` / `BrowserWindow` …）。而 `desktop/node_modules/electron` 这个
 * **npm 包**导出的是**可执行文件路径字符串**（给 `spawn` 用的那种），
 * 两者同名不同物。
 *
 * 实测踩过两轮，症状完全不同、都很有误导性：
 *   1. 写 `require("electron")` 但进程被 `ELECTRON_RUN_AS_NODE` 退化成纯 Node
 *      ⇒ 找不到模块（因为那时走的是普通 CJS 解析，而 scripts/ 向上找不到
 *      desktop/node_modules）。
 *   2. 改成 `require(path.join(__dirname,"..","desktop","node_modules","electron"))`
 *      ⇒ Electron 能起来，但拿到的是 npm 包对象 ⇒
 *      `TypeError: Cannot read properties of undefined (reading 'whenReady')`。
 *
 * 正解是**裸模块名 + 清掉 ELECTRON_RUN_AS_NODE**（两者缺一不可）：
 * Electron 自己会接管解析，不依赖本文件的相对位置。
 */
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.ELECTRON_NO_ATTACH_CONSOLE;

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");

const BASE = process.env.DRIVE_BASE;
const REPLY = process.env.DRIVE_REPLY;
const SESSION_ID = process.env.DRIVE_SESSION_ID || "";
const PROVIDER_ID = process.env.DRIVE_PROVIDER || "";
const MODEL_NAME = process.env.DRIVE_MODEL || "";

/**
 * 界面选择器 —— **React 重写后的真实钩子**。
 *
 * ⚠️ 这份驱动曾经查 `.input-area` / `.btn-send` / `.chat-connection-error-text`，
 * 那是 Vue 时代的类名。2026-11-11 前端重写为 React + shadcn 后这三个类都不存在了，
 * 于是脚本永远停在「输入框始终没出现」——而它被列为交付前的真实验证手段之一，
 * 也就是说**这条验证路径静默失效了近两周**（当时只记了"Vue 测试套件退役"，
 * 没提这个仍被当作现役手段的脚本）。
 *
 * 现在的真实钩子（改界面时请同步这里）：
 *   - 输入框：`components/ui/composer.tsx` 的 textarea（ChatInput 传 `aria-label`）
 *   - 发送按钮：同一文件的 Button，`aria-label` 随界面语言变化（当前为「发送消息」，默认 "Send"）
 * 优先用 aria-label / data-slot 这类**语义钩子**，不用样式类名——样式会随设计改，
 * 语义钩子改的时候通常也会顺手改测试。
 */
const SEL = {
  input: '[data-slot="composer"] textarea',
  send: '[data-slot="composer"] button[aria-label="发送消息"], [data-slot="composer"] button[aria-label="Send"]',
  stop: '[data-slot="composer"] button[aria-label="停止生成"], [data-slot="composer"] button[aria-label="停止命令"], [data-slot="composer"] button[aria-label="Stop"]',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: { sandbox: true, contextIsolation: true },
  });

  const logs = [];
  win.webContents.on("console-message", (_e, level, message) => {
    if (level >= 2) logs.push(message); // warning / error
  });
  win.webContents.on("render-process-gone", (_e, d) => logs.push("render-process-gone: " + JSON.stringify(d)));

  // 不需要注入 token：前端自己会在首次 API 调用时从 BASE + "/auth/token" 取
  //（web/src/api/index.ts 的 ensureTokenLoaded），也没有 localStorage 持久化。
  await win.loadURL(BASE + "/");

  // 选中假渠道：否则界面会沿用上次真实渠道（实测跑到 MiMo 免费额度上，
  // 上游 429 直接结束回合，验收窗口自然不会出现——这不是界面缺陷）。
  // 先把 session/provider/model 写进 localStorage，再 reload 让应用读到。
  if (SESSION_ID) {
    await win.webContents.executeJavaScript(`(() => {
      localStorage.setItem('maxma_session_id', ${JSON.stringify(SESSION_ID)});
      ${PROVIDER_ID ? `localStorage.setItem('maxma_selected_provider', ${JSON.stringify(PROVIDER_ID)});` : ''}
      ${MODEL_NAME ? `localStorage.setItem('maxma_selected_model', ${JSON.stringify(MODEL_NAME)});` : ''}
      return true;
    })()`).catch(() => null);
    await win.webContents.reload();
    await sleep(3000);
    logs.length = 0;
  }

  const result = { stage: "start", replySeen: false, sendEnabled: false, consoleErrors: logs };

  try {
    // 1) 等输入框出现
    //
    // ⚠️⚠️ 顺序很重要：**必须先打字、再看发送按钮是否可用**。
    // 发送按钮的 `:disabled` 表达式是
    //   `(!text.trim() && …) || disabled || noProvider || !canSend`
    // —— 第一项就是"输入框为空"。所以"一上来按钮就是禁用的"是**正常状态**，
    // 不是故障。第一版驱动先查按钮可用性、再打字，于是必然等到超时，
    // 而且 `title` 为空（因为 `noProvider` / `!canSend` 都为假），
    // 排查时完全指不到真因。实测踩过这一轮。
    let inputReady = false;
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      const has = await win.webContents
        .executeJavaScript("!!document.querySelector('" + SEL.input + "')")
        .catch(() => false);
      if (has) {
        inputReady = true;
        break;
      }
    }
    if (!inputReady) throw new Error("聊天输入框始终没出现（界面可能停在引导页或未渲染）");
    result.stage = "input-ready";

    // 2) 输入文本：用原生 value setter 再派发 input 事件，让 React 的受控组件收到
    //
    // 注意：这里**不能**把 REPLY 本身写进用户消息。第一版写的是
    // `请回复：${REPLY}`，于是 `document.body.innerText` 在用户气泡里就命中了 REPLY——
    // 即使模型报错、根本没有回复，脚本也会判定"看到回复"（实测 2026-11-18 踩到）。
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('${SEL.input}');
      ta.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '请回复一句验证语');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return ta.value;
    })()`);

    // 3) 打字之后再等按钮可用（此时才真正检验 noProvider / canSend / disabled 三个门控）
    let sendUsable = false;
    let lastState = null;
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      const st = await win.webContents
        .executeJavaScript(`(() => {
          const ta = document.querySelector('${SEL.input}');
          const btn = document.querySelector('${SEL.send}');
          const stopBtn = document.querySelector('${SEL.stop}');
          return {
            hasInput: !!ta,
            hasSend: !!btn,
            disabled: btn ? btn.disabled : null,
            label: btn ? btn.getAttribute('aria-label') : null,
            streaming: !!stopBtn,
            inputValue: ta ? ta.value.slice(0, 20) : null,
            statusText: (document.body.innerText.match(/就绪|连接中|未连接|重连/) || [null])[0],
          };
        })()`)
        .catch(() => null);
      if (!st) continue;
      lastState = st;
      if (st.hasSend && st.disabled === false) {
        sendUsable = true;
        result.sendEnabled = true;
        result.stage = "send-enabled";
        break;
      }
      result.stage = "send-disabled:label=" + (st.label || "(无 aria-label)") + ",streaming=" + st.streaming;
    }
    if (!sendUsable) {
      result.gateState = lastState;
      throw new Error(
        "输入文本后发送按钮仍不可点（stage=" +
          result.stage +
          "，门控快照=" +
          JSON.stringify(lastState) +
          "）",
      );
    }

    // 4) 点发送
    const clicked = await win.webContents
      .executeJavaScript(`(() => {
        const btn = document.querySelector('${SEL.send}');
        if (!btn || btn.disabled) return false;
        btn.click();
        return true;
      })()`);
    if (!clicked) throw new Error("发送按钮点击失败");
    result.stage = "sent";

    // 4) 等界面上出现回复正文（流式结束后应落入气泡）
    for (let i = 0; i < 160; i++) {
      await sleep(500);
      const txt = await win.webContents.executeJavaScript("document.body.innerText").catch(() => "");
      if (txt && txt.includes(REPLY)) {
        result.replySeen = true;
        result.stage = "reply-seen";
        break;
      }
    }
    if (!result.replySeen) throw new Error("界面上始终没出现回复正文（stage=" + result.stage + "）");

    // 5) 下一轮提示 chips（NEXT-PROMPT-001）——它取代了原来的悬浮验收窗。
    //    这里验的正是"替换后仍然成立"的三件事：
    //    - 内联在输入框上方，position 不是 fixed（不再压住正文）；
    //    - 真的拿到了建议；
    //    - 点一条 → 文本进草稿、chips 收起，且不自动发送。
    let chips = null;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      chips = await win.webContents.executeJavaScript(`(() => {
        const box = document.querySelector('[data-slot="next-prompts"]');
        if (!box) return null;
        const buttons = [...box.querySelectorAll('button')].filter((b) => !b.getAttribute('aria-label'));
        if (buttons.length === 0) return { position: getComputedStyle(box).position, count: 0 };
        const r = box.getBoundingClientRect();
        return {
          position: getComputedStyle(box).position,
          count: buttons.length,
          first: buttons[0].textContent.trim(),
          rect: { y: Math.round(r.y), h: Math.round(r.height) },
        };
      })()`).catch(() => null);
      if (chips && chips.count > 0) break;
    }
    if (!chips || chips.count === 0) throw new Error("没有出现下一轮提示 chips（stage=" + result.stage + "）");
    if (chips.position === "fixed") throw new Error("下一轮提示被做成悬浮层，会压住正文：" + JSON.stringify(chips));
    result.promptChips = chips;
    result.stage = "prompt-chips";

    const picked = await win.webContents.executeJavaScript(`(() => {
      const box = document.querySelector('[data-slot="next-prompts"]');
      if (!box) return "";
      const btn = [...box.querySelectorAll('button')].find((b) => !b.getAttribute('aria-label'));
      if (!btn) return "";
      const text = btn.textContent.trim();
      btn.click();
      return text;
    })()`);
    if (!picked) throw new Error("点击第一条建议失败");
    await sleep(400);
    const draft = await win.webContents.executeJavaScript("(document.querySelector('#composer-textarea') || {}).value || ''");
    if (!draft.includes(picked)) throw new Error("点击建议后草稿里没有这句话：" + JSON.stringify({ picked, draft }));
    const chipsGone = await win.webContents.executeJavaScript("!document.querySelector('[data-slot=\"next-prompts\"]')").catch(() => false);
    if (!chipsGone) throw new Error("用掉一条建议后 chips 没有收起");
    result.promptPick = { picked, draftChars: draft.length, chipsGone };
    result.stage = "prompt-picked";
  } catch (err) {
    result.error = String(err && err.message ? err.message : err);
    result.pageText = await win.webContents
      .executeJavaScript("document.body.innerText.slice(0, 600)")
      .catch(() => "");
  }

  process.stdout.write("DRIVE_RESULT " + JSON.stringify(result) + "\n");
  app.exit(result.replySeen && result.promptPick ? 0 : 1);
});
