/**
 * composerDraft — 输入框草稿按会话存，切会话不串味、刷新不丢。
 *
 * 真机复现（2026-12-10）：
 *  - 在会话 A 里写半句没发出去，切到新建的会话 B，**草稿跟着过去了**——
 *    用户接着按发送，这句话就发进了另一个对话（私密会话里更是直接串门）。
 *  - 刷新页面草稿直接没了（`text` 只是组件 state）。
 *
 * 与 `contextBus` 的会话级快照同思路：键里带 sessionId，空文本等于删除。
 */

export const DRAFT_STORAGE_PREFIX = 'maxma.draft.';

/** 单个草稿最多存多少字符：localStorage 有配额，长文（贴日志）不该撑爆它。 */
export const MAX_DRAFT_CHARS = 20_000;

export function draftStorageKey(sessionId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${sessionId}`;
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
export function readDraft(sessionId: string | undefined, storage?: Storage | null): string {
  if (!sessionId) return '';
  const store = storageOrNull(storage);
  if (!store) return '';
  try {
    return store.getItem(draftStorageKey(sessionId)) ?? '';
  } catch {
    return '';
  }
}

/** 写草稿：空文本删键（别在 localStorage 里留一堆空串）。 */
export function writeDraft(sessionId: string | undefined, text: string, storage?: Storage | null): void {
  if (!sessionId) return;
  const store = storageOrNull(storage);
  if (!store) return;
  const key = draftStorageKey(sessionId);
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

export function clearDraft(sessionId: string | undefined, storage?: Storage | null): void {
  if (!sessionId) return;
  const store = storageOrNull(storage);
  if (!store) return;
  try {
    store.removeItem(draftStorageKey(sessionId));
  } catch {
    // ignore
  }
}