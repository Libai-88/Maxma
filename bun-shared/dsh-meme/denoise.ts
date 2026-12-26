/**
 * L1 关键词去噪：全库/包内高频词清洗 + 同 (pack, tag) 组内模板噪音清洗。
 *
 * 来源：https://github.com/yyh-001/dsh-meme v0.2.1 `src/server/search/denoise.js`（MIT）
 * 上游版权：Copyright (c) 2026 Selfloom contributors，MIT License。
 * Maxma 适配：转为严格 TypeScript（不改算法阈值与保留规则）。
 */

export interface DenoiseRow {
  packId?: string;
  pack?: string;
  tag?: string;
  caption?: string;
  file_name?: string;
  keywords?: string | string[];
}

export function keywordWords(input?: string | string[] | null): string[] {
  if (Array.isArray(input)) {
    return input.flatMap((item) => String(item || '').split(/[\s,，、;；/|]+/)).filter(Boolean);
  }
  return String(input || '').split(/[\s,，、;；/|]+/).filter(Boolean);
}

export function pruneCommonKeywords(
  rows: DenoiseRow[],
  { threshold = 0.5, minRows = 8 }: { threshold?: number; minRows?: number } = {},
): { total: number; drop: string[]; cleaned: Array<string | null> } {
  const list = Array.isArray(rows) ? rows : [];
  const total = list.length;
  const none = list.map(() => null);
  if (total < minRows) return { total, drop: [], cleaned: none };
  const words = list.map((row) => keywordWords(row?.keywords));
  const counts = new Map<string, number>();
  for (const toks of words) {
    for (const w of new Set(toks.map((t) => t.toLowerCase()))) {
      counts.set(w, (counts.get(w) || 0) + 1);
    }
  }
  const floor = Math.max(2, Math.ceil(total * threshold));
  const drop = [...counts].filter(([, n]) => n >= floor).map(([w]) => w);
  if (drop.length === 0) return { total, drop: [], cleaned: none };
  const dropSet = new Set(drop);
  return {
    total,
    drop,
    cleaned: words.map((toks) => {
      const keep = toks.filter((w) => !dropSet.has(w.toLowerCase()));
      return keep.length === toks.length ? null : keep.join(' ');
    }),
  };
}

export function pruneIntraTagKeywords(
  rows: DenoiseRow[],
  { threshold = 0.7, minGroupRows = 5 }: { threshold?: number; minGroupRows?: number } = {},
): {
  total: number;
  dropByGroup: Record<string, string[]>;
  dropped: string[];
  cleaned: Array<string | null>;
  denoised: string[];
} {
  const list = Array.isArray(rows) ? rows : [];
  const total = list.length;
  const wordsByRow = list.map((row) => keywordWords(row?.keywords));
  const groups = new Map<string, number[]>();

  for (let i = 0; i < total; i++) {
    const row = list[i];
    const packKey = String(row?.packId || row?.pack || '_default').trim().toLowerCase();
    const tagKey = String(row?.tag || '').trim().toLowerCase();
    const groupKey = `${packKey}|${tagKey}`;
    const bucket = groups.get(groupKey);
    if (bucket) bucket.push(i);
    else groups.set(groupKey, [i]);
  }

  const dropByGroup: Record<string, string[]> = {};
  const groupDropSets = new Map<string, Set<string>>();
  const droppedAll = new Set<string>();

  for (const [groupKey, indices] of groups) {
    if (indices.length < minGroupRows) continue;
    const counts = new Map<string, number>();
    for (const idx of indices) {
      for (const w of new Set((wordsByRow[idx] || []).map((t) => t.toLowerCase()))) {
        counts.set(w, (counts.get(w) || 0) + 1);
      }
    }
    const floor = Math.max(2, Math.ceil(indices.length * threshold));
    const drops: string[] = [];
    for (const [w, n] of counts) {
      if (n >= floor) {
        drops.push(w);
        droppedAll.add(w);
      }
    }
    if (drops.length > 0) {
      drops.sort();
      dropByGroup[groupKey] = drops;
      groupDropSets.set(groupKey, new Set(drops));
    }
  }

  const cleaned: Array<string | null> = new Array<string | null>(total).fill(null);
  const denoised: string[] = new Array<string>(total);

  for (let i = 0; i < total; i++) {
    const row = list[i];
    const toks = wordsByRow[i] || [];
    const packKey = String(row?.packId || row?.pack || '_default').trim().toLowerCase();
    const tagKey = String(row?.tag || '').trim().toLowerCase();
    const dropSet = groupDropSets.get(`${packKey}|${tagKey}`);
    if (!dropSet) {
      denoised[i] = toks.join(' ');
      continue;
    }
    const evidence = (`${String(row?.caption || '')} ${String(row?.file_name || '')}`).toLowerCase();
    const keep = toks.filter((w) => {
      const wl = w.toLowerCase();
      if (!dropSet.has(wl)) return true;
      return evidence.includes(wl);
    });
    const joined = keep.join(' ');
    denoised[i] = joined;
    if (keep.length !== toks.length) cleaned[i] = joined;
  }

  return { total, dropByGroup, dropped: [...droppedAll].sort(), cleaned, denoised };
}

