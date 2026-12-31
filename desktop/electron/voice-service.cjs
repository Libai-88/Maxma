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
const { createSerenaSource } = require('./voice-serena.cjs');
const { createLiveController } = require('./voice-live-controller.cjs');
const { STOP_WORD_RE } = require('./voice-live-session.cjs');
const { resolvePerfLogFile, appendRealtimePerfFile } = require('./realtime-perf-log.cjs');
const { createSherpaBridge, selfTestSherpaModel, modelMatchesEngine } = require('./voice-asr-sherpa.cjs');
const { getModelsStatus, verifyModelIntegrity, downloadModel } = require('./voice-model-downloader.cjs');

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

// Normal conversation gets a full second to resume after a natural pause.
const LIVE_PAUSE_BLOCKS = 50;
const BARGE_CONTINUATION_BLOCKS = 80;
function pickPauseBlocks({ baseBlocks, streamLive, partialText, probing, yielded }) {
  const base = Number(baseBlocks) > 0 ? Number(baseBlocks) : LIVE_PAUSE_BLOCKS;
  if (yielded) return Math.max(base, BARGE_CONTINUATION_BLOCKS);
  if (!streamLive || probing || !STOP_WORD_RE.test(String(partialText || '').trim())) return base;
  return Math.min(base, 34);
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
  const serena = enabled ? createSerenaSource(dataDir, logger) : null;
  const tts = new PiperTtsService({ ttsDir, helperClient: ttsHelper, serena, logger });
  if (enabled && tts.available()) void tts.warmup().catch(() => {});
  const sherpaBridge = createSherpaBridge({ bundleDir, dataDir, logger });
  void sherpaBridge.prewarm().catch(() => {});
  const asrDownloads = new Map(); // modelId -> { controller }
  const sessions = new Map();
  const senders = new Set();
  let live = null; // VP-03 实时语音会话实例（由 attachLive 挂载）
  let pendingLiveStart = null;
  let nativeCapture = null;
  let captureSequence = 0;

  function stopNativeCapture(s) {
    if (!nativeCapture || nativeCapture.session !== s) return;
    const { id, detach, watchdog } = nativeCapture;
    nativeCapture = null;
    clearInterval(watchdog);
    detach();
    if (ttsHelper.isRunning()) void ttsHelper.request('capture-stop', { captureId: id }, 3000).catch(() => {});
  }

  function broadcast(payload) {
    for (const w of getWindows()) {
      if (w && !w.isDestroyed()) w.webContents.send(VOICE_EVENTS, payload);
    }
  }

  function emitSession(s, payload) {
    if (payload.kind === 'state' && payload.state === 'paused') stopNativeCapture(s);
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
    stopNativeCapture(s);
    sherpaBridge.releaseSession(s);
    s.vad.cancel();
    if (s.injectTimer) clearInterval(s.injectTimer);
    if (s.liveInjectTimer) { clearInterval(s.liveInjectTimer); s.liveInjectTimer = null; }
    sessions.delete(key);
    if (emitIdle) emitSession(s, { kind: 'state', state: 'idle' });
  }

  /**
   * 归一化输入电平（0..1）。只为让前端画出"它确实听到我了"的输入条：
   * 之前语音条在 listening 态完全静止，用户无法判断麦克风有没有收到声音，
   * 一旦识别不准就只剩"它没反应"这一种解释。此函数不参与任何 VAD 判定。
   */
  function pcmRms16(block) {
    if (!block || block.length < 2) return 0;
    const total = block.length >> 1;
    const step = Math.max(1, Math.floor(total / 1200));
    let sum = 0;
    let count = 0;
    for (let i = 0; i < total; i += step) {
      const v = block.readInt16LE(i * 2) / 32768;
      sum += v * v;
      count++;
    }
    return count ? Math.sqrt(sum / count) : 0;
  }

  function startSession(evt, opts = {}) {
    const sessionKey = typeof opts.sessionKey === 'string' ? opts.sessionKey.slice(0, 128) : '';
    if (!sessionKey) return { ok: false, code: 'asr_failed', message: '缺少会话标识 sessionKey' };
    if (!enabled) return { ok: false, code: 'asr_failed', message: '语音功能已被配置关闭' };
    if (opts.mode !== 'live' && !whisper.available()) return { ok: false, code: 'model_missing', message: '随包本地语音识别模型或服务缺失，请重新安装完整便携包' };

    closeSession(sessionKey, { emitIdle: false });
    const sampleRate = Number(opts.sampleRate) > 0 ? Number(opts.sampleRate) : 48000;
    const lang = typeof opts.lang === 'string' && opts.lang ? opts.lang : 'zh';
    const activeAsr = opts.activeAsr || sherpaBridge.getActive();
    const asrMode = activeAsr.engine; // whisper | sherpa-stream | sherpa-sensevoice（模型未就绪时已回退 whisper）
    const useSherpaStream = asrMode === 'sherpa-stream';
    const useSherpaOffline = asrMode === 'sherpa-sensevoice';
    const s = {
      sessionKey,
      activeAsr,
      asrMode,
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
      levelAt: -Infinity,
      vad: null,
    };
    const basePauseBlocks = Number(opts.pauseBlocks) > 0 ? Number(opts.pauseBlocks) : (s.isLive ? LIVE_PAUSE_BLOCKS : useSherpaStream ? 20 : 40);
    let latestPartialText = '';
    let activeStream = null;
    s.vad = new SpeechVad({
      sampleRate,
      ...(s.isLive && useSherpaStream ? { onsetBlocks: 3 } : {}),
      includeWave: !(s.isLive && useSherpaStream),
      pauseBlocks: basePauseBlocks,
      pauseBlocksFn: () => pickPauseBlocks({
        baseBlocks: basePauseBlocks,
        streamLive: Boolean(s.isLive && useSherpaStream),
        partialText: latestPartialText,
        probing: !!s.bargeCandidate,
        yielded: s.bargeCandidate?.confirmed,
      }),
      onSpeechStart: () => {
        latestPartialText = '';
        if (s.closed || !s.isLive || s.pausedByLive) return;
        s.playbackReference = live?.playbackReference(s) || [];
        if (!s.bargeCandidate) emitSession(s, { kind: 'state', state: 'transcribing', live: true });
      },
      onPreview: useSherpaStream || useSherpaOffline ? undefined : (wav) => {
        if (s.closed || s.previewBusy) return;
        s.previewBusy = true;
        whisper.transcribePreview(wav, { language: lang }).then((r) => {
          if (!s.closed && r.ok && r.text) emitSession(s, { kind: 'partial', text: r.text, ...(s.isLive ? { live: true } : {}) });
        }).catch(() => {}).finally(() => { s.previewBusy = false; });
      },
      onDiscard: useSherpaStream ? () => {
        activeStream = null;
        latestPartialText = '';
        s.playbackReference = null;
        void sherpaBridge.endStreamUtterance(s).catch(() => {});
        if (s.isLive && !s.bargeCandidate) emitSession(s, { kind: 'state', state: 'listening', reason: 'empty-transcript', live: true });
      } : undefined,
      onUtterance: (u) => {
        activeStream = null;
        const bargeCandidate = s.bargeCandidate;
        const playbackReference = s.playbackReference;
        s.bargeCandidate = null;
        s.playbackReference = null;
        const streamResult = useSherpaStream ? sherpaBridge.endStreamUtterance(s) : null;
        if (s.isLive && !s.closed && !bargeCandidate) emitSession(s, { kind: 'state', state: 'transcribing', live: true });
        s.finalChain = s.finalChain.then(async () => {
          if (s.closed) return;
          const asrT0 = Date.now();
          let r = null;
          let usedEngine = 'whisper';
          if (useSherpaStream) {
            const txt = await streamResult;
            if (txt && !s.closed) { r = { ok: true, text: txt }; usedEngine = 'sherpa-stream'; }
            else if (s.isLive) {
              r = s._sherpaFailed
                ? { ok: false, message: 'Paraformer 识别中断，请再说一次' }
                : { ok: true, text: '' };
            }
          } else if (useSherpaOffline) {
            const { pcm, sampleRate: wavRate } = extractPcmFromWav(u.wav);
            const txt = await sherpaBridge.transcribeOfflinePcm16k(s, resamplePcmTo16k(pcm, wavRate));
            if (txt && !s.closed) { r = { ok: true, text: txt }; usedEngine = 'sherpa-sensevoice'; }
          }
          if (!r) r = await whisper.transcribe(u.wav, { language: lang });
          const asrMs = Date.now() - asrT0;
          const timings = { asrMs, bargeCandidate, playbackReference, vadPauseMs: typeof u.pauseMs === 'number' ? u.pauseMs : null };
          if (s.closed) return;
          if (s.isLive) {
            // 原生操作的结果等待不占用 ASR 定稿队列。
            void live?.handleTranscript(s, r.text || '', r.ok, r.message, timings).catch(() => {
              if (!s.closed) emitSession(s, { kind: 'error', code: 'live_turn_failed', message: '这句语音处理失败，请先确认当前操作结果', live: true });
            });
          } else if (r.ok && r.text) {
            s.finalCount++;
            emitSession(s, { kind: 'final', text: r.text, asrEngine: usedEngine });
            appendPerf({ kind: 'voice', sessionId: s.sessionKey, source: usedEngine, asrMs, vadPauseMs: timings.vadPauseMs });
          } else if (!r.ok) {
            emitSession(s, { kind: 'error', code: r.code, message: r.message });
          }
        }).catch(() => {
          if (!s.closed) emitSession(s, { kind: 'error', code: 'asr_failed', message: '这句识别失败，麦克风仍在聆听', ...(s.isLive ? { live: true } : {}) });
        });
      },
    });
    if (useSherpaStream) {
      const origPush = s.vad.push.bind(s.vad);
      s.vad.push = (block) => {
        const wasActive = s.vad.active;
        const ret = origPush(block);
        if (!s.closed && !s.pausedByLive) {
          if (!wasActive && s.vad.active) {
            const prePcm = Buffer.concat(s.vad.parts || []);
            const stream = {};
            activeStream = stream;
            sherpaBridge.beginStreamUtterance(s, resamplePcmTo16k(prePcm, sampleRate), (text) => {
              if (s.closed || activeStream !== stream || !s.vad.active) return;
              latestPartialText = text || '';
              if (s.bargeCandidate && s.isLive) live?.handleBargePartial(s, text);
              if (!s.bargeCandidate || s.bargeCandidate.confirmed) emitSession(s, { kind: 'partial', text, sherpa: true, asrEngine: 'sherpa-stream', ...(s.isLive ? { live: true } : {}) });
            }).catch(() => { s._sherpaFailed = true; });
          } else if (wasActive && s.vad.active) {
            sherpaBridge.pushStreamFrame(s, resamplePcmTo16k(block, sampleRate));
          }
        }
        return ret;
      };
    }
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
    if (!s.isLive) void whisper.start(lang).catch((err) => {
      if (s.closed) return;
      emitSession(s, { kind: 'error', code: err?.voiceCode || 'whisper_start_failed', message: err?.voiceMessage || err?.message || '本地语音识别启动失败' });
    });
    return { ok: true, sessionKey, injected: Boolean(testWav && opts.injectTestWav), asrEngine: asrMode };
  }

  live = createLiveController({ tts, emitSession, closeSession, getSession: (key) => sessions.get(key) || null, logger, appendPerf });

  function pushLivePcm(s, bytes) {
    if (s.closed || s.pausedByLive) return;
    const now = performance.now();
    if (now - s.levelAt >= 60) {
      s.levelAt = now;
      emitSession(s, { kind: 'level', rms: pcmRms16(bytes), live: true });
    }
    live.pushPcm(s, bytes);
  }

  ttsHelper.onEvent((event) => {
    const capture = nativeCapture;
    if (!capture) return;
    if (event.event !== 'helper_down' && event.captureId !== capture.id) return;
    if (event.event === 'capture-pcm' && typeof event.pcm === 'string' && event.pcm.length === 856) {
      const bytes = Buffer.from(event.pcm, 'base64');
      if (bytes.length === 640) {
        capture.lastFrameAt = performance.now();
        pushLivePcm(capture.session, bytes);
      }
    } else if (event.event === 'capture-error' || event.event === 'helper_down') {
      stopNativeCapture(capture.session);
      emitSession(capture.session, {
        kind: 'error', live: true, code: 'mic_disconnected',
        message: 'Windows 麦克风采集已中断，请检查默认输入设备后重新开启语音。',
      });
    }
  });

  function feedLiveTestWav(s, wavPath) {
    const resolved = resolveTestWav({ isPackaged: !!app?.isPackaged, envValue: wavPath });
    if (!resolved) return { ok: false, code: 'unauthorized', message: '测试音频注入仅在非打包开发态可用，或 WAV 文件不存在' };
    if (s.liveInjectTimer) clearInterval(s.liveInjectTimer);
    const { pcm, sampleRate: wavRate } = extractPcmFromWav(fs.readFileSync(resolved));
    const up = upsamplePcm(pcm, wavRate, s.sampleRate);
    const blockBytes = Math.round(s.sampleRate / 50) * 2;
    const tailSilence = Buffer.alloc(blockBytes * (LIVE_PAUSE_BLOCKS + 8));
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
      pushLivePcm(s, full);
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

    ipcMain.handle('maxma:voice:start-dictation', trusted((evt, opts) => {
      const { sessionKey, lang, sampleRate, pauseBlocks, injectTestWav } = opts || {};
      return startSession(evt, { sessionKey, lang, sampleRate, pauseBlocks, injectTestWav });
    }));
    ipcMain.on('maxma:voice:push-audio', trustedSync((evt, sessionKey, pcmBuf) => {
      const s = typeof sessionKey === 'string' ? sessions.get(sessionKey) : null;
      if (!s || s.closed || s.sender !== evt.sender || nativeCapture?.session === s) return;
      let bytes = null;
      if (pcmBuf instanceof ArrayBuffer) bytes = Buffer.from(pcmBuf);
      else if (ArrayBuffer.isView(pcmBuf)) bytes = Buffer.from(pcmBuf.buffer, pcmBuf.byteOffset, pcmBuf.byteLength);
      if (!bytes || bytes.length > 8192) return;
      if (s.isLive) pushLivePcm(s, bytes);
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
      if (opts?.live) live.onSpeakText(opts.sessionKey, text, r.tag);
      return r;
    }));
    ipcMain.handle('maxma:voice:stop-speaking', trusted(async () => {
      live.clearPendingSpeech();
      return tts.stopSpeaking();
    }));

    ipcMain.handle('maxma:voice:start-live-voice', trusted(async (evt, opts = {}) => {
      const key = typeof opts?.sessionKey === 'string' ? opts.sessionKey.slice(0, 128) : '';
      if (!key || !enabled || process.env.MAXMA_LIVE_VOICE === 'off') {
        return { ok: false, code: 'asr_failed', message: '实时语音不可用' };
      }
      const activeAsr = sherpaBridge.getLiveModel();
      if (!activeAsr) {
        return { ok: false, code: 'model_missing', message: '请在设置的「语音识别引擎」中下载流式中英 Paraformer 后重试。' };
      }
      const request = { key };
      pendingLiveStart = request;
      try {
        try {
          await sherpaBridge.prewarmLive(activeAsr);
        } catch (err) {
          if (err?.code === 'asr_busy') {
            return { ok: false, code: err.code, message: '本地识别引擎正在处理另一段录音，请稍后开启实时语音。' };
          }
          logger.warn?.('[live-asr] Paraformer 预热失败', err?.message);
          return { ok: false, code: 'asr_failed', message: 'Paraformer 预热失败，请检查语音模型和本地运行时后重试。' };
        }
        if (pendingLiveStart !== request || evt.sender?.isDestroyed?.()) return { ok: false, code: 'cancelled' };
        return await live.start(evt, { ...opts, sessionKey: key }, (event, options) => {
          if (pendingLiveStart !== request) return { ok: false, code: 'cancelled' };
          return startSession(event, { ...options, activeAsr });
        });
      } finally {
        if (pendingLiveStart === request) pendingLiveStart = null;
      }
    }));
    ipcMain.handle('maxma:voice:stop-live-voice', trusted(async (_evt, sessionKey) => {
      const key = String(sessionKey || '');
      if (pendingLiveStart?.key === key) pendingLiveStart = null;
      return live.stopByKey(key, 'user-stop');
    }));
    ipcMain.handle('maxma:voice:open-native-capture', trusted(async (evt, sessionKey) => {
      const s = sessions.get(String(sessionKey || ''));
      if (process.platform !== 'win32' || !s?.isLive || s.sender !== evt.sender || s.closed ||
          s.pausedByLive || s.sampleRate !== 16000) {
        return { ok: false, code: 'mic_unavailable', message: 'Windows 麦克风会话未准备好' };
      }
      if (nativeCapture?.session === s) return { ok: false, code: 'mic_in_use', message: '麦克风正在开启' };
      const id = String(++captureSequence);
      const close = () => {
        if (nativeCapture?.id !== id) return;
        stopNativeCapture(s);
        void live.stopByKey(s.sessionKey, 'window-closed');
      };
      const navigate = (_event, _url, inPlace, isMainFrame) => {
        if (!inPlace && isMainFrame) close();
      };
      s.sender.once('destroyed', close);
      s.sender.on('did-start-navigation', navigate);
      const capture = { id, session: s, lastFrameAt: 0, watchdog: null, detach: () => {
        s.sender.removeListener('destroyed', close);
        s.sender.removeListener('did-start-navigation', navigate);
      } };
      nativeCapture = capture;
      try {
        // Start the command only while this session owns capture. Helper startup can
        // outlive a window close, a pause, or a newer live session.
        await ttsHelper.ensureStarted();
        if (nativeCapture?.id !== id) return { ok: false, code: 'cancelled' };
        await ttsHelper.request('capture-start', { captureId: id }, 3500);
        if (nativeCapture?.id !== id) return { ok: false, code: 'cancelled' };
        capture.lastFrameAt = performance.now();
        capture.watchdog = setInterval(() => {
          if (nativeCapture !== capture || performance.now() - capture.lastFrameAt < 3_000) return;
          stopNativeCapture(s);
          emitSession(s, { kind: 'error', live: true, code: 'mic_disconnected', message: 'Windows 麦克风已停止送入音频，请检查输入设备后重新开启语音。' });
        }, 500);
        capture.watchdog.unref?.();
        return { ok: true };
      } catch (error) {
        if (nativeCapture?.id === id) stopNativeCapture(s);
        const message = {
          mic_denied: '请在 Windows 设置 → 隐私和安全性 → 麦克风中允许桌面应用访问麦克风。',
          mic_not_found: '未找到 Windows 默认麦克风，请连接设备后重试。',
          mic_in_use: 'Windows 麦克风正被独占使用，请关闭占用后重试。',
        }[error.code] || 'Windows 麦克风开启失败：' + error.message;
        return { ok: false, code: error.code || 'mic_unavailable', message };
      }
    }));
    // 按住说话松手：立即结束当前一句送去识别，不等自然判停窗。
    ipcMain.handle('maxma:voice:flush-live', trusted(async (_evt, sessionKey) => live.flushNow(String(sessionKey || ''))));
    ipcMain.on('maxma:voice:set-live-busy', (evt, sessionKey, busy) => {
      if (isTrustedSender && !isTrustedSender(evt)) return;
      live.setBusy(String(sessionKey || ''), busy);
    });
    ipcMain.handle('maxma:voice:get-live-state', trusted(async (_evt, sessionKey) => ({
      ...await live.getState(sessionKey), realtimeApiActive: false, realtimeApiAttached: false,
    })));
    ipcMain.handle('maxma:voice:get-realtime-api-config', trusted(async () => {
      const { isRealtimeApiEnabled } = require('./realtime-voice-gateway.cjs');
      const rt = sherpaBridge.readSaved().realtimeApi || {};
      return {
        ok: true,
        enabled: isRealtimeApiEnabled(rt),
        envOff: process.env.MAXMA_VOICE_REALTIME_API === 'off',
        config: {
          providerKind: rt.providerKind === 'dashscope-omni' ? 'dashscope-omni' : 'openai-realtime',
          baseUrl: typeof rt.baseUrl === 'string' ? rt.baseUrl : '',
          model: typeof rt.model === 'string' ? rt.model : '',
          enabled: rt.enabled === true,
          dataBoundaryAck: rt.dataBoundaryAck === true,
          hasApiKey: Boolean(typeof rt.apiKey === 'string' && rt.apiKey.trim()),
        },
      };
    }));
    ipcMain.handle('maxma:voice:set-realtime-api-config', trusted(async (_evt, opts) => {
      const { isRealtimeApiEnabled, isValidRealtimeBaseUrl } = require('./realtime-voice-gateway.cjs');
      const input = opts && typeof opts === 'object' ? opts : {};
      const saved = sherpaBridge.readSaved();
      const prev = saved.realtimeApi || {};
      const providerKind = input.providerKind || prev.providerKind || 'openai-realtime';
      if (!['openai-realtime', 'dashscope-omni'].includes(providerKind)) return { ok: false, code: 'invalid_provider', message: '不支持的服务商类型' };
      const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : (prev.baseUrl || '');
      if (!isValidRealtimeBaseUrl(baseUrl)) return { ok: false, code: 'invalid_base_url', message: '服务地址仅支持 wss:// 或 https://（本机测试可用 ws://127.0.0.1）' };
      const apiKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : (prev.apiKey || '');
      const dataBoundaryAck = typeof input.dataBoundaryAck === 'boolean' ? input.dataBoundaryAck : prev.dataBoundaryAck === true;
      const enabled = input.enabled === true;
      if (enabled && (!apiKey || !dataBoundaryAck)) {
        return { ok: false, code: 'consent_or_key_required', message: '开启极速云语音前必须填写 API Key 并勾选确认音频流数据边界（未改动原设置）' };
      }
      const nextRt = { providerKind, baseUrl, model: typeof input.model === 'string' ? input.model.trim().slice(0, 80) : (prev.model || ''), enabled, dataBoundaryAck, apiKey };
      sherpaBridge.writeSaved({ realtimeApi: nextRt });
      return { ok: true, enabled: isRealtimeApiEnabled(nextRt), restartHint: '正在进行的实时语音会话重开后生效' };
    }));
    ipcMain.handle('maxma:voice:resume-live-voice', trusted(async (_evt, sessionKey) => live.resumePaused(String(sessionKey || ''))));

    const asrEventChannel = 'maxma:voice-asr-model-event';
    const sendAsrEvent = (payload) => {
      for (const w of getWindows()) if (w && !w.isDestroyed()) w.webContents.send(asrEventChannel, payload);
    };
    ipcMain.handle('maxma:voice:get-asr-config', trusted(async () => {
      const models = await getModelsStatus(sherpaBridge.modelsRoot, sherpaBridge.catalog);
      for (const m of models) m.downloading = asrDownloads.has(m.id);
      const active = sherpaBridge.getActive();
      return {
        ok: true, models,
        savedEngine: sherpaBridge.readSaved().asrEngine || 'whisper',
        // 用户到底有没有主动选过引擎：没选过时回退是"默认值的模型没下"，不是"你选的模型丢了"，
        // 文案必须分开，否则全新安装的用户会看到一句与自己无关的"已保存的模型未就绪"。
        savedEngineRaw: sherpaBridge.readSaved().asrEngine || '',
        effectiveEngine: active.engine, activeModelId: active.model?.id || '',
        fallbackReason: active.fallbackReason || '', envOverride: process.env.MAXMA_VOICE_ASR_ENGINE || '',
        modelsRoot: sherpaBridge.modelsRoot,
      };
    }));
    ipcMain.handle('maxma:voice:download-asr-model', trusted(async (_evt, modelId) => {
      const model = (sherpaBridge.catalog.models || []).find((m) => m.id === modelId);
      if (!model) return { ok: false, message: '未找到该模型配置' };
      if (asrDownloads.has(model.id)) return { ok: false, message: '该模型正在下载中，请稍候' };
      const controller = new AbortController();
      asrDownloads.set(model.id, { controller });
      sendAsrEvent({ type: 'started', modelId: model.id, percent: 0 });
      try {
        await downloadModel({
          model, modelsRoot: sherpaBridge.modelsRoot, signal: controller.signal,
          onProgress: (p) => sendAsrEvent({ type: 'progress', ...p }),
        });
        sendAsrEvent({ type: 'done', modelId: model.id, percent: 100 });
        return { ok: true, modelId: model.id };
      } catch (err) {
        const msg = err?.code === 'cancelled' ? '下载已取消' : (err?.message || '模型下载失败');
        sendAsrEvent({ type: 'error', modelId: model.id, message: msg });
        return { ok: false, code: err?.code || 'download_failed', message: msg };
      } finally {
        asrDownloads.delete(model.id);
      }
    }));
    ipcMain.handle('maxma:voice:cancel-asr-model-download', trusted(async (_evt, modelId) => {
      const d = asrDownloads.get(String(modelId || ''));
      if (d) d.controller.abort();
      return { ok: true };
    }));
    ipcMain.handle('maxma:voice:set-asr-engine', trusted(async (_evt, opts) => {
      const target = String(opts?.engine || 'whisper');
      if (target === 'whisper') {
        sherpaBridge.writeSaved({ asrEngine: 'whisper', sherpaModelId: '' });
        await sherpaBridge.dispose();
        return { ok: true, engine: 'whisper' };
      }
      if (!['sherpa-stream', 'sherpa-sensevoice'].includes(target)) return { ok: false, message: '不支持的识别引擎类型' };
      const modelId = String(opts?.modelId || '');
      const model = (sherpaBridge.catalog.models || []).find((m) => m.id === modelId);
      if (!model || !modelMatchesEngine(model, target)) return { ok: false, message: '所选模型与识别引擎类型不匹配' };
      const modelDir = path.join(sherpaBridge.modelsRoot, model.id);
      const integrity = await verifyModelIntegrity(sherpaBridge.modelsRoot, model);
      if (!integrity.ok) return { ok: false, message: '模型文件不完整或 SHA-256 校验未通过，请重新下载' };
      const st = await selfTestSherpaModel({ engineDir: sherpaBridge.engineDir, modelDir, kind: model.kind });
      if (!st.ok) return { ok: false, message: '模型自检未通过（' + (st.message || '加载失败') + '），已保持原引擎' };
      sherpaBridge.writeSaved({ asrEngine: target, sherpaModelId: model.id });
      await sherpaBridge.dispose();
      void sherpaBridge.prewarm().catch(() => {});
      return { ok: true, engine: target, modelId: model.id, selfTestLoadMs: st.loadMs };
    }));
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
      const playbackState = ev.type === 'first_chunk' ? 'playing'
        : ev.type === 'done' ? 'idle'
        : ev.type === 'error' && ev.tag ? 'idle'
        : ev.type === 'stopped' || ev.type === 'speaking' ? ev.type : null;
      if (playbackState) broadcast({ kind: 'tts', state: playbackState, tag: ev.tag, sessionKey: ev.sessionKey });
    });
  }

  const suspendHandler = () => {
    pendingLiveStart = null;
    for (const key of [...sessions.keys()]) closeSession(key, { emitIdle: true });
    void tts.stopSpeaking();
    void live?.stopAll?.('suspend');
  };
  powerMonitor?.on?.('suspend', suspendHandler);
  powerMonitor?.on?.('lock-screen', suspendHandler);

  return {
    live,
    sherpaBridge,
    perfLogFile: perfFile,
    whisper,
    tts,
    ttsHelper,
    sessions,
    startSession,
    closeSession,
    async stop() {
      serena?.dispose(); // before-quit may exit before the asynchronous session cleanup finishes.
      pendingLiveStart = null;
      for (const key of [...sessions.keys()]) closeSession(key, { emitIdle: false });
      await live?.stopAll?.('shutdown', { emitIdle: false });
      powerMonitor?.off?.('suspend', suspendHandler);
      powerMonitor?.off?.('lock-screen', suspendHandler);
      sherpaBridge.stopSync();
      whisper.stopSync(); // 同步杀 whisper 进程树：before-quit 不会等 async Promise 完成
      await tts.dispose().catch(() => {});
      await ttsHelper.stop().catch(() => {});
      await whisper.stop().catch(() => {});
      await sherpaBridge.dispose().catch(() => {});
    },
  };
}

module.exports = { createVoiceService, resolveTestWav, extractPcmFromWav, upsamplePcm, pickPauseBlocks };
