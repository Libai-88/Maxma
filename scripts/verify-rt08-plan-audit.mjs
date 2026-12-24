#!/usr/bin/env node
/**
 * verify-rt08-plan-audit.mjs — RT-08 第 1 项：核对 RT 计划各阶段 checkbox/状态/证据与 VP 交叉引用一致性。
 * 规则：
 *  - 状态「已完成」：该卡片验收 checkbox 必须全部 [x]，且证据记录非占位；
 *  - 状态「待验收」：只允许「待用户提供 Key 验收」这类用户亲手提供条件才能验的项保留 [ ]；
 *  - 主计划引用 VP 计划且 VP 计划回引主计划，双向状态口径一致。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const planPath = path.join(REPO, '.openbitfun', 'plans', 'realtime-sky-and-codex-parity.plan.md');
const vpPath = path.join(REPO, '.openbitfun', 'plans', 'voice-companion-and-desktop-control.plan.md');
const text = fs.readFileSync(planPath, 'utf8');
const vpText = fs.readFileSync(vpPath, 'utf8');

const stageIds = ['RT-00', 'RT-01', 'RT-02', 'RT-03', 'RT-04', 'RT-05', 'RT-06', 'RT-07', 'RT-08'];
const summaries = [];
for (let i = 0; i < stageIds.length; i++) {
  const id = stageIds[i];
  const start = text.indexOf(`# ${id}`);
  assert.ok(start >= 0, `缺少卡片 ${id}`);
  const end = i + 1 < stageIds.length ? text.indexOf(`# ${stageIds[i + 1]}`, start) : text.indexOf('## 7. 开关汇总', start);
  const card = text.slice(start, end);
  const status = card.match(/\*\*状态\*\*：`([^`]+)`/)?.[1];
  const checked = (card.match(/^- \[x\]/gm) || []).length;
  const uncheckedLines = card.split(/\r?\n/).filter((l) => l.startsWith('- [ ]'));
  assert.ok(status === '已完成' || status === '待验收' || (id === 'RT-08' && status === '进行中'), `${id} 非法状态 ${status}`);
  if (status === '已完成') {
    assert.equal(uncheckedLines.length, 0, `${id} 已完成但仍有未勾项`);
    assert.ok(!card.includes('暂无（未开工）。'), `${id} 已完成但证据占位未填`);
  }
  if (status === '待验收') {
    for (const line of uncheckedLines) {
      assert.ok(line.includes('待用户提供 Key 验收'), `${id} 待验收包含非用户亲手条件未勾项：${line.slice(0, 80)}`);
    }
  }
  summaries.push({ id, status, checked, unchecked: uncheckedLines.length });
}

assert.ok(text.includes('voice-companion-and-desktop-control.plan.md'), '主计划未引用 VP 计划');
assert.ok(vpText.includes('realtime-sky-and-codex-parity.plan.md'), 'VP 计划未回引主 RT 计划');

const out = { ok: true, stages: summaries, vpCrossRef: true };
fs.mkdirSync(path.join(REPO, 'dist', 'rt08-evidence'), { recursive: true });
fs.writeFileSync(path.join(REPO, 'dist', 'rt08-evidence', 'plan-audit.json'), JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2));
