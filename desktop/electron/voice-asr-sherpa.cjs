/**
 * voice-asr-sherpa.cjs — 主进程 sherpa-onnx 引擎选择、会话流桥接与设置持久化。
 * 原则：Whisper 永远是默认可用兜底；选了 sherpa 但模型缺失/自检不过/进程异常时绝不把用户卡成“说话没反应”。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { SpeechAsrClient } = require('./speech-asr-client.cjs');
const { loadCatalog } = require('./voice-model-downloader.cjs');
const LIVE_ASR_MODEL_ID = 'paraformer-zh-en-stream';
const LIVE_ASR_COMMAND_MS = 1_800;

function safeJsonRead(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  fs.renameSync(tmp, file);
}

function createVoiceSettingsPaths(dataDir, bundleDir) {
  const root = dataDir || process.env.MAXMA_DATA_DIR || path.resolve(bundleDir || '.', '..', 'data');
  return {
    settingsFile: process.env.MAXMA_VOICE_SETTINGS_FILE || path.join(root, 'config', 'voice-settings.json'),
    modelsRoot: process.env.MAXMA_VOICE_MODELS_DIR || path.join(root, 'voice-models'),
  };
}

function filesPresentQuick(model, modelDir) {
  try {
    for (const f of model.files) {
      const p = path.join(modelDir, f.name);
      if (!fs.existsSync(p) || fs.statSync(p).size !== f.bytes) return false;
    }
    return fs.existsSync(path.join(modelDir, 'model.json'));
  } catch { return false; }
}

function modelMatchesEngine(model, engine) {
  if (!model) return false;
  if (engine === 'sherpa-sensevoice') return model.kind === 'offline-sensevoice';
  if (engine === 'sherpa-stream') return model.kind === 'online-transducer' || model.kind === 'online-paraformer';
  return engine === 'whisper';
}

/**
 * 引擎解析顺序（默认值改动 2.8.21）：
 *   用户/环境变量指定 → 按指定；未指定 → 先流式 sherpa（paraformer），没装再看 sensevoice，最后 whisper。
 * 为什么默认不再是 whisper：同一批 fixture 实测（scripts/dev-asr-compare.mjs），
 * base-q5_1 把「打开记事本」听成「打开机试本」、「会议纪要」听成「会议职要」，单句 1.1~1.2s；
 * paraformer-zh-en-stream 全对，单句 100~260ms，且能出 partial。默认给准确率与延迟都更好的那个，
 * whisper 仍作为"模型没下、下载失败、引擎起不来"时的兜底，绝不让用户说话没反应。
 */
function resolveActiveEngine({ settingsFile, modelsRoot, catalog }) {
  const envEngine = String(process.env.MAXMA_VOICE_ASR_ENGINE || '').trim();
  const saved = safeJsonRead(settingsFile);
  const savedEngine = saved.asrEngine || '';
  const valid = ['whisper', 'sherpa-stream', 'sherpa-sensevoice'];
  const wanted = valid.includes(envEngine) ? envEngine : (valid.includes(savedEngine) ? savedEngine : 'sherpa-stream');

  const resolveOne = (engine) => {
    if (engine === 'whisper') return { engine: 'whisper', model: null, modelDir: null, savedEngine };
    const modelId = process.env.MAXMA_VOICE_MODEL_ID || saved.sherpaModelId || null;
    const candidates = (catalog.models || []).filter((m) => modelMatchesEngine(m, engine));
    const model = (modelId && candidates.find((m) => m.id === modelId)) || candidates.find((m) => m.recommended) || candidates[0] || null;
    if (!model) return { engine: 'whisper', model: null, modelDir: null, requestedEngine: engine, fallbackReason: 'no_catalog_model' };
    const modelDir = path.join(modelsRoot, model.id);
    if (!filesPresentQuick(model, modelDir)) {
      return { engine: 'whisper', model: null, modelDir: null, requestedEngine: engine, requestedModelId: model.id, fallbackReason: 'model_not_installed' };
    }
    return { engine, model, modelDir, savedEngine };
  };

  const first = resolveOne(wanted);
  if (first.engine !== 'whisper' || wanted === 'whisper' || envEngine) return first;
  // 用户没明确选、默认引擎的模型又没装：看一眼另一个本地引擎装没装，装了就先用起来。
  const alt = wanted === 'sherpa-stream' ? 'sherpa-sensevoice' : 'sherpa-stream';
  const second = resolveOne(alt);
  return second.engine !== 'whisper' ? second : first;
}

