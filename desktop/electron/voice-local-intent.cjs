/**
 * voice-local-intent.cjs — 高频简单语音指令本地意图匹配（0 LLM token、毫秒级路由）。
 *
 * 思路借鉴开源语音助手（Opensky MIT、Cortana/语音助手的 local intent fallback）：
 * 明确、单步、白名单内的本地命令（如「打开记事本」）直接本地执行并本地朗读确认；
 * 任何复合指令（「打开记事本并输入…」）、非白名单软件（cmd/powershell 等）一律返回 null，
 * 交回常规 Whisper → Agent（desktop_observe/desktop_act 原生 UIA 工具）链路处理。
 */
'use strict';

const { normalizeForCompare } = require('./voice-live-session.cjs');
const { resolveOpenApp } = require('./desktop-policy.cjs');

// 仅白名单内置安全应用；映射值走 desktop-policy 的 resolveOpenApp 单源解析，不拼接任何路径或参数
const OPEN_APP_LOCAL_MAP = new Map([
  ['记事本', { key: 'notepad', label: '记事本' }],
  ['notepad', { key: 'notepad', label: '记事本' }],
  ['计算器', { key: 'calc', label: '计算器' }],
  ['calc', { key: 'calc', label: '计算器' }],
  ['calculator', { key: 'calc', label: '计算器' }],
  ['浏览器', { key: 'msedge', label: 'Edge 浏览器' }],
  ['edge', { key: 'msedge', label: 'Edge 浏览器' }],
  ['微软浏览器', { key: 'msedge', label: 'Edge 浏览器' }],
  ['microsoftedge', { key: 'msedge', label: 'Edge 浏览器' }],
  ['资源管理器', { key: 'explorer', label: '文件资源管理器' }],
  ['文件资源管理器', { key: 'explorer', label: '文件资源管理器' }],
  ['文件夹', { key: 'explorer', label: '文件资源管理器' }],
  ['explorer', { key: 'explorer', label: '文件资源管理器' }],
]);

const PREFIX_RE = /^(?:帮我|请|麻烦你|麻烦|给我)?(?:打开一下|打开|启动|开启|开一下|开)/;
// 实测 base-q5_1 对短应用名的常见同音误识别名（只挂在特定白名单应用名下，绝不模糊扩散到其它词）
const APP_NOUN_ALIASES = new Map([
  ['记事本', 'notepad'], ['机式本', 'notepad'], ['记式本', 'notepad'], ['计事本', 'notepad'], ['记事簿', 'notepad'],
  ['计算器', 'calc'],
  ['资源管理器', 'explorer'], ['支原管理器', 'explorer'], ['资原管理器', 'explorer'],
  ['浏览器', 'msedge'],
]);
const LABEL_BY_KEY = new Map([
  ['notepad', '记事本'], ['calc', '计算器'], ['msedge', 'Edge 浏览器'], ['explorer', '文件资源管理器'],
]);
const SUFFIX_RE = /(?:软件|程序|应用)$/;

/** 返回 { kind:'open_app', appKey, label } 或 null（不匹配任何复合或非白名单命令）。 */
function matchLocalVoiceCommand(text) {
  const n = normalizeForCompare(text);
  if (!n || n.length > 18) return null;
  const m = n.match(PREFIX_RE);
  if (!m) return null;
  let rest = n.slice(m[0].length).replace(SUFFIX_RE, '');
  if (!rest) return null;
  const key = OPEN_APP_LOCAL_MAP.get(rest)?.key || APP_NOUN_ALIASES.get(rest) || null;
  const hit = key ? { key, label: LABEL_BY_KEY.get(key) || rest } : null;
  if (!hit) return null;
  // 双保险：key 必须能通过统一 open_app 白名单解析
  const resolved = resolveOpenApp(hit.key);
  if (!resolved.ok) return null;
  return { kind: 'open_app', appKey: hit.key, label: hit.label };
}

module.exports = { matchLocalVoiceCommand, OPEN_APP_LOCAL_MAP };
