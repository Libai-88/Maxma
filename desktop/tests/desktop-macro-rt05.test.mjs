import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startDesktopAgentServer } from '../electron/desktop-agent-server.cjs';

function makeControl() {
  const calls = [];
  const labels = new Map([
    ['t-btnA', { name: '计数按钮', role: 'button', hwnd: 777, epoch: 1 }],
    ['t-btnB', { name: '普通保存', role: 'button', hwnd: 777, epoch: 1 }],
    ['t-del', { name: '立即删除', role: 'button', hwnd: 777, epoch: 1 }],
    ['t-pay', { name: '确认支付', role: 'button', hwnd: 777, epoch: 1 }],
    ['t-edit', { name: '正文输入框', role: 'edit', hwnd: 777, epoch: 1 }],
  ]);
  let physSeq = 0;
  let hookOnExecute = null;
  return {
    calls,
    setHook(fn) { hookOnExecute = fn; },
    bump() { physSeq++; },
    async execute(cmd, args) {
      calls.push({ cmd, args });
      if (hookOnExecute) hookOnExecute(cmd, args, calls.length);
      if (cmd === 'confirm-native') return { approved: false };
      if (cmd === 'snapshot') return { window: { hwnd: 777 }, epoch: 1, controls: [] };
      return { invoked: cmd === 'invoke', typed: args.text?.length || 0, clicked: cmd === 'click', pattern: 'invoke' };
    },
    getCachedControl: (id) => labels.get(id) || null,
    getPhysicalSeq: () => physSeq,
    async panicStop() { return { stopped: true }; },
    isRunning: () => true,
  };
}

async function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'macro-test-'));
  const control = makeControl();
  const srv = startDesktopAgentServer({ control, dataDir: tmp, logger: { warn() {} } });
  const { port } = await srv.start();
  const secret = JSON.parse(fs.readFileSync(srv.configPath, 'utf8')).secret;
  const url = `http://127.0.0.1:${port}/execute`;
  let httpCount = 0;
  const post = (action, args, permissionMode = 'auto') => {
    httpCount++;
    return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': secret }, body: JSON.stringify({ action, args: { ...args, permissionMode }, request_id: 'macro-' + Math.random().toString(36).slice(2, 12) }) }).then((r) => r.json());
  };
  t.after(() => { srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  return { control, post, getHttpCount: () => httpCount };
}

test('宏 4 步普通动作：客户端 1 次 HTTP 请求、按序执行完成', async (t) => {
  const { control, post, getHttpCount } = await setup(t);
  const t0 = Date.now();
  const r = await post('macro', { steps: [
    { action: 'invoke', targetId: 't-btnA' },
    { action: 'type', targetId: 't-edit', text: '你好' },
    { action: 'click', targetId: 't-btnB', x: 20, y: 30 },
    { action: 'wait', ms: 50 },
  ] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.completedSteps, 4);
  assert.equal(getHttpCount(), 1, '宏应只走 1 次客户端 HTTP 请求');
  const executed = control.calls.map((c) => c.cmd).filter((x) => x !== 'confirm-native');
  assert.deepEqual(executed, ['invoke', 'type', 'click']);
  assert.ok(Date.now() - t0 >= 220, '步骤间隔应含轻量 80ms 间隔');
});

test('宏安全整组预检：删除 label 洗白 riskLevel=normal 也拒绝且 0 执行；payment/open_app/修饰键同样拒绝', async (t) => {
  for (const bad of [
    { action: 'invoke', targetId: 't-del', riskLevel: 'normal' },
    { action: 'invoke', targetId: 't-pay' },
    { action: 'open_app', appName: 'notepad' },
    { action: 'press', keys: ['ctrl', 'alt', 'delete'] },
    { action: 'click', x: 50, y: 50 }, { action: 'click', targetId: 't-btnB' },
  ]) {
    const { control, post } = await setup(t);
    const r = await post('macro', { steps: [{ action: 'invoke', targetId: 't-btnA' }, bad] });
    assert.equal(r.ok, false, `应拒绝宏：${JSON.stringify(bad)}`);
    assert.equal(control.calls.length, 0, '预检失败必须整组拒绝、0 个步骤执行');
    assert.equal(r.completedSteps, 0);
  }
});

test('宏安全：只读权限与 payment 确认绝不会在宏内静默执行', async (t) => {
  const { control, post } = await setup(t);
  const ro = await post('macro', { steps: [{ action: 'type', targetId: 't-edit', text: 'x' }, { action: 'type', targetId: 't-edit', text: 'y' }] }, 'read-only');
  assert.equal(ro.ok, false);
  assert.equal(control.calls.length, 0);
});

test('宏真人输入抢占：第 2 步执行时 physicalSeq 增长，第 3 步绝不执行并返回 physical_input_detected', async (t) => {
  const { control, post } = await setup(t);
  control.setHook((cmd) => { if (cmd === 'type') control.bump(); });
  const r = await post('macro', { steps: [
    { action: 'invoke', targetId: 't-btnA' },
    { action: 'type', targetId: 't-edit', text: '第二步输入' },
    { action: 'invoke', targetId: 't-btnB' },
    { action: 'invoke', targetId: 't-btnA' },
  ] });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'physical_input_detected');
  assert.equal(r.completedSteps, 2);
  const executed = control.calls.map((c) => c.cmd);
  assert.deepEqual(executed, ['invoke', 'type'], '第 3、4 步绝不能执行');
});
