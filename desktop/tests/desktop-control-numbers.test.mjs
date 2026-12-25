import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopControl } from '../electron/desktop-control.cjs';

function fakeHelper(snap) {
  return {
    onEvent() { return () => {}; },
    async request(cmd) { return cmd === 'snapshot' ? snap : {}; },
    isRunning: () => true,
    async stop() {},
  };
}

test('rememberSnapshot 登记控件编号别名：编号与 16 位语义 id 查到同一控件（风险标签/所属窗口不丢）', async () => {
  const snap = {
    window: { hwnd: 900 },
    epoch: 3,
    controls: [
      { id: 'abcdef0123456789', n: 23, name: '保存', role: 'button' },
      { id: 'fedcba9876543210', name: '无编号控件', role: 'button' },
    ],
  };
  const control = createDesktopControl({ helperClient: fakeHelper(snap), logger: { warn() {} } });
  await control.execute('snapshot', {}, 5000);
  assert.equal(control.getCachedControl('23')?.name, '保存');
  assert.equal(control.getCachedControl('23')?.id, 'abcdef0123456789');
  assert.equal(control.getCachedControl('23')?.hwnd, 900);
  assert.equal(control.getCachedControl('abcdef0123456789')?.name, '保存', '老路径语义 id 仍可查');
  assert.equal(control.getCachedControl('fedcba9876543210')?.name, '无编号控件');
  assert.equal(control.labelForTarget('23'), '保存');
  assert.equal(control.getCachedControl('24'), null, '没出现过的编号不得凭空存在');
});