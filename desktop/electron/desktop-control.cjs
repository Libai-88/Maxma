/**
 * desktop-control.cjs — 桌面工具专用 HelperClient 封装（与语音 TTS 的 --tts-only 助手完全分离）。
 * 维护 UIA 快照控件 token → label 缓存（防模型伪造 targetLabel 洗白风险）、物理输入与急停状态。
 */
'use strict';

const path = require('node:path');
const { HelperClient } = require('./desktop-helper-client.cjs');

function createDesktopControl(opts) {
  const logger = opts.logger || console;
  const helper = opts.helperClient || new HelperClient({
    exePath: path.join(opts.bundleDir, 'helper', 'desktop-helper.exe'),
    ttsOnly: false,
    logger,
    workDir: opts.workDir,
  });
  const labels = new Map();
  let physicalSeq = 0;
  let emergencyStopped = false;
  let disposed = false;
  const hotkeySubs = new Set();
  let hooksActive = false;

  const offEvent = helper.onEvent((ev) => {
    if (ev.event === 'helper_down') { labels.clear(); physicalSeq++; }
    else if (ev.event === 'physical_input') { physicalSeq++; }
    else if (ev.event === 'emergency_stopped') { emergencyStopped = true; physicalSeq++; }
    else if (ev.event === 'hotkey') {
      const payload = { phase: String(ev.phase || ''), combo: String(ev.combo || ''), vk: Number(ev.vk || 0) };
      for (const fn of hotkeySubs) { try { fn(payload); } catch (err) { logger.warn?.('[hotkey] 订阅回调异常', err && err.message); } }
    }
  });

  function rememberSnapshot(snap) {
    if (!snap || !Array.isArray(snap.controls)) return;
    const hwnd = Number(snap.window?.hwnd || 0);
    const epoch = Number(snap.epoch || 0);
    for (const c of snap.controls) {
      if (c && c.id) {
        const entry = { id: String(c.id), name: String(c.name || ''), role: String(c.role || ''), hwnd, epoch };
        labels.set(c.id, entry);
        // 控件编号（SoM）：模型用编号当 targetId 时，同样要能在缓存里查到风险标签与所属窗口；
        // 16 位语义 id 是十六进制串，纯数字键不会与它冲突；编号全局递增不复用，旧编号不会指到别的控件。
        const n = Number(c.n);
        if (Number.isInteger(n) && n > 0) labels.set(String(n), entry);
      }
    }
    while (labels.size > 1200) {
      const oldest = labels.keys().next().value;
      if (!oldest) break;
      labels.delete(oldest);
    }
  }

  async function execute(cmd, args = {}, timeoutMs) {
    if (disposed) throw Object.assign(new Error('桌面控制助手已关闭'), { code: 'desktop_not_running' });
    if (emergencyStopped && !['snapshot', 'screenshot', 'status', 'ping'].includes(cmd)) {
      throw Object.assign(new Error('桌面控制已被急停（双击 Esc 或停止按钮），请先重新 desktop_observe 观察现场'), { code: 'emergency_stopped' });
    }
    const data = await helper.request(cmd, args, timeoutMs);
    if (cmd === 'snapshot') {
      rememberSnapshot(data);
      if (emergencyStopped) emergencyStopped = false;
    }
    return data;
  }

  async function panicStop() {
    emergencyStopped = true;
    physicalSeq++;
    try { await helper.request('panic-stop', {}, 3000); } catch { }
    return { stopped: true };
  }

  /** 订阅「按住说话」热键事件；返回退订函数。helper 不可用时不会收到任何事件。 */
  function onHotkey(fn) {
    if (typeof fn !== 'function') return () => {};
    hotkeySubs.add(fn);
    return () => hotkeySubs.delete(fn);
  }

  /** 配置热键；同时刷新 hooksActive（钩子是否真的挂上，决定要不要退回 Electron 全局热键）。 */
  async function setHotkey(cfg = {}) {
    const data = await helper.request('hotkey-set', {
      enabled: cfg.enabled !== false,
      vk: Number(cfg.vk) > 0 ? Number(cfg.vk) : 0x20,
      ctrl: cfg.ctrl !== false,
      alt: cfg.alt !== false,
      shift: cfg.shift === true,
      win: cfg.win === true,
    }, 3000);
    hooksActive = Boolean(data && data.hooksActive);
    return { ok: true, combo: data && data.combo ? data.combo : '', hooksActive };
  }

  async function probeHotkeyHooks() {
    const data = await helper.request('ping', {}, 3000);
    hooksActive = Boolean(data && data.hotkeyHooks);
    return { hooksActive, combo: data && data.hotkeyCombo ? data.hotkeyCombo : '' };
  }

  async function stop() {
    disposed = true;
    try { offEvent?.(); } catch { }
    labels.clear();
    await helper.stop().catch(() => {});
  }

  function stopSync() {
    disposed = true;
    try { offEvent?.(); } catch { }
    labels.clear();
    if (typeof helper.stopSync === 'function') helper.stopSync();
  }

  return {
    execute,
    panicStop,
    stop,
    stopSync,
    onHotkey,
    setHotkey,
    probeHotkeyHooks,
    isHotkeyHooksActive: () => hooksActive,
    isRunning: () => !disposed && helper.isRunning(),
    getCachedControl: (targetId) => labels.get(targetId) || null,
    labelForTarget: (targetId) => labels.get(targetId)?.name || '',
    getPhysicalSeq: () => physicalSeq,
    isEmergencyStopped: () => emergencyStopped,
    clearEmergency: () => { emergencyStopped = false; },
    _helper: helper,
  };
}

module.exports = { createDesktopControl };
