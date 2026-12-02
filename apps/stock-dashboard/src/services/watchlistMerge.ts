/**
 * 自选分组合并：云端拉取时与本地做并集，避免「刚加入尚未上传 → 刷新被旧云端覆盖」丢票
 */

export type MergeWatchlistItemMeta = {
  addedAt: number;
  reason: string;
  addedPrice: number | null;
};

export type MergeWatchlistGroup = {
  id: string;
  name: string;
  codes: string[];
  itemMeta?: Record<string, MergeWatchlistItemMeta>;
  createdAt: number;
  updatedAt: number;
};

function asGroups(value: unknown): MergeWatchlistGroup[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (g): g is MergeWatchlistGroup =>
      Boolean(g) &&
      typeof g === 'object' &&
      typeof (g as MergeWatchlistGroup).id === 'string' &&
      Array.isArray((g as MergeWatchlistGroup).codes)
  );
}

function mergeItemMeta(
  a?: Record<string, MergeWatchlistItemMeta>,
  b?: Record<string, MergeWatchlistItemMeta>
): Record<string, MergeWatchlistItemMeta> | undefined {
  if (!a && !b) return undefined;
  const out: Record<string, MergeWatchlistItemMeta> = { ...(a || {}) };
  for (const [code, meta] of Object.entries(b || {})) {
    const prev = out[code];
    if (!prev || (meta.addedAt || 0) >= (prev.addedAt || 0)) {
      out[code] = meta;
    }
  }
  return out;
}

function mergeOne(prev: MergeWatchlistGroup, next: MergeWatchlistGroup): MergeWatchlistGroup {
  const codes = [...prev.codes];
  const seen = new Set(codes);
  for (const code of next.codes) {
    if (!code || seen.has(code)) continue;
    codes.push(code);
    seen.add(code);
  }
  const useNext = (next.updatedAt || 0) >= (prev.updatedAt || 0);
  return {
    id: prev.id,
    name: useNext ? next.name || prev.name : prev.name || next.name,
    codes,
    itemMeta: mergeItemMeta(prev.itemMeta, next.itemMeta),
    createdAt: Math.min(prev.createdAt || next.createdAt || 0, next.createdAt || prev.createdAt || 0),
    updatedAt: Math.max(prev.updatedAt || 0, next.updatedAt || 0),
  };
}

/** 按分组 id 合并；codes / itemMeta 取并集，不丢任何一侧的新票 */
export function mergeWatchlistGroups(
  local: unknown,
  remote: unknown
): MergeWatchlistGroup[] {
  const byId = new Map<string, MergeWatchlistGroup>();

  const ingest = (groups: MergeWatchlistGroup[]) => {
    for (const g of groups) {
      const id = String(g.id || '').trim();
      if (!id) continue;
      const normalized: MergeWatchlistGroup = {
        id,
        name: String(g.name || id),
        codes: (g.codes || []).map((c) => String(c || '').trim()).filter(Boolean),
        itemMeta: g.itemMeta,
        createdAt: Number(g.createdAt) || 0,
        updatedAt: Number(g.updatedAt) || 0,
      };
      const prev = byId.get(id);
      byId.set(id, prev ? mergeOne(prev, normalized) : normalized);
    }
  };

  // 先 remote 再 local：本地新增代码追加到末尾
  ingest(asGroups(remote));
  ingest(asGroups(local));

  const list = Array.from(byId.values());
  list.sort((a, b) => {
    if (a.id === 'default') return -1;
    if (b.id === 'default') return 1;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
  return list;
}

export function watchlistGroupsEqual(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}
