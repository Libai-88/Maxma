#!/usr/bin/env node
/**
 * som-pilot.mjs — SoM（控件编号）小样本对照实验：同一模型、同一批真实窗口控件表、同一批中文语音指令，
 * 唯一变量是「控件引用写法」：
 *   hex : 现状回退格式，首列为 16 位十六进制 id（a604db8dccb643dd|button|最大化|1534,173）
 *   num : SoM 格式，首列为全局递增编号（13|button|最大化|1534,173）
 * 两套格式喂完全相同的控件子集（以 hex 表在 2320 字真实预算内能放下的行为准），system 用语音车道真实提示词，
 * 要求模型只输出 JSON {"targetId":"..."}。统计：选对率 / 抄错引用（返回不在表里的串）/ 选错控件 / 真实 prompt_tokens / 延迟。
 *
 * 用法：node scripts/som-pilot.mjs [--model auto/deepseek-v4.1-flash] [--runs 3] [--base http://127.0.0.1:3425/v1]
 *        [--fixtures dist/som-pilot/fixtures] [--tasks scripts/som-pilot-tasks.json] [--out dist/som-pilot/report.json]
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; };
const MODEL = arg('--model', 'auto/deepseek-v4.1-flash');
const RUNS = Math.max(1, Number(arg('--runs', '3')));
const BASE = arg('--base', 'http://127.0.0.1:3425/v1').replace(/\/$/, '');
const fixturesDir = path.resolve(repoRoot, arg('--fixtures', path.join('dist', 'som-pilot', 'fixtures')));
const tasksFile = path.resolve(repoRoot, arg('--tasks', path.join('scripts', 'som-pilot-tasks.json')));
const outFile = path.resolve(repoRoot, arg('--out', path.join('dist', 'som-pilot', 'report.json')));
const MAX_TOKENS = Math.max(64, Number(arg('--max-tokens', '512')));
const BUDGET = 2320; // 与 bun-sidecar/src/tools/desktop.ts 的 compactControlTable 预算一致
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readKey() {
  const y = fs.readFileSync(path.join(repoRoot, 'api', 'data', 'providers.yaml'), 'utf8');
  const i = y.indexOf('magpie');
  const seg = y.slice(Math.max(0, i - 100), i + 700);
  const m = seg.match(/api_key:\s*([^\s,}]+)/);
  if (!m) throw new Error('providers.yaml 里没找到 magpie 的 api_key');
  return m[1];
}

function loadSystemPrompt() {
  try {
    const localBun = path.join(repoRoot, 'bun-sidecar', 'bun.exe');
    const bunBin = fs.existsSync(localBun) ? localBun : 'bun';
    const raw = execFileSync(bunBin, ['-e', `import { DESKTOP_VOICE_SYSTEM_PROMPT } from './bun-sidecar/src/kernel/persona-prompt.ts'; console.log(JSON.stringify(DESKTOP_VOICE_SYSTEM_PROMPT))`], { cwd: repoRoot, encoding: 'utf8', timeout: 20000, env: { ...process.env, PATH: 'D:\\NodeGlobal;D:\\NodeJS;' + (process.env.PATH || '') } });
    const lines = raw.trim().split(/\r?\n/);
    return JSON.parse(lines[lines.length - 1]);
  } catch (e) {
    throw new Error('读取真实语音提示词失败（bun 是否在 PATH）：' + String(e?.message || e));
  }
}

const clampName = (s) => String(s || '').replace(/[|\r\n]/g, ' ').slice(0, 44);
const coords = (c) => `${Math.round(Number(c.centerX) || 0)},${Math.round(Number(c.centerY) || 0)}`;

/** 与 compactControlTable 同样的预算裁剪；hex 与 num 都先按 hex 形式算行数，保证两套表放的是同一批控件。 */
function selectRows(fixture) {
  const headerHexLen = 150; // 估算头部长度，留足余量
  const rows = [];
  let used = headerHexLen;
  for (const c of fixture.controls) {
    const line = `${c.id}|${c.role}|${clampName(c.name)}|${coords(c)}`;
    if (used + line.length + 1 > BUDGET - 30) break;
    rows.push(c); used += line.length + 1;
  }
  return rows;
}

