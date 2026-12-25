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

// —— 流式短句判停（P1）——
// 实测（本机 paraformer-zh-en-stream，逐 20ms 块喂真实 wav，见 .tmp-asr-endpoint-probe 记录）：
// partial 约每 430ms 更新一次，end() 收尾只要 60~90ms；live 里真正在等的是 VAD 的 400ms 暂停窗。
// 对「短句、partial 已短到能看出说完了」的句子把它收到 240ms（省约 160ms/句）；
// 条件不满足（长句、partial 很少、结尾像没说完）一律不动，宁可多等也不把一句话切成两半。
const SHORT_PAUSE_BLOCKS = 12;       // 240ms
const SHORT_MAX_SPEECH_MS = 2000;    // 句中累计时长上限
const SHORT_MAX_PARTIAL_CHARS = 12;  // partial 去标点后的字数上限
// 悬垂词：中文里这些字/词收尾，下一拍大概率还有后文（"打开机"可能是"打开机事本"）。
const HANGING_TAIL = /(的|了|和|跟|与|及|把|被|对|向|给|在|到|从|是|就是|然后|但是|不过|而且|因为|所以|如果|要是|那个|这个|一个|个|一|两|三|请|帮我|将|再|先|我|你|他|她|它|们|这|那|哪|什么|怎么|为什么|能|要|会|可|应该|想|让|叫|下|上|里|着|过|得|地)$/;
// 以动词原形收尾（"帮我打开"、"把它关掉"…）：动作已经说了、宾语还没说，绝不能当作句尾。
const HANGING_VERB = /(打开|开启|关闭|关掉|切到|切换到|切回|移动到|复制到|粘贴到|搜索|查找|输入|删除|卸载|安装|滚动|翻到|回到|下载|上传|播放|暂停)$/;

/**
 * 判停窗自适应（纯函数，便于单测）：返回当前这一拍该用的暂停块数。
 * 只有「流式引擎 + live + 短句 + partial 短且不是悬垂词」才缩短；其余原样返回 baseBlocks。
 */
