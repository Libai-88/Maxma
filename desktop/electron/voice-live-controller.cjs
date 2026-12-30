/**
 * voice-live-controller.cjs — VP-03 实时语音对话主进程控制器。
 *
 * 复用 voice-service 的本地 Whisper / SpeechVad 会话与 Piper TTS 队列；本模块只负责：
 *  - 实时状态机（LiveVoiceSession）：listening / thinking / speaking / paused / idle；
 *  - 播报/思考期 barge-in：提高能量阈值 + 连续有声 ≥180ms，触发后由主进程立即停 TTS（不等渲染层往返）；
 *  - 回声防护：播报中识别出的文本与当前/最近朗读句相似度 >0.75 判为回声丢弃；
 *  - 「停止」词进入 paused（停 VAD 输入，由渲染层同步 track.stop 关麦），直到显式重新开启。
 */
'use strict';

const { LiveVoiceSession, textSimilarity } = require('./voice-live-session.cjs');
const { matchLocalVoiceCommand } = require('./voice-local-intent.cjs');

function blockPower(buf) {
  let sum = 0;
  const count = Math.floor(buf.length / 2);
  for (let i = 0; i < count * 2; i += 2) { const v = buf.readInt16LE(i); sum += v * v; }
  return count ? sum / count : 0;
}

