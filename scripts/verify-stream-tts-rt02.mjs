#!/usr/bin/env node
/**
 * verify-stream-tts-rt02.mjs — RT-02 真机流式 TTS 验收（真实 piper.exe + 真实 desktop-helper.exe waveOut 播放）。
 * 不使用桩播放器，所有 tts_done / playMs / tts_first_chunk / tts_stopped 均来自 C# WinMM 音频驱动回调与轮询。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { HelperClient } = require('../desktop/electron/desktop-helper-client.cjs');
const { PiperTtsService } = require('../desktop/electron/voice-tts.cjs');
const { buildDesktopHelper } = await import('./build-desktop-helper.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function median(vals) {
  const s = [...vals].sort((a, b) => a - b);
  return s.length % 2 ? s[Math.floor(s.length / 2)] : Math.round(((s[s.length / 2 - 1] + s[s.length / 2]) / 2) * 10) / 10;
}
function p95(vals) {
  const s = [...vals].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)] * 10) / 10;
}

const outDir = path.join(REPO, 'dist', 'rt02-evidence');
fs.mkdirSync(outDir, { recursive: true });
const built = buildDesktopHelper(path.join(REPO, 'dist', 'electron-runtime', 'helper'), { noCache: true });
console.log('[build] desktop-helper warnings=', built.warnings, 'sha256=', built.sha256);

const ttsDir = path.join(REPO, 'dist', 'electron-runtime', 'tts');
const helper = new HelperClient({ exePath: built.exePath, ttsOnly: true, logger: { debug() {}, warn() {}, error() {} } });
const tts = new PiperTtsService({ ttsDir, helperClient: helper, logger: { warn() {}, error() {} } });

const helperEvents = [];
helper.onEvent((ev) => helperEvents.push({ ...ev, recvAt: Date.now() }));
const ttsEvents = [];
const offTts = tts.onEvent((ev) => ttsEvents.push({ ...ev, recvAt: Date.now() }));

function waitTts(pred, timeoutMs = 30_000, label = 'tts event') {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      const hit = ttsEvents.find((e) => !e._consumed && pred(e));
      if (hit) { hit._consumed = true; clearInterval(timer); resolve(hit); return; }
      if (Date.now() - t0 > timeoutMs) { clearInterval(timer); reject(new Error(`等待超时：${label}`)); }
    }, 10);
  });
}

function helperStats(pid) {
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', `$p=Get-Process -Id ${pid}; "$($p.WorkingSet64),$($p.HandleCount)"`], { encoding: 'utf8', windowsHide: true }).stdout || '';
  const [ws, hd] = out.trim().split(',').map(Number);
  return { workingSetBytes: ws || 0, handles: hd || 0 };
}

const report = { ok: false, helperSha256: built.sha256, checks: {} };

try {
  const warmT0 = Date.now();
  await tts.warmup();
  report.warmupMs = Date.now() - warmT0;

  // 1. 连续播 3 段不同长度文本：tts_done 次数与发声一致、playMs 非秒退
  const threeTexts = ['好的。', '已为你打开记事本。', '今天天气晴朗，适合出去散步，我们一起去公园走走吧。'];
  const threeDone = [];
  for (const text of threeTexts) {
    const { tag } = await tts.speak(text);
    const done = await waitTts((e) => e.type === 'done' && e.tag === tag, 30_000, `3段之一 done ${text}`);
    const first = ttsEvents.find((e) => e.type === 'first_chunk' && e.tag === tag);
    assert.ok(first, `缺少 first_chunk：${text}`);
    assert.ok(first.recvAt <= done.recvAt, 'first_chunk 必须先于 tts_done');
    threeDone.push({ text, tag, firstSoundMs: first.firstSoundMs, playMs: done.playMs });
  }
  assert.ok(threeDone[0].playMs > 200 && threeDone[1].playMs > 500 && threeDone[2].playMs > 1500, `playMs 不合理：${JSON.stringify(threeDone)}`);
  assert.equal(tts.inHelper, 0, '三段播完后 inHelper 必须归零');
  report.checks.threeSegments = threeDone;
  console.log('[PASS] 连续 3 段流式播放真实发声完成（playMs 非秒退、inHelper 归零）', JSON.stringify(threeDone.map((d) => ({ playMs: d.playMs, firstMs: d.firstSoundMs }))));

  // 2. 旧整句 WAV 首声 vs 新流式首声：两句各 10 次
  const benchTexts = ['已为你打开记事本', '今天天气晴朗，适合出去散步'];
  const legacyPerText = {};
  const streamPerText = {};
  for (const text of benchTexts) {
    legacyPerText[text] = [];
    streamPerText[text] = [];
    for (let i = 0; i < 10; i++) {
      // 旧路径：合成完整 WAV 后 helper speak，量到 C# 首次 waveOutWrite 的 tts_first_chunk 事件
      const legacyTag = `legacy-${i}-${Math.floor(Math.random() * 1e6)}`;
      const wavPath = path.join(outDir, `legacy-${i}.wav`);
      const t0 = Date.now();
      await tts.synthesizeToFile(text, wavPath);
      const shotP = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('legacy tts_first_chunk 超时')), 10_000);
        const off = helper.onEvent((ev) => { if (ev.event === 'tts_first_chunk' && ev.tag === legacyTag) { clearTimeout(timer); off(); resolve(); } });
      });
      const doneP = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('legacy tts_done 超时')), 15_000);
        const off = helper.onEvent((ev) => { if (ev.event === 'tts_done' && ev.tag === legacyTag) { clearTimeout(timer); off(); resolve(ev); } });
      });
      await helper.request('speak', { wavPath, tag: legacyTag }, 8000);
      await shotP;
      legacyPerText[text].push(Date.now() - t0);
      await doneP;
      fs.rmSync(wavPath, { force: true });
    }
    for (let i = 0; i < 10; i++) {
      const { tag } = await tts.speak(text);
      const first = await waitTts((e) => e.type === 'first_chunk' && e.tag === tag, 10_000, `stream first ${i}`);
      const done = await waitTts((e) => e.type === 'done' && e.tag === tag, 20_000, `stream done ${i}`);
      assert.ok(done.playMs > 800, `新流式播放时长异常 playMs=${done.playMs}`);
      streamPerText[text].push(first.firstSoundMs);
    }
  }
  const legacyAll = Object.values(legacyPerText).flat();
  const streamAll = Object.values(streamPerText).flat();
  const legacyMedian = median(legacyAll), streamMedian = median(streamAll);
  report.benchmark = {
    runsPerText: 10,
    sampleRate: tts.sampleRate,
    perText: benchTexts.map((t) => ({ text: t, legacyMedianMs: median(legacyPerText[t]), legacyP95Ms: p95(legacyPerText[t]), streamMedianMs: median(streamPerText[t]), streamP95Ms: p95(streamPerText[t]) })),
    pooled: { legacyMedianMs: legacyMedian, legacyP95Ms: p95(legacyAll), streamMedianMs: streamMedian, streamP95Ms: p95(streamAll), reductionPct: Math.round((1 - streamMedian / legacyMedian) * 1000) / 10 },
  };
  assert.ok(streamMedian <= 250, `新流式首声中位数 ${streamMedian}ms > 250ms`);
  assert.ok(streamMedian < legacyMedian * 0.6, '新流式首声未显著低于旧路径');
  console.log('[PASS] 首声延迟对比', JSON.stringify(report.benchmark.pooled));

  // 3. 停声 ≤150ms + 停止后 20ms 内注入迟到 PCM 块零串音 + 10 次连续启停资源稳定
  const longText = '今天天气晴朗，适合出去散步，我们可以一起去很远很远的地方慢慢走，聊聊天看看风景。';
  const { tag: longTag } = await tts.speak(longText);
  await waitTts((e) => e.type === 'first_chunk' && e.tag === longTag, 10_000, '长句首声');
  await sleep(200); // 确认已进入真实发声阶段
  const stoppedAt = Date.now();
  const stoppedHelperP = new Promise((resolve) => {
    const off = helper.onEvent((ev) => { if (ev.event === 'tts_stopped') { off(); resolve(Date.now() - stoppedAt); } });
    setTimeout(() => { off(); resolve(-1); }, 1000).unref?.();
  });
  const stopRet = await tts.stopSpeaking();
  const ttsStoppedMs = await stoppedHelperP;
  const stopApiMs = Date.now() - stoppedAt;
  assert.ok(ttsStoppedMs >= 0 && ttsStoppedMs <= 150, `helper tts_stopped 延迟 ${ttsStoppedMs}ms > 150ms`);
  assert.ok(stopApiMs <= 150, `stopSpeaking API 往返 ${stopApiMs}ms > 150ms`);

  // 在停止后 20ms 内向已停止 streamId 连发迟到 PCM 块：C# 应按 streamId 找不到会话而全部丢弃，不出声也不发 tts_done
  const lateTag = `late-after-stop-${Date.now()}`;
  // 先造一个已开始接收块的流再 stop，直接对 longTag 的原 streamId 发块（原 streamId 已被 StopAll 移除）
  for (let i = 0; i < 5; i++) {
    await helper.request('speak-pcm-chunk', { streamId: `s-${longTag}`, dataBase64: Buffer.alloc(8192, 30).toString('base64') }, 2000);
  }
  await sleep(350);
  const leaked = helperEvents.filter((e) => e.recvAt >= stoppedAt && e.tag === longTag && (e.event === 'tts_first_chunk' || e.event === 'tts_done'));
  assert.equal(leaked.length, 0, `停止后旧流出现音频块/完成事件（串音）：${JSON.stringify(leaked)}`);

  const pid = helper.child?.pid;
  const beforeRes = helperStats(pid);
  for (let i = 0; i < 10; i++) {
    await tts.speak('快速连续启停测试句子，用来检验缓冲池不会泄漏。');
    await sleep(120);
    await tts.stopSpeaking();
  }
  await sleep(600); // 等待最后一次后台预热稳定
  const afterRes = helperStats(pid);
  // 10 次启停后再播一句完整验证缓冲池与 waveOut 句柄仍可正常工作
  const { tag: finalTag } = await tts.speak('启停测试结束，这句话正常播放完毕。');
  const finalDone = await waitTts((e) => e.type === 'done' && e.tag === finalTag, 25_000, '10次启停后最终播放完成');
  assert.ok(finalDone.playMs > 800, `10次启停后最终 playMs 异常：${finalDone.playMs}`);

  report.checks.cancelAndStress = {
    cancelApiMs: stopApiMs, ttsStoppedEventMs: ttsStoppedMs, lastCancelMsStat: stopRet.ms,
    lateChunksAfterStopInjected: 5, leakedOldTagEvents: leaked.length,
    helperResourcesBefore: beforeRes, helperResourcesAfter: afterRes,
    handleDelta: afterRes.handles - beforeRes.handles,
    workingSetDeltaBytes: afterRes.workingSetBytes - beforeRes.workingSetBytes,
    finalPlayMsAfter10Cycles: finalDone.playMs,
  };
  assert.ok(report.checks.cancelAndStress.handleDelta <= 10, `句柄增长异常 +${report.checks.cancelAndStress.handleDelta}`);
  assert.ok(report.checks.cancelAndStress.workingSetDeltaBytes < 40 * 1024 * 1024, '工作集增长超过 40MB');

  // 4. 旧 helper speak WAV 路径兼容（--tts-only 权限门同时验证）
  try { await helper.request('click', {}); assert.fail('ttsOnly 应拒绝 click'); } catch (e) { assert.equal(e.code, 'unauthorized'); }

  offTts();
  report.ok = true;
  fs.writeFileSync(path.join(outDir, 'stream-tts-report.json'), JSON.stringify(report, null, 2));
  console.log('RT-02 全部真机验收通过，报告：dist/rt02-evidence/stream-tts-report.json');
} finally {
  await tts.dispose().catch(() => {});
  await helper.stop().catch(() => {});
}