function pickPauseBlocks({ vad, baseBlocks, streamLive, partialText }) {
  const base = Number(baseBlocks) > 0 ? Number(baseBlocks) : 20;
  if (!streamLive) return base;
  const partsLen = vad && Array.isArray(vad.parts) ? vad.parts.length : 0;
  const blockMs = vad && vad.opts && Number(vad.opts.blockMs) > 0 ? Number(vad.opts.blockMs) : 20;
  if (partsLen * blockMs > SHORT_MAX_SPEECH_MS) return base;
  const text = String(partialText || '').replace(/[\s，。！？、；：,.!?;:"'“”‘’（）()【】\[\]《》<>…—\-]/g, '');
  if (!text || text.length > SHORT_MAX_PARTIAL_CHARS) return base;
  if (HANGING_TAIL.test(text) || HANGING_VERB.test(text)) return base;
  return Math.min(base, SHORT_PAUSE_BLOCKS);
}

function createVoiceService({ ipcMain, isTrustedSender, bundleDir, app, logger = console, powerMonitor = null, getWindows = () => [], dataDir = null, perfLogFile = null, realtimeDeps = {} }) {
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
  const sherpaBridge = createSherpaBridge({ bundleDir, dataDir, logger });
  void sherpaBridge.prewarm().catch(() => {});
  const asrDownloads = new Map(); // modelId -> { controller }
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

  function disposeRealtimeRunner(s) {
    if (!s || !s.rtApiRunner) return;
    const r = s.rtApiRunner;
    s.rtApiRunner = null;
    try { r.dispose(); } catch { }
  }

  function attachRealtimeRunner(s) {
    if (!s || s.closed || !s.isLive || s.rtApiRunner) return false;
    const { isRealtimeApiEnabled } = require('./realtime-voice-gateway.cjs');
    const saved = sherpaBridge.readSaved();
    if (!isRealtimeApiEnabled(saved.realtimeApi || {})) return false;
    const { createRealtimeVoiceSessionRunner } = require('./realtime-voice-session.cjs');
    const dataRoot = dataDir || path.dirname(path.dirname(sherpaBridge.settingsFile));
    let runner = null;
    const fallbackToLocal = (reason) => {
      if (s.closed || s.rtApiRunner !== runner) return;
      disposeRealtimeRunner(s);
      try { live?.setBusy?.(s.sessionKey, 'idle'); } catch { }
      emitSession(s, { kind: 'state', state: 'listening', live: true, reason: 'realtime-api-fallback', message: `极速云语音不可用（${String(reason || '').slice(0, 80)}），已自动切回本地语音管线` });
    };
    runner = createRealtimeVoiceSessionRunner({
      cfg: { ...(saved.realtimeApi || {}) },
      dataDir: dataRoot,
      ttsHelper: realtimeDeps.ttsHelper || ttsHelper,
      logger,
      wsFactory: realtimeDeps.wsFactory,
      fetchImpl: realtimeDeps.fetchImpl,
      onFallback: fallbackToLocal,
      onNotice: (n) => {
        if (s.closed) return;
        emitSession(s, { kind: 'realtime-transcript', role: n.kind === 'realtime-user-transcript' ? 'user' : 'assistant', text: n.text, live: true });
      },
    });
    s.rtApiRunner = runner;
    runner.start().catch((err) => fallbackToLocal(err?.message || err));
    return true;
  }

  function closeSession(key, { emitIdle = true } = {}) {
    const s = sessions.get(key);
    if (!s) return;
    s.closed = true;
    disposeRealtimeRunner(s);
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
    if (!whisper.available()) return { ok: false, code: 'model_missing', message: '随包本地语音识别模型或服务缺失，请重新安装完整便携包' };

    closeSession(sessionKey, { emitIdle: false });
    const sampleRate = Number(opts.sampleRate) > 0 ? Number(opts.sampleRate) : 48000;
    const lang = typeof opts.lang === 'string' && opts.lang ? opts.lang : 'zh';
    const activeAsr = sherpaBridge.getActive();
    const asrMode = activeAsr.engine; // whisper | sherpa-stream | sherpa-sensevoice（模型未就绪时已回退 whisper）
    const useSherpaStream = asrMode === 'sherpa-stream';
    const useSherpaOffline = asrMode === 'sherpa-sensevoice';
    const s = {
      sessionKey,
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
      vad: null,
    };
    const basePauseBlocks = Number(opts.pauseBlocks) > 0 ? Number(opts.pauseBlocks) : (useSherpaStream ? 20 : (opts.mode === 'live' ? 38 : 40));
    // 流式引擎当前的 partial 文本：只用于「这句话看起来说完了没有」的判停收紧，不参与别的逻辑。
    let latestPartialText = '';
    s.vad = new SpeechVad({
      sampleRate,
      // 判停：中文长句换气常有 500~700ms 静默，560ms（28 块）会把一句话切成两半再各自送 ASR，
      // 表现就是「我说了整句，它只认出半句」。实时链路取 760ms（38 块）：多等 200ms 换整句完整，
      // 流式引擎自己会出字，仍保持 400ms（20 块）快速段；短句再由 pauseBlocksFn 收到 240ms。
      pauseBlocks: basePauseBlocks,
      pauseBlocksFn: (vad) => pickPauseBlocks({
        vad,
        baseBlocks: basePauseBlocks,
        streamLive: Boolean(s.isLive && useSherpaStream),
        partialText: latestPartialText,
      }),
      // 语音起说即预取前台窗口 UIA 快照：等用户说完、模型想完，observe 直接命中缓存（单次消费，helper 侧做时效/结构校验）
      onSpeechStart: () => {
        latestPartialText = '';
        if (s.closed || !s.isLive || s.pausedByLive) return;
        try { live?.prefetchDesktop?.(); } catch { }
      },
      onPreview: (wav) => {
        if (s.closed || s.previewBusy || useSherpaStream || useSherpaOffline) return;
        s.previewBusy = true;
        whisper.transcribePreview(wav, { language: lang }).then((r) => {
          if (!s.closed && r.ok && r.text) emitSession(s, { kind: 'partial', text: r.text, ...(s.isLive ? { live: true } : {}) });
        }).catch(() => {}).finally(() => { s.previewBusy = false; });
      },
      onUtterance: (u) => {
        s.finalChain = s.finalChain.then(async () => {
          if (s.closed) return;
          const asrT0 = Date.now();
          let r = null;
          let usedEngine = 'whisper';
          if (useSherpaStream) {
            const txt = await sherpaBridge.endStreamUtterance(s);
            if (txt && !s.closed) { r = { ok: true, text: txt }; usedEngine = 'sherpa-stream'; }
          } else if (useSherpaOffline) {
            const { pcm, sampleRate: wavRate } = extractPcmFromWav(u.wav);
            const txt = await sherpaBridge.transcribeOfflinePcm16k(s, resamplePcmTo16k(pcm, wavRate));
            if (txt && !s.closed) { r = { ok: true, text: txt }; usedEngine = 'sherpa-sensevoice'; }
          }
          if (!r) r = await whisper.transcribe(u.wav, { language: lang });
          const asrMs = Date.now() - asrT0;
          const timings = { asrMs, vadPauseMs: typeof u.pauseMs === 'number' ? u.pauseMs : null };
          if (s.closed) return;
          if (s.isLive) {
            live?.handleTranscript(s, r.text || '', Boolean(r.ok && r.text), r.message, timings);
          } else if (r.ok && r.text) {
            s.finalCount++;
            emitSession(s, { kind: 'final', text: r.text, asrEngine: usedEngine });
            appendPerf({ kind: 'voice', sessionId: s.sessionKey, source: usedEngine, asrMs, vadPauseMs: timings.vadPauseMs });
          } else if (!r.ok) {
            emitSession(s, { kind: 'error', code: r.code, message: r.message });
          }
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
            sherpaBridge.beginStreamUtterance(s, resamplePcmTo16k(prePcm, sampleRate), (text) => {
              latestPartialText = text || '';
              if (!s.closed && s.vad.active) emitSession(s, { kind: 'partial', text, sherpa: true, asrEngine: 'sherpa-stream', ...(s.isLive ? { live: true } : {}) });
            }).catch(() => { s._sherpaFailed = true; });
          } else if (wasActive && s.vad.active) {
            sherpaBridge.pushStreamFrame(s, resamplePcmTo16k(block, sampleRate));
          }
        }
        return ret;
      };
    }
    sessions.set(sessionKey, s);
    // 电平旁路：最外层包一次 push（流式包装之后），每 100ms 推一条归一化 RMS。
    // 只读观察，不改判停、不改流式行为。
    const pushWithLevel = s.vad.push.bind(s.vad);
    let levelAt = 0;
    s.vad.push = (block) => {
      const now = Date.now();
      if (!s.closed && now - levelAt >= 100) {
        levelAt = now;
        emitSession(s, { kind: 'level', rms: pcmRms16(block), live: Boolean(s.isLive) });
      }
      return pushWithLevel(block);
    };
    if (s.isLive) attachRealtimeRunner(s);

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
    return { ok: true, sessionKey, injected: Boolean(testWav && opts.injectTestWav), asrEngine: asrMode };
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
      if (s.rtApiRunner && s.rtApiRunner.isReady()) {
        s.rtApiRunner.pushPcmInput(bytes, s.sampleRate);
        return;
      }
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
    // 按住说话松手：立即结束当前一句送去识别，不等自然判停窗。
    ipcMain.handle('maxma:voice:flush-live', trusted(async (_evt, sessionKey) => live.flushNow(String(sessionKey || ''))));
    ipcMain.on('maxma:voice:set-live-busy', (evt, sessionKey, busy) => {
      if (isTrustedSender && !isTrustedSender(evt)) return;
      live.setBusy(String(sessionKey || ''), busy);
    });
    ipcMain.handle('maxma:voice:get-live-state', trusted(async (_evt, sessionKey) => {
      const st = await live.getState(sessionKey);
      const sk = sessionKey ? String(sessionKey) : (st && st.sessionKey) || '';
      const s = sk ? sessions.get(sk) : null;
      return { ...(st || {}), realtimeApiActive: Boolean(s?.rtApiRunner?.isReady?.()), realtimeApiAttached: Boolean(s?.rtApiRunner) };
    }));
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
    sherpaBridge,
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