function createLiveController({ tts, emitSession, closeSession, getSession = () => null, now = () => Date.now(), logger = console, appendPerf = null }) {
  const byKey = new Map();
  const lastPerf = { lastAsrMs: null, lastVadPauseMs: null, lastFirstTtsChunkMs: null, lastBargeCancelMs: null, localExecMs: null };
  let desktopOpener = null;
  let desktopKeyRunner = null;
  let desktopPrefetcher = null;

  function emitPerfSnapshot(ctx, source) {
    if (!ctx || !ctx.perfDirty) return;
    ctx.perfDirty = false;
    if (typeof appendPerf === 'function') {
      appendPerf({
        kind: 'voice', sessionId: ctx.sessionKey, source,
        asrMs: ctx.perf.lastAsrMs, vadPauseMs: ctx.perf.lastVadPauseMs,
        firstTtsChunkMs: ctx.perf.lastFirstTtsChunkMs, bargeCancelMs: ctx.perf.lastBargeCancelMs,
        localExecMs: ctx.perf.localExecMs,
      });
    }
  }
  const isFastIntentEnabled = () => process.env.MAXMA_VOICE_FAST_INTENT !== 'off';
  const isEnvEnabled = () => process.env.MAXMA_LIVE_VOICE !== 'off';

  function emitState(ctx, state, extra = {}) {
    emitSession(ctx.s, { kind: 'state', state, live: true, ...extra });
  }

  function ttsIdle() {
    return tts.queue.length === 0 && tts.inHelper === 0 && !tts.pumping;
  }

  function checkResumeListening(ctx) {
    if (!ctx || ctx.stopped) return;
    if (!ctx.replyDone || ctx.live.state === 'paused' || ctx.live.state === 'idle') return;
    if (ttsIdle()) {
      ctx.live.setBusy('idle');
      ctx.live.lastTtsEndedAt = now();
      emitState(ctx, 'listening', { reason: 'tts-done' });
      return;
    }
    if ((ctx.resumeRetries || 0) < 4) {
      ctx.resumeRetries = (ctx.resumeRetries || 0) + 1;
      const timer = setTimeout(() => { ctx.resumeRetries = 0; checkResumeListening(ctx); }, 120);
      timer.unref?.();
    }
  }

  function onTtsEvent(ev) {
    if (ev.type === 'done') {
      for (const ctx of byKey.values()) {
        ctx.stats.ttsDoneCount++;
        if (ctx.live.state === 'speaking') checkResumeListening(ctx);
        emitPerfSnapshot(ctx, 'tts-done');
      }
    }
  }

  async function start(evt, opts, startSessionFn) {
    if (!isEnvEnabled()) return { ok: false, code: 'asr_failed', message: '实时语音已被 MAXMA_LIVE_VOICE=off 关闭' };
    await stopAll('restart', { emitIdle: false });
    const sessionKey = typeof opts.sessionKey === 'string' && opts.sessionKey ? opts.sessionKey.slice(0, 128) : `live-${Date.now()}`;
    const r = startSessionFn(evt, {
      sessionKey,
      lang: typeof opts.lang === 'string' ? opts.lang : 'zh',
      sampleRate: Number(opts.sampleRate) > 0 ? Number(opts.sampleRate) : 48000,
      pauseBlocks: Number(opts.pauseBlocks) > 0 ? Number(opts.pauseBlocks) : undefined,
      mode: 'live',
      injectTestWav: false,
    });
    if (!r.ok) return r;
    const s = r.session || null;
    const live = new LiveVoiceSession({ onEvent: () => {} });
    live.start();
    const ctx = {
      sessionKey,
      live,
      s: getSession(sessionKey),
      recentSpoken: [],
      replyDone: true,
      pausedByLive: false,
      stopped: false,
      stats: { sentCount: 0, echoIgnoredCount: 0, bargeInCount: 0, ttsSpokenCount: 0, ttsDoneCount: 0, lastBargeCancelMs: -1, stopWordCount: 0, localFastPathCount: 0, lastLocalExecMs: -1 },
      perf: { ...lastPerf },
      firstTtsPending: false,
      perfDirty: false,
    };
    byKey.set(sessionKey, ctx);
    emitState(ctx, 'listening');
    return { ok: true, sessionKey, live: true };
  }

  function attachSession(s) {
    const ctx = [...byKey.values()].find((c) => c.sessionKey === s.sessionKey);
    if (ctx) ctx.s = s;
    return ctx;
  }

  function pushPcm(s, bytes) {
    const ctx = byKey.get(s.sessionKey);
    if (!ctx || ctx.stopped || s.closed || ctx.pausedByLive || !bytes || bytes.length < 2) return;
    const st = ctx.live.state;
    if (st === 'paused' || st === 'idle') return;
    if (st === 'speaking' || st === 'thinking') {
      s.liveRing = s.liveRing || [];
      s.liveRing.push(Buffer.from(bytes));
      if (s.liveRing.length > 18) s.liveRing.shift();
      // 播报/思考期的人声判定必须比普通起音更严：音箱回放、键盘、椅子、旁人说话都会连续「有声」。
      // 阈值抬到 max(900², 底噪×3)（≈ -31dBFS 以上的持续能量）+ 300ms 滞回，只认「真的开口」。
      const roomLimit = s.vad?.room?.limit || 380 * 380;
      const loudLimit = Math.max(900 * 900, roomLimit * 3);
      const isLoud = blockPower(bytes) > loudLimit;
      if (ctx.live.pushBargeInFrame(isLoud, 20)) {
        const b0 = now();
        ctx.stats.bargeInCount++;
        ctx.replyDone = true;
        void tts.stopSpeaking().then(() => {
          ctx.stats.lastBargeCancelMs = now() - b0;
          ctx.perf.lastBargeCancelMs = ctx.stats.lastBargeCancelMs;
          lastPerf.lastBargeCancelMs = ctx.perf.lastBargeCancelMs;
          ctx.perfDirty = true;
          emitPerfSnapshot(ctx, 'barge-in');
        }).catch(() => {});
        s.vad?.resetSegment?.();
        for (const b of s.liveRing) s.vad?.push(b);
        s.liveRing = [];
        emitState(ctx, 'listening', { liveInterrupt: true, reason: 'barge-in' });
      }
      return;
    }
    s.liveRing = [];
    s.vad?.push(bytes);
  }

  async function handleTranscript(s, text, ok, errorMessage, timings = {}) {
    const ctx = byKey.get(s.sessionKey);
    if (!ctx || ctx.stopped) return { action: 'ignore' };
    if (timings && typeof timings.asrMs === 'number') { ctx.perf.lastAsrMs = timings.asrMs; lastPerf.lastAsrMs = timings.asrMs; ctx.perfDirty = true; }
    if (timings && typeof timings.vadPauseMs === 'number') { ctx.perf.lastVadPauseMs = timings.vadPauseMs; lastPerf.lastVadPauseMs = timings.vadPauseMs; ctx.perfDirty = true; }
    if (!ok) {
      emitSession(s, { kind: 'error', code: 'asr_failed', message: errorMessage || '本地语音识别失败', live: true });
      if (ctx.live.state !== 'paused') { ctx.live.setBusy('idle'); emitState(ctx, 'listening'); }
      return { action: 'ignore' };
    }
    const clean = String(text || '').trim();
    if (!clean) {
      if (ctx.live.state === 'listening' || ctx.live.state === 'thinking') {
        ctx.live.setBusy('idle');
        emitState(ctx, 'listening', { reason: 'empty-transcript' });
      }
      return { action: 'ignore', reason: 'empty' };
    }
    if (ctx.live.isStopPhrase(clean)) {
      ctx.live.onTranscript(clean);
      ctx.pausedByLive = true;
      s.pausedByLive = true;
      ctx.replyDone = true;
      ctx.stats.stopWordCount++;
      void tts.stopSpeaking();
      emitSession(s, { kind: 'final', text: clean, live: true, liveAction: 'stop' });
      emitState(ctx, 'paused', { reason: 'stop-word' });
      return { action: 'stop' };
    }
    const wasSpeaking = ctx.live.state === 'speaking';
    const echoByRecent = wasSpeaking && ctx.recentSpoken.some((sp) => textSimilarity(clean, sp) > 0.75);
    if (ctx.live.isEcho(clean) || echoByRecent) {
      ctx.stats.echoIgnoredCount++;
      emitSession(s, { kind: 'final', text: clean, live: true, liveAction: 'ignore', reason: 'echo' });
      return { action: 'ignore', reason: 'echo' };
    }
    // 本地快速通道：明确的「打开记事本 / 往下翻页 / 复制」单步白名单指令零模型 token、零 LLM 往返，
    // 直接原生执行并本地朗读确认。打开应用走 desktopOpener，按键走 desktopKeyRunner；缺对应执行器就回退 Agent。
    const local = (desktopOpener || desktopKeyRunner) && isFastIntentEnabled() ? matchLocalVoiceCommand(clean) : null;
    const localRunner = local ? (local.kind === 'press' ? desktopKeyRunner : desktopOpener) : null;
    if (local && localRunner) {
      const t0 = now();
      emitSession(s, { kind: 'final', text: clean, live: true, liveAction: 'local-start', actionLabel: local.label });
      try {
        const r = local.kind === 'press' ? await localRunner(local.keys) : await localRunner(local.appKey);
        if (ctx.stopped || s.closed) return { action: 'ignore' };
        const execMs = now() - t0;
        ctx.stats.localFastPathCount = (ctx.stats.localFastPathCount || 0) + 1;
        ctx.stats.lastLocalExecMs = execMs;
        ctx.perf.localExecMs = execMs;
        lastPerf.localExecMs = execMs;
        ctx.perfDirty = true;
        ctx.replyDone = true;
        const okText = local.kind === 'press' ? (local.confirm || '好了') : `已为你打开${local.label}`;
        const failText = local.kind === 'press' ? '这个操作没成功，请再说一次' : `打开${local.label}失败，请稍后重试`;
        const confirmText = r?.ok === false ? failText : okText;
        ctx.firstTtsPending = true;
        emitSession(s, { kind: 'final', text: clean, live: true, liveAction: 'local-handled', actionLabel: local.label, actionOk: r?.ok !== false, confirmText });
        onSpeakText(s.sessionKey, confirmText);
        void tts.speak(confirmText).catch(() => {});
        return { action: 'local-handled', text: clean, confirmText };
      } catch (err) {
        if (ctx.stopped || s.closed) return { action: 'ignore' };
        logger.warn?.('[live-fast-intent] 本地快速执行失败，回退 Agent：' + (err?.message || err));
      }
    }
    const decision = ctx.live.onTranscript(clean);
    if (decision.action === 'send') {
      ctx.replyDone = false;
      ctx.recentSpoken = [];
      ctx.stats.sentCount++;
      emitSession(s, { kind: 'final', text: decision.text, live: true, liveAction: 'send' });
      emitState(ctx, 'thinking');
      return decision;
    }
    return decision;
  }

  function onSpeakText(sessionKey, text) {
    const ctx = (sessionKey && byKey.get(sessionKey)) || [...byKey.values()][0];
    if (!ctx || ctx.stopped || ctx.live.state === 'paused' || ctx.live.state === 'idle') return;
    const clean = String(text || '').trim();
    if (!clean) return;
    ctx.live.onTtsStartedSentence(clean);
    ctx.recentSpoken.push(clean);
    if (ctx.recentSpoken.length > 4) ctx.recentSpoken.shift();
    ctx.stats.ttsSpokenCount++;
    emitState(ctx, 'speaking');
  }

  function setBusy(sessionKey, busy) {
    const ctx = byKey.get(sessionKey);
    if (!ctx || ctx.stopped) return;
    if (busy === 'idle') {
      ctx.replyDone = true;
      checkResumeListening(ctx);
      if (ctx.live.state === 'thinking' && ttsIdle()) { ctx.live.setBusy('idle'); emitState(ctx, 'listening'); }
      return;
    }
    ctx.live.setBusy(busy);
    if (ctx.live.state === 'speaking' || ctx.live.state === 'thinking') emitState(ctx, ctx.live.state);
  }

  function stopByKey(sessionKey, reason = 'stop') {
    const ctx = byKey.get(sessionKey);
    if (!ctx) return { ok: true, empty: true };
    ctx.stopped = true;
    ctx.live.stop();
    ctx.pausedByLive = true;
    if (ctx.s) ctx.s.pausedByLive = true;
    closeSession(sessionKey, { emitIdle: false });
    byKey.delete(sessionKey);
    void tts.stopSpeaking();
    emitSession(ctx.s || { sessionKey }, { kind: 'state', state: 'idle', live: true, reason });
    return { ok: true };
  }

  async function stopAll(reason = 'stop', { emitIdle = true } = {}) {
    for (const key of [...byKey.keys()]) {
      if (emitIdle) stopByKey(key, reason);
      else {
        const ctx = byKey.get(key);
        if (ctx) { ctx.stopped = true; closeSession(key, { emitIdle: false }); byKey.delete(key); }
      }
    }
    if (tts) await tts.stopSpeaking().catch(() => {});
    return { ok: true };
  }

  /**
   * 按住说话松手时的「立刻收尾」：不等 760ms 判停窗，直接把当前这一句交给识别。
   * 没在说话（active=false）时返回 finished=false，属于"按了没说"，不算错误。
   */
  function flushNow(sessionKey) {
    const key = String(sessionKey || '');
    const ctx = key ? byKey.get(key) : [...byKey.values()][0];
    if (!ctx || ctx.stopped) return { ok: false, code: 'no_live_session' };
    const state = ctx.live.state;
    if (state === 'speaking' || state === 'thinking') return { ok: false, code: 'busy', state };
    const vad = ctx.s && ctx.s.vad;
    if (!vad || typeof vad.finish !== 'function') return { ok: false, code: 'no_vad' };
    const res = vad.finish('manual');
    return { ok: true, finished: Boolean(res), durationMs: res ? res.durationMs : 0 };
  }

  function resumePaused(sessionKey) {    const ctx = byKey.get(sessionKey);
    if (!ctx || !ctx.pausedByLive) return { ok: false, code: 'invalid_args', message: '会话未处于暂停态，请重新开启实时语音' };
    ctx.pausedByLive = false;
    if (ctx.s) { ctx.s.pausedByLive = false; ctx.s.vad?.resetSegment?.(); ctx.s.liveRing = []; }
    ctx.live.resume();
    emitState(ctx, 'listening', { reason: 'resume' });
    return { ok: true };
  }

  return {
    isEnvEnabled,
    setDesktopOpener: (fn) => { desktopOpener = typeof fn === 'function' ? fn : null; },
    setDesktopKeyRunner: (fn) => { desktopKeyRunner = typeof fn === 'function' ? fn : null; },
    setDesktopPrefetcher: (fn) => { desktopPrefetcher = typeof fn === 'function' ? fn : null; },
    // 语音起说时预热前台窗口快照：用户还在说话，模型还没开始想，这几十毫秒是免费的
    prefetchDesktop: () => {
      if (!desktopPrefetcher) return;
      try { const p = desktopPrefetcher(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch { }
    },
    byKey,
    start,
    attachSession,
    pushPcm,
    handleTranscript,
    onSpeakText,
    onTtsEvent,
    noteFirstTtsMs: (ms) => {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return;
      lastPerf.lastFirstTtsChunkMs = ms;
      for (const ctx of byKey.values()) {
        if (ctx.firstTtsPending) { ctx.perf.lastFirstTtsChunkMs = ms; ctx.firstTtsPending = false; ctx.perfDirty = true; }
      }
    },
    markTtsRequested: (sessionKey) => {
      const ctx = (sessionKey && byKey.get(sessionKey)) || null;
      if (ctx) ctx.firstTtsPending = true;
    },
    recordPerfNow: (extra = {}) => {
      if (typeof appendPerf === 'function') appendPerf({ kind: 'voice', source: 'manual', ...lastPerf, ...extra });
    },
    setBusy,
    stopByKey,
    stopAll,
    resumePaused,
    flushNow,
    isActiveKey: (key) => byKey.has(key),
    getState: (key) => {
      const ctx = key ? byKey.get(key) : [...byKey.values()][0];
      if (!ctx) return { ok: true, active: false, state: 'idle', envEnabled: isEnvEnabled(), stats: null, perf: { ...lastPerf } };
      return { ok: true, active: true, sessionKey: ctx.sessionKey, state: ctx.live.state, paused: Boolean(ctx.pausedByLive), ttsInHelper: tts.inHelper, lastSpokenText: ctx.live.lastSpokenText || '', stats: { ...ctx.stats }, perf: { ...ctx.perf } };
    },
  };
}

module.exports = { createLiveController };
