/**
 * voice-live-controller.cjs — VP-03 实时语音对话主进程控制器。
 *
 * 复用 voice-service 的 Paraformer / SpeechVad 会话与本地 TTS 队列；本模块只负责：
 *  - 实时状态机（LiveVoiceSession）：listening / thinking / speaking / paused / idle；
 *  - 用流式识别提前让话，保留当前拾音段，用户说完后才发送；
 *  - 播放波形和朗读文本共同排除扬声器回授；
 *  - 「停止」词进入 paused（停 VAD 输入，由渲染层同步 track.stop 关麦），直到显式重新开启。
 */
'use strict';

const { LiveVoiceSession, normalizeForCompare, textSimilarity } = require('./voice-live-session.cjs');
const { matchLocalVoiceCommand } = require('./voice-local-intent.cjs');

const BARGE_PROBE_MS = 120;
const FILLER_RE = /^[嗯啊哦呃额唔哎哈欸]*$/;
const YIELD_CUE_RE = /^(等一下|等一等|等会儿|等等|等下|先别说|打断一下|听我说)/;

function blockPower(buf) {
  let sum = 0;
  const count = Math.floor(buf.length / 2);
  for (let i = 0; i < count * 2; i += 2) { const v = buf.readInt16LE(i); sum += v * v; }
  return count ? sum / count : 0;
}

function matchesRecentSpeech(text, sentences) {
  const heard = normalizeForCompare(text);
  if (!heard || !sentences.length) return false;
  const spoken = sentences.map(normalizeForCompare).filter(Boolean);
  const track = spoken.join('');
  if (track.includes(heard)) return true;
  if (spoken.some((sentence) => textSimilarity(heard, sentence) > 0.75)) return true;
  if (heard.length < 6) return false;
  const grams = new Set();
  for (let i = 0; i < heard.length - 1; i++) grams.add(heard.slice(i, i + 2));
  const covered = [...grams].filter((gram) => track.includes(gram)).length;
  return grams.size >= 4 && covered / grams.size >= 0.8;
}

function matchesPlaybackPartial(heard, sentences) {
  if (matchesRecentSpeech(heard, sentences)) return true;
  // Streaming ASR can mishear one syllable of a short extract from a much longer reply.
  if (heard.length < 4 || heard.length > 16) return false;
  const track = sentences.map(normalizeForCompare).join('');
  const substitutions = heard.length >= 8 ? 2 : 1;
  for (let i = 0; i + heard.length - 1 <= track.length; i++) {
    const size = heard.length;
    const threshold = 1 - substitutions / size;
    if (textSimilarity(heard, track.slice(i, i + size)) >= threshold ||
        textSimilarity(heard, track.slice(i, i + size - 1)) >= threshold) return true;
  }
  return false;
}

function stripPlaybackPrefix(text, prefix) {
  if (!prefix || !normalizeForCompare(text).startsWith(prefix)) return text;
  let removed = 0;
  let i = 0;
  for (; i < text.length && removed < prefix.length; i++) removed += normalizeForCompare(text[i]).length;
  return text.slice(i).replace(/^[\s，。？！、,.?!]+/, '');
}

