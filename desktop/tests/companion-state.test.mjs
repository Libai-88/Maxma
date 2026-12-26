import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  ORB_WIN_SIZE,
  clampCompactBounds,
  createBoundsAnimator,
  createCompanionManager,
  resolveOrbAnchor,
} from '../electron/companion-window.cjs';

class FakeBrowserWindow extends EventEmitter {
  static instances = [];
  constructor(opts) {
    super();
    this.opts = opts;
    this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
    this.ignoreCalls = [];
    this.destroyed = false;
    this.visible = opts.show === true;
    this.alwaysOnTop = opts.alwaysOnTop;
    this.skipTaskbar = opts.skipTaskbar;
    this.loadedUrl = '';
    this.sent = [];
    this.webContents = { send: (_c, m) => this.sent.push(m), setWindowOpenHandler() {}, setBackgroundColor(c) { this.bg = c; } };
    FakeBrowserWindow.instances.push(this);
  }
  loadURL(u) { this.loadedUrl = u; return Promise.resolve(); }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  isVisible() { return this.visible; }
  isDestroyed() { return this.destroyed; }
  focus() {}
  getBounds() { return { ...this.bounds }; }
  setBounds(b) { this.bounds = { ...this.bounds, ...b }; }
  setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; }
  isAlwaysOnTop() { return this.alwaysOnTop; }
  setAlwaysOnTop(v) { this.alwaysOnTop = v; }
  setSkipTaskbar(v) { this.skipTaskbar = v; }
  setIgnoreMouseEvents(...args) { this.ignoreCalls.push(args); }
  setBackgroundColor(c) { this.bg = c; }
  setHasShadow(v) { this.hasShadow = v; }
  destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
}

