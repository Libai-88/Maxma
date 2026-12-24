/**
 * voice-local-intent.cjs — 高频简单语音指令本地意图匹配（0 LLM token、毫秒级路由）。
 *
 * 思路借鉴开源语音助手（Opensky MIT、Cortana/语音助手的 local intent fallback）：
 * 明确、单步、白名单内的本地命令（如「打开记事本」）直接本地执行并本地朗读确认；
 * 任何复合指令（「打开记事本并输入…」）、非白名单软件（cmd/powershell 等）一律返回 null，
 * 交回常规 Whisper → Agent（desktop_observe/desktop_act 原生 UIA 工具）链路处理。
 *
 * RT-01 同音容错：精确别名未命中时，用 pinyin-pro（MIT，预打包 vendor 单文件）把剩余词转无声调拼音，
 * 与白名单应用名词的预计算拼音序列**完全相等**才命中（「机式本」= ji shi ben =「记事本」）。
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

// 平翘舌差异（如「支」zhi 与「资」zi 不同音）等非纯同音的少量已知安全别名仍保留精确兜底
const APP_NOUN_ALIASES = new Map([
  ['记事簿', 'notepad'],
  ['支原管理器', 'explorer'],
]);
const PINYIN_NOUNS = [
  ['记事本', 'notepad'],
  ['计算器', 'calc'],
  ['浏览器', 'msedge'],
  ['微软浏览器', 'msedge'],
  ['资源管理器', 'explorer'],
  ['文件资源管理器', 'explorer'],
  ['文件夹', 'explorer'],
];
const LABEL_BY_KEY = new Map([
  ['notepad', '记事本'], ['calc', '计算器'], ['msedge', 'Edge 浏览器'], ['explorer', '文件资源管理器'],
]);
const PREFIX_RE = /^(?:帮我|请|麻烦你|麻烦|给我)?(?:打开一下|打开|启动|开启|开一下|开一个|开个|开)/;
const SUFFIX_RE = /(?:软件|程序|应用|一下)$/;
const FORBIDDEN_CONNECTOR_RE = /[并再和跟把]|然后/;

let cachedPinyinMod = null;
function defaultPinyin(text) {
  if (!cachedPinyinMod) cachedPinyinMod = require('./vendor/pinyin-pro.cjs');
  return cachedPinyinMod.pinyin(text, { toneType: 'none', type: 'array' });
}

/** 纯函数工厂：可注入 pinyinFn(text) => string[] 便于单测与替换实现。 */
function createLocalIntentMatcher({ pinyinFn = defaultPinyin } = {}) {
  const pinyinToKey = new Map();
  for (const [noun, key] of PINYIN_NOUNS) {
    try {
      const seq = pinyinFn(noun).join(' ');
      if (seq && !pinyinToKey.has(seq)) pinyinToKey.set(seq, key);
    } catch { /* 预计算失败跳过该词条 */ }
  }

  return function matchLocalVoiceCommand(text) {
    const n = normalizeForCompare(text);
    if (!n || n.length > 16) return null;
    const m = n.match(PREFIX_RE);
    if (!m) return null;
    let rest = n.slice(m[0].length);
    // 剥掉「帮我开（一个/个）记事本」中前缀后紧跟的量词，以及「软件/程序/应用/一下」尾缀
    rest = rest.replace(/^(?:一个|个)/, '').replace(SUFFIX_RE, '');
    if (!rest || FORBIDDEN_CONNECTOR_RE.test(rest)) return null;

    let key = OPEN_APP_LOCAL_MAP.get(rest)?.key || APP_NOUN_ALIASES.get(rest) || null;
    if (!key) {
      let seq = '';
      try { seq = pinyinFn(rest).join(' '); } catch { return null; }
      key = (seq && pinyinToKey.get(seq)) || null;
    }
    const resolved = key ? resolveOpenApp(key) : null;
    if (!resolved || !resolved.ok) return null;
    return { kind: 'open_app', appKey: key, label: LABEL_BY_KEY.get(key) || rest };
  };
}

const defaultMatcher = createLocalIntentMatcher();

function matchLocalVoiceCommand(text) {
  return defaultMatcher(text);
}

module.exports = { matchLocalVoiceCommand, createLocalIntentMatcher, OPEN_APP_LOCAL_MAP };
