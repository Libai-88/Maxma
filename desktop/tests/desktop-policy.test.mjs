import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyDesktopAction, resolveOpenApp } from '../electron/desktop-policy.cjs';

test('付款与删除优先级最高，且即使 riskLevel 传 normal 也无法洗白按钮文案', () => {
  assert.equal(classifyDesktopAction('click', { riskLevel: 'normal', targetLabel: '确认支付' }).risk, 'payment');
  assert.equal(classifyDesktopAction('click', { riskLevel: 'normal', targetLabel: '立即删除' }).risk, 'delete');
  assert.equal(classifyDesktopAction('invoke', { riskLevel: 'normal' }, '格式化磁盘').risk, 'delete');
  const pay = classifyDesktopAction('click', { riskLevel: 'payment', targetLabel: '普通按钮' });
  assert.equal(pay.strictPhysical, true);
  assert.equal(pay.nativeConfirm, true);
  const del = classifyDesktopAction('click', { riskLevel: 'delete' });
  assert.equal(del.strictPhysical, true);
});

test('发送按钮进入 send 确认，普通点击自动放行，输入文档文本不误触付款关键字', () => {
  assert.equal(classifyDesktopAction('click', { riskLevel: 'normal', targetLabel: '发送' }).risk, 'send');
  assert.equal(classifyDesktopAction('click', { riskLevel: 'normal', targetLabel: '打开' }).risk, 'normal');
  // 往记事本输入一句含「支付/删除」的文字：是文本内容，不是按钮，不弹物理确认
  const typing = classifyDesktopAction('type', { text: '讨论支付与删除关键词', riskLevel: 'normal' });
  assert.equal(typing.risk, 'normal');
  assert.equal(typing.nativeConfirm, false);
});

test('open_app 白名单只放行内置安全应用，拒绝任意路径与命令拼接', () => {
  assert.equal(resolveOpenApp('记事本').ok, true);
  assert.equal(resolveOpenApp('notepad.exe').target, 'notepad.exe');
  assert.equal(resolveOpenApp('calc').ok, true);
  assert.equal(resolveOpenApp('cmd.exe').ok, false);
  assert.equal(resolveOpenApp('powershell -enc abc').ok, false);
  assert.equal(resolveOpenApp('C:\\evil\\x.exe').ok, false);
});
