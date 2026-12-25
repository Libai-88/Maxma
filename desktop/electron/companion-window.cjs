/**
 * companion-window.cjs — 悬浮球/小窗/全屏管理器（借鉴 Desktop-Claw 双窗口方案）。
 *
 * 安全红线（吸取真机黑屏教训）：严禁全屏 transparent 窗口。
 * - orbWin：固定 72×72（球体 64×64 + 4px 软阴影边）的小透明窗口，transparent: true 真像素 alpha，
 *   圆球外即桌面，没有任何 SetWindowRgn 留下的系统白框/黑角；尺寸永不改变，绝无全屏透明黑板风险。
 * - panelWin：非透明定尺寸窗口（compact 420×680 / full workArea），承载 CompactView 与 AppContent，
 *   同一窗口同一 Router 切换 compact ↔ full，不 reload、不断会话 WS；回到 orb 时只隐藏不销毁。
 *
 * 所有 Electron 对象注入，纯逻辑可单测。绝不调用 windowResizeSync.track。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ORB_SIZE = 64;
const ORB_WIN_SIZE = 72;
const COMPACT_WIDTH = 420;
const COMPACT_HEIGHT = 680;

function defaultOrbAnchor(primaryWorkArea, orbWinSize = ORB_WIN_SIZE) {
  return {
    x: Math.round(primaryWorkArea.x + primaryWorkArea.width - orbWinSize - 28),
    y: Math.round(primaryWorkArea.y + primaryWorkArea.height - orbWinSize - 28),
  };
}

function resolveOrbAnchor(savedAnchor, displays, primaryWorkArea, orbWinSize = ORB_WIN_SIZE) {
  if (savedAnchor && Number.isFinite(savedAnchor.x) && Number.isFinite(savedAnchor.y)) {
    for (const d of displays || []) {
      const wa = d.workArea || d;
      if (!wa) continue;
      if (savedAnchor.x >= wa.x - orbWinSize * 0.5 && savedAnchor.x <= wa.x + wa.width - orbWinSize * 0.5 &&
          savedAnchor.y >= wa.y - orbWinSize * 0.5 && savedAnchor.y <= wa.y + wa.height - orbWinSize * 0.5) {
        return {
          x: Math.round(Math.min(Math.max(savedAnchor.x, wa.x), wa.x + wa.width - orbWinSize)),
          y: Math.round(Math.min(Math.max(savedAnchor.y, wa.y), wa.y + wa.height - orbWinSize)),
        };
      }
    }
  }
  return defaultOrbAnchor(primaryWorkArea || { x: 0, y: 0, width: 1920, height: 1080 }, orbWinSize);
}

function clampCompactBounds(anchor, workArea, width = COMPACT_WIDTH, height = COMPACT_HEIGHT, orbWinSize = ORB_WIN_SIZE) {
  const w = Math.min(width, workArea.width);
  const h = Math.min(height, workArea.height);
  return {
    x: Math.round(Math.max(workArea.x, Math.min(anchor.x + orbWinSize / 2 - w / 2, workArea.x + workArea.width - w))),
    y: Math.round(Math.max(workArea.y, Math.min(anchor.y + orbWinSize / 2 - h / 2, workArea.y + workArea.height - h))),
    width: w,
    height: h,
  };
}

function boundsEqual(a, b) {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * 形态切换的原生窗口形变（DEC-10）。
 *
 * 旧实现的问题（2026-12-25 复盘确认）：`setBounds(target, false)` 一帧硬跳，
 * 渲染层随后在"已经到位的窗口"里补演一层 clip 遮罩。用户先看到结果、再看一遍
 * 结果被解释，观感是"为了加而加"；从球到小窗再到全屏时尤其像"窗口凭空闪现"。
 *
 * 现在改成窗口自己长大/收回：主进程按时间驱动插值 setBounds（60fps），
 * 渲染层只负责内容交叉淡入，不再演遮罩。窗口几何本身即动效，四向都从
 * 用户当前看到的那块矩形出发，不存在"从屏幕外冲进来"的错位。
 */
const MORPH_DURATION_MS = { orbToCompact: 200, compactToFull: 240, fullToCompact: 200, compactToOrb: 180 };

function easeOutQuint(t) {
  return 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 5);
}

