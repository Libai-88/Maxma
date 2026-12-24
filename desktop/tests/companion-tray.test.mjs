import assert from 'node:assert/strict';
import test from 'node:test';

import { createCompanionTray } from '../electron/companion-tray.cjs';

function makeDeps({ hotkeyOk = true, enabled = true } = {}) {
  const actions = [];
  const shortcuts = new Map();
  let trayInstance = null;
  class FakeTray {
    constructor() { trayInstance = this; this.destroyed = false; this.clicked = false; }
    setToolTip(t) { this.tooltip = t; }
    setContextMenu(m) { this.menu = m; }
    on(ev, cb) { if (ev === 'click') this.onClick = cb; }
    destroy() { this.destroyed = true; }
  }
  const Menu = {
    buildFromTemplate(items) {
      return { items, clickLabel(label) { items.find((i) => i.label === label)?.click?.(); } };
    },
  };
  const deps = {
    Tray: FakeTray,
    Menu,
    nativeImage: { createFromPath: () => ({ path: '/fake/icon.ico' }) },
    globalShortcut: {
      register: (acc, cb) => { if (!hotkeyOk && acc === 'Alt+M') return false; shortcuts.set(acc, cb); return true; },
      unregister: (acc) => { shortcuts.delete(acc); },
      unregisterAll: () => { shortcuts.clear(); },
    },
    app: { quit() { actions.push('app.quit'); } },
    iconPath: '/fake/icon.ico',
    hotkey: 'Alt+M',
    logger: { warn() {} },
    onAction: (a) => { actions.push(a); if (a === 'quit') deps.app.quit(); },
    isEnabled: () => enabled,
  };
  return { deps, actions, shortcuts, getTray: () => trayInstance };
}

test('托盘菜单项齐全，点击触发对应动作，Alt+M 热键注册并触发切换', () => {
  const env = makeDeps();
  const t = createCompanionTray(env.deps);
  const res = t.start();
  assert.deepEqual(res, { trayCreated: true, hotkeyRegistered: true, hotkeyError: '' });
  const labels = env.getTray().menu.items.filter((i) => i.label).map((i) => i.label);
  for (const expectLabel of ['显示 / 隐藏悬浮球', '紧凑小窗', '展开为完整应用', '显示主窗口', '退出 Maxma']) {
    assert.ok(labels.includes(expectLabel), `缺菜单项 ${expectLabel}`);
  }
  env.getTray().menu.clickLabel('展开为完整应用');
  assert.ok(env.actions.includes('open-full'));
  env.shortcuts.get('Alt+M')();
  assert.ok(env.actions.includes('hotkey-toggle'));
  t.dispose();
  assert.equal(env.getTray().destroyed, true);
  assert.equal(env.shortcuts.size, 0);
});

test('热键被占用时不静默失败，返回明确冲突提示；换键重注册生效', () => {
  const env = makeDeps({ hotkeyOk: false });
  const t = createCompanionTray(env.deps);
  const res = t.start();
  assert.equal(res.hotkeyRegistered, false);
  assert.ok(res.hotkeyError.includes('Alt+M') && res.hotkeyError.includes('占用'));
  // 用非 Alt+M 键模拟新键未被占用
  const r = t.registerHotkey('Alt+J');
  assert.equal(r.ok, true);
  assert.equal(r.error, '');
  t.dispose();
});

test('主窗口点 X 关到托盘仅在悬浮球开启且未明确退出时成立', () => {
  const env = makeDeps();
  const t = createCompanionTray(env.deps);
  assert.equal(t.shouldCloseMainToTray(true), true);
  assert.equal(t.shouldCloseMainToTray(false), false);
  env.actions.length = 0;
  t.start();
  env.getTray().menu.clickLabel('退出 Maxma');
  assert.ok(env.actions.includes('quit'));
  assert.equal(t.shouldCloseMainToTray(true), false);
  t.dispose();
});

test('MAXMA_COMPANION=off 时不创建 Tray 也不注册热键', () => {
  const env = makeDeps({ enabled: false });
  const t = createCompanionTray(env.deps);
  const res = t.start();
  assert.equal(res.trayCreated, false);
  assert.equal(env.getTray(), null);
  assert.equal(env.shortcuts.size, 0);
});