const DISPLAYS = [
  { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  { workArea: { x: 1920, y: 0, width: 2560, height: 1400 } },
];

function makeEnv(extra = {}) {
  FakeBrowserWindow.instances = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comp-native-test-'));
  const screen = {
    getPrimaryDisplay: () => DISPLAYS[0],
    getAllDisplays: () => DISPLAYS,
    getDisplayNearestPoint: (pt) => (pt.x >= 1920 ? DISPLAYS[1] : DISPLAYS[0]),
  };
  const manager = createCompanionManager({
    BrowserWindow: FakeBrowserWindow,
    screen,
    preloadPath: '/fake/preload.cjs',
    getAppOrigin: () => 'http://127.0.0.1:12345',
    dataDir: tmp,
    logger: { warn() {} },
    ...extra,
  });
  return { manager, tmp, orbWin: () => manager.getOrbWindow(), panelWin: () => manager.getPanelWindow() };
}

test('球锚点越界（外接屏拔掉）回落主屏右下角；在屏内夹紧保留', () => {
  const pwa = DISPLAYS[0].workArea;
  assert.deepEqual(resolveOrbAnchor({ x: 99999, y: 99999 }, DISPLAYS, pwa), { x: 1920 - ORB_WIN_SIZE - 28, y: 1040 - ORB_WIN_SIZE - 28 });
  assert.deepEqual(resolveOrbAnchor({ x: 500, y: 300 }, DISPLAYS, pwa), { x: 500, y: 300 });
  assert.ok(clampCompactBounds({ x: 0, y: 0 }, { x: 0, y: 0, width: 500, height: 600 }, 420, 680).height <= 600);
});

test('安全红线与零黑角：球窗恒为 72×72 真透明小窗从不放大；面板窗恒为非透明窗；单例复用', () => {
  const env = makeEnv();
  const m = env.manager;
  m.open('orb');
  const ow = env.orbWin();
  assert.ok(ow, 'orb 态必须创建球窗');
  assert.equal(ow.opts.transparent, true);
  assert.equal(ow.opts.hasShadow, false, '禁止原生方形阴影');
  assert.deepEqual(ow.getBounds(), { ...m.getState().orbAnchor, width: ORB_WIN_SIZE, height: ORB_WIN_SIZE });
  assert.ok(ow.getBounds().width <= 80 && ow.getBounds().height <= 80, '球窗尺寸永远不超过 72px');
  assert.equal(ow.listenerCount('resize'), 0, '不接 windowResizeSync 联动缩放');
  assert.ok(ow.ignoreCalls.every((c) => c[0] === false));

  m.setMode('compact');
  const pw = env.panelWin();
  assert.ok(pw, 'compact 创建面板窗');
  assert.equal(pw.opts.transparent, false, '面板窗必须非透明');
  assert.deepEqual(pw.getBounds(), { ...pw.getBounds(), width: 420, height: 680 });
  assert.equal(ow.isVisible(), false, 'compact 显示时球窗隐藏');
  assert.ok(ow.getBounds().width === ORB_WIN_SIZE && ow.getBounds().height === ORB_WIN_SIZE, '球窗尺寸绝不被拉大');

  m.setMode('full');
  assert.deepEqual(pw.getBounds(), DISPLAYS[0].workArea);
  assert.equal(pw.isAlwaysOnTop(), false);
  assert.equal(pw.skipTaskbar, false);
  assert.equal(pw.opts.transparent, false, 'full 仍是普通非透明面板窗，绝无全屏透明窗');

  m.setMode('orb');
  assert.equal(ow.isVisible(), true);
  assert.equal(pw.isVisible(), false, '回到 orb 只隐藏面板不销毁（保活会话与 WS）');
  assert.equal(ow.getBounds().width, ORB_WIN_SIZE);
  m.setMode('compact');
  m.setMode('full');
  assert.equal(FakeBrowserWindow.instances.length, 2, '整个生命周期只复用球窗与面板窗各一个');

  m.setFeatureEnabled(false);
  assert.equal(ow.isDestroyed(), true);
  assert.equal(pw.isDestroyed(), true);
  m.dispose();
  fs.rmSync(env.tmp, { recursive: true, force: true });
});

test('注入补间器后：球位置开始、逐帧长到目标、morph 带 durationMs（DEC-10）', () => {
  let now = 0;
  const timers = [];
  const animateBounds = createBoundsAnimator({
    frameMs: 16,
    now: () => now,
    setInterval: (fn) => { const t = { fn, cancelled: false }; timers.push(t); return t; },
    clearInterval: (t) => { if (t) t.cancelled = true; },
  });
  const tick = (ms) => {
    now += ms;
    for (const t of timers) if (!t.cancelled) t.fn();
  };
  const env = makeEnv({ animateBounds });
  const m = env.manager;
  m.open('orb');
  const orbBounds = env.orbWin().getBounds();

  m.setMode('compact');
  const pw = env.panelWin();
  assert.deepEqual(pw.getBounds(), orbBounds, '形变必须从用户看到的那颗球开始，不能凭空出现在 420×680');
  const morph = m.getState().morph;
  assert.equal(morph.durationMs, 280, 'orb→compact 时长');
  assert.deepEqual(morph.fromScreen, orbBounds);
  assert.deepEqual(morph.toScreen, { ...morph.toScreen, width: 420, height: 680 });

  tick(96);
  const mid = pw.getBounds();
  assert.ok(mid.width > 72 && mid.width < 420, `中途宽度应在两端之间，实际 ${mid.width}`);
  assert.ok(mid.height > 72 && mid.height < 680, '中途高度也必须在两端之间（不是先跳满再演）');

  tick(200);
  assert.deepEqual(pw.getBounds(), { ...pw.getBounds(), width: 420, height: 680 }, '结束时精确到位，不留半像素');
  assert.ok(timers.every((t) => t.cancelled), '收尾必须清掉定时器');

  // 全屏：从当前 420×680 继续长到工作区
  now = 0; timers.length = 0;
  m.setMode('full');
  assert.equal(m.getState().morph.durationMs, 320, 'compact→full 时长');
  tick(400);
  assert.deepEqual(pw.getBounds(), DISPLAYS[0].workArea);
  m.dispose();
  fs.rmSync(env.tmp, { recursive: true, force: true });
});

test('形变途中再次切换：原地停在当前插值位置，不跳上一段终点、不瞬移（v2.8.31 C0 连续契约）', () => {
  let now = 0;
  const timers = [];
  const animateBounds = createBoundsAnimator({
    frameMs: 8,
    now: () => now,
    setInterval: (fn) => { const t = { fn, cancelled: false }; timers.push(t); return t; },
    clearInterval: (t) => { if (t) t.cancelled = true; },
  });
  const tick = (ms) => { now += ms; for (const t of timers) if (!t.cancelled) t.fn(); };
  const env = makeEnv({ animateBounds });
  const m = env.manager;
  m.open('orb');
  m.setMode('compact');
  tick(64);
  const mid = env.panelWin().getBounds();
  assert.ok(mid.width > 72 && mid.width < 420, '确认此刻确实处于形变中途');
  m.setMode('full');
  const atSwitch = env.panelWin().getBounds();
  assert.deepEqual(atSwitch, mid, '切换瞬间窗口几何必须与上一段中断帧完全相等（零瞬移）');
  assert.equal(m.getState().morph.fromScreen.width, mid.width, '新 morph 提示的 fromScreen 也必须从中断点开始');
  tick(64);
  const mid2 = env.panelWin().getBounds();
  assert.ok(mid2.width > mid.width && mid2.width < DISPLAYS[0].workArea.width, '接管后继续平滑长大');
  // 连续快速反向打断回 compact，再收回球
  m.setMode('compact');
  assert.deepEqual(env.panelWin().getBounds(), mid2, '第二次反向打断同样原地接续');
  tick(40);
  const mid3 = env.panelWin().getBounds();
  m.setMode('orb');
  assert.equal(m.getState().morph?.toMode, 'orb', '收球动画进行中必须向渲染层下发 toMode:orb 形变提示');
  tick(400);
  assert.equal(m.getState().morph, null, '收球动画完成后 morph 提示必须归零');
  assert.ok(mid3.width > 72, '第三次打断前位置有效');
  assert.equal(env.orbWin().isVisible(), true, '收球动画结束球窗落定可见');
  assert.equal(env.panelWin().isVisible(), false, '面板窗隐藏保活');
  assert.ok(timers.every((t) => t.cancelled), '所有旧补间定时器全部清理，无后台残留定时器');
  m.dispose();
  fs.rmSync(env.tmp, { recursive: true, force: true });
});

test('morph 提示携带 fromMode 与切换前后屏幕矩形，锚点持久化原子写', () => {
  const env = makeEnv();
  const m = env.manager;
  m.open('orb');
  const prev = env.orbWin().getBounds();
  m.setMode('compact');
  const st = m.getState();
  assert.ok(st.morph && st.morph.seq >= 1);
  assert.equal(st.morph.fromMode, 'orb');
  assert.deepEqual(st.morph.fromScreen, prev);
  assert.deepEqual(st.morph.toScreen, st.nativeBounds);

  m.setOrbAnchor({ x: 2220, y: 300 });
  const saved = JSON.parse(fs.readFileSync(path.join(env.tmp, 'api', 'data', 'companion-state.json'), 'utf8'));
  assert.deepEqual(saved.orbAnchor, { x: 2220, y: 300 });
  assert.equal(env.orbWin().getBounds().x, 2220, '拖动球只移动球窗位置且保持 72×72');
  m.dispose();
  fs.rmSync(env.tmp, { recursive: true, force: true });
});