function createSherpaBridge({ bundleDir, dataDir, logger = console }) {
  const engineDir = path.join(bundleDir, 'voice-sherpa');
  const exePath = path.join(engineDir, 'speech-asr.exe');
  const { settingsFile, modelsRoot } = createVoiceSettingsPaths(dataDir, bundleDir);
  const catalog = loadCatalog(bundleDir);

  let client = null, clientModelKey = '';
  let chain = Promise.resolve();
  let ownerSession = null, ownerPartialCb = null;

  const getActive = () => resolveActiveEngine({ settingsFile, modelsRoot, catalog });
  const getLiveModel = () => {
    const model = catalog.models?.find((candidate) => candidate.id === LIVE_ASR_MODEL_ID && candidate.kind === 'online-paraformer');
    const modelDir = path.join(modelsRoot, LIVE_ASR_MODEL_ID);
    return model && filesPresentQuick(model, modelDir) ? { engine: 'sherpa-stream', model, modelDir } : null;
  };

  async function ensureClient(model, modelDir) {
    const key = `${model.id}|${model.kind}`;
    if (client && clientModelKey === key && client.isRunning() && client.readyInfo) return client;
    if (client) { const old = client; client = null; await old.dispose().catch(() => {}); }
    const c = new SpeechAsrClient({
      exePath, dllDir: engineDir, modelDir, kind: model.kind, threads: 2, enableEndpoint: false,
      logger: { warn: (...a) => logger.warn?.('[sherpa]', ...a) },
    });
    c.onEvent((ev) => {
      if (ev.event === 'partial' && ownerPartialCb) {
        try { ownerPartialCb(ev.text); } catch { }
      }
    });
    client = c;
    clientModelKey = key;
    try {
      await c.start();
    } catch (err) {
      if (client === c) { client = null; clientModelKey = ''; }
      throw err;
    }
    return c;
  }

  function enqueue(fn) {
    const next = chain.then(fn);
    chain = next.then(() => {}, () => {});
    return next;
  }

  function discardClient(c) {
    if (client !== c || !c) return;
    client = null;
    clientModelKey = '';
    void c.dispose().catch(() => {});
  }

  async function warmLiveClient(c) {
    if (c.liveWarmed) return;
    await c.begin();
    c.pushPcm(Buffer.alloc(16000));
    await c.end();
    c.liveWarmed = true;
  }

  return {
    engineDir,
    exePath,
    modelsRoot,
    settingsFile,
    catalog,
    getActive,
    getLiveModel,
    readSaved: () => safeJsonRead(settingsFile),
    writeSaved: (obj) => writeJsonAtomic(settingsFile, { ...safeJsonRead(settingsFile), ...(obj || {}) }),
    prewarm: () => {
      const a = getActive();
      if (a.engine === 'whisper' || !fs.existsSync(exePath)) return Promise.resolve(false);
      return enqueue(async () => {
        if (ownerSession) return false;
        const c = await ensureClient(a.model, a.modelDir);
        if (a.model.id === LIVE_ASR_MODEL_ID) await warmLiveClient(c);
        return true;
      }).catch(() => false);
    },
    prewarmLive: (a) => enqueue(async () => {
      if (ownerSession) throw Object.assign(new Error('语音识别正处理另一段录音'), { code: 'asr_busy' });
      const c = await ensureClient(a.model, a.modelDir);
      await warmLiveClient(c);
    }),
    beginStreamUtterance: (session, prerollPcm16k, onPartial) => enqueue(async () => {
      const a = session.activeAsr || getActive();
      if (a.engine !== 'sherpa-stream' || session.closed) return false;
      if (ownerSession && ownerSession !== session) {
        session._sherpaFailed = true;
        return false;
      }
      const c = await ensureClient(a.model, a.modelDir);
      try { await c.begin(session.isLive ? LIVE_ASR_COMMAND_MS : undefined); }
      catch (err) { discardClient(c); throw err; }
      if (session.closed) return false;
      session._sherpaFailed = false;
      ownerSession = session;
      ownerPartialCb = onPartial;
      if (prerollPcm16k && prerollPcm16k.length >= 2) c.pushPcm(prerollPcm16k);
      return true;
    }),
    pushStreamFrame: (session, pcm16k) => enqueue(async () => {
      if (ownerSession !== session || session._sherpaFailed || session.closed) return;
      if (client && client.isRunning()) client.pushPcm(pcm16k);
    }),
    endStreamUtterance: (session) => enqueue(async () => {
      try {
        if (ownerSession !== session || session._sherpaFailed || !client) return '';
        const c = client;
        let fin;
        try { fin = await c.end(session.isLive ? LIVE_ASR_COMMAND_MS : undefined); }
        catch (err) { discardClient(c); throw err; }
        return String(fin?.text || '');
      } catch { session._sherpaFailed = true; return ''; }
      finally {
        if (ownerSession === session) { ownerSession = null; ownerPartialCb = null; }
      }
    }),
    transcribeOfflinePcm16k: (session, pcm16k) => enqueue(async () => {
      try {
        if (ownerSession) return '';
        const a = getActive();
        if (a.engine !== 'sherpa-sensevoice' || session.closed) return '';
        const c = await ensureClient(a.model, a.modelDir);
        await c.begin();
        const step = 16 * 1024;
        for (let off = 0; off + 1 < pcm16k.length; off += step) c.pushPcm(pcm16k.subarray(off, Math.min(pcm16k.length, off + step)));
        const fin = await c.end();
        return String(fin?.text || '');
      } catch (err) {
        logger.warn?.('[sherpa] 离线复听失败回退 Whisper：' + (err?.message || err));
        return '';
      }
    }),
    releaseSession: (session) => {
      if (ownerSession === session) { ownerSession = null; ownerPartialCb = null; }
      session._sherpaFailed = true;
    },
    async dispose() {
      const c = client;
      client = null; clientModelKey = ''; ownerSession = null; ownerPartialCb = null;
      if (c) await c.dispose().catch(() => {});
    },
    stopSync: () => { client?.stopSync(); },
  };
}

