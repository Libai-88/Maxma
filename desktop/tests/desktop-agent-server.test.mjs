import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startDesktopAgentServer } from '../electron/desktop-agent-server.cjs';

function makeFakeControl() {
  const calls = [];
  const labels = new Map([['t-pay', { name: '确认支付', role: 'button', hwnd: 555, epoch: 1 }], ['t-del', { name: '立即删除', role: 'button', hwnd: 555, epoch: 1 }], ['t-ok', { name: '确定', role: 'button', hwnd: 555, epoch: 1 }], ['7', { id: 't-ok', name: '确定', role: 'button', hwnd: 555, epoch: 1 }]]);
  let physSeq = 0;
  let confirmApproved = false;
  return {
    calls,
    labels,
    setConfirm(v) { confirmApproved = v; },
    bumpPhysical() { physSeq++; },
    async execute(cmd, args) {
      calls.push({ cmd, args });
      if (cmd === 'confirm-native') return { approved: confirmApproved, reason: confirmApproved ? 'physical-mouse' : 'user-cancel' };
      if (cmd === 'snapshot') return { window: { hwnd: 555, title: '记事本', processName: 'notepad' }, epoch: 2, controls: [{ id: 't-ok', name: '确定', role: 'button', x: 1, y: 2, width: 10, height: 10, centerX: 6, centerY: 7 }] };
      if (cmd === 'click' && args.x === 9999) throw Object.assign(new Error('窗口已切换'), { code: 'window_changed' });
      if (cmd === 'click' && args.x === 8888) throw Object.assign(new Error('命令 click 超时'), { code: 'outcome_unknown' });
      if (cmd === 'click' && args.x === 7777) { setTimeout(() => { physSeq++; }, 15); return { clicked: true }; }
      return { okCmd: cmd, ...(cmd === 'click' ? { clicked: true } : {}) };
    },
    getCachedControl: (id) => labels.get(id) || null,
    labelForTarget: (id) => labels.get(id)?.name || '',
    getPhysicalSeq: () => physSeq,
    async panicStop() { calls.push({ cmd: 'panic-stop' }); return { stopped: true }; },
    isRunning: () => true,
  };
}

async function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'das-test-'));
  const control = makeFakeControl();
  const srv = startDesktopAgentServer({ control, dataDir: tmp, logger: { warn() {} } });
  const { port } = await srv.start();
  const cfg = JSON.parse(fs.readFileSync(srv.configPath, 'utf8'));
  const url = `http://127.0.0.1:${port}/execute`;
  const req = (body, secret = cfg.secret, method = 'POST', rawPath = url) => fetch(rawPath, {
    method,
    headers: { 'content-type': 'application/json', 'x-maxma-desktop-secret': secret },
    body: JSON.stringify(body),
  });
  return { tmp, control, srv, cfg, req };
}

