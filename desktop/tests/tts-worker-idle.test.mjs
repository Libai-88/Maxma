import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { PiperTtsService } from '../electron/voice-tts.cjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeFakeChild(spawnIndex, children) {
  const c = new EventEmitter();
  c.pid = 0; // taskkill /PID 0 永远失败无害，绝不误伤真实进程
  c.exitCode = null;
  c.killed = false;
  // 模拟真实子进程持有的 OS 句柄：撑住事件循环让内部 unref 的 quietMs 计时器能触发；kill 时释放
  const keepAlive = setInterval(() => {}, 1000);
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.stdin = new EventEmitter();
  c.stdin.write = () => {
    setTimeout(() => { if (!c.killed) c.stdout.emit('data', Buffer.alloc(480, 1)); }, 8);
    return true;
  };
  c.stdin.end = () => {};
  c.kill = () => {
    if (c.exitCode !== null) return true;
    clearInterval(keepAlive);
    c.exitCode = 0;
    c.killed = true;
    queueMicrotask(() => c.emit('exit', 0));
    return true;
  };
  c.label = spawnIndex;
  children.push(c);
  return c;
}

test('Piper worker 空闲自动卸载释放内存，忙碌（合成中/播放中）不误杀，下次使用可重新拉起', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-idle-test-'));
  const configPath = path.join(tmp, 'model.json');
  fs.writeFileSync(configPath, JSON.stringify({ audio: { sample_rate: 22050 } }), 'utf8');
  const children = [];
  let spawnCount = 0;
  const spawnImpl = () => { spawnCount++; return makeFakeChild(spawnCount, children); };
  const s = new PiperTtsService({
    ttsDir: tmp,
    modelPath: path.join(tmp, 'model.onnx'),
    configPath,
    helperClient: null,
    spawnImpl,
    workerIdleMs: 90,
    logger: { info() {}, warn() {}, error() {} },
  });
  try {
    await s._ensureWorker();
    assert.ok(s.worker, '预热后 worker 应存活');
    assert.ok(s._idleTimer, 'worker 就绪后应挂上空闲回收计时器');
    await sleep(230);
    assert.equal(s.worker, null, '空闲超过阈值后 worker 已自动卸载');
    assert.equal(children[0].killed, true);

    // 再次使用自动重新拉起（不影响后续朗读质量与可用性）
    await s._ensureWorker();
    assert.equal(spawnCount, 2, '闲置卸载后可按需重新拉起 worker');

    // 播放进行中（inHelper > 0）即使计时器到点也不得杀掉 worker
    s.inHelper = 1;
    s._resetWorkerIdleTimer();
    await sleep(150);
    assert.ok(s.worker !== null, '播放进行中不应被空闲回收误杀');

    // 播放完成事件触发重挂空闲计时（走生产 _onHelperEvent 路径），随后空闲正常回收
    s._onHelperEvent({ event: 'tts_done', tag: 'done-test-1', playMs: 100 });
    assert.equal(s.inHelper, 0);
    await sleep(150);
    assert.equal(s.worker, null, '播放完成进入空闲后按时回收 worker');
  } finally {
    await s.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(s._idleTimer, null);
  assert.ok(children.every((c) => c.killed));
});

test('workerIdleMs=0 关闭空闲自动卸载（保留持续热进程选项）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-idle-off-'));
  const configPath = path.join(tmp, 'model.json');
  fs.writeFileSync(configPath, JSON.stringify({ audio: { sample_rate: 22050 } }), 'utf8');
  const children = [];
  const s = new PiperTtsService({
    ttsDir: tmp,
    modelPath: path.join(tmp, 'model.onnx'),
    configPath,
    helperClient: null,
    spawnImpl: () => makeFakeChild(children.length, children),
    workerIdleMs: 0,
    logger: { info() {}, warn() {}, error() {} },
  });
  try {
    await s._ensureWorker();
    assert.equal(s._idleTimer, null);
    await sleep(120);
    assert.ok(s.worker, 'workerIdleMs=0 时保持常驻不自动卸载');
  } finally {
    await s.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