function selfTestSherpaModel({ engineDir, modelDir, kind, timeoutMs = 30_000 }) {
  return new Promise((resolve) => {
    const exePath = path.join(engineDir, 'speech-asr.exe');
    if (!fs.existsSync(exePath)) return resolve({ ok: false, message: '语音引擎 speech-asr.exe 未随包安装' });
    const child = spawn(exePath, ['--self-test', '--dll-dir', engineDir, '--model-dir', modelDir, '--kind', kind], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => {
      try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { }
      finish({ ok: false, message: '模型自检超时' });
    }, timeoutMs);
    child.stdout.on('data', (d) => { out = (out + String(d)).slice(-16000); });
    child.stderr.on('data', (d) => { err = (err + String(d)).slice(-2000); });
    child.on('error', (e) => finish({ ok: false, message: e.message }));
    child.on('exit', (code) => {
      try {
        const last = JSON.parse(out.trim().split(/\r?\n/).pop());
        if (code === 0 && last.ok) finish({ ok: true, loadMs: last.loadMs, version: last.version });
        else finish({ ok: false, message: last.error || err || `自检退出 code=${code}` });
      } catch { finish({ ok: false, message: `自检输出无法解析 (code=${code})` }); }
    });
  });
}

module.exports = { createSherpaBridge, selfTestSherpaModel, modelMatchesEngine, filesPresentQuick, resolveActiveEngine };
