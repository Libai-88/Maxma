#!/usr/bin/env node
/**
 * benchmark-realtime-baseline.mjs — RT-00 实时语音链路现状基线测量。
 * 全部走本机真实二进制：Piper 整句合成 → Whisper base-q5_1 转写 10 次 + 实时 VAD 流判停 + 本地意图匹配。
 * 产物：dist/rt00-baseline/baseline.json（并可用 --perf-jsonl <path> 导出一条语音样本供看板 E2E 使用）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { PiperTtsService } = require('../desktop/electron/voice-tts.cjs');
const { WhisperService } = require('../desktop/electron/voice-whisper.cjs');
const { SpeechVad } = require('../desktop/electron/voice-vad.cjs');
const { matchLocalVoiceCommand } = require('../desktop/electron/voice-local-intent.cjs');
const { appendRealtimePerfFile } = require('../desktop/electron/realtime-perf-log.cjs');

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round(((s[mid - 1] + s[mid]) / 2) * 10) / 10;
}
function p95(values) {
  const s = [...values].sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)];
}
function summary(samples) {
  return { runs: samples.length, medianMs: median(samples), p95Ms: p95(samples), minMs: Math.min(...samples), maxMs: Math.max(...samples), samples: samples.map((v) => Math.round(v * 10) / 10) };
}

const runtimeRoot = process.env.MAXMA_BENCH_RUNTIME_DIR || path.join(REPO, 'dist', 'electron-runtime');
const ttsDir = path.join(runtimeRoot, 'tts');
const whisperDir = path.join(runtimeRoot, 'whisper');
for (const dir of [ttsDir, whisperDir]) {
  if (!fs.existsSync(dir)) {
    console.error(`运行时目录缺失：${dir}（先准备 dist/electron-runtime 或设 MAXMA_BENCH_RUNTIME_DIR）`);
    process.exit(1);
  }
}

const outDir = path.join(REPO, 'dist', 'rt00-baseline');
const wavDir = path.join(outDir, 'samples');
fs.mkdirSync(wavDir, { recursive: true });

const texts = [
  '打开记事本',
  '帮我打开计算器然后最大化窗口',
  '今天天气晴朗，适合出去散步',
];
const piper = new PiperTtsService({ ttsDir, logger: { log() {}, warn() {}, error() {} } });
const whisper = new WhisperService({ whisperDir, logger: { log() {}, warn() {}, error() {} } });

async function measureVadPause({ pauseBlocks, sampleRate = 16000 }) {
  return new Promise((resolve) => {
    const blockSamples = Math.round(sampleRate * 0.02);
    const loud = Buffer.alloc(blockSamples * 2);
    for (let i = 0; i < blockSamples; i++) loud.writeInt16LE(Math.round(Math.sin(i * 0.3) * 9000), i * 2);
    const silent = Buffer.alloc(blockSamples * 2);
    const vad = new SpeechVad({
      sampleRate, pauseBlocks, onsetBlocks: 4, prerollBlocks: 8,
      onUtterance: (u) => resolve({ measuredPauseMs: Math.round((u.pauseMs ?? 0) * 10) / 10, audioMs: u.durationMs, callbackLagMs: Math.round((Date.now() - endFeedAt) * 10) / 10 }),
    });
    let phase = 'speech';
    let count = 0;
    let endFeedAt = 0;
    const timer = setInterval(() => {
      if (phase === 'speech') {
        vad.push(loud);
        if (++count >= 25) { phase = 'silence'; count = 0; endFeedAt = Date.now(); }
      } else {
        vad.push(silent);
        count++;
        if (count > pauseBlocks + 10) { clearInterval(timer); resolve(null); }
      }
    }, 20);
  });
}

let report;
try {
  const wavPaths = [];
  for (let i = 0; i < texts.length; i++) {
    wavPaths.push(await piper.synthesizeToFile(texts[i], path.join(wavDir, `sample-${i}.wav`)));
  }
  const synthTimes = [];
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    await piper.synthesizeToFile(texts[i % texts.length], path.join(outDir, `synth-${i}.wav`));
    synthTimes.push(performance.now() - t0);
  }

  await whisper.start('zh'); // 预热（不计入正式样本）
  const wavBufs = wavPaths.map((p) => fs.readFileSync(p));
  const asrTimes = [];
  const asrTranscripts = [];
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    const r = await whisper.transcribe(wavBufs[i % wavBufs.length], { language: 'zh' });
    asrTimes.push(performance.now() - t0);
    asrTranscripts.push({ index: i, text: r.text || '', ms: Math.round((r.ms ?? asrTimes[asrTimes.length - 1]) * 10) / 10, ok: r.ok });
  }

  const intentPhrases = ['打开记事本', '打开机式本', '启动计算器', '打开浏览器', '帮我打开资源管理器'];
  const intentTimes = [];
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now();
    matchLocalVoiceCommand(intentPhrases[i % intentPhrases.length]);
    intentTimes.push(performance.now() - t0);
  }

  const vadLive = [];
  for (let i = 0; i < 3; i++) {
    const r = await measureVadPause({ pauseBlocks: 28 });
    if (r) vadLive.push(r.measuredPauseMs);
  }

  report = {
    at: new Date().toISOString(),
    runtimeRoot,
    whisperBase: { model: 'ggml-base-q5_1.bin', ...summary(asrTimes), transcripts: asrTranscripts },
    piperWholeWav: { ...summary(synthTimes), note: 'piper.exe 整句合成到临时 WAV 文件退出为止（不含播放器出声）' },
    localIntentMatch: { iterations: 2000, medianMs: Math.round(median(intentTimes) * 1000) / 1000, p95Ms: Math.round(p95(intentTimes) * 1000) / 1000 },
    vadPause: { livePauseBlocks: 28, liveConfigPauseMs: 560, dictationPauseBlocks: 40, dictationConfigPauseMs: 800, measuredLivePauseMs: summary(vadLive) },
  };
  fs.writeFileSync(path.join(outDir, 'baseline.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const perfIdx = process.argv.indexOf('--perf-jsonl');
  if (perfIdx >= 0 && process.argv[perfIdx + 1]) {
    const target = path.resolve(process.argv[perfIdx + 1]);
    appendRealtimePerfFile(target, {
      kind: 'voice', source: 'rt00-baseline',
      asrMs: report.whisperBase.medianMs, vadPauseMs: report.vadPause.measuredLivePauseMs.medianMs,
      firstTtsChunkMs: report.piperWholeWav.medianMs, bargeCancelMs: null, localExecMs: null,
    });
    appendRealtimePerfFile(target, {
      kind: 'llm', source: 'rt00-baseline-sim-llm', promptTokens: 1200, cachedTokens: null,
      completionTokens: 80, ttftMs: 950, firstToolCallMs: 1800, toolRoundtrips: 2, toolSearchCount: 1,
    });
  }

  console.log(`Whisper base 转写 10 次: median=${report.whisperBase.medianMs}ms p95=${report.whisperBase.p95Ms}ms`);
  console.log(`Piper 整句 WAV 合成 10 次: median=${report.piperWholeWav.medianMs}ms p95=${report.piperWholeWav.p95Ms}ms`);
  console.log(`本地意图纯匹配 2000 次: median=${report.localIntentMatch.medianMs}ms p95=${report.localIntentMatch.p95Ms}ms`);
  console.log(`实时 VAD 判停实测（pauseBlocks=28）: median=${report.vadPause.measuredLivePauseMs.medianMs}ms`);
  console.log(`报告已写入 ${path.join(outDir, 'baseline.json')}`);
} finally {
  try { await whisper.stop(); } catch { whisper.stopSync?.(); }
  try { await piper.dispose(); } catch { /* 清理失败忽略 */ }
  for (const f of fs.readdirSync(outDir)) if (/^synth-\d+\.wav$/.test(f)) fs.rmSync(path.join(outDir, f), { force: true });
}
