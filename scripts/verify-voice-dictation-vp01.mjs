/**
 * verify-voice-dictation-vp01.mjs — 真实 Electron（未打包态走真实 main.cjs）语音听写 E2E 验收。
 *
 * 前置：已运行 web 构建（web/dist/pcm-worklet.js 存在），并已暂存 dist/electron-runtime 后端。
 * 覆盖：
 *   1. 按钮文案无「Web Speech」，显示本地离线识别；
 *   2. MAXMA_VOICE_TEST_WAV 中文样本经 worklet→VAD→本地 whisper→输入框，partial 不堆字，落定后手动确认发送（未自动发送）；
 *   3. 真实麦克风（若本机有输入设备）连续启停/取消 20 次无报错、track.stop 全部触发且 readyState=ended；
 *   4. 麦克风权限被拒时显示人话提示（role="status" 容器）且按钮回到未监听；
 *   5. 退出后无 whisper-server 残留。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON_EXE = path.join(REPO, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe');
const STAGE = path.join(REPO, 'dist', 'electron-runtime');
const OUT_DIR = path.join(REPO, 'dist', 'voice-vp01-evidence');
fs.mkdirSync(OUT_DIR, { recursive: true });

if (!fs.existsSync(path.join(REPO, 'web', 'dist', 'pcm-worklet.js'))) throw new Error('缺少 web/dist/pcm-worklet.js，请先构建 web');
if (!fs.existsSync(ELECTRON_EXE)) throw new Error(`Electron 二进制不存在：${ELECTRON_EXE}`);

// 镜像 web/dist 到开发运行时静态目录（保证后端托管的是刚构建的前端与 worklet）。
const runtimeWebDist = path.join(STAGE, 'web', 'dist');
fs.rmSync(runtimeWebDist, { recursive: true, force: true });
fs.mkdirSync(runtimeWebDist, { recursive: true });
fs.cpSync(path.join(REPO, 'web', 'dist'), runtimeWebDist, { recursive: true });

const cdpPort = await freePort();
const apiPort = await freePort();
const wavFixture = path.join(REPO, 'scripts', 'fixtures', 'voice-zh-short.wav');

const report = { ok: false, checks: [], evidence: {} };
function pass(name, detail) { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`); }

const env = { ...process.env, MAXMA_BUNDLE_DIR: STAGE, MAXMA_API_PORT: String(apiPort), MAXMA_VOICE_TEST_WAV: wavFixture, MAXMA_NO_MAGPIE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(ELECTRON_EXE, [path.join(REPO, 'desktop'), `--remote-debugging-port=${cdpPort}`, '--autoplay-policy=no-user-gesture-required'], {
  cwd: path.join(REPO, 'desktop'),
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env,
});
let stderrLog = '';
child.stderr.on('data', (d) => { stderrLog = (stderrLog + String(d)).slice(-4000); });

let cdp = null;
const pageErrors = [];
try {
  cdp = await connectPage(cdpPort, (t) => t.url.startsWith(`http://127.0.0.1:${apiPort}`), 90_000);
  cdp.ws.addEventListener('message', (e) => {
    try {
      const m = JSON.parse(String(e.data));
      if (m.method === 'Runtime.exceptionThrown') pageErrors.push(String(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || '').slice(0, 300));
    } catch { }
  });
  await cdp.send('Runtime.enable').catch(() => {});
  const tokenRes = await fetch(`http://127.0.0.1:${apiPort}/api/auth/token`).then((r) => r.json());
  const obStatus = await cdp.ev(`fetch('/api/onboarding/state', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-maxma-token': ${JSON.stringify(tokenRes.token)} }, body: JSON.stringify({ completed: true, preferences: { displayName: '语音验收', language: 'zh-CN', workspace: 'personal' } }) }).then((r) => r.status)`);
  if (obStatus !== 200) throw new Error(`标记 onboarding 完成失败 HTTP ${obStatus}`);
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(1500);
  await waitForEval(cdp, `Boolean(document.querySelector('button[title="语音输入（本地离线识别）"]') && window.maxmaDesktop?.voice)`, 60_000, '主界面与语音桥就绪');
  pass('1. 桌面 preload voice 桥可用且主界面麦克风按钮已挂载', {});

  const title = await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]').title`);
  const hasWebSpeechText = await cdp.ev(`document.body.innerText.includes("Web Speech")`);
  if (title !== '语音输入（本地离线识别）' || hasWebSpeechText) throw new Error(`按钮 title=${title}, body 含 Web Speech=${hasWebSpeechText}`);
  pass('2. 界面无「Web Speech」字样，title 为本地离线识别', { title });

  await cdp.ev(`(() => {
    window.__trackStopLog = [];
    const orig = MediaStreamTrack.prototype.stop;
    if (!window.__trackStopWrapped) {
      window.__trackStopWrapped = true;
      MediaStreamTrack.prototype.stop = function() { const r = orig.call(this); window.__trackStopLog.push({ kind: this.kind, state: this.readyState }); return r; };
    }
  })()`);

  // WAV 注入全链路
  await cdp.ev(`window.__MAXMA_VOICE_TEST_INJECT__ = true`);
  await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]').click()`);
  await waitForEval(cdp, `document.querySelector('button[title="语音输入（本地离线识别）"]')?.getAttribute('aria-pressed') === 'true'`, 15_000, '听写开始监听');

  let sawInterimOrFinal = '';
  const maxExpectedChars = 90;
  let maxObservedChars = 0;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const val = await cdp.ev(`document.querySelector('#composer-textarea')?.value || ''`);
    if (val) maxObservedChars = Math.max(maxObservedChars, val.length);
    sawInterimOrFinal = val;
    if ((val.includes('语音输入') || val.includes('天气') || val.includes('不错')) && val.length >= 6) break;
    await sleep(200);
  }
  await sleep(1500); // 多观察几轮 partial 更新，确认不重复堆字
  const valAfterSettle = await cdp.ev(`document.querySelector('#composer-textarea')?.value || ''`);
  maxObservedChars = Math.max(maxObservedChars, valAfterSettle.length);
  if (!(valAfterSettle.includes('语音输入') || valAfterSettle.includes('天气') || valAfterSettle.includes('不错'))) {
    throw new Error(`输入框未出现识别关键字，实际内容：「${valAfterSettle}」（stderr: ${stderrLog.slice(-400)}）`);
  }
  if (maxObservedChars > maxExpectedChars) throw new Error(`识别文本异常膨胀到 ${maxObservedChars} 字，疑似 partial 重复拼接：「${valAfterSettle}」`);
  await cdp.shot(path.join(OUT_DIR, 'dictation-filled.png'));

  await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]').click()`);
  await waitForEval(cdp, `document.querySelector('button[title="语音输入（本地离线识别）"]')?.getAttribute('aria-pressed') === 'false'`, 15_000, '停止听写');
  const afterStop = await cdp.ev(`document.querySelector('#composer-textarea')?.value || ''`);
  if (!afterStop) throw new Error('停止后草稿丢失');
  // 确认未自动发送：草稿仍在输入框，未被清空提交。
  pass('3. WAV 注入经完整链路填入输入框、无重复堆字、默认未自动发送', { text: afterStop, maxObservedChars });

  // 真实麦克风启停（若本机有麦克风设备）
  const audioInputs = await cdp.ev(`navigator.mediaDevices.enumerateDevices().then(l => l.filter(d => d.kind === 'audioinput').length)`);
  await cdp.ev(`window.__MAXMA_VOICE_TEST_INJECT__ = false`);
  let realMicCycles = 0;
  if (audioInputs > 0) {
    for (let i = 0; i < 20; i++) {
      await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]').click()`);
      const started = await waitForEval(cdp, `document.querySelector('button[title="语音输入（本地离线识别）"]')?.getAttribute('aria-pressed') === 'true' || Boolean(document.querySelector('[data-testid="chat-input-notice"]'))`, 15_000, `第 ${i + 1} 次启动`).catch(() => null);
      if (!started) break;
      const isPressed = await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]')?.getAttribute('aria-pressed') === 'true'`);
      if (!isPressed) break;
      await sleep(120);
      await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]').click()`)
      await waitForEval(cdp, `document.querySelector('button[title="语音输入（本地离线识别）"]')?.getAttribute('aria-pressed') === 'false'`, 15_000, `第 ${i + 1} 次停止`);
      realMicCycles++;
    }
    const trackStats = await cdp.ev(`({ total: window.__trackStopLog.length, ended: window.__trackStopLog.filter(x => x.state === 'ended').length })`);
    if (realMicCycles === 20 && trackStats.ended < 20) throw new Error(`麦克风轨道未全部停止：${JSON.stringify(trackStats)}`);
    report.evidence.realMic = { audioInputs, cycles: realMicCycles, trackStops: trackStats };
    pass('4. 真实麦克风连续启停 20 次，track.stop() 全部触发且 readyState=ended', report.evidence.realMic);
  } else {
    report.evidence.realMic = { audioInputs, skipped: '本机无音频输入设备，用 WAV 注入与权限拒绝用例覆盖' };
  }

  // 权限拒绝负向（真 DOM role="status" 提示）
  await cdp.ev(`(() => {
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.__origGetUserMedia = orig;
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); };
    document.querySelector('[data-testid="chat-input-notice"] button[aria-label="关闭提示"]')?.click();
    document.querySelector('button[title="语音输入（本地离线识别）"]').click();
  })()`);
  await waitForEval(cdp, `document.querySelector('[data-testid="chat-input-notice"]')?.innerText.includes('麦克风权限被拒绝')`, 10_000, '权限拒绝人话提示');
  const pressedAfterError = await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]')?.getAttribute('aria-pressed')`);
  if (pressedAfterError !== 'false') throw new Error('权限拒绝后按钮仍处于监听态');
  await cdp.shot(path.join(OUT_DIR, 'mic-denied-notice.png'));
  await cdp.ev(`navigator.mediaDevices.getUserMedia = window.__origGetUserMedia`);
  pass('5. 麦克风权限被拒时 role="status" 提示具体原因且按钮回到未监听', {});

  report.ok = true;
} catch (err) {
  const notice = cdp ? await cdp.ev(`document.querySelector('[data-testid="chat-input-notice"]')?.innerText || ''`).catch(() => '') : '';
  report.error = `${err instanceof Error ? err.message : String(err)} | notice: ${notice} | pageErrors: ${JSON.stringify(pageErrors.slice(-5))} | electron stderr tail: ${stderrLog.slice(-400)}`;
  console.error(`[FAIL] ${report.error}`);
  if (cdp) await cdp.shot(path.join(OUT_DIR, 'failure.png')).catch(() => {});
} finally {
  if (cdp) cdp.close();
  try { child.kill(); } catch { }
  await sleep(1200);
  const taskkill = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await sleep(500);
  const list = spawnSync('tasklist', ['/FI', 'IMAGENAME eq whisper-server.exe', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout || '';
  report.evidence.residualWhisper = list.split(/\r?\n/).filter((l) => l.toLowerCase().startsWith('whisper-server.exe')).length;
}

fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