function createLiveController({ tts, emitSession, closeSession, getSession = () => null, now = () => Date.now(), logger = console, appendPerf = null }) {
  const byKey = new Map();
  const lastPerf = { lastAsrMs: null, lastVadPauseMs: null, lastFirstTtsChunkMs: null, lastBargeCancelMs: null, localExecMs: null };
  let desktopOpener = null;
  let desktopKeyRunner = null;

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
      clearTimeout(ctx.resumeTimer);
      ctx.resumeTimer = null;
      ctx.resumeRetries = 0;
      ctx.live.setBusy('idle');
      ctx.live.lastTtsEndedAt = now();
      emitState(ctx, 'listening', { reason: 'tts-done' });
      return;
    }
    if (!ctx.resumeTimer && ctx.resumeRetries < 4) {
      ctx.resumeRetries++;
      ctx.resumeTimer = setTimeout(() => { ctx.resumeTimer = null; checkResumeListening(ctx); }, 120);
      ctx.resumeTimer.unref?.();
    }
  }

  function onTtsEvent(ev) {
    if (ev.tag && (ev.type === 'first_chunk' || ev.type === 'queued')) {
      for (const ctx of byKey.values()) {
        const text = ctx.pendingSpoken.get(ev.tag);
        if (!text) continue;
        ctx.pendingSpoken.delete(ev.tag);
        rememberSpokenText(ctx, text);
      }
      return;
    }
    if (ev.type === 'done') {
      for (const ctx of byKey.values()) {
        ctx.stats.ttsDoneCount++;
        if (ctx.live.state === 'speaking') checkResumeListening(ctx);
        emitPerfSnapshot(ctx, 'tts-done');
      }
    } else if (ev.type === 'error') {
      for (const ctx of byKey.values()) {
        if (ev.tag) ctx.pendingSpoken.delete(ev.tag);
        if (ctx.live.state === 'speaking') checkResumeListening(ctx);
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
    const live = new LiveVoiceSession({ now, bargeInMinMs: BARGE_PROBE_MS, bargeInDecayMs: 20 });
    live.start();
    const ctx = {
      sessionKey,
      live,
      s: getSession(sessionKey),
      recentSpoken: [],
      pendingSpoken: new Map(),
      replyDone: true,
      pausedByLive: false,
      stopped: false,
      localTurn: 0,
      localPending: false,
      resumeRetries: 0,
      resumeTimer: null,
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
    // 原生桌面动作可以在用户说下一句话时继续收尾。没有正在播报的音频时，直接进正常听写。
    const quietNativeAction = st === 'thinking' && ctx.localPending && ttsIdle();
    if (!quietNativeAction && (st === 'speaking' || st === 'thinking')) {
      const power = blockPower(bytes);
      const isEcho = tts.playbackEcho?.isEcho(bytes, s.sampleRate);
      if (isEcho) {
        s.bargeEchoAt = now();
        // Update the feedback level only from positively matched playback frames.
        s.bargeEchoPower = s.bargeEchoPower ? s.bargeEchoPower * 0.8 + power * 0.2 : power;
        if (s.bargeCandidate && !s.bargeCandidate.confirmed) s.bargeCandidate.heardPlayback = true;
      }
      const roomLimit = s.vad?.room?.limit || 380 * 380;
      const loudLimit = Math.max(390 ** 2, roomLimit * 1.15);
      const foregroundLimit = Math.max(loudLimit, (s.bargeEchoPower || 0) * 2.2);
      const foreground = s.bargeEchoPower > 0 && !isEcho && power > foregroundLimit;
      s.bargeForegroundMs = foreground ? (s.bargeForegroundMs || 0) + 20 : Math.max(0, (s.bargeForegroundMs || 0) - 20);
      if (s.bargeCandidate) {
        s.bargeCandidate.foreground ||= s.bargeForegroundMs >= 80;
      } else if (!s.vad?.active) {
        s.liveRing ||= [];
        s.liveRing.push(Buffer.from(bytes));
        if (s.liveRing.length > 14) s.liveRing.shift();
        if (!ctx.live.pushBargeInFrame(!isEcho && power > loudLimit, 20)) return;
        s.bargeCandidate = {
          spoken: [...ctx.recentSpoken],
          heardPlayback: now() - (s.bargeEchoAt ?? -Infinity) < 280,
          foreground: s.bargeForegroundMs >= 80,
        };
        s.vad?.resetSegment?.();
        for (const b of s.liveRing) s.vad?.push(b);
        s.liveRing = [];
        if (!s.vad?.active) s.bargeCandidate = null;
        return;
      }
    }
    if (s.bargeCandidate || s.vad?.active) {
      s.vad?.push(bytes);
      if (!s.vad?.active) s.bargeCandidate = null;
      return;
    }
    s.liveRing = [];
    s.bargeForegroundMs = 0;
    s.vad?.push(bytes);
  }

  function confirmBargeIn(ctx) {
    const wasSpeaking = ctx.live.state === 'speaking';
    if (!ctx.live.confirmBargeIn()) return;
    const b0 = now();
    ctx.stats.bargeInCount++;
    ctx.localTurn++;
    ctx.localPending = false;
    ctx.replyDone = true;
    ctx.pendingSpoken.clear();
    if (wasSpeaking) ctx.live.lastTtsEndedAt = b0;
    void tts.stopSpeaking().then(() => {
      ctx.stats.lastBargeCancelMs = now() - b0;
      ctx.perf.lastBargeCancelMs = ctx.stats.lastBargeCancelMs;
      lastPerf.lastBargeCancelMs = ctx.perf.lastBargeCancelMs;
      ctx.perfDirty = true;
      emitPerfSnapshot(ctx, 'barge-in');
    }).catch(() => {});
    emitState(ctx, 'listening', { liveInterrupt: true, reason: 'barge-in' });
  }

  function handleBargePartial(s, text) {
    const candidate = s.bargeCandidate;
    const ctx = byKey.get(s.sessionKey);
    if (!candidate || candidate.confirmed || !ctx || ctx.stopped || s.closed || ctx.pausedByLive) return;
    if (ctx.live.state !== 'speaking' && ctx.live.state !== 'thinking') return;
    const recognized = normalizeForCompare(text);
    const spoken = [...candidate.spoken, ...ctx.recentSpoken];
    if (matchesPlaybackPartial(recognized, spoken)) {
      if (recognized.length >= 4) candidate.echoPrefix = recognized;
      candidate.partial = '';
      return;
    }
    const novel = stripPlaybackPrefix(text, candidate.echoPrefix);
    const heard = normalizeForCompare(novel);
    if (heard.length < 2 || FILLER_RE.test(heard) || matchesPlaybackPartial(heard, spoken)) {
      candidate.partial = '';
      return;
    }
    const previous = candidate.partial;
    candidate.partial = heard;
    const growing = previous?.length >= 2 && heard.length >= 4 && heard.length > previous.length && heard.startsWith(previous);
    const shortRequest = YIELD_CUE_RE.test(heard);
    const stopRequest = ctx.live.isStopPhrase(novel);
    if (!growing && !shortRequest && !stopRequest) return;
    if (candidate.heardPlayback && !shortRequest && !stopRequest &&
        !candidate.echoPrefix && (!candidate.foreground || heard.length < 6)) return;

    // Yield the floor while keeping the same input segment open for the user's full thought.
    candidate.confirmed = true;
    confirmBargeIn(ctx);
  }

  async function handleTranscript(s, text, ok, errorMessage, timings = {}) {
    const ctx = byKey.get(s.sessionKey);
    if (!ctx || ctx.stopped || ctx.pausedByLive) return { action: 'ignore' };
    const busy = ctx.live.state === 'speaking' || ctx.live.state === 'thinking';
    const candidate = timings.bargeCandidate;
    if (timings && typeof timings.asrMs === 'number') { ctx.perf.lastAsrMs = timings.asrMs; lastPerf.lastAsrMs = timings.asrMs; ctx.perfDirty = true; }
    if (timings && typeof timings.vadPauseMs === 'number') { ctx.perf.lastVadPauseMs = timings.vadPauseMs; lastPerf.lastVadPauseMs = timings.vadPauseMs; ctx.perfDirty = true; }
    if (!ok) {
      if (candidate ? !candidate.confirmed : busy) return { action: 'ignore', reason: 'probe' };
      emitSession(s, { kind: 'error', code: 'asr_failed', message: errorMessage || '本地语音识别失败', live: true });
      if (ctx.live.state !== 'paused') { ctx.live.setBusy('idle'); emitState(ctx, 'listening'); }
      return { action: 'ignore' };
    }
    const clean = stripPlaybackPrefix(String(text || '').trim(), candidate?.confirmed ? candidate.echoPrefix : null);
    if (!clean) {
      if (ctx.live.state === 'listening' && !candidate) {
        emitState(ctx, 'listening', { reason: 'empty-transcript' });
      }
      return { action: 'ignore', reason: 'empty' };
    }
    const nearPlayback = ctx.live.state === 'speaking' || now() - ctx.live.lastTtsEndedAt <= ctx.live.opts.echoWindowMs;
    const spoken = [...(candidate?.spoken || []), ...(timings.playbackReference || [])];
    if (nearPlayback) spoken.push(...ctx.recentSpoken);
    const heard = normalizeForCompare(clean);
    if (ctx.live.isEcho(clean) || matchesRecentSpeech(clean, spoken) ||
        (candidate && !candidate.confirmed && matchesPlaybackPartial(heard, spoken))) {
      ctx.stats.echoIgnoredCount++;
      emitSession(s, { kind: 'final', text: clean, live: true, liveAction: 'ignore', reason: 'echo' });
      if (!candidate && ctx.live.state === 'listening') emitState(ctx, 'listening', { reason: 'echo' });
      return { action: 'ignore', reason: 'echo' };
    }
    if (candidate?.heardPlayback && !candidate.confirmed && !candidate.foreground &&
        !YIELD_CUE_RE.test(heard) && !ctx.live.isStopPhrase(clean)) {
      return { action: 'ignore', reason: 'probe' };
    }
    if (ctx.live.isStopPhrase(clean)) {
      ctx.live.onTranscript(clean);
      ctx.pausedByLive = true;
      ctx.localTurn++;
      ctx.localPending = false;
      s.pausedByLive = true;
      ctx.replyDone = true;
      ctx.pendingSpoken.clear();
      ctx.stats.stopWordCount++;
      void tts.stopSpeaking();
      emitSession(s, { kind: 'final', text: clean, live: true, liveAction: 'stop' });
      emitState(ctx, 'paused', { reason: 'stop-word' });
      return { action: 'stop' };
    }
    if ((candidate || busy) && (FILLER_RE.test(heard) || heard.length < 2)) {
      return { action: 'ignore', reason: 'probe' };
    }
    if (busy) confirmBargeIn(ctx);
    // 本地快速通道：明确的「打开记事本 / 往下翻页 / 复制」单步白名单指令零模型 token、零 LLM 往返，
    // 直接原生执行并本地朗读确认。打开应用走 desktopOpener，按键走 desktopKeyRunner；缺对应执行器就回退 Agent。
    const local = (desktopOpener || desktopKeyRunner) && isFastIntentEnabled() ? matchLocalVoiceCommand(clean) : null;
    const localRunner = local ? (local.kind === 'press' ? desktopKeyRunner : desktopOpener) : null;
    if (local && localRunner) {
      const t0 = now();
      const turn = ++ctx.localTurn;
      const current = () => !ctx.stopped && !s.closed && !ctx.pausedByLive && ctx.localTurn === turn;
      ctx.localPending = true;
      ctx.replyDone = false;
      ctx.live.setBusy('thinking');
      emitSession(s, { kind: 'final', text: clean, live: true, liveAction: 'local-start', actionLabel: local.label });
      try {
        const r = local.kind === 'press' ? await localRunner(local.keys) : await localRunner(local.appKey);
        if (!current()) return { action: 'ignore' };
        ctx.localPending = false;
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
        const queued = await tts.speak(confirmText, { live: true, sessionKey: s.sessionKey }).catch(() => null);
        if (current()) {
          if (queued?.ok && queued.tag) onSpeakText(s.sessionKey, confirmText, queued.tag);
          else checkResumeListening(ctx);
        }
        return { action: 'local-handled', text: clean, confirmText };
      } catch (err) {
        if (!current()) return { action: 'ignore' };
        ctx.localPending = false;
        logger.warn?.('[live-fast-intent] 本地执行未确认：' + (err?.code || 'command_failed'));
        const confirmText = '操作结果未确认，请先查看当前窗口';
        ctx.replyDone = true;
        emitSession(s, { kind: 'final', text: clean, live: true, liveAction: 'local-handled', actionLabel: local.label, actionOk: false, confirmText });
        checkResumeListening(ctx);
        return { action: 'local-handled', text: clean, confirmText };
      }
    }
    const decision = ctx.live.onTranscript(clean);
    if (decision.action === 'send') {
      ctx.replyDone = false;
      ctx.resumeRetries = 0;
      ctx.recentSpoken = [];
      ctx.stats.sentCount++;
      emitSession(s, { kind: 'final', text: decision.text, live: true, liveAction: 'send' });
      emitState(ctx, 'thinking');
      return decision;
    }
    return decision;
  }

  function rememberSpokenText(ctx, text) {
    ctx.live.lastSpokenText = text;
    ctx.recentSpoken.push(text);
    if (ctx.recentSpoken.length > 6) ctx.recentSpoken.shift();
  }

  function onSpeakText(sessionKey, text, tag) {
    const ctx = (sessionKey && byKey.get(sessionKey)) || [...byKey.values()][0];
    if (!ctx || ctx.stopped || ctx.live.state === 'paused' || ctx.live.state === 'idle') return;
    const clean = String(text || '').trim();
    if (!clean) return;
    if (tag) ctx.pendingSpoken.set(tag, clean);
    else rememberSpokenText(ctx, clean);
    ctx.live.setBusy('speaking');
    ctx.resumeRetries = 0;
    ctx.stats.ttsSpokenCount++;
    emitState(ctx, 'speaking');
  }

  function setBusy(sessionKey, busy) {
    const ctx = byKey.get(sessionKey);
    if (!ctx || ctx.stopped) return;
    if (busy === 'idle') {
      if (ctx.localPending) {
        ctx.localTurn++;
        ctx.localPending = false;
      }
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
    clearTimeout(ctx.resumeTimer);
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
        if (ctx) { ctx.stopped = true; clearTimeout(ctx.resumeTimer); closeSession(key, { emitIdle: false }); byKey.delete(key); }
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
    const vad = ctx.s && ctx.s.vad;
    if (!vad || typeof vad.finish !== 'function') return { ok: false, code: 'no_vad' };
    if (!vad.active && (state === 'speaking' || state === 'thinking')) return { ok: false, code: 'busy', state };
    const res = vad.finish('manual');
    return { ok: true, finished: Boolean(res), durationMs: res ? res.durationMs : 0 };
  }

  function resumePaused(sessionKey) {    const ctx = byKey.get(sessionKey);
    if (!ctx || !ctx.pausedByLive) return { ok: false, code: 'invalid_args', message: '会话未处于暂停态，请重新开启实时语音' };
    ctx.pausedByLive = false;
    if (ctx.s) { ctx.s.pausedByLive = false; ctx.s.vad?.resetSegment?.(); ctx.s.liveRing = []; ctx.s.bargeCandidate = null; }
    ctx.live.resume();
    emitState(ctx, 'listening', { reason: 'resume' });
    return { ok: true };
  }

  return {
    isEnvEnabled,
    setDesktopOpener: (fn) => { desktopOpener = typeof fn === 'function' ? fn : null; },
    setDesktopKeyRunner: (fn) => { desktopKeyRunner = typeof fn === 'function' ? fn : null; },
    byKey,
    start,
    attachSession,
    pushPcm,
    handleBargePartial,
    handleTranscript,
    clearPendingSpeech: () => {
      for (const ctx of byKey.values()) ctx.pendingSpoken.clear();
    },
    playbackReference: (s) => {
      const ctx = byKey.get(s.sessionKey);
      if (!ctx || (ctx.live.state !== 'speaking' && now() - ctx.live.lastTtsEndedAt > ctx.live.opts.echoWindowMs)) return [];
      return [...ctx.recentSpoken];
    },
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
