/**
 * companion-desktop.cjs — 主进程悬浮球总装配（舞台窗口 + Tray + 全局热键 + IPC + 主窗口关到托盘 + 会话同步）。
 * 所有桌面模块在 index/main.cjs 只 require 并调一次 createCompanionDesktop，避免主入口膨胀。
 */
'use strict';

const path = require('node:path');
const { createCompanionManager, createBoundsAnimator } = require('./companion-window.cjs');
const { createCompanionTray } = require('./companion-tray.cjs');

function createCompanionDesktop(deps) {
  const {
    app, BrowserWindow, Menu, Tray, nativeImage, globalShortcut, ipcMain, screen,
    bundleDir, dataDir, preloadPath, isTrustedSender, getMainWindow, isQuitting,
    onShowSettings, logger = console,
  } = deps;

  let mainWindowHooked = null;
  let trayStarted = false;
  const listeners = new Set();

  function notifyWindows(channel, payload) {
    for (const w of BrowserWindow.getAllWindows()) {
      if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
    }
  }

  const manager = createCompanionManager({
    BrowserWindow,
    screen,
    preloadPath,
    // 三态切换由主进程驱动窗口形变：球→小窗→全屏是同一块矩形在长大/收回，
    // 不再是"窗口一帧跳到位、渲染层再补演一层遮罩"。
    animateBounds: createBoundsAnimator(),
    helperExePath: path.join(bundleDir, 'helper', 'desktop-helper.exe'),
    getAppOrigin: () => deps.getAppOrigin?.() || (getMainWindow()?.webContents.getURL() || '').split('/').slice(0, 3).join('/'),
    dataDir,
    logger,
    onState: (state) => { listeners.forEach((fn) => { try { fn(state); } catch { } }); },
  });

  // getAppOrigin 用回调实时读当前主窗口 origin（后端重启换端口后仍准确），fallback 用 main.cjs 传入值。
  const tray = createCompanionTray({
    Tray, Menu, nativeImage, globalShortcut, app,
    iconPath: path.join(bundleDir, 'MaxmaHere.png'),
    hotkey: deps.hotkey || 'Alt+M',
    logger,
    isEnabled: () => manager.isFeatureEnabled(),
    onAction: (action) => {
      switch (action) {
        case 'toggle-orb': manager.showOrToggleOrb(); break;
        case 'tray-click': manager.showOrToggleOrb(); break;
        case 'open-compact': manager.open('compact'); break;
        case 'open-full': manager.open('full'); break;
        case 'toggle-live':
          notifyWindows('maxma:companion-notice', { type: 'toggle-live' });
          manager.open('compact');
          break;
        case 'show-main': showMainWindow(); break;
        case 'open-settings': {
          showMainWindow();
          const mw = getMainWindow();
          if (mw && !mw.isDestroyed()) void mw.webContents.executeJavaScript("window.dispatchEvent(new CustomEvent('maxma:companion-open-settings'))").catch(() => {});
          onShowSettings?.();
          break;
        }
        case 'quit': tray.markQuitting(); app.quit(); break;
        case 'hotkey-toggle': {
          // Alt+M：已是 full 态则液态收回紧凑窗；orb/compact 之间切换显隐。
          const st = manager.getState();
          if (st.mode === 'full' && st.visible) manager.open('compact');
          else manager.showOrToggleOrb();
          break;
        }
        default: break;
      }
    },
  });

  function startTrayOnce() {
    if (trayStarted || !manager.isFeatureEnabled()) return;
    trayStarted = true;
    const st = tray.start();
    if (st.hotkeyError) {
      setTimeout(() => notifyWindows('maxma:companion-notice', { type: 'hotkey-error', message: st.hotkeyError }), 1500);
    }
  }

  function showMainWindow() {
    const mw = getMainWindow();
    if (mw && !mw.isDestroyed()) {
      if (mw.isMinimized()) mw.restore();
      mw.show();
      mw.focus();
    }
  }

  function handleMainClose(event) {
    if (isQuitting() || !tray.shouldCloseMainToTray(manager.isFeatureEnabled())) return;
    event.preventDefault();
    const mw = getMainWindow();
    if (mw && !mw.isDestroyed()) mw.hide();
    // 主窗口缩到托盘的同时把球露出来，方便随时找回或继续对话。
    manager.open(manager.getState().mode || 'orb');
  }

  function attachMainWindow(win) {
    if (!win || mainWindowHooked === win) return;
    mainWindowHooked = win;
    win.on('close', handleMainClose);
  }

  if (ipcMain) {
    const handle = (ch, fn) => ipcMain.handle(ch, (evt, ...args) => {
      if (isTrustedSender && !isTrustedSender(evt)) throw new Error('拒绝非应用页面的悬浮球调用');
      return fn(evt, ...args);
    });
    handle('maxma:companion:get-state', () => manager.getState());
    handle('maxma:companion:open', (_e, mode) => manager.open(mode || 'orb'));
    handle('maxma:companion:set-mode', (_e, mode, opts) => manager.setMode(mode, opts || {}));
    handle('maxma:companion:set-pinned', (_e, pinned) => manager.setPinned(pinned));
    handle('maxma:companion:set-orb-anchor', (_e, anchor) => manager.setOrbAnchor(anchor));
    handle('maxma:companion:hide-to-tray', () => manager.hideToTray());
    handle('maxma:companion:show-orb-menu', (evt) => {
      const w = BrowserWindow.fromWebContents(evt.sender) || manager.getWindow();
      const menu = Menu.buildFromTemplate([
        { label: '紧凑小窗', click: () => manager.open('compact') },
        { label: '直接全屏（液态展开）', click: () => manager.open('full') },
        { label: '隐藏到托盘', click: () => manager.hideToTray() },
      ]);
      menu.popup({ ...(w && !w.isDestroyed() ? { window: w } : {}), x: manager.getState().orbAnchor.x + 40, y: manager.getState().orbAnchor.y + 20 });
      return { ok: true };
    });
    // 长按悬浮球直达实时语音：一步把「球 → 小窗 → 点语音」压成「球 → 说话」。
    // 小窗首次创建时渲染层还没挂监听，所以补发一次；前端 start 逻辑幂等（已激活就忽略），双发安全。
    handle('maxma:companion:start-live', () => {
      manager.open('compact');
      notifyWindows('maxma:companion-notice', { type: 'start-live' });
      setTimeout(() => notifyWindows('maxma:companion-notice', { type: 'start-live' }), 1200);
      return { ok: true };
    });
    handle('maxma:companion:set-interactive-region', (_e, rect) => { manager.setInteractiveRegion(rect); return { ok: true }; });
    handle('maxma:companion:set-transition-active', (_e, active) => { manager.setTransitionActive(active); return { ok: true }; });
    handle('maxma:companion:set-bg-color', (_e, color) => { manager.setBackgroundColor(color); return { ok: true }; });
    handle('maxma:companion:set-enabled', (_e, flag) => {
      const want = Boolean(flag);
      manager.setFeatureEnabled(want);
      tray.dispose();
      trayStarted = false;
      if (want) startTrayOnce();
      return { featureEnabled: manager.isFeatureEnabled() };
    });
    // 只捕获悬浮球窗口自身画面，绝不接受渲染层传入任意 webContents id。
    // 直接返回未压缩 BGRA 原始像素（不压 PNG）：省去主进程编码 80ms+ 与渲染端解码卡顿，保证拍 2/拍 3 满帧率。
    handle('maxma:companion:capture-frame', async (evt) => {
      const win = BrowserWindow.fromWebContents(evt.sender) || manager.getWindow();
      if (!win || win.isDestroyed()) return null;
      const shot = await Promise.race([
        win.webContents.capturePage(),
        new Promise((resolve) => setTimeout(() => resolve(null), 420)),
      ]);
      if (!shot || shot.isEmpty()) return null;
      const sz = shot.getSize();
      const bmp = typeof shot.toBitmap === 'function' ? shot.toBitmap() : shot.getBitmap();
      const small = sz.width > 960 ? shot.resize({ width: 960, quality: 'good' }) : shot;
      const previewUrl = `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}`;
      return { bgra: new Uint8Array(bmp.buffer, bmp.byteOffset, bmp.byteLength), width: sz.width, height: sz.height, previewUrl };
    });
    handle('maxma:companion:broadcast-session', (evt, sessionId) => {
      if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 200) return { ok: false };
      const senderWin = BrowserWindow.fromWebContents(evt.sender);
      for (const w of BrowserWindow.getAllWindows()) {
        if (w && w !== senderWin && !w.isDestroyed()) w.webContents.send('maxma:companion-session-sync', { sessionId });
      }
      return { ok: true };
    });
  }

  // 默认入口开启（不自动弹球，只创建托盘与热键）；在 app ready 后启动。
  startTrayOnce();

  // ---- 按住说话（PTT）：按下 → 开小窗 + 起实时语音；松开 → 立刻收尾这一句 ----
  // 小窗是新建的时候渲染层还没挂好监听，所以等 did-finish-load 再发；期间若已松手，补一次 release。
  let pttAwaitingReady = false;
  let pttReleasePending = false;

  function triggerPttStart() {
    const win = manager.getWindow();
    const existed = Boolean(win && !win.isDestroyed());
    manager.open('compact');
    const send = () => notifyWindows('maxma:companion-notice', { type: 'start-live' });
    const w = manager.getWindow();
    if (existed && w && !w.isDestroyed() && !w.webContents.isLoading()) {
      pttAwaitingReady = false;
      send();
      return { ok: true, reused: true };
    }
    pttAwaitingReady = true;
    if (w && !w.isDestroyed()) {
      w.webContents.once('did-finish-load', () => {
        pttAwaitingReady = false;
        send();
        setTimeout(send, 260);
        if (pttReleasePending) {
          pttReleasePending = false;
          setTimeout(() => notifyWindows('maxma:companion-notice', { type: 'voice-release' }), 700);
        }
      });
      return { ok: true, reused: false };
    }
    pttAwaitingReady = false;
    return { ok: false, reason: 'no_window' };
  }

  function triggerPttStop() {
    if (pttAwaitingReady) { pttReleasePending = true; return { ok: true, deferred: true }; }
    notifyWindows('maxma:companion-notice', { type: 'voice-release' });
    return { ok: true };
  }

  return {
    manager,
    tray,
    attachMainWindow,
    handleMainClose,
    isEnabled: () => manager.isFeatureEnabled(),
    isRunningInTray: () => manager.isFeatureEnabled(),
    getWindow: () => manager.getWindow(),
    triggerPttStart,
    triggerPttStop,
    dispose() {
      tray.dispose();
      manager.dispose();
    },
  };
}

module.exports = { createCompanionDesktop };
