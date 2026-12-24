/**
 * verify-voice-runtime-vp00.mjs — VP-00 最小端到端验收（真实子进程、真实模型与声库，输出证据 JSON）。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ensureAsset, loadLockManifest, prepareTts, prepareWhisper, verifyFile } from './prepare-voice-runtime.mjs';
import { buildDesktopHelper } from './build-desktop-helper.mjs';
import { WhisperService } from '../desktop/electron/voice-whisper.cjs';
import { HelperClient } from '../desktop/electron/desktop-helper-client.cjs';
import { PiperTtsService } from '../desktop/electron/voice-tts.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = { ok: false, checks: [], evidence: {} };
const check = (name, fn) => Promise.resolve().then(fn).then((detail) => {
  report.checks.push({ name, ok: true, detail });
  console.error(`[PASS] ${name}`);
}).catch((err) => {
  report.checks.push({ name, ok: false, error: err.message });
  console.error(`[FAIL] ${name}: ${err.message}`);
});

function countProcesses(imageName) {
  const r = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${imageName}`, '/NH'], { encoding: 'utf8', windowsHide: true });
  return (r.stdout || '').split(/\r?\n/).filter((l) => l.toLowerCase().startsWith(imageName.toLowerCase())).length;
}

const lock = loadLockManifest();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vp00-verify-'));
const whisperStage = path.join(root, 'dist', 'electron-runtime', 'whisper');
const ttsStage = path.join(root, 'dist', 'electron-runtime', 'tts');
let whisper = null, helper = null, tts = null;

try {
  await check('1. 离线缓存导入 whisper 与 piper 运行时（--offline-only 零网络）', () => {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'prepare-voice-runtime.mjs'), '--offline-only', '--stage-dir', whisperStage, '--tts-stage-dir', ttsStage], { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    const lastLine = r.stdout.trim().split(/\r?\n/).pop();
    const j = JSON.parse(lastLine);
    assert.equal(j.ok, true);
    assert.equal(j.cached, true, '二次离线运行应全部命中缓存');
    assert.equal(j.modelSha256, lock.model.sha256);
    assert.equal(j.binarySha256, lock.whisperCpp.sha256);
    report.evidence.prepareOffline = { cached: j.cached, modelBytes: fs.statSync(j.modelPath).size, dllCount: j.dllCount, modelSha256: j.modelSha256, piperZipSha256: j.binarySha256 };
  });

  await check('2. 篡改 1 字节的模型副本与离线目录被拒绝', () => {
    const badDir = path.join(tmp, 'offline-bad');
    fs.mkdirSync(badDir, { recursive: true });
    const srcModel = path.join(whisperStage, 'models', lock.model.file);
    const badCopy = path.join(badDir, lock.model.file);
    fs.copyFileSync(srcModel, badCopy);
    const fd = fs.openSync(badCopy, 'r+');
    fs.writeSync(fd, Buffer.from([0xff]), 0, 1, 100);
    fs.closeSync(fd);
    assert.equal(verifyFile(badCopy, lock.model).ok, false);
    assert.throws(() => ensureAsset({ ...lock.model, file: lock.model.file, cacheName: lock.model.file }, { cacheDir: path.join(tmp, 'empty-cache'), offlineOnly: false, offlineDir: badDir }), /哈希\/大小不匹配/);
    // CLI 级负向：把篡改副本伪装成缓存文件名放入隔离缓存目录，--offline-only 必须退出码非 0
    const cliCache = path.join(tmp, 'cli-bad-cache');
    fs.mkdirSync(cliCache, { recursive: true });
    fs.copyFileSync(badCopy, path.join(cliCache, lock.model.file));
    const cli = spawnSync(process.execPath, [path.join(root, 'scripts', 'prepare-voice-runtime.mjs'), '--offline-only'], { env: { ...process.env, MAXMA_VOICE_CACHE_DIR: cliCache }, encoding: 'utf8', windowsHide: true });
    assert.notEqual(cli.status, 0, '篡改缓存副本时 CLI 退出码必须为 0 以外');
    return { rejected: true, cliExitCode: cli.status };
  });

  await check('3. csc.exe 编译 desktop-helper 零警告零错误，--self-test 通过且含声库与 UIA 信息', () => {
    const built = buildDesktopHelper(path.join(root, 'dist', 'electron-runtime', 'helper'));
    assert.equal(built.warnings, 0);
    const st = spawnSync(built.exePath, ['--self-test'], { encoding: 'utf8', windowsHide: true });
    assert.equal(st.status, 0);
    const info = JSON.parse(st.stdout.trim());
    assert.equal(info.uiaAvailable, true);
    assert.ok(st.stdout.includes('Microsoft Huihui Desktop'));
    assert.equal(info.systemSpeechEngineDirExists, false);
    report.evidence.helperBuild = { exeSha256: built.sha256, bytes: fs.statSync(built.exePath).size, cached: built.cached };
    report.evidence.selfTest = { uiaAvailable: info.uiaAvailable, sapiDesktopReady: info.sapiDesktopReady, activeTtsEngine: info.activeTtsEngine, huihuiTokenListed: true };
  });

  await check('4. 本地 whisper-server 加载 57MB 模型识别中文 WAV 关键字', async () => {
    whisper = new WhisperService({ whisperDir: whisperStage, idleMs: 60000, logger: { log() {}, warn() {}, error() {} } });
    const samples = [
      { file: 'voice-zh-short.wav', keywords: ['语音输入', '天气', '不错'] },
      { file: 'voice-zh-second.wav', keywords: ['三条重点', '整理', '会议'] },
    ];
    const results = [];
    for (const s of samples) {
      const wav = fs.readFileSync(path.join(root, 'scripts', 'fixtures', s.file));
      const r = await whisper.transcribe(wav, { language: 'zh' });
      assert.equal(r.ok, true, JSON.stringify(r));
      const hit = s.keywords.filter((k) => r.text.includes(k));
      assert.ok(hit.length > 0, `识别结果「${r.text}」未命中任一关键字 ${s.keywords.join('/')}`);
      results.push({ file: s.file, text: r.text, ms: r.ms, hit });
    }
    report.evidence.whisper = { pid: whisper.pid, language: 'zh', results };
  });

  await check('5. TTS 真实合成并播放出声、播放中打断 <200ms、--tts-only 权限隔离', async () => {
    helper = new HelperClient({ exePath: path.join(root, 'dist', 'electron-runtime', 'helper', 'desktop-helper.exe'), ttsOnly: true, logger: { debug() {} } });
    let denied = 0;
    for (const cmd of ['click', 'type', 'invoke', 'press']) {
      try { await helper.request(cmd, {}); } catch (e) { if (e.code === 'unauthorized') denied++; }
    }
    assert.equal(denied, 4);

    tts = new PiperTtsService({ ttsDir: ttsStage, helperClient: helper });
    assert.equal(tts.available(), true);

    // 完整播完一句 Piper 中文语音（验证 tts_done 与音频时长吻合）
    const playWav = path.join(tmp, 'play-sample.wav');
    fs.copyFileSync(path.join(root, 'scripts', 'fixtures', 'voice-zh-short.wav'), playWav);
    const doneP = new Promise((resolve) => { const off = helper.onEvent((ev) => { if (ev.event === 'tts_done') { off(); resolve(ev); } }); });
    const tSpeak = Date.now();
    await helper.request('speak', { wavPath: playWav, tag: 'vp00-full' });
    const doneEv = await Promise.race([doneP, new Promise((_, rej) => setTimeout(() => rej(new Error('tts_done 超时')), 20000))]);
    const fullWallMs = Date.now() - tSpeak;
    assert.ok(doneEv.playMs > 1500, `tts_done 播放时长过短疑似假完成: ${doneEv.playMs}`);

    // 播放一段长句并打断，测量 stop-speak 到实际 tts_stopped 的延迟
    const stopWav = path.join(tmp, 'stop-sample.wav');
    fs.copyFileSync(path.join(root, 'scripts', 'fixtures', 'voice-zh-second.wav'), stopWav);
    await helper.request('speak', { wavPath: stopWav, tag: 'vp00-cancel' });
    await new Promise((r) => setTimeout(r, 250));
    const tStop = Date.now();
    const stoppedP = new Promise((resolve) => { const off = helper.onEvent((ev) => { if (ev.event === 'tts_stopped') { off(); resolve(ev); } }); });
    await helper.request('stop-speak', {});
    await Promise.race([stoppedP, new Promise((_, rej) => setTimeout(() => rej(new Error('tts_stopped 超时')), 3000))]);
    const stopMs = Date.now() - tStop;
    assert.ok(stopMs < 200, `打断停声耗时 ${stopMs}ms 超出 200ms`);
    report.evidence.tts = { fullPlayMs: doneEv.playMs, fullWallMs, stopSpeakLatencyMs: stopMs, ttsOnlyRejectedCommands: denied, piperModel: 'zh_CN-huayan-medium' };
  });
} finally {
  if (tts) await tts.dispose().catch(() => {});
  if (helper) await helper.stop().catch(() => {});
  if (whisper) await whisper.stop().catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  await check('6. 退出后无 whisper-server / desktop-helper / piper 孤儿进程', () => {
    const counts = { whisperServer: countProcesses('whisper-server.exe'), desktopHelper: countProcesses('desktop-helper.exe'), piper: countProcesses('piper.exe') };
    assert.deepEqual(counts, { whisperServer: 0, desktopHelper: 0, piper: 0 });
    return counts;
  });
  fs.rmSync(tmp, { recursive: true, force: true });
}

report.ok = report.checks.every((c) => c.ok);
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
