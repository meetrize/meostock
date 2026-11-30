/**
 * 涨跌停原因缓存：涨/跌停池并行拉取，短时复用，避免自选/行情各打一遍
 */

export type LimitReasonInfo = {
  side: 'up' | 'down';
  theme: string;
  drive: string;
  reason: string;
  themes: string[];
};

export type LimitReasonMap = Record<string, LimitReasonInfo>;

const CACHE_TTL_MS = 60_000;

let cached: { map: LimitReasonMap; at: number } | null = null;
let inflight: Promise<LimitReasonMap> | null = null;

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
  const [upResult, downResult] = await Promise.allSettled([
    fetchLimitPoolPayload('limit_up'),
    fetchLimitPoolPayload('limit_down'),
  ]);
  if (upResult.status === 'fulfilled') {
    mergeLimitPoolIntoMap(out, upResult.value, 'up');
  } else {
    console.warn('[limitReasonCache] limit_up failed', upResult.reason);
  }
  if (downResult.status === 'fulfilled') {
    mergeLimitPoolIntoMap(out, downResult.value, 'down');
  } else {
    console.warn('[limitReasonCache] limit_down failed', downResult.reason);
  }
  return out;
}

/** 获取涨跌停原因表：命中缓存秒回，否则并行拉涨/跌停池 */
export async function getLimitReasonMap(opts?: {
  force?: boolean;
}): Promise<LimitReasonMap> {
  const now = Date.now();
  if (!opts?.force && cached && now - cached.at < CACHE_TTL_MS) {
    return cached.map;
  }
  if (!opts?.force && inflight) return inflight;

  inflight = loadLimitReasonMap()
    .then((map) => {
      cached = { map, at: Date.now() };
      return map;
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

/** 同步读当前缓存（可能为空），用于首屏不等待 */
export function peekLimitReasonMap(): LimitReasonMap | null {
  if (!cached) return null;
  if (Date.now() - cached.at >= CACHE_TTL_MS) return null;
  return cached.map;
}

/** 后台预热，进入自选/行情前可调用 */
export function prefetchLimitReasonMap(): void {
  void getLimitReasonMap();
}
