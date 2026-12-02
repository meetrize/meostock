/**
 * 涨跌停原因缓存：涨/跌停池并行拉取，短时复用，避免自选/行情各打一遍
 *
 * 性能要点：
 * - 涨停先到先写入内存缓存并通知订阅者，不等跌停（上游偶发数秒超时）
 * - StrictMode 重挂不会丢掉半成品（partial 也会进 cached.map）
 * - soft TTL 内秒回；过期 stale-while-revalidate
 * - sessionStorage 只存定稿，跨刷新保留
 */

export type LimitReasonInfo = {
  side: 'up' | 'down';
  theme: string;
  drive: string;
  reason: string;
  themes: string[];
};

export type LimitReasonMap = Record<string, LimitReasonInfo>;

const SOFT_TTL_MS = 90_000;
const HARD_TTL_MS = 30 * 60_000;
const STORAGE_KEY = 'meostock:limitReasonMap:v1';

type CacheEntry = {
  map: LimitReasonMap;
  /** 定稿时间；半成品为 0，避免被当成 soft TTL 命中 */
  at: number;
  complete: boolean;
};

let cached: CacheEntry | null = null;
let inflight: Promise<LimitReasonMap> | null = null;
const listeners = new Set<(map: LimitReasonMap) => void>();

function pureAshareCode(raw: unknown): string {
  const s = String(raw ?? '').trim();
  const m = s.match(/(\d{6})/);
  return m ? m[1] : s.replace(/^(sh|sz|bj|hk|us)/i, '').replace(/\.(SS|SZ|BJ)$/i, '');
}

function parseLimitPoolItems(payload: unknown): unknown[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.items)) return obj.items;
  if (Array.isArray(obj.data)) return obj.data;
  return [];
}

function mergeLimitPoolIntoMap(
  out: LimitReasonMap,
  data: unknown,
  side: 'up' | 'down'
): void {
  for (const raw of parseLimitPoolItems(data)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const code = pureAshareCode(item.symbol ?? item.code);
    if (!code || code.length !== 6) continue;
    if (out[code] && side === 'down') continue;
    const surge =
      item.surge_reason && typeof item.surge_reason === 'object'
        ? (item.surge_reason as Record<string, unknown>)
        : null;
    const platesRaw = Array.isArray(surge?.related_plates) ? surge!.related_plates : [];
    const plates: Array<{ plate_name: string; plate_reason: string }> = [];
    for (const p of platesRaw) {
      if (!p || typeof p !== 'object') continue;
      const plate = p as Record<string, unknown>;
      const name = String(plate.plate_name || '').trim();
      if (!name) continue;
      plates.push({
        plate_name: name,
        plate_reason: String(plate.plate_reason || '').trim(),
      });
    }
    const primary = plates[0];
    out[code] = {
      side,
      theme: primary?.plate_name || '',
      drive: primary?.plate_reason || '',
      reason: String(surge?.stock_reason || '').trim(),
      themes: plates.map((p) => p.plate_name),
    };
  }
}

function readPersisted(): CacheEntry | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { map?: LimitReasonMap; at?: number };
    if (!parsed?.map || typeof parsed.map !== 'object' || typeof parsed.at !== 'number') {
      return null;
    }
    if (Date.now() - parsed.at >= HARD_TTL_MS) return null;
    if (!Object.keys(parsed.map).length) return null;
    return { map: parsed.map, at: parsed.at, complete: true };
  } catch {
    return null;
  }
}

function writePersisted(entry: CacheEntry): void {
  if (typeof sessionStorage === 'undefined' || !entry.complete) return;
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ map: entry.map, at: entry.at })
    );
  } catch {
    /* quota / private mode */
  }
}

function emit(map: LimitReasonMap): void {
  listeners.forEach((fn) => {
    try {
      fn(map);
    } catch (err) {
      console.warn('[limitReasonCache] listener failed', err);
    }
  });
}