export function denoiseRowsKeywords(
  rows: DenoiseRow[],
  {
    packThreshold = 0.5,
    minPackRows = 8,
    intraThreshold = 0.7,
    minGroupRows = 5,
  }: {
    packThreshold?: number;
    minPackRows?: number;
    intraThreshold?: number;
    minGroupRows?: number;
  } = {},
): {
  denoised: string[];
  packDropByPack: Record<string, string[]>;
  intraDropByGroup: Record<string, string[]>;
} {
  const list = Array.isArray(rows) ? rows : [];
  const total = list.length;
  const wordsByRow = list.map((row) => keywordWords(row?.keywords));

  const byPack = new Map<string, number[]>();
  for (let i = 0; i < total; i++) {
    const row = list[i];
    const packKey = String(row?.packId || row?.pack || '_default').trim().toLowerCase();
    const bucket = byPack.get(packKey);
    if (bucket) bucket.push(i);
    else byPack.set(packKey, [i]);
  }

  const packDropByPack: Record<string, string[]> = {};
  const packDropSets = new Map<string, Set<string>>();
  for (const [packKey, indices] of byPack) {
    if (indices.length < minPackRows) continue;
    const counts = new Map<string, number>();
    for (const idx of indices) {
      for (const w of new Set((wordsByRow[idx] || []).map((t) => t.toLowerCase()))) {
        counts.set(w, (counts.get(w) || 0) + 1);
      }
    }
    const floor = Math.max(2, Math.ceil(indices.length * packThreshold));
    const drops: string[] = [];
    for (const [w, n] of counts) {
      if (n >= floor) drops.push(w);
    }
    if (drops.length > 0) {
      drops.sort();
      packDropByPack[packKey] = drops;
      packDropSets.set(packKey, new Set(drops));
    }
  }

  const intra = pruneIntraTagKeywords(list, { threshold: intraThreshold, minGroupRows });
  const denoised: string[] = new Array<string>(total);
  for (let i = 0; i < total; i++) {
    const row = list[i];
    const packKey = String(row?.packId || row?.pack || '_default').trim().toLowerCase();
    const tagKey = String(row?.tag || '').trim().toLowerCase();
    const pDrop = packDropSets.get(packKey);
    const groupDrops = intra.dropByGroup[`${packKey}|${tagKey}`];
    const gDrop = groupDrops ? new Set(groupDrops) : null;
    if (!pDrop && !gDrop) {
      denoised[i] = (wordsByRow[i] || []).join(' ');
      continue;
    }
    const evidence = (`${String(row?.caption || '')} ${String(row?.file_name || '')}`).toLowerCase();
    const keep = (wordsByRow[i] || []).filter((w) => {
      const wl = w.toLowerCase();
      const isNoise = Boolean(pDrop?.has(wl)) || Boolean(gDrop?.has(wl));
      if (!isNoise) return true;
      return evidence.includes(wl);
    });
    denoised[i] = keep.join(' ');
  }

  return { denoised, packDropByPack, intraDropByGroup: intra.dropByGroup };
}