/**
 * 液体弹性曲线（2.8.21）：easeOutBack 的克制版，峰值约 +1.2% 再回位。
 * 为什么换：easeOutQuint 起步极快、段末趋零，观感是"啪地蹿出去、最后一段慢慢蹭"，
 * 没有"物体落位"的手感。带一点过冲后，窗口落定像一个有质量的东西轻轻撞了下边界，
 * 这就是用户要的"液态 + 适当弹性"。
 * 全屏目标不过冲（贴边时过冲会短暂超出屏幕），由调用方传 liquid:false 关掉。
 */
function easeOutLiquid(t) {
  const clamped = Math.max(0, Math.min(1, t));
  const c1 = 0.62;
  const c3 = c1 + 1;
  const u = clamped - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

/** 主进程可注入的窗口补间器；测试不注入则退化为同步到位（保持既有断言）。 */
function createBoundsAnimator(options = {}) {
  const frameMs = options.frameMs || 16;
  const timers = { setInterval: options.setInterval || setInterval, clearInterval: options.clearInterval || clearInterval, now: options.now || Date.now };

  return function animateBounds(win, from, to, opts = {}) {
    const durationMs = Math.max(0, opts.durationMs ?? 240);
    const ease = opts.easing || (opts.liquid === false ? easeOutQuint : easeOutLiquid);
    const startAt = timers.now();
    let handle = null;

    const writeAt = (k) => {
      try {
        win.setBounds({
          x: Math.round(from.x + (to.x - from.x) * k),
          y: Math.round(from.y + (to.y - from.y) * k),
          width: Math.round(from.width + (to.width - from.width) * k),
          height: Math.round(from.height + (to.height - from.height) * k),
        }, false);
      } catch { /* 窗口在动画中被销毁：忽略，收尾由 setMode 自己兜 */ }
    };

    const finish = () => {
      if (!handle) return;
      timers.clearInterval(handle.timer);
      handle = null;
      writeAt(1);
      opts.onDone?.();
    };

    writeAt(0);
    if (durationMs <= 0) {
      writeAt(1);
      opts.onDone?.();
      return { finish: () => {}, cancel: () => {} };
    }

    const timer = timers.setInterval(() => {
      const t = (timers.now() - startAt) / durationMs;
      if (t >= 1) finish();
      else writeAt(ease(t));
    }, frameMs);
    handle = { timer, finish };

    return {
      finish,
      cancel: () => { if (handle) { timers.clearInterval(handle.timer); handle = null; } },
    };
  };
}

function morphKeyFor(fromMode, toMode) {
  if (fromMode === 'orb' && toMode === 'compact') return 'orbToCompact';
  if (fromMode === 'compact' && toMode === 'full') return 'compactToFull';
  if (fromMode === 'full' && toMode === 'compact') return 'fullToCompact';
  if (fromMode === 'compact' && toMode === 'orb') return 'compactToOrb';
  if (fromMode === 'orb' && toMode === 'full') return 'compactToFull';
  if (fromMode === 'full' && toMode === 'orb') return 'fullToCompact';
  return null;
}


function createCompanionManager(deps) {
  const { BrowserWindow, screen, preloadPath, getAppOrigin, dataDir, logger = console, onState } = deps;
  // 原生窗口补间器由 main 注入（真实运行），测试不注入即同步到位。
  const animateBounds = typeof deps.animateBounds === 'function' ? deps.animateBounds : null;
  const envEnabled = process.env.MAXMA_COMPANION !== 'off';
  const stateFile = process.env.MAXMA_COMPANION_STATE_FILE || path.join(dataDir, 'api', 'data', 'companion-state.json');
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* 首次无配置 */ }

  let orbAnchor = resolveOrbAnchor(saved?.orbAnchor, screen.getAllDisplays(), screen.getPrimaryDisplay().workArea);
  let compactOrigin = null;
  let mode = 'orb';
  let visible = false;
  let pinned = Boolean(saved?.pinnedCompact);
  let featureEnabled = saved?.featureEnabled !== false && envEnabled;
  let orbWin = null;
  let panelWin = null;
  let disposingWindows = false;
  let destroyed = false;
  let transitionSeq = 0;
  let pendingMorph = null;
  let activeAnim = null;

  function workAreaForAnchor(anchor = orbAnchor) {
    const pt = { x: Math.round(anchor.x + ORB_WIN_SIZE / 2), y: Math.round(anchor.y + ORB_WIN_SIZE / 2) };
    return (screen.getDisplayNearestPoint?.(pt) || screen.getPrimaryDisplay()).workArea;
  }

  function boundsForMode(target) {
    const wa = workAreaForAnchor();
    if (target === 'full') return { ...wa };
    if (target === 'compact') return { ...(compactOrigin || clampCompactBounds(orbAnchor, wa)) };
    return { x: orbAnchor.x, y: orbAnchor.y, width: ORB_WIN_SIZE, height: ORB_WIN_SIZE };
  }

  function activeWindow() { return mode === 'orb' ? orbWin : panelWin; }

  function persist() {
    const wa = workAreaForAnchor();
    const payload = {
      version: 2,
      orbAnchor, compactOrigin, pinnedCompact: pinned, featureEnabled,
      workArea: { width: wa.width, height: wa.height },
      updatedAt: Date.now(),
    };
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch (err) { logger.warn?.('[companion] 保存状态失败：' + (err.message || err)); }
  }

  function snapshotState() {
    const active = activeWindow();
    return {
      mode,
      visible,
      pinned,
      alwaysOnTopEffective: active && !active.isDestroyed() ? Boolean(active.isAlwaysOnTop?.()) : mode !== 'full',
      workArea: workAreaForAnchor(),
      nativeBounds: active && !active.isDestroyed() ? active.getBounds() : boundsForMode(mode),
      orbAnchor: { ...orbAnchor },
      compactBounds: { ...boundsForMode('compact') },
      featureEnabled,
      scaleFactor: (screen.getDisplayNearestPoint?.({ x: orbAnchor.x + ORB_WIN_SIZE / 2, y: orbAnchor.y + ORB_WIN_SIZE / 2 })?.scaleFactor) || 1,
      transitionSeq,
      morph: pendingMorph ? { ...pendingMorph } : null,
    };
  }

  function emitState(extra) {
    const state = { ...snapshotState(), ...(extra || {}) };
    for (const w of [orbWin, panelWin]) {
      if (w && !w.isDestroyed()) { try { w.webContents.send('maxma:companion-state', state); } catch { } }
    }
    onState?.(state);
    return state;
  }

  function baseWebPreferences() {
    return {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    };
  }

  function createOrbWindow() {
    const b = boundsForMode('orb');
    orbWin = new BrowserWindow({
      title: 'Maxma 悬浮球',
      x: b.x, y: b.y, width: ORB_WIN_SIZE, height: ORB_WIN_SIZE,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false, // 阴影由 CSS 在 72px 窗口内绘制，避免原生方形阴影框
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: true,
      show: false,
      webPreferences: baseWebPreferences(),
    });
    const w = orbWin;
    try { w.webContents.setBackgroundColor?.('#00000000'); } catch { }
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.on('close', (e) => { if (!disposingWindows) { e.preventDefault(); hideToTray(); } });
    w.on('closed', () => { if (orbWin === w) { orbWin = null; if (mode === 'orb') visible = false; } });
    void w.loadURL(`${getAppOrigin()}/?companion=orb`);
    // 绝不 setBounds 成其它尺寸、绝不接入 windowResizeSync.track
  }

  function createPanelWindow() {
    const b = boundsForMode('compact');
    panelWin = new BrowserWindow({
      title: 'Maxma 悬浮球',
      x: b.x, y: b.y, width: b.width, height: b.height,
      frame: false,
      transparent: false,
      backgroundColor: deps.getBackgroundColor?.() || '#1c1b1a',
      hasShadow: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      webPreferences: baseWebPreferences(),
    });
    const w = panelWin;
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.on('close', (e) => { if (!disposingWindows) { e.preventDefault(); hideToTray(); } });
    w.on('closed', () => { if (panelWin === w) panelWin = null; });
    void w.loadURL(`${getAppOrigin()}/?companion=panel`);
  }

  function syncNativeFlags() {
    if (orbWin && !orbWin.isDestroyed()) {
      orbWin.setAlwaysOnTop(true);
      orbWin.setSkipTaskbar(true);
      orbWin.setIgnoreMouseEvents(false);
    }
    if (panelWin && !panelWin.isDestroyed()) {
      panelWin.setAlwaysOnTop(mode === 'full' ? pinned : true);
      panelWin.setSkipTaskbar(mode === 'full' ? false : true);
      panelWin.setIgnoreMouseEvents(false);
      panelWin.setHasShadow?.(mode === 'compact');
    }
  }

  function setMode(nextMode, opts = {}) {
    if (!['orb', 'compact', 'full'].includes(nextMode)) throw new Error(`非法悬浮球形态：${nextMode}`);
    if (destroyed || !featureEnabled) throw new Error('悬浮球功能已关闭');

    const prevMode = mode;
    const prevActive = activeWindow();
    const prevBounds = prevActive && !prevActive.isDestroyed()
      ? prevActive.getBounds()
      : (orbWin && !orbWin.isDestroyed() && orbWin.isVisible?.() ? orbWin.getBounds() : boundsForMode(prevMode));

    if (opts.orbAnchor && Number.isFinite(opts.orbAnchor.x) && Number.isFinite(opts.orbAnchor.y)) {
      orbAnchor = resolveOrbAnchor(opts.orbAnchor, screen.getAllDisplays(), workAreaForAnchor());
      compactOrigin = null;
    } else if (nextMode === 'orb' && prevMode === 'compact' && opts.anchorFromCompact === true) {
      orbAnchor = resolveOrbAnchor(
        { x: prevBounds.x + prevBounds.width / 2 - ORB_WIN_SIZE / 2, y: prevBounds.y + prevBounds.height / 2 - ORB_WIN_SIZE / 2 },
        screen.getAllDisplays(),
        workAreaForAnchor(),
      );
    }
    if (nextMode === 'compact') compactOrigin = clampCompactBounds(orbAnchor, workAreaForAnchor());

    const targetBounds = nextMode === 'full' ? { ...workAreaForAnchor() } : boundsForMode(nextMode);
    mode = nextMode;
    transitionSeq++;

    // 上一次形变还没走完就来了新切换：先把它一次性补到终点，保证 from 永远是"真实当前几何"。
    if (activeAnim) { activeAnim.finish(); activeAnim = null; }

    if (nextMode === 'orb') {
      if (!orbWin || orbWin.isDestroyed()) createOrbWindow();
      const fromBounds = panelWin && !panelWin.isDestroyed() && panelWin.isVisible?.() ? panelWin.getBounds() : null;
      const shrinkKey = morphKeyFor(prevMode, 'orb');
      const shrinkMs = opts.reduced || opts.animate === false ? 0 : (MORPH_DURATION_MS[shrinkKey] ?? 0);
      if (fromBounds && animateBounds && shrinkMs > 0) {
        // 面板先缩回球的位置与尺寸，再露出球：视觉上是"窗收成球"，不是"窗消失、球出现"。
        pendingMorph = { seq: transitionSeq, at: Date.now(), fromMode: prevMode, fromScreen: fromBounds, toScreen: targetBounds, toMode: 'orb', durationMs: shrinkMs };
        activeAnim = animateBounds(panelWin, fromBounds, targetBounds, {
          durationMs: shrinkMs,
          // 收回球时也带回弹：窗收成球那一下轻轻"吸住"，比纯减速更像有质量。
          liquid: true,
          onDone: () => {
            activeAnim = null;
            if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
            if (orbWin && !orbWin.isDestroyed()) { orbWin.setBounds(targetBounds, false); orbWin.show(); }
            emitState();
          },
        });
        syncNativeFlags();
        visible = true;
        pendingMorph = null;
        persist();
        return emitState();
      }
      if (!boundsEqual(orbWin.getBounds(), targetBounds)) orbWin.setBounds(targetBounds, false);
      syncNativeFlags();
      orbWin.show();
      visible = true;
      if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
      pendingMorph = null;
    } else {
      const existed = panelWin && !panelWin.isDestroyed();
      if (!existed) createPanelWindow();
      const key = morphKeyFor(prevMode, nextMode);
      const durationMs = opts.reduced || opts.animate === false ? 0 : (MORPH_DURATION_MS[key] ?? 0);
      // 起点取"用户此刻看到的那块矩形"：从球来就是 72×72 的球，从全屏来就是整块工作区。
      const fromBounds = existed
        ? panelWin.getBounds()
        : (prevMode === 'orb' && orbWin && !orbWin.isDestroyed()
          ? orbWin.getBounds()
          : (prevMode === 'full' ? { ...workAreaForAnchor() } : boundsForMode('compact')));
      const canAnimate = durationMs > 0 && !!animateBounds && !boundsEqual(fromBounds, targetBounds);
      if (canAnimate) {
        if (!existed) panelWin.setBounds(fromBounds, false);
        pendingMorph = { seq: transitionSeq, at: Date.now(), fromMode: prevMode, fromScreen: fromBounds, toScreen: targetBounds, toMode: mode, durationMs };
        activeAnim = animateBounds(panelWin, fromBounds, targetBounds, {
          durationMs,
          // 目标是贴满工作区时不允许过冲（会短暂超出屏幕），其余方向走液体回弹。
          liquid: mode !== 'full',
          onDone: () => { activeAnim = null; emitState(); },
        });
      } else {
        if (!boundsEqual(panelWin.getBounds(), targetBounds)) panelWin.setBounds(targetBounds, false);
        pendingMorph = opts.animate === false || opts.reduced
          ? null
          : { seq: transitionSeq, at: Date.now(), fromMode: prevMode, fromScreen: prevBounds, toScreen: targetBounds, toMode: mode, durationMs: 0 };
      }
      syncNativeFlags();
      panelWin.show();
      visible = true;
      if (orbWin && !orbWin.isDestroyed()) orbWin.hide();
      if (nextMode === 'compact' || nextMode === 'full') { try { panelWin.focus?.(); } catch { } }
    }

    persist();
    return emitState();
  }

  function open(targetMode = 'orb') {
    return setMode(targetMode, { animate: targetMode !== mode });
  }

  function setPinned(next) {
    pendingMorph = null;
    pinned = Boolean(next);
    syncNativeFlags();
    persist();
    return emitState();
  }

  function setOrbAnchor(anchor) {
    pendingMorph = null;
    orbAnchor = resolveOrbAnchor(anchor, screen.getAllDisplays(), workAreaForAnchor());
    compactOrigin = null;
    persist();
    if (orbWin && !orbWin.isDestroyed()) {
      const b = boundsForMode('orb');
      if (typeof orbWin.setPosition === 'function') orbWin.setPosition(b.x, b.y, false);
      else orbWin.setBounds(b, false);
    }
    return snapshotState();
  }

  function setInteractiveRegion(_rect) {
    if (activeWindow() && !activeWindow().isDestroyed()) activeWindow().setIgnoreMouseEvents(false);
  }

  function setTransitionActive(_active) { /* 原生窗口内 GPU 动画无需切换穿透 */ }

  function setBackgroundColor(color) {
    if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) && panelWin && !panelWin.isDestroyed()) {
      try { panelWin.setBackgroundColor(color); } catch { /* ignore */ }
    }
  }

  function hideToTray() {
    if (activeAnim) { activeAnim.cancel(); activeAnim = null; }
    pendingMorph = null;
    if (orbWin && !orbWin.isDestroyed()) orbWin.hide();
    if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
    visible = false;
    return emitState();
  }

  function showOrToggleOrb() {
    const active = activeWindow();
    if (visible && active && !active.isDestroyed() && active.isVisible?.()) return hideToTray();
    return open(mode || 'orb');
  }

  function getWindow() { return activeWindow(); }
  function getOrbWindow() { return orbWin; }
  function getPanelWindow() { return panelWin; }

  function destroyBothWindows() {
    disposingWindows = true;
    try {
      if (orbWin && !orbWin.isDestroyed()) orbWin.destroy();
      if (panelWin && !panelWin.isDestroyed()) panelWin.destroy();
    } finally {
      disposingWindows = false;
    }
    orbWin = null;
    panelWin = null;
  }

  function setFeatureEnabled(flag) {
    featureEnabled = Boolean(flag) && envEnabled;
    persist();
    if (activeAnim) { activeAnim.cancel(); activeAnim = null; }
    pendingMorph = null;
    if (!featureEnabled) {
      destroyBothWindows();
      visible = false;
    }
    emitState();
    return featureEnabled;
  }

  function dispose() {
    destroyed = true;
    destroyBothWindows();
  }

  return {
    open, setMode, setPinned, setOrbAnchor, setInteractiveRegion, setTransitionActive, setBackgroundColor,
    hideToTray, showOrToggleOrb, setFeatureEnabled, isFeatureEnabled: () => featureEnabled, isEnvEnabled: () => envEnabled,
    getState: snapshotState, getWindow, getOrbWindow, getPanelWindow, dispose,
  };
}

module.exports = {
  COMPACT_HEIGHT,
  COMPACT_WIDTH,
  MORPH_DURATION_MS,
  ORB_SIZE,
  ORB_WIN_SIZE,
  boundsEqual,
  clampCompactBounds,
  createBoundsAnimator,
  createCompanionManager,
  defaultOrbAnchor,
  morphKeyFor,
  resolveOrbAnchor,
};