test('安全负向：错 secret 403、非 POST/路径 404、未知 action 400、超大 body 413、非法 request_id 400', async (t) => {
  const { tmp, srv, req } = await setup();
  t.after(async () => { srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const body = { action: 'status', args: {}, request_id: 'req_basic_0001' };
  assert.equal((await req(body, 'wrong-secret')).status, 403);

  const rGet = await fetch(`http://127.0.0.1:${srv.configPath && JSON.parse(fs.readFileSync(srv.configPath, 'utf8')).port}/execute`, { method: 'GET', headers: { 'x-maxma-desktop-secret': JSON.parse(fs.readFileSync(srv.configPath, 'utf8')).secret } });
  assert.equal(rGet.status, 404);
  assert.equal((await req({ ...body, action: 'rm_rf' })).status, 400);
  assert.equal((await req({ ...body, request_id: 'bad id with spaces!' })).status, 400);
  const big = await req({ ...body, args: { text: 'x'.repeat(70 * 1024) }, request_id: 'req_bigbody_01' });
  assert.equal(big.status, 413);
});

test('幂等重放只执行一次；同 request_id 异参拒绝；超时 outcome_unknown 不自动重试', async (t) => {
  const { tmp, srv, control, req } = await setup();
  t.after(async () => { srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const b = { action: 'click', args: { x: 10, y: 20, expectedWindow: 555 }, request_id: 'req_click_once_1' };
  const r1 = await (await req(b)).json();
  const r2 = await (await req(b)).json();
  assert.equal(r1.ok, true);
  assert.deepEqual(r1, r2);
  assert.equal(control.calls.filter((c) => c.cmd === 'click').length, 1, '同 request_id 重放 C# 执行次数必须为 1');

  const conflict = await (await req({ ...b, args: { x: 11, y: 20 } })).json();
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'invalid_args');
  assert.equal(control.calls.filter((c) => c.cmd === 'click').length, 1, '参数冲突拒绝不得触发新点击');

  const to = await (await req({ action: 'click', args: { x: 8888, y: 1 }, request_id: 'req_timeout_001' })).json();
  assert.equal(to.code, 'outcome_unknown');
  assert.equal(to.retryable, false);
  assert.ok(to.hint.includes('禁止自动重试'));
});

test('防洗白与原生确认：缓存 label 优先于伪造 targetLabel；payment/delete 不批则不执行；text 文本关键词不弹窗', async (t) => {
  const { tmp, srv, control, req } = await setup();
  t.after(async () => { srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const wash = await (await req({ action: 'invoke', args: { targetId: 't-pay', targetLabel: '普通按钮', riskLevel: 'normal', permissionMode: 'auto' }, request_id: 'req_wash_0001' })).json();
  assert.equal(wash.ok, false);
  assert.equal(wash.code, 'approval_denied');
  assert.equal(control.calls.filter((c) => c.cmd === 'invoke').length, 0, '未批准不得 invoke');

  control.setConfirm(true);
  const okInvoke = await (await req({ action: 'invoke', args: { targetId: 't-del', riskLevel: 'normal', permissionMode: 'auto' }, request_id: 'req_del_00001' })).json();
  assert.equal(okInvoke.ok, true);
  assert.equal(control.calls.filter((c) => c.cmd === 'invoke').length, 1);
  const confirmCall = control.calls.filter((c) => c.cmd === 'confirm-native').slice(-1)[0];
  assert.equal(confirmCall.args.kind, 'delete', 'riskLevel 传 normal 但缓存 label 是删除按钮 → 服务端仍强制按 delete 处理');

  const typeR = await (await req({ action: 'type', args: { text: '本文讨论支付与删除流程', riskLevel: 'normal' }, request_id: 'req_type_00001' })).json();
  assert.equal(typeR.ok, true);
  const beforeRO = control.calls.length;
  const ro = await (await req({ action: 'click', args: { x: 1, y: 2, permissionMode: 'read-only' }, request_id: 'req_ro_000001' })).json();
  assert.equal(ro.code, 'approval_denied');
  assert.equal(control.calls.length, beforeRO, '只读模式拒绝且不下发 C#');

  const winCh = await (await req({ action: 'click', args: { x: 9999, y: 1 }, request_id: 'req_winch_0001' })).json();
  assert.equal(winCh.code, 'window_changed');
});

test('observe 预取默认开：snapshot 下发 usePrefetch=true，显式 false 才关闭；动作结果里的 verify 原样透传', async (t) => {
  const { tmp, srv, control, req } = await setup();
  t.after(async () => { srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  await (await req({ action: 'snapshot', args: {}, request_id: 'req_prefetch_on1' })).json();
  const on = control.calls.filter((c) => c.cmd === 'snapshot').slice(-1)[0];
  assert.equal(on.args.usePrefetch, true, '默认应让 helper 尝试命中预取快照');
  await (await req({ action: 'snapshot', args: { usePrefetch: false, hwnd: 555 }, request_id: 'req_prefetch_off' })).json();
  const off = control.calls.filter((c) => c.cmd === 'snapshot').slice(-1)[0];
  assert.equal(off.args.usePrefetch, false);
  assert.equal(off.args.hwnd, 555);

  // fake control 的 click 返回里带 verify 时，服务端不得吞掉该字段（模型要靠它判断动作是否生效）
  control.execute = ((orig) => async (cmd, args) => {
    const r = await orig(cmd, args);
    return cmd === 'click' ? { ...r, verify: { changed: false, by: '', ms: 151 } } : r;
  })(control.execute.bind(control));
  const act = await (await req({ action: 'click', args: { x: 10, y: 20, expectedWindow: 555 }, request_id: 'req_verify_pass1' })).json();
  assert.equal(act.ok, true);
  assert.deepEqual(act.data.verify, { changed: false, by: '', ms: 151 });
});

test('控件编号（SoM）：click 只给编号也能点（助手解析中心）；既无坐标又无编号拒绝；screenshot annotate 透传', async (t) => {
  const { tmp, srv, control, req } = await setup();
  t.after(async () => { srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const byNo = await (await req({ action: 'click', args: { targetId: '7' }, request_id: 'req_click_alt_01' })).json();
  assert.equal(byNo.ok, true);
  const call = control.calls.filter((c) => c.cmd === 'click').slice(-1)[0];
  assert.equal(call.args.targetId, '7', '编号原样下发给助手解析');
  assert.equal(call.args.x, undefined, '按编号点不该带坐标');
  assert.equal(call.args.expectedWindow, 555, '编号在缓存里有归属窗口，expectedWindow 自动带上');

  const beforeBad = control.calls.length;
  const bad = await (await req({ action: 'click', args: { button: 'left' }, request_id: 'req_click_bad_01' })).json();
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'invalid_args');
  assert.equal(control.calls.length, beforeBad, '无效 click 不得下发到助手');

  const shot = await (await req({ action: 'screenshot', args: { target: 'screen', annotate: true, hwnd: 555 }, request_id: 'req_shot_anno_1' })).json();
  assert.equal(shot.ok, true);
  const sc = control.calls.filter((c) => c.cmd === 'screenshot').slice(-1)[0];
  assert.equal(sc.args.annotate, true);
  assert.equal(sc.args.hwnd, 555);

  const shotOff = await (await req({ action: 'screenshot', args: { target: 'screen' }, request_id: 'req_shot_plain1' })).json();
  assert.equal(shotOff.ok, true);
  assert.equal(control.calls.filter((c) => c.cmd === 'screenshot').slice(-1)[0].args.annotate, false, '未要求标注时 annotate=false');
});

test('物理输入抢占：wait 期间出现 physical_input 返回 physical_input_detected；stop 调 panicStop', async (t) => {
  const { tmp, srv, control, req } = await setup();
  t.after(async () => { srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const origGet = control.getPhysicalSeq;
  let n = 0;
  control.getPhysicalSeq = () => { n++; return n === 1 ? origGet() : origGet() + 1; };
  const w = await (await req({ action: 'wait', args: { ms: 60 }, request_id: 'req_wait_pi_01' })).json();
  assert.equal(w.code, 'physical_input_detected');
  const s = await (await req({ action: 'stop', args: {}, request_id: 'req_stop_00001' })).json();
  assert.equal(s.ok, true);
  assert.ok(control.calls.some((c) => c.cmd === 'panic-stop'));
});

test('资源管理器导航受权限和目标窗口约束，后置条件不能绕过确认', async (t) => {
  const { tmp, srv, req, control } = await setup();
  t.after(async () => { srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const folderPath = 'D:\\Maxma\\fixture';
  const navigate = (request_id, args) => req({ action: 'navigate_folder', request_id, args }).then(r => r.json());
  assert.equal((await navigate('navigate-read', { folderPath, expectedWindow: 555, permissionMode: 'read-only' })).code, 'approval_denied');
  assert.equal((await navigate('navigate-no-window', { folderPath })).code, 'invalid_args');
  assert.equal(control.calls.length, 0);
  assert.equal((await navigate('navigate-ok', { folderPath, expectedWindow: 555 })).ok, true);
  assert.deepEqual(control.calls[0], { cmd: 'navigate_folder', args: { folderPath, expectedWindow: 555 } });

  const invoke = (request_id, args) => req({ action: 'invoke', request_id, args }).then(r => r.json());
  assert.equal((await invoke('invoke-pay-with-condition', { targetId: 't-pay', expectVisible: '完成' })).code, 'approval_denied');
  assert.equal(control.calls.some(call => call.cmd === 'invoke'), false);
  assert.equal((await invoke('invoke-ok-with-condition', { targetId: 't-ok', expectVisible: '面板就绪' })).ok, true);
  assert.deepEqual(control.calls.at(-1), {
    cmd: 'invoke', args: { targetId: 't-ok', expectedWindow: 555, expectVisible: '面板就绪' },
  });
});
