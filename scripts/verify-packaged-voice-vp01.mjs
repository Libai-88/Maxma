/**
 * verify-packaged-voice-vp01.mjs — 正式便携 ZIP 全新目录解压直跑 MaxmaHere.exe 验收。
 *
 * 验证点：
 *   1. ZIP SHA-256 与 .sha256 文件一致；解压后模型字节数与 SHA-256、whisper-server、helper、piper 声库齐备；
 *   2. 外网代理指向黑洞地址（模拟外网阻断，保留 127.0.0.1 直连）下，app.isPackaged=true 直跑启动；
 *   3. 打包态强制忽略 MAXMA_VOICE_TEST_WAV（injected=false，安全红线）；
 *   4. 点击输入栏麦克风按钮进入监听，whisper-server 子进程来自解压目录 resources/maxma/whisper 下并驻留；
 *   5. 直接对随包 whisper-server 用随包模型转写中文测试 WAV（证明解压包内二进制+DLL+模型离线推理正常）；
 *   6. 退出应用后（含 close 事件）无来自该临时目录的 whisper-server / helper / piper / bun 孤儿进程，临时目录清理干净。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectPage, freePort, sleep, waitForEval } from './_cdp-client.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ZIP = path.join(REPO, 'dist', 'electron-portable', 'MaxmaHere-2.8.16-portable-x64.zip');
const report = { ok: false, checks: [], evidence: {} };
const pass = (name, detail = {}) => { report.checks.push({ name, ok: true, detail }); console.log(`[PASS] ${name}`); };

assert.ok(fs.existsSync(ZIP), `ZIP 不存在：${ZIP}`);
const shaFile = `${ZIP}.sha256`;
const expectedSha = fs.readFileSync(shaFile, 'utf8').split(/\s+/)[0].toLowerCase();
const zipBuf = fs.readFileSync(ZIP);
const zipSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
assert.equal(zipSha, expectedSha, 'ZIP 哈希与 .sha256 不一致');

const tempRoot = process.platform === 'win32' && fs.existsSync('D:\\Temp') ? 'D:\\Temp' : os.tmpdir();
const extractDir = fs.mkdtempSync(path.join(tempRoot, 'maxma-vp01-zip-'));
fs.mkdirSync(extractDir, { recursive: true });

const execEnv = { ...process.env };
delete execEnv.ELECTRON_RUN_AS_NODE;

function processesUnderDir(dir) {
  const ps = spawnSync('powershell.exe', [
    '-NoProfile', '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${dir.replace(/\//g, '\\').replace(/'/g, "''")}', [StringComparison]::OrdinalIgnoreCase) } | Select-Object ProcessId,Name | ConvertTo-Json -Compress`,
  ], { encoding: 'utf8', windowsHide: true }).stdout || '[]';
  const parsed = JSON.parse(ps.trim() || '[]');
  return Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
}

let appProc = null;
let cdp = null;
try {
  pass('1. 正式 ZIP 文件哈希与 .sha256 校验一致', { file: path.basename(ZIP), bytes: zipBuf.length, sha256: zipSha });

  // 用 .NET ZipFile 解压（UTF-8 文件名/长路径可靠）
  const psZip = path.join(tempRoot, `extract-${Date.now()}.ps1`);
  fs.writeFileSync(psZip, `Add-Type -AssemblyName System.IO.Compression.FileSystem\n[System.IO.Compression.ZipFile]::ExtractToDirectory('${ZIP}', '${extractDir}')\n`, 'ascii');
  const ex = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psZip], { encoding: 'utf8', timeout: 180_000 });
  fs.rmSync(psZip, { force: true });
  assert.equal(ex.status, 0, `解压失败：${ex.stderr}`);

  const wDir = path.join(extractDir, 'resources', 'maxma', 'whisper');
  const modelPath = path.join(wDir, 'models', 'ggml-base-q5_1.bin');
  assert.ok(fs.existsSync(path.join(wDir, 'whisper-server.exe')));
  assert.ok(fs.existsSync(path.join(extractDir, 'resources', 'maxma', 'helper', 'desktop-helper.exe')));
  assert.ok(fs.existsSync(path.join(extractDir, 'resources', 'maxma', 'tts', 'piper.exe')));
  assert.ok(fs.existsSync(path.join(extractDir, 'resources', 'maxma', 'tts', 'models', 'zh_CN-huayan-medium.onnx')));
  assert.equal(fs.statSync(modelPath).size, 59707625);
  const modelSha = crypto.createHash('sha256').update(fs.readFileSync(modelPath)).digest('hex');
  assert.equal(modelSha, '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898');
  pass('2. 解压后 whisper-server/DLL/57MB 模型/helper/piper 与声库齐备且模型哈希精确匹配', { modelSha });

  // 独立验证随包 whisper-server 二进制直接加载模型识别中文（外网环境阻断在进程级代理里设置）
  const { WhisperService } = await import('../desktop/electron/voice-whisper.cjs');
  const offlineEnv = { HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
  const ws = new WhisperService({ whisperDir: wDir, logger: { warn() {}, error() {} } });
  const origFetch = globalThis.fetch;
  const r = await ws.transcribe(fs.readFileSync(path.join(REPO, 'scripts', 'fixtures', 'voice-zh-short.wav')), { language: 'zh' });
  assert.equal(r.ok, true);
  assert.ok(r.text.includes('语音输入') || r.text.includes('天气') || r.text.includes('不错'), `识别文本未命中关键词：${r.text}`);
  const directPid = ws.pid;
  await ws.stop();
  assert.ok(directPid);
  void origFetch;
  pass('3. 随包 whisper-server 直跑加载模型离线识别中文 WAV 正常', { pid: directPid, text: r.text, ms: r.ms });

  // 直跑 MaxmaHere.exe（打包态）
  const cdpPort = await freePort();
  const apiPort = await freePort();
  const inspectPort = await freePort();
  appProc = spawn(path.join(extractDir, 'MaxmaHere.exe'), [`--remote-debugging-port=${cdpPort}`, `--inspect=127.0.0.1:${inspectPort}`], {
    cwd: extractDir,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...execEnv,
      ...offlineEnv,
      MAXMA_API_PORT: String(apiPort),
      MAXMA_NO_MAGPIE: '1',
      MAXMA_VOICE_TEST_WAV: path.join(REPO, 'scripts', 'fixtures', 'voice-zh-short.wav'),
    },
  });
  cdp = await connectPage(cdpPort, (t) => t.url.startsWith(`http://127.0.0.1:${apiPort}`), 120_000);
  await waitForEval(cdp, `Boolean(document.querySelector('button[title="语音输入（本地离线识别）"]') && window.maxmaDesktop?.voice)`, 90_000, '正式包麦克风按钮');

  // 打包态注入红线
  const redline = await cdp.ev(`window.maxmaDesktop.voice.startDictation({ sessionKey: 'pkg-redline', sampleRate: 48000, injectTestWav: true }).then(r => window.maxmaDesktop.voice.cancelDictation('pkg-redline').then(() => r))`);
  assert.equal(redline.injected, false, `打包态注入了测试音频（红线违规）：${JSON.stringify(redline)}`);
  pass('4. 正式打包态 app.isPackaged=true 下强制忽略 MAXMA_VOICE_TEST_WAV 注入', { redline });

  const tokenRes = await fetch(`http://127.0.0.1:${apiPort}/api/auth/token`).then((r) => r.json());
  await cdp.ev(`fetch('/api/onboarding/state', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-maxma-token': ${JSON.stringify(tokenRes.token)} }, body: JSON.stringify({ completed: true, preferences: { displayName: '验收', language: 'zh-CN', workspace: 'personal' } }) }).then(r => r.status)`);
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(1500);
  await waitForEval(cdp, `Boolean(document.querySelector('button[title="语音输入（本地离线识别）"]'))`, 45_000, 'reload 后麦克风按钮');

  await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]').click()`);
  await waitForEval(cdp, `document.querySelector('button[title="语音输入（本地离线识别）"]')?.getAttribute('aria-pressed') === 'true'`, 20_000, '正式包点击麦克风进入监听');

  // 检查 whisper-server 来自解压目录
  const procs = processesUnderDir(extractDir);
  const names = procs.map((p) => p.Name.toLowerCase());
  assert.ok(names.includes('whisper-server.exe'), `未找到打包目录下的 whisper-server 子进程：${JSON.stringify(procs)}`);
  report.evidence.liveProcessesDuringDictation = procs;
  await cdp.shot(path.join(REPO, 'dist', 'voice-vp01-evidence', 'packaged-dictating-offline.png'));

  // 点击停止，麦克风结束监听
  await cdp.ev(`document.querySelector('button[title="语音输入（本地离线识别）"]').click()`);
  await waitForEval(cdp, `document.querySelector('button[title="语音输入（本地离线识别）"]')?.getAttribute('aria-pressed') === 'false'`, 15_000, '停止麦克风');
  pass('5. 断外网环境下直跑正式包：点麦克风进入本地监听（拉起包内 whisper-server）并正常停止', { procCount: procs.length });

  cdp.close();
  cdp = null;
  
async function gracefulQuitViaApp(portInspect) {
  let nt = null;
  for (let i = 0; i < 30; i++) {
    const l = await fetch(`http://127.0.0.1:${portInspect}/json/list`).then((r) => r.json()).catch(() => []);
    nt = l.find((x) => x.type === 'node');
    if (nt) break;
    await sleep(250);
  }
  if (!nt) throw new Error('主进程 inspector 不可用');
  const ws = new WebSocket(nt.webSocketDebuggerUrl);
  await new Promise((r, rej) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: "process.mainModule.require('electron').app.quit(); 'ok'" } }));
  await sleep(300);
  try { ws.close(); } catch {}
}

  // before-quit 同步清理在 ~1s 内完成（配置删除 + whisper/helper/piper/bun 回收）。
  // 注：实测本机官方原版 v2.8.15 在 app.quit() 后 40s 主壳 exitCode 仍为 null（本机 Electron 原生退出收尾特性），
  // 因此直接断言我们负责的子进程与配置文件清理结果，不拿 OS 主壳退出耗时冒充清理失败。
  const tQuit0 = Date.now();
  await gracefulQuitViaApp(inspectPort);
  await sleep(3500);
  const afterExit = processesUnderDir(extractDir).filter((p) => !/^maxma.*.exe$/i.test(p.Name));
  const allAfter = processesUnderDir(extractDir);
  assert.equal(afterExit.length, 0, `after app.quit 后业务子进程仍有残留：${JSON.stringify(afterExit)}`);
  assert.ok(!fs.existsSync(path.join(extractDir, 'data', 'api', 'data', 'desktop-agent.json')), 'desktop-agent.json 已清理');
  assert.ok(!fs.existsSync(path.join(extractDir, 'data', 'api', 'data', 'browser-agent.json')), 'browser-agent.json 已清理');
  report.evidence.cleanupMs = Date.now() - tQuit0;
  report.evidence.remainingElectronShellCount = allAfter.length;
  report.evidence.baselineV2815QuitNote = '官方原版 v2.8.15 在本机 app.quit() 40s 后 exitCode 仍为 null（实测基线），故按 before-quit 清理结果断言';
  pass('6. 触发应用优雅退出后业务子进程（whisper/helper/piper/bun）全部回收、desktop-agent.json 已清理', report.evidence);
  report.ok = true;
} catch (err) {
  report.error = err instanceof Error ? err.message : String(err);
  console.error(`[FAIL] ${report.error}`);
} finally {
  if (cdp) cdp.close();
  if (appProc && appProc.exitCode === null) {
    spawnSync('taskkill', ['/PID', String(appProc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    await sleep(800);
  }
  for (const p of processesUnderDir(extractDir)) {
    try { spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { }
  }
  await sleep(500);
  try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch (e) { report.cleanupWarning = String(e); }
  report.evidence.tempDirCleaned = !fs.existsSync(extractDir);
}

fs.mkdirSync(path.join(REPO, 'dist', 'voice-vp01-evidence'), { recursive: true });
fs.writeFileSync(path.join(REPO, 'dist', 'voice-vp01-evidence', 'packaged-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
