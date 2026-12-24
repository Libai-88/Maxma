/**
 * voice-service.cjs — Electron 主进程语音运行时（听写 + 本地 Whisper + Piper 朗读 + TTS 助手隔离）。
 * 不直接 require('electron')：ipcMain / isTrustedSender / app 均由外部注入，便于测试与回滚开关控制。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SpeechVad, wave, resamplePcmTo16k } = require('./voice-vad.cjs');
const { WhisperService } = require('./voice-whisper.cjs');
const { HelperClient } = require('./desktop-helper-client.cjs');
const { PiperTtsService } = require('./voice-tts.cjs');
const { createLiveController } = require('./voice-live-controller.cjs');
const { resolvePerfLogFile, appendRealtimePerfFile } = require('./realtime-perf-log.cjs');

const VOICE_EVENTS = 'maxma:voice-event';

/** 打包态红线：正式安装包强制忽略 MAXMA_VOICE_TEST_WAV（§8.5）。 */
function resolveTestWav({ isPackaged, envValue }) {
  if (isPackaged || !envValue || typeof envValue !== 'string') return null;
  const abs = path.resolve(envValue);
  try { return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null; } catch { return null; }
}

function extractPcmFromWav(buf) {
  let pos = 12;
  let rate = 16000;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ' && size >= 16) rate = buf.readUInt32LE(pos + 12);
    if (id === 'data') {
      if (!(rate >= 8000 && rate <= 96000)) throw new Error(`测试 WAV 采样率异常：${rate}`);
      return { pcm: buf.subarray(pos + 8, pos + 8 + size), sampleRate: rate };
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error('测试 WAV 缺少 data 块');
}

function upsamplePcm(pcm, fromRate, toRate) {
  if (fromRate === toRate) return pcm;
  const srcCount = Math.floor(pcm.length / 2);
  const outCount = Math.floor(srcCount * (toRate / fromRate));
  const out = Buffer.alloc(outCount * 2);
  for (let i = 0; i < outCount; i++) {
    const pos = i * (fromRate / toRate);
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = pcm.readInt16LE(Math.min(srcCount - 1, idx) * 2);
    const b = pcm.readInt16LE(Math.min(srcCount - 1, idx + 1) * 2);
    out.writeInt16LE(Math.round(a + (b - a) * frac), i * 2);
  }
  return out;
}

function createVoiceService({ ipcMain, isTrustedSender, bundleDir, app, logger = console, powerMonitor = null, getWindows = () => [], dataDir = null, perfLogFile = null }) {
  const perfFile = resolvePerfLogFile({ dataDir, perfLogFile });
  const appendPerf = (entry) => appendRealtimePerfFile(perfFile, entry);
  let lastTtsSpeakAt = 0;
  const enabled = process.env.MAXMA_VOICE !== 'off';
  const whisperDir = path.join(bundleDir, 'whisper');
  const ttsDir = path.join(bundleDir, 'tts');
  const helperExe = path.join(bundleDir, 'helper', 'desktop-helper.exe');
  const whisper = new WhisperService({ whisperDir, logger });
  const ttsHelper = new HelperClient({ exePath: helperExe, ttsOnly: true, logger });
  const tts = new PiperTtsService({ ttsDir, helperClient: ttsHelper, logger });
  if (enabled && tts.available()) void tts.warmup().catch(() => {});
  const sessions = new Map();
  const senders = new Set();
  let live = null; // VP-03 实时语音会话实例（由 attachLive 挂载）

  function broadcast(payload) {
    for (const w of getWindows()) {
      if (w && !w.isDestroyed()) w.webContents.send(VOICE_EVENTS, payload);
    }
  }

  function emitSession(s, payload) {
    const msg = { sessionKey: s.sessionKey, ...payload };
    if (s.sender && !s.sender.isDestroyed?.()) s.sender.send(VOICE_EVENTS, msg);
    else broadcast(msg);
  }

  function mapGetUserMediaError(err) {
    const msg = String(err?.message || err || '');
    if (/denied|NotAllowed|权限/i.test(msg)) return { code: 'mic_denied', message: '麦克风权限被拒绝：请在 Windows 设置 → 隐私 → 麦克风中允许 MaxmaHere 访问' };
    if (/not found|NotFound/i.test(msg)) return { code: 'mic_not_found', message: '未检测到麦克风设备，请连接麦克风后重试' };
    if (/in use|NotReadable/i.test(msg)) return { code: 'mic_in_use', message: '麦克风正被其他程序独占占用，请关闭占用后重试' };
    return { code: 'asr_failed', message: msg.slice(0, 160) || '语音处理失败' };
  }

  function closeSession(key, { emitIdle = true } = {}) {
    const s = sessions.get(key);
    if (!s) return;
    s.closed = true;
    s.vad.cancel();
    if (s.injectTimer) clearInterval(s.injectTimer);
    if (s.liveInjectTimer) { clearInterval(s.liveInjectTimer); s.liveInjectTimer = null; }
    sessions.delete(key);
    if (emitIdle) emitSession(s, { kind: 'state', state: 'idle' });
  }

  function startSession(evt, opts = {}) {
    const sessionKey = typeof opts.sessionKey === 'string' ? opts.sessionKey.slice(0, 128) : '';
    if (!sessionKey) return { ok: false, code: 'asr_failed', message: '缺少会话标识 sessionKey' };
    if (!enabled) return { ok: false, code: 'asr_failed', message: '语音功能已被配置关闭' };
    if (!whisper.available()) return { ok: false, code: 'model_missing', message: '随包本地语音识别模型或服务缺失，请重新安装完整便携包' };

    closeSession(sessionKey, { emitIdle: false });
    const sampleRate = Number(opts.sampleRate) > 0 ? Number(opts.sampleRate) : 48000;
    const lang = typeof opts.lang === 'string' && opts.lang ? opts.lang : 'zh';
    const s = {
      sessionKey,
      sampleRate,
      lang,
      sender: evt?.sender || null,
      closed: false,
      previewBusy: false,
      finalChain: Promise.resolve(),
      finalCount: 0,
      injectTimer: null,
      liveInjectTimer: null,
      isLive: opts.mode === 'live',
      pausedByLive: false,
      liveRing: [],
      vad: null,
    };
    s.vad = new SpeechVad({
      sampleRate,
      pauseBlocks: Number(opts.pauseBlocks) > 0 ? Number(opts.pauseBlocks) : 40,
      onPreview: (wav) => {
        if (s.closed || s.previewBusy) return;
        s.previewBusy = true;
        whisper.transcribePreview(wav, { language: lang }).then((r) => {
          if (!s.closed && r.ok && r.text) emitSession(s, { kind: 'partial', text: r.text, ...(s.isLive ? { live: true } : {}) });
        }).catch(() => {}).finally(() => { s.previewBusy = false; });
      },
      onUtterance: (u) => {
        s.finalChain = s.finalChain.then(async () => {
          if (s.closed) return;
          const asrT0 = Date.now();
          const r = await whisper.transcribe(u.wav, { language: lang });
          const asrMs = Date.now() - asrT0;
          const timings = { asrMs, vadPauseMs: typeof u.pauseMs === 'number' ? u.pauseMs : null };
          if (s.closed) return;
          if (s.isLive) {
            live?.handleTranscript(s, r.text || '', Boolean(r.ok && r.text), r.message, timings);
          } else if (r.ok && r.text) {
            s.finalCount++;
            emitSession(s, { kind: 'final', text: r.text });
            appendPerf({ kind: 'voice', sessionId: s.sessionKey, source: 'dictation', asrMs, vadPauseMs: timings.vadPauseMs });
          } else if (!r.ok) {
            emitSession(s, { kind: 'error', code: r.code, message: r.message });
          }
        });
      },
    });
    sessions.set(sessionKey, s);

    // 开发/测试环境确定性音频注入（打包态 resolveTestWav 强制返回 null）。
    const testWav = resolveTestWav({ isPackaged: !!app?.isPackaged, envValue: process.env.MAXMA_VOICE_TEST_WAV });
    if (opts.injectTestWav && testWav) {
      const { pcm, sampleRate: wavRate } = extractPcmFromWav(fs.readFileSync(testWav));
      const pcmAtSession = upsamplePcm(pcm, wavRate, sampleRate);
      const blockBytes = Math.round(sampleRate / 50) * 2;
      const silence = Buffer.alloc(blockBytes * 75); // 结尾补 1.5s 静音触发 VAD 判停
      const stream = Buffer.concat([pcmAtSession, silence]);
      let offset = 0;
      s.injectTimer = setInterval(() => {
        if (s.closed || offset >= stream.length) {
          if (s.injectTimer) { clearInterval(s.injectTimer); s.injectTimer = null; }
          return;
        }
        const block = stream.subarray(offset, Math.min(stream.length, offset + blockBytes));
        offset += blockBytes;
        s.vad.push(block.length === blockBytes ? block : Buffer.concat([block, Buffer.alloc(blockBytes - block.length)]));
      }, 20);
    }

    emitSession(s, { kind: 'state', state: 'listening' });
    // 点开听写即预热本地模型（健康检查 + 0.3s 静音预热），第一句说话不必等冷启动。
    void whisper.start(lang).catch((err) => {
      if (s.closed) return;
      emitSession(s, { kind: 'error', code: err?.voiceCode || 'whisper_start_failed', message: err?.voiceMessage || err?.message || '本地语音识别启动失败' });
    });
    return { ok: true, sessionKey, injected: Boolean(testWav && opts.injectTestWav) };
  }

  live = createLiveController({ tts, emitSession, closeSession, getSession: (key) => sessions.get(key) || null, logger, appendPerf });

  function feedLiveTestWav(s, wavPath) {
    const resolved = resolveTestWav({ isPackaged: !!app?.isPackaged, envValue: wavPath });
    if (!resolved) return { ok: false, code: 'unauthorized', message: '测试音频注入仅在非打包开发态可用，或 WAV 文件不存在' };
    if (s.liveInjectTimer) clearInterval(s.liveInjectTimer);
    const { pcm, sampleRate: wavRate } = extractPcmFromWav(fs.readFileSync(resolved));
    const up = upsamplePcm(pcm, wavRate, s.sampleRate);
    const blockBytes = Math.round(s.sampleRate / 50) * 2;
    const tailSilence = Buffer.alloc(blockBytes * 38);
    const stream = Buffer.concat([up, tailSilence]);
    let offset = 0;
    s.liveInjectTimer = setInterval(() => {
      if (s.closed || offset >= stream.length) {
        if (s.liveInjectTimer) { clearInterval(s.liveInjectTimer); s.liveInjectTimer = null; }
        return;
      }
      const block = stream.subarray(offset, Math.min(stream.length, offset + blockBytes));
      offset += blockBytes;
      const full = block.length === blockBytes ? block : Buffer.concat([block, Buffer.alloc(blockBytes - block.length)]);
      live.pushPcm(s, full);
    }, 20);
    return { ok: true, injectedBytes: up.length, approxMs: Math.round((up.length / 2 / s.sampleRate) * 1000) };
  }

  if (ipcMain && typeof ipcMain.handle === 'function') {
    const trusted = (fn) => async (evt, ...args) => {
      if (isTrustedSender && !isTrustedSender(evt)) throw new Error('拒绝非应用页面的语音调用');
      try { return await fn(evt, ...args); } catch (err) {
        const m = mapGetUserMediaError(err);
        return { ok: false, code: err?.code && String(err.code).length < 32 ? err.code : m.code, message: err?.message || m.message };
      }
    };
    const trustedSync = (fn) => (evt, ...args) => {
      if (isTrustedSender && !isTrustedSender(evt)) return;
      fn(evt, ...args);
    };

    ipcMain.handle('maxma:voice:start-dictation', trusted((evt, opts) => startSession(evt, opts || {})));
    ipcMain.on('maxma:voice:push-audio', trustedSync((evt, sessionKey, pcmBuf) => {
      const s = typeof sessionKey === 'string' ? sessions.get(sessionKey) : null;
      if (!s || s.closed) return;
      let bytes = null;
      if (pcmBuf instanceof ArrayBuffer) bytes = Buffer.from(pcmBuf);
      else if (ArrayBuffer.isView(pcmBuf)) bytes = Buffer.from(pcmBuf.buffer, pcmBuf.byteOffset, pcmBuf.byteLength);
      if (!bytes || bytes.length > 8192) return;
      if (s.isLive) live.pushPcm(s, bytes);
      else s.vad.push(bytes);
    }));
    ipcMain.handle('maxma:voice:stop-dictation', trusted(async (_evt, sessionKey) => {
      const s = typeof sessionKey === 'string' ? sessions.get(sessionKey) : null;
      if (!s) return { ok: true, empty: true };
      if (s.injectTimer) { clearInterval(s.injectTimer); s.injectTimer = null; }
      emitSession(s, { kind: 'state', state: 'transcribing' });
      s.vad.finish('manual');
      await s.finalChain;
      closeSession(s.sessionKey, { emitIdle: true });
      return { ok: true };
    }));
    ipcMain.handle('maxma:voice:cancel-dictation', trusted((evt, sessionKey) => {
      closeSession(typeof sessionKey === 'string' ? sessionKey : '', { emitIdle: true });
      return { ok: true };
    }));
    ipcMain.handle('maxma:voice:speak', trusted(async (_evt, text, opts) => {
      lastTtsSpeakAt = Date.now();
      if (opts?.sessionKey) live.markTtsRequested(opts.sessionKey);
      else for (const key of live.byKey.keys()) live.markTtsRequested(key);
      const r = await tts.speak(text, opts || {});
      if (opts?.live) live.onSpeakText(opts.sessionKey, text);
      return r;
    }));
    ipcMain.handle('maxma:voice:stop-speaking', trusted(async () => tts.stopSpeaking()));

    ipcMain.handle('maxma:voice:start-live-voice', trusted(async (evt, opts) => live.start(evt, opts || {}, startSession)));
    ipcMain.handle('maxma:voice:stop-live-voice', trusted(async (_evt, sessionKey) => live.stopByKey(String(sessionKey || ''), 'user-stop')));
    ipcMain.on('maxma:voice:set-live-busy', (evt, sessionKey, busy) => {
      if (isTrustedSender && !isTrustedSender(evt)) return;
      live.setBusy(String(sessionKey || ''), busy);
    });
    ipcMain.handle('maxma:voice:get-live-state', trusted(async (_evt, sessionKey) => live.getState(sessionKey)));
    ipcMain.handle('maxma:voice:resume-live-voice', trusted(async (_evt, sessionKey) => live.resumePaused(String(sessionKey || ''))));
    ipcMain.handle('maxma:voice:inject-live-test-wav', trusted(async (_evt, sessionKey, wavPath) => {
      if (app?.isPackaged) return { ok: false, code: 'unauthorized', message: '打包态禁止测试音频注入' };
      const s = sessions.get(String(sessionKey || ''));
      if (!s || !s.isLive) return { ok: false, code: 'invalid_args', message: '实时语音会话未开启' };
      return feedLiveTestWav(s, wavPath);
    }));
    ipcMain.handle('maxma:voice:inject-live-test-transcript', trusted(async (_evt, sessionKey, text) => {
      if (app?.isPackaged) return { ok: false, code: 'unauthorized', message: '打包态禁止测试文本注入' };
      const s = sessions.get(String(sessionKey || ''));
      if (!s || !s.isLive) return { ok: false, code: 'invalid_args', message: '实时语音会话未开启' };
      const r = await live.handleTranscript(s, String(text || ''), true, '');
      return { ok: true, action: r.action || 'ignore', reason: r.reason || '' };
    }));

    tts.onEvent((ev) => {
      if (ev.type === 'first_chunk' && typeof ev.firstSoundMs === 'number') {
        lastTtsSpeakAt = 0;
        live.noteFirstTtsMs(ev.firstSoundMs);
      } else if (ev.type === 'queued' && !tts.streamMode && lastTtsSpeakAt > 0) {
        const ms = Date.now() - lastTtsSpeakAt;
        lastTtsSpeakAt = 0;
        live.noteFirstTtsMs(ms);
      }
      live.onTtsEvent(ev);
      if (ev.type === 'done' || ev.type === 'stopped' || ev.type === 'speaking') {
        broadcast({ kind: 'tts', state: ev.type === 'done' ? 'idle' : ev.type === 'speaking' || ev.type === 'queued' ? 'speaking' : ev.type, tag: ev.tag });
      }
    });
  }

  const suspendHandler = () => {
    for (const key of [...sessions.keys()]) closeSession(key, { emitIdle: true });
    void tts.stopSpeaking();
    void live?.stopAll?.('suspend');
  };
  powerMonitor?.on?.('suspend', suspendHandler);
  powerMonitor?.on?.('lock-screen', suspendHandler);

  return {
    live,
    perfLogFile: perfFile,
    whisper,
    tts,
    ttsHelper,
    sessions,
    startSession,
    closeSession,
    async stop() {
      for (const key of [...sessions.keys()]) closeSession(key, { emitIdle: false });
      await live?.stopAll?.('shutdown', { emitIdle: false });
      powerMonitor?.off?.('suspend', suspendHandler);
      powerMonitor?.off?.('lock-screen', suspendHandler);
      whisper.stopSync(); // 同步杀 whisper 进程树：before-quit 不会等 async Promise 完成
      await tts.dispose().catch(() => {});
      await ttsHelper.stop().catch(() => {});
      await whisper.stop().catch(() => {});
    },
  };
}

module.exports = { createVoiceService, resolveTestWav, extractPcmFromWav, upsamplePcm };
