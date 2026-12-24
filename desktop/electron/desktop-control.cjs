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

  const offEvent = helper.onEvent((ev) => {
    if (ev.event === 'helper_down') { labels.clear(); physicalSeq++; }
    else if (ev.event === 'physical_input') { physicalSeq++; }
    else if (ev.event === 'emergency_stopped') { emergencyStopped = true; physicalSeq++; }
  });

  function rememberSnapshot(snap) {
    if (!snap || !Array.isArray(snap.controls)) return;
    const hwnd = Number(snap.window?.hwnd || 0);
    const epoch = Number(snap.epoch || 0);
    for (const c of snap.controls) {
      if (c && c.id) labels.set(c.id, { name: String(c.name || ''), role: String(c.role || ''), hwnd, epoch });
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
