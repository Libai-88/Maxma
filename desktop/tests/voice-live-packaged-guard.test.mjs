import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoiceService } from '../electron/voice-service.cjs';

test('打包态红线：inject-live-test-wav / inject-live-test-transcript 均拒绝且不创建会话', async () => {
  const handlers = new Map();
  const ipcMain = {
    handle: (ch, fn) => handlers.set(ch, fn),
    on() {},
  };
  const svc = createVoiceService({
    ipcMain,
    isTrustedSender: () => true,
    bundleDir: 'D:/nonexistent-test-bundle',
    app: { isPackaged: true },
    logger: { warn() {}, info() {}, debug() {} },
    getWindows: () => [],
  });
  const fakeEvt = { sender: null };
  const wavRes = await handlers.get('maxma:voice:inject-live-test-wav')(fakeEvt, 'live-x', 'C:/any.wav');
  assert.equal(wavRes.ok, false);
  assert.equal(wavRes.code, 'unauthorized');
  const txtRes = await handlers.get('maxma:voice:inject-live-test-transcript')(fakeEvt, 'live-x', '停止');
  assert.equal(txtRes.ok, false);
  assert.equal(txtRes.code, 'unauthorized');
  assert.equal(svc.sessions.size, 0);
  await svc.stop();
});
