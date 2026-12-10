/**
 * composerDraft — 输入框草稿按会话存，切会话不串味、刷新不丢。
 *
 * 真机复现（2026-12-10）：
 *  - 在会话 A 里写半句没发出去，切到新建的会话 B，**草稿跟着过去了**——
 *    用户接着按发送，这句话就发进了另一个对话（私密会话里更是直接串门）。
 *  - 刷新页面草稿直接没了（`text` 只是组件 state）。
 *
 * 与 `contextBus` 的会话级快照同思路：键里带 sessionId，空文本等于删除。
 *
 * 键里还带一个"窗口 id"（存 sessionStorage，刷新后仍在、关掉标签页即消失）：
 * 两个窗口打开同一个会话时，用同一个 key 会互相覆盖——真机复现：窗口 1 写
 * 「窗口1的草稿」，窗口 2 写「窗口2的草稿」后，窗口 1 切走再切回，
 * 输入框里的内容被换成了窗口 2 的（自己没发出去的字静默消失）。
 */

export const DRAFT_STORAGE_PREFIX = 'maxma.draft.';

/** sessionStorage 里的窗口 id 键：跟着标签页走，刷新不变。 */
const WINDOW_KEY_STORAGE = 'maxma.draft.window';

/** 单个草稿最多存多少字符：localStorage 有配额，长文（贴日志）不该撑爆它。 */
export const MAX_DRAFT_CHARS = 20_000;

/** 老版本（未分窗口）的键，只用于读取兼容，绝不写入。 */
export function legacyDraftStorageKey(sessionId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${sessionId}`;
}

/** 当前标签页的窗口 id；拿不到 sessionStorage 时退化成固定值（同旧行为）。 */
export function draftWindowKey(windowStore?: Storage | null): string {
  let store = windowStore ?? null;
  if (!store) {
    try {
      store = globalThis.sessionStorage ?? null;
    } catch {
      store = null;
    }
  }
  if (!store) return 'w0';
  try {
    const existing = store.getItem(WINDOW_KEY_STORAGE);
    if (existing) return existing;
    const created = globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 10) ?? `w${Date.now()}`;
    store.setItem(WINDOW_KEY_STORAGE, created);
    return created;
  } catch {
    return 'w0';
  }
}

export function draftStorageKey(sessionId: string, windowKey: string = draftWindowKey()): string {
  return `${DRAFT_STORAGE_PREFIX}${windowKey}.${sessionId}`;
}

function storageOrNull(storage: Storage | null | undefined): Storage | null {
  if (storage) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // 隐私模式/被策略禁用
    return null;
  }
}

/** 读该会话的草稿；没有（或读失败）返回空串。 */
export function readDraft(sessionId: string | undefined, storage?: Storage | null, windowKey?: string): string {
  if (!sessionId) return '';
  const store = storageOrNull(storage);
  if (!store) return '';
  try {
    const own = store.getItem(draftStorageKey(sessionId, windowKey ?? draftWindowKey())) ?? '';
    if (own) return own;
    // 兼容：升级前写的草稿在"未分窗口"的旧键里，读一次别让它丢。
    return store.getItem(legacyDraftStorageKey(sessionId)) ?? '';
  } catch {
    return '';
  }
}

/** 写草稿：空文本删键（别在 localStorage 里留一堆空串）。 */
export function writeDraft(sessionId: string | undefined, text: string, storage?: Storage | null, windowKey?: string): void {
  if (!sessionId) return;
  const store = storageOrNull(storage);
  if (!store) return;
  const key = draftStorageKey(sessionId, windowKey ?? draftWindowKey());
  try {
    if (!text) {
      store.removeItem(key);
      return;
    }
    store.setItem(key, text.length > MAX_DRAFT_CHARS ? text.slice(0, MAX_DRAFT_CHARS) : text);
  } catch {
    // 配额满/禁用：草稿丢了也不该打断输入
  }
}

export function clearDraft(sessionId: string | undefined, storage?: Storage | null, windowKey?: string): void {
  if (!sessionId) return;
  const store = storageOrNull(storage);
  if (!store) return;
  try {
    store.removeItem(draftStorageKey(sessionId, windowKey ?? draftWindowKey()));
  } catch {
    // ignore
  }
}