function buildTable(fixture, rows, format) {
  const title = String(fixture.window?.title || '').replace(/[\r\n]/g, ' ').slice(0, 36);
  const proc = fixture.key === 'explorer' ? 'explorer' : fixture.key === 'settings' ? 'SystemSettings' : fixture.key;
  const head = (refCol) => `hwnd=${fixture.window?.hwnd || 0} proc=${proc} title=${title} epoch=e1 truncated=${String(fixture.controls.length > rows.length)} (格式 ${refCol}|role|name|centerXY 物理像素；targetId 填首列${refCol === '编号' ? '编号' : 'id'}；优先 invoke 原生触发，勿为确认按钮反复截图)`;
  const lines = rows.map((c) => format === 'hex'
    ? `${c.id}|${c.role}|${clampName(c.name)}|${coords(c)}`
    : `${c.n}|${c.role}|${clampName(c.name)}|${coords(c)}`);
  return `${head(format === 'hex' ? 'id' : '编号')}\n${lines.join('\n')}`;
}

function evalAnswer(format, rawTarget, rows) {
  const raw = String(rawTarget ?? '').trim().replace(/^#/, '').replace(/^["'`]+|["'`]+$/g, '');
  if (!raw) return { verdict: 'invalid', ref: raw, reason: 'empty' };
  if (format === 'hex') {
    const hit = rows.find((c) => String(c.id).toLowerCase() === raw.toLowerCase());
    return hit ? { verdict: 'resolved', ref: raw, n: hit.n, role: hit.role, name: hit.name } : { verdict: 'invalid', ref: raw, reason: 'not_in_table' };
  }
  if (!/^\d+$/.test(raw)) return { verdict: 'invalid', ref: raw, reason: 'not_a_number' };
  const hit = rows.find((c) => Number(c.n) === Number(raw));
  return hit ? { verdict: 'resolved', ref: raw, n: hit.n, role: hit.role, name: hit.name } : { verdict: 'invalid', ref: raw, reason: 'not_in_table' };
}

function parseTargetId(content) {
  if (!content) return { targetId: null, raw: '' };
  let text = String(content).trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/m, '').trim();
  try { const j = JSON.parse(text); if (j && typeof j.targetId !== 'undefined') return { targetId: String(j.targetId), raw: text.slice(0, 120) }; } catch { /* fallthrough */ }
  const m = text.match(/"targetId"\s*:\s*"?([^",}\s]+)"?/i) || text.match(/targetId\s*[:=：]\s*"?([^",}\s]+)"?/i);
  return { targetId: m ? m[1] : null, raw: text.slice(0, 120) };
}

async function callModel(key, messages, opts = {}) {
  const t0 = Date.now();
  async function once(useJsonMode) {
    const body = { model: MODEL, messages, temperature: 0.6, max_tokens: MAX_TOKENS };
    if (useJsonMode) body.response_format = { type: 'json_object' };
    try {
      const res = await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(opts.timeoutMs || 90000) });
      const txt = await res.text();
      let json = null; try { json = JSON.parse(txt); } catch { /* ignore */ }
      return { status: res.status, json, txt, netError: null };
    } catch (e) {
      return { status: 0, json: null, txt: '', netError: String(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? `timeout ${opts.timeoutMs || 90000}ms` : (e?.message || e)) };
    }
  }
  let r = await once(true);
  if (r.netError) r = await once(true); // 超时/断连重试一次
  if (r.status >= 400 && /response_format|json_object|Unrecognized|invalid/i.test(r.txt)) r = await once(false);
  const latencyMs = Date.now() - t0;
  if (r.netError) return { ok: false, error: r.netError, latencyMs };
  if (r.status >= 400 || !r.json) return { ok: false, error: `HTTP ${r.status}: ${String(r.txt).slice(0, 200)}`, latencyMs };
  const ch = r.json?.choices?.[0]?.message?.content;
  const content = Array.isArray(ch) ? ch.map((p) => p?.text || '').join('') : String(ch ?? '');
  const usage = r.json?.usage || {};
  return { ok: true, content, promptTokens: Number(usage.prompt_tokens || 0), completionTokens: Number(usage.completion_tokens || 0), reasoningTokens: Number(usage.completion_tokens_details?.reasoning_tokens || 0), latencyMs };
}

