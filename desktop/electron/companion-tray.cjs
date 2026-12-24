/**
 * companion-tray.cjs — 悬浮球托盘菜单、全局热键（默认 Alt+M）与主窗口「关到托盘」生命周期配合。
 * 所有 Electron 对象通过参数注入，纯逻辑可单测。
 */
'use strict';

function createCompanionTray(deps) {
  const {
    Tray, Menu, nativeImage, globalShortcut, app,
    iconPath, hotkey = 'Alt+M', logger = console,
    onAction, isEnabled = () => true,
  } = deps;
  let tray = null;
  let hotkeyRegistered = false;
  let hotkeyError = '';
  let quitRequested = false;

  function buildMenu() {
    return Menu.buildFromTemplate([
      { label: '显示 / 隐藏悬浮球', click: () => onAction('toggle-orb') },
      { label: '紧凑小窗', click: () => onAction('open-compact') },
      { label: '展开为完整应用', click: () => onAction('open-full') },
      { label: '实时语音：开启 / 停止', click: () => onAction('toggle-live') },
      { type: 'separator' },
      { label: '显示主窗口', click: () => onAction('show-main') },
      { label: '打开设置…', click: () => onAction('open-settings') },
      { type: 'separator' },
      { label: '退出 Maxma', click: () => { quitRequested = true; onAction('quit'); } },
    ]);
  }

  function start() {
    quitRequested = false;
    if (!isEnabled()) return { trayCreated: false, hotkeyRegistered: false, hotkeyError: 'disabled' };
    try {
      const icon = nativeImage.createFromPath(iconPath);
      tray = new Tray(icon);
      tray.setToolTip('Maxma 悬浮球');
      tray.setContextMenu(buildMenu());
      tray.on('click', () => onAction('tray-click'));
      tray.on('double-click', () => onAction('open-full'));
    } catch (err) {
      logger.warn?.(`[companion] 托盘创建失败：${err.message || err}`);
      tray = null;
    }

    try {
      hotkeyRegistered = Boolean(globalShortcut.register(hotkey, () => onAction('hotkey-toggle')));
      if (!hotkeyRegistered) hotkeyError = `全局快捷键 ${hotkey} 被其他应用占用，请在设置中更换或直接从托盘打开`;
    } catch (err) {
      hotkeyRegistered = false;
      hotkeyError = `注册全局快捷键 ${hotkey} 失败：${err.message || err}`;
    }
    if (hotkeyError) logger.warn?.(`[companion] ${hotkeyError}`);

    return { trayCreated: Boolean(tray), hotkeyRegistered, hotkeyError };
  }

  function registerHotkey(nextHotkey) {
    try { globalShortcut.unregister(hotkey); } catch { /* ignore */ }
    try {
      const ok = Boolean(globalShortcut.register(nextHotkey, () => onAction('hotkey-toggle')));
      hotkeyRegistered = ok;
      hotkeyError = ok ? '' : `全局快捷键 ${nextHotkey} 被占用`;
      return { ok, hotkey: nextHotkey, error: hotkeyError };
    } catch (err) {
      hotkeyRegistered = false;
      hotkeyError = String(err.message || err);
      return { ok: false, hotkey: nextHotkey, error: hotkeyError };
    }
  }

  function shouldCloseMainToTray(companionEnabledPref) {
    if (quitRequested) return false;
    return Boolean(isEnabled() && companionEnabledPref);
  }

  function dispose() {
    quitRequested = true;
    try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
    if (tray) { try { tray.destroy(); } catch { } tray = null; }
  }

  return {
    start,
    registerHotkey,
    shouldCloseMainToTray,
    dispose,
    getTray: () => tray,
    getHotkeyState: () => ({ hotkeyRegistered, hotkeyError, hotkey }),
    markQuitting: () => { quitRequested = true; },
  };
}

module.exports = { createCompanionTray };
