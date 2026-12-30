import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLiveController } from '../electron/voice-live-controller.cjs';
import { appendRealtimePerfFile } from '../electron/realtime-perf-log.cjs';
import { SpeechVad } from '../electron/voice-vad.cjs';

test('实时语音 perf：ASR/VAD/本地执行/首声/打断字段与快照落盘', async () => {
  const appended = [];
  const s = { sessionKey: 'live-perf', closed: false, pausedByLive: false, liveRing: [], sampleRate: 48000, vad: { room: { limit: 380 * 380 }, push() {}, resetSegment() {}, cancel() {} } };
  const tts = {
    queue: [], inHelper: 0, pumping: false,
    async stopSpeaking() { return { ok: true }; },
    async speak() { return { ok: true }; },
  };
  let fakeNow = 1000;
  const live = createLiveController({
    tts,
    emitSession: () => {},
    closeSession: () => {},
    getSession: () => s,
    now: () => fakeNow,
    appendPerf: (e) => appended.push({ at: Date.now(), ...e }),
  });
  live.setDesktopOpener(async () => ({ ok: true }));
  await live.start({}, { sessionKey: 'live-perf' }, () => ({ ok: true }));

  // 1) 本地快速通道：带 ASR/VAD 计时 + localExecMs
  const r1 = await live.handleTranscript(s, '打开记事本', true, '', { asrMs: 210, vadPauseMs: 560 });
  assert.equal(r1.action, 'local-handled');
  let st = live.getState('live-perf');
  assert.equal(st.perf.lastAsrMs, 210);
  assert.equal(st.perf.lastVadPauseMs, 560);
  assert.equal(typeof st.perf.localExecMs, 'number');
  live.noteFirstTtsMs(185);
  live.onTtsEvent({ type: 'done' });
  assert.ok(appended.some((e) => e.kind === 'voice' && e.asrMs === 210 && e.localExecMs === st.perf.localExecMs && e.firstTtsChunkMs === 185));

  // 2) 播报中打断：bargeCancelMs 入 perf
  fakeNow += 1000;
  live.onSpeakText('live-perf', '正在朗读一段长文本用于触发打断逻辑');
  const loud = Buffer.alloc(960 * 2, 0x20);
  for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(9000, i);
  // 连续有声只开启识别，确认一条不同于播报的句子后才记录打断延迟。
  for (let i = 0; i < 16; i++) live.pushPcm(s, loud);
  assert.equal(live.getState('live-perf').stats.bargeInCount, 0);
  await live.handleTranscript(s, '请换个例子', true, '');
  await new Promise((r) => setTimeout(r, 10));
  st = live.getState('live-perf');
  assert.equal(typeof st.perf.lastBargeCancelMs, 'number');
  assert.ok(st.perf.lastBargeCancelMs >= 0);

  // 3) 无活动会话时 getState 仍回最近已知 perf，不返回 undefined
  live.stopByKey('live-perf');
  const idleState = live.getState('live-perf');
  assert.equal(idleState.perf.lastAsrMs, 210);
});

test('realtime-perf-log 写入文件；VAD finish 返回真实 pauseMs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maxma-perf-log-'));
  try {
    const file = path.join(dir, 'logs', 'realtime-perf.jsonl');
    assert.equal(appendRealtimePerfFile(file, { kind: 'voice', asrMs: 123 }), true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8').trim()).asrMs, 123);

    let result = null;
    const vad = new SpeechVad({ sampleRate: 16000, pauseBlocks: 4, onsetBlocks: 2, prerollBlocks: 2, onUtterance: (u) => { result = u; } });
    const loud = Buffer.alloc(640); loud.fill(40);
    const silent = Buffer.alloc(640);
    vad.push(loud); vad.push(loud); vad.push(loud);
    for (let i = 0; i < 6; i++) vad.push(silent);
    assert.ok(result && result.meaningful);
    assert.equal(typeof result.pauseMs, 'number');
    assert.ok(result.pauseMs >= 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