async function pool(items, limit, worker) {
  const out = new Array(items.length); let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) { const i = idx++; out[i] = await worker(items[i], i); }
  });
  await Promise.all(runners);
  return out;
}

async function main() {
  const key = readKey();
  const basePrompt = loadSystemPrompt();
  const system = `${basePrompt}\n（本轮是「选控件」评测：不要调用工具、不要解释，只输出一个 JSON 对象 {"targetId":"<首列控件引用>"}，表示你准备用 desktop_act 操作它。）`;
  const { tasks } = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
  const fixtures = {};
  for (const f of fs.readdirSync(fixturesDir)) { if (!f.endsWith('.json')) continue; const j = JSON.parse(fs.readFileSync(path.join(fixturesDir, f), 'utf8')); fixtures[j.key] = j; }
  const rowsBy = {}; for (const k of Object.keys(fixtures)) rowsBy[k] = selectRows(fixtures[k]);

  const jobs = [];
  for (const t of tasks) {
    const fixture = fixtures[t.fixture]; if (!fixture) throw new Error('缺 fixture: ' + t.fixture);
    const rows = rowsBy[t.fixture];
    const expectRow = rows.find((c) => Number(c.n) === Number(t.expect.n));
    if (!expectRow) throw new Error(`题目 ${t.id} 的目标控件（n=${t.expect.n}）不在两套格式共用的控件子集里（表被截断了），请换题或调预算`);
    for (const format of ['hex', 'num']) {
      for (let run = 0; run < RUNS; run++) jobs.push({ t, fixture, rows, format, run });
    }
  }

  const results = await pool(jobs, 3, async (job) => {
    const { t, fixture, rows, format, run } = job;
    const table = buildTable(fixture, rows, format);
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: `窗口：${fixture.window?.title || ''}\n控件表：\n${table}\n\n用户指令：${t.instruction}` },
    ];
    const r = await callModel(key, messages);
    const base = { taskId: t.id, fixture: t.fixture, format, run, tableChars: table.length, expectN: t.expect.n, expectName: t.expect.name, latencyMs: r.latencyMs };
    if (!r.ok) return { ...base, outcome: 'error', error: r.error };
    const parsed = parseTargetId(r.content);
    const ev = evalAnswer(format, parsed.targetId, rows);
    let outcome, resolved = null;
    if (ev.verdict === 'invalid') outcome = 'invalid';
    else if (Number(ev.n) === Number(t.expect.n)) outcome = 'correct';
    else outcome = 'wrong';
    if (ev.verdict === 'resolved') resolved = { n: ev.n, role: ev.role, name: ev.name };
    return { ...base, outcome, rawTarget: parsed.targetId, resolved, invalidReason: ev.reason, promptTokens: r.promptTokens, completionTokens: r.completionTokens, reasoningTokens: r.reasoningTokens, content: String(r.content).slice(0, 120) };
  });

  const summary = {};
  for (const format of ['hex', 'num']) {
    const rs = results.filter((x) => x.format === format);
    const cnt = (o) => rs.filter((x) => x.outcome === o).length;
    const pts = rs.map((x) => x.promptTokens).filter((x) => x > 0);
    const lats = rs.map((x) => x.latencyMs).filter((x) => x > 0).sort((a, b) => a - b);
    const rts = rs.map((x) => Number(x.reasoningTokens || 0));
    const nonEmpty = rs.filter((x) => x.outcome !== 'error');
    const emptyCnt = rs.filter((x) => x.invalidReason === 'empty').length;
    summary[format] = {
      model: MODEL, runs: RUNS, tasks: tasks.length, calls: rs.length,
      correct: cnt('correct'), wrong: cnt('wrong'), invalid: cnt('invalid'), error: cnt('error'),
      accuracy: rs.length ? +(cnt('correct') / rs.length).toFixed(3) : 0,
      answerable: nonEmpty.length - emptyCnt,
      emptyAnswer: emptyCnt,
      decided: cnt('correct') + cnt('wrong'),
      accuracyDecided: (cnt('correct') + cnt('wrong')) ? +(cnt('correct') / (cnt('correct') + cnt('wrong'))).toFixed(3) : 0,
      meanReasoningTokens: rts.some((x) => x > 0) ? Math.round(rts.reduce((a, b) => a + b, 0) / rs.length) : null,
      validRate: rs.length ? +((cnt('correct') + cnt('wrong')) / rs.length).toFixed(3) : 0,
      meanPromptTokens: pts.length ? Math.round(pts.reduce((a, b) => a + b, 0) / pts.length) : null,
      meanTableChars: Math.round(rs.reduce((a, b) => a + b.tableChars, 0) / rs.length),
      p50LatencyMs: lats.length ? lats[Math.floor(lats.length / 2)] : null,
      errors: rs.filter((x) => x.outcome !== 'correct').map((x) => ({ taskId: x.taskId, run: x.run, outcome: x.outcome, rawTarget: x.rawTarget, resolved: x.resolved, invalidReason: x.invalidReason, error: x.error })),
    };
  }

  const report = { startedAt: new Date().toISOString(), model: MODEL, runs: RUNS, base: BASE, systemPromptChars: system.length, fixtures: Object.fromEntries(Object.keys(fixtures).map((k) => [k, { title: fixtures[k].window?.title, total: fixtures[k].controls.length, usedRows: rowsBy[k].length }])), summary, results };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

  console.log(`[som-pilot] model=${MODEL} runs=${RUNS} tasks=${tasks.length} systemChars=${system.length}`);
  console.log(`[som-pilot] fixtures=${JSON.stringify(report.fixtures)}`);
  for (const format of ['hex', 'num']) {
    const s = summary[format];
    console.log(`[som-pilot] ${format.padEnd(3)} correct=${s.correct}/${s.calls} (${(s.accuracy * 100).toFixed(1)}%) wrong=${s.wrong} invalid=${s.invalid} error=${s.error} validRate=${(s.validRate * 100).toFixed(1)}% promptTokens≈${s.meanPromptTokens} tableChars≈${s.meanTableChars} p50=${s.p50LatencyMs}ms`);
  }
  // 逐题对比
  const byTask = {};
  for (const x of results) { (byTask[x.taskId] ||= { hex: [], num: [] })[x.format].push(x); }
  for (const t of tasks) {
    const b = byTask[t.id];
    const tag = (arr) => arr.map((x) => x.outcome === 'correct' ? '✓' : x.outcome === 'wrong' ? `✗(${x.resolved?.name || x.rawTarget})` : x.outcome === 'invalid' ? `抄错(${x.rawTarget || '空'})` : 'ERR').join(' ');
    console.log(`  ${t.id.padEnd(11)} ${String(t.instruction).padEnd(24)} | hex: ${tag(b.hex)} | num: ${tag(b.num)}`);
  }
  const bad = Object.entries(byTask).flatMap(([id, b]) => ['hex', 'num'].flatMap((f) => b[f].filter((x) => x.outcome !== 'correct').map((x) => ({ taskId: id, format: f, ...x }))));
  if (bad.length) { console.log('[som-pilot] 错例明细：'); for (const x of bad.slice(0, 30)) console.log('   ', JSON.stringify({ taskId: x.taskId, format: x.format, run: x.run, outcome: x.outcome, rawTarget: x.rawTarget, resolved: x.resolved, invalidReason: x.invalidReason, error: x.error, content: x.content })); }
  console.log('[som-pilot] report=' + outFile);
  process.exit(0);
}
main().catch((e) => { console.error('[som-pilot] FATAL', e?.stack || e); process.exit(1); });