/** 半成品：写入内存供 peek/StrictMode 重挂，不推进 soft TTL */
function publishPartial(map: LimitReasonMap): void {
  cached = {
    map,
    at: cached?.complete ? cached.at : 0,
    complete: false,
  };
  emit(map);
}

function publishFinal(map: LimitReasonMap): void {
  cached = { map, at: Date.now(), complete: true };
  writePersisted(cached);
  emit(map);
}

cached = readPersisted();

async function fetchLimitPoolPayload(pool: 'limit_up' | 'limit_down'): Promise<unknown> {
  const res = await fetch(`/api/zt/pool?pool=${pool}`);
  if (!res.ok) throw new Error(`涨跌停池 ${pool} HTTP ${res.status}`);
  const data = (await res.json()) as unknown;
  if (
    data &&
    typeof data === 'object' &&
    (data as Record<string, unknown>).ok === false
  ) {
    throw new Error(
      String((data as Record<string, unknown>).error || `${pool} upstream failed`)
    );
  }
  return data;
}

async function loadLimitReasonMap(): Promise<LimitReasonMap> {
  const out: LimitReasonMap = {};

  const upP = fetchLimitPoolPayload('limit_up')
    .then((data) => {
      mergeLimitPoolIntoMap(out, data, 'up');
      publishPartial({ ...out });
    })
    .catch((err) => {
      console.warn('[limitReasonCache] limit_up failed', err);
    });

  const downP = fetchLimitPoolPayload('limit_down')
    .then((data) => {
      mergeLimitPoolIntoMap(out, data, 'down');
      publishPartial({ ...out });
    })
    .catch((err) => {
      console.warn('[limitReasonCache] limit_down failed', err);
    });

  await Promise.allSettled([upP, downP]);
  const finalMap = { ...out };
  if (!Object.keys(finalMap).length && cached?.map && Object.keys(cached.map).length) {
    // 双侧失败：恢复为可用定稿（若先前已是 complete 则保持 at）
    if (!cached.complete) {
      publishFinal(cached.map);
    } else {
      emit(cached.map);
    }
    return cached.map;
  }
  publishFinal(finalMap);
  return finalMap;
}

function startRefresh(): Promise<LimitReasonMap> {
  if (inflight) return inflight;
  inflight = loadLimitReasonMap().finally(() => {
    inflight = null;
  });
  return inflight;
}

function hasMap(entry: CacheEntry | null): entry is CacheEntry {
  return Boolean(entry && Object.keys(entry.map).length > 0);
}

/** 获取涨跌停原因表：有半成品/旧值立刻返回，后台继续拉跌停 */
export async function getLimitReasonMap(opts?: {
  force?: boolean;
}): Promise<LimitReasonMap> {
  const now = Date.now();
  const softHit =
    !opts?.force &&
    cached?.complete &&
    now - cached.at < SOFT_TTL_MS;

  if (softHit) return cached!.map;

  if (!opts?.force && hasMap(cached)) {
    const hardOk = !cached.complete || now - cached.at < HARD_TTL_MS;
    if (hardOk) {
      void startRefresh();
      return cached.map;
    }
  }

  if (!opts?.force && inflight) {
    if (hasMap(cached)) return cached.map;
    return inflight;
  }

  return startRefresh();
}

/** 读当前缓存（含半成品）；allowStale 时定稿过 soft TTL 仍返回 */
export function peekLimitReasonMap(opts?: { allowStale?: boolean }): LimitReasonMap | null {
  if (!hasMap(cached)) return null;
  if (!cached.complete) return cached.map;
  const age = Date.now() - cached.at;
  if (age >= HARD_TTL_MS) return null;
  if (!opts?.allowStale && age >= SOFT_TTL_MS) return null;
  return cached.map;
}

export function isLimitReasonLoading(): boolean {
  return inflight !== null && !cached?.complete;
}

/** 订阅增量更新（涨停先到、跌停后到都会回调） */
export function subscribeLimitReasonMap(
  listener: (map: LimitReasonMap) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 后台预热，进入自选/行情前可调用 */
export function prefetchLimitReasonMap(): void {
  void getLimitReasonMap();
}
