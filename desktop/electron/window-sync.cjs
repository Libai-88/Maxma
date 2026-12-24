/**
 * 多窗口联动缩放：任一窗口被用户拖动尺寸时，其余可见且未最大化的窗口
 * 以各自拖拽起点尺寸为基准按比例缩放。按帧合帧避免高频 resize 事件卡顿，
 * 并对程序写回的尺寸做静默标记，避免窗口间互相触发形成反馈回路。
 */

function computeScaledBounds(baseBounds, scaleX, scaleY, limits = {}) {
  const minWidth = Math.max(1, Math.round(limits.minWidth || 1));
  const minHeight = Math.max(1, Math.round(limits.minHeight || 1));
  const maxWidth = Math.max(minWidth, Math.round(limits.maxWidth ?? Number.MAX_SAFE_INTEGER));
  const maxHeight = Math.max(minHeight, Math.round(limits.maxHeight ?? Number.MAX_SAFE_INTEGER));
  let width = Math.min(maxWidth, Math.max(minWidth, Math.round(baseBounds.width * scaleX)));
  let height = Math.min(maxHeight, Math.max(minHeight, Math.round(baseBounds.height * scaleY)));
  let x = Math.round(baseBounds.x);
  let y = Math.round(baseBounds.y);

  if (limits.workArea) {
    const area = limits.workArea;
    const right = area.x + area.width;
    const bottom = area.y + area.height;
    width = Math.min(width, Math.max(minWidth, area.width));
    height = Math.min(height, Math.max(minHeight, area.height));
    x = Math.max(area.x, Math.min(x, right - width));
    y = Math.max(area.y, Math.min(y, bottom - height));
  }
  return { x, y, width, height };
}

function createWindowResizeSync(options = {}) {
  const screen = options.screen;
  const idleMs = options.idleMs ?? 180;
  const graceMs = options.graceMs ?? 120;
  const now = options.now || (() => Date.now());
  const requestFrame = options.requestFrame || ((callback) => setTimeout(callback, 16));
  const cancelFrame = options.cancelFrame || ((id) => clearTimeout(id));
  const entries = new Map();
  let gesture = null;

  function safeBounds(win) {
    try {
      return win && !win.isDestroyed?.() ? win.getBounds() : null;
    } catch {
      return null;
    }
  }

  function eligible(win) {
    if (!win || win.isDestroyed?.()) return false;
    if (win.isMinimized?.() || win.isMaximized?.() || win.isFullScreen?.()) return false;
    return true;
  }

  function limitsFor(win, bounds) {
    const minimum = win.getMinimumSize?.() ?? [1, 1];
    const maximum = win.getMaximumSize?.() ?? [];
    let workArea = null;
    try {
      workArea = screen?.getDisplayMatching?.(bounds)?.workArea ?? null;
    } catch {
      workArea = null;
    }
    return {
      minWidth: minimum[0] || 1,
      minHeight: minimum[1] || 1,
      maxWidth: maximum[0] > 0 ? maximum[0] : undefined,
      maxHeight: maximum[1] > 0 ? maximum[1] : undefined,
      workArea,
    };
  }

  function applyGesture(target) {
    for (const [win, base] of target.targets) {
      if (!eligible(win) || win.isVisible?.() === false) continue;
      const entry = entries.get(win);
      if (!entry) continue;
      const next = computeScaledBounds(base, target.scaleX, target.scaleY, limitsFor(win, base));
      if (next.x === base.x && next.y === base.y && next.width === base.width && next.height === base.height) continue;
      entry.programmaticUntil = now() + graceMs;
      try {
        win.setBounds(next, false);
        entry.lastBounds = next;
      } catch {
        // 窗口在合帧间隙被销毁时跳过即可
      }
    }
  }

  function scheduleFlush() {
    const current = gesture;
    if (!current || current.frame) return;
    current.frame = requestFrame(() => {
      current.frame = 0;
      if (gesture === current) applyGesture(current);
    });
  }

  function finishGesture() {
    const current = gesture;
    if (!current) return;
    gesture = null;
    if (current.timer) clearTimeout(current.timer);
    if (current.frame) {
      cancelFrame(current.frame);
      current.frame = 0;
      applyGesture(current);
    }
    for (const [win, entry] of entries) {
      const bounds = safeBounds(win);
      if (bounds) entry.lastBounds = bounds;
    }
  }

  function handleResize(win) {
    const entry = entries.get(win);
    if (!entry) return;
    const bounds = safeBounds(win);
    if (!bounds) return;
    const previous = entry.lastBounds || bounds;
    if (now() < entry.programmaticUntil) {
      entry.lastBounds = bounds;
      return;
    }
    entry.lastBounds = bounds;
    if (!eligible(win)) {
      if (gesture?.source === win) finishGesture();
      return;
    }

    if (gesture && gesture.source !== win) finishGesture();
    if (!gesture) {
      const targets = new Map();
      for (const [other] of entries) {
        if (other === win || !eligible(other) || other.isVisible?.() === false) continue;
        const targetBounds = safeBounds(other);
        if (targetBounds) targets.set(other, targetBounds);
      }
      if (targets.size === 0) return;
      const startSource = previous.width > 0 && previous.height > 0 ? previous : bounds;
      gesture = { source: win, startSource, targets, scaleX: 1, scaleY: 1, timer: null, frame: 0 };
    }

    const startWidth = gesture.startSource.width;
    const startHeight = gesture.startSource.height;
    if (startWidth <= 0 || startHeight <= 0) return;
    const scaleX = bounds.width / startWidth;
    const scaleY = bounds.height / startHeight;
    if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX < 0.1 || scaleX > 10 || scaleY < 0.1 || scaleY > 10) return;

    gesture.scaleX = scaleX;
    gesture.scaleY = scaleY;
    if (gesture.timer) clearTimeout(gesture.timer);
    gesture.timer = setTimeout(finishGesture, idleMs);
    gesture.timer.unref?.();
    scheduleFlush();
  }

  function untrack(win) {
    const entry = entries.get(win);
    if (!entry) return;
    if (gesture?.source === win) finishGesture();
    win.off?.("resize", entry.onResize);
    win.off?.("closed", entry.onClosed);
    win.off?.("maximize", entry.onMaximize);
    win.off?.("minimize", entry.onMinimize);
    entries.delete(win);
  }

  function track(win) {
    if (!win || entries.has(win)) return;
    const onResize = () => handleResize(win);
    const onClosed = () => untrack(win);
    const onMaximize = () => { if (gesture?.source === win) finishGesture(); };
    const entry = { lastBounds: safeBounds(win), programmaticUntil: 0, onResize, onClosed, onMaximize, onMinimize: onMaximize };
    entries.set(win, entry);
    win.on("resize", onResize);
    win.on("closed", onClosed);
    win.on("maximize", onMaximize);
    win.on("minimize", entry.onMinimize);
  }

  return { track, untrack, finishGesture };
}

module.exports = { computeScaledBounds, createWindowResizeSync };
