/**
 * 本地存储服务
 * 管理自选、告警、配置等持久化数据
 */

import type {
  WatchlistGroup,
  WatchlistItemMeta,
  AddToWatchlistOptions,
  AlertRule,
  AppSettings,
  SearchHistoryItem,
  ColumnConfig,
} from '@/types';
import { normalizeStockCode } from '@/utils/format';
import { noteLocalWrite } from './prefSync';

// 存储键（eod 三个 key 沿用旧字面量，保证既有用户数据不丢）
const STORAGE_KEYS = {
  WATCHLIST_GROUPS: 'watchlist.groups',
  ALERTS: 'watchlist.alerts',
  SETTINGS: 'app.settings',
  TABLE_COLUMNS: 'ui.tableColumns',
  HEATMAP_CONFIG: 'ui.heatmapConfig',
  INDICATOR_CONFIG: 'ui.indicatorConfig',
  SEARCH_HISTORY: 'search.recent',
  EOD_FILTERS: 'end-of-day-picker-settings',
  EOD_SCHEMES: 'end-of-day-picker-schemes',
  EOD_RECENT: 'end-of-day-picker-recent',
  EOD_PRESET: 'end-of-day-picker-preset',
  EOD_HORIZON: 'end-of-day-picker-horizon',
  EOD_VPR_CHECKS: 'end-of-day-picker-vpr-checks',
  EOD_UNIVERSE_SCOPE: 'end-of-day-picker-universe-scope',
} as const;

export const WATCHLIST_STORAGE_KEYS: readonly string[] = [
  STORAGE_KEYS.WATCHLIST_GROUPS,
  STORAGE_KEYS.ALERTS,
];

// 默认设置
const DEFAULT_SETTINGS: AppSettings = {
  refreshInterval: {
    list: 0, // 0 表示使用默认值
    detail: 5000,
    heatmap: 10000,
  },
  cacheMode: 'balanced',
  /** 与文档一致：优先本机快照，过期后台同步；勿默认 network/local */
  quoteSource: 'auto',
  colorMode: 'red-rise',
  heatmapConfig: {
    dimension: 'industry',
    colorField: 'changePercent',
    sizeField: 'totalMarketCap',
    topK: 200,
  },
  indicatorConfig: {
    ma: [5, 10, 20, 60],
    macd: { short: 12, long: 26, signal: 9 },
    boll: { period: 20, stdDev: 2 },
    kdj: { period: 9, kPeriod: 3, dPeriod: 3 },
    rsi: [6, 12, 24],
    dmi: { period: 14, adxPeriod: 14 },
    sar: { afStart: 0.02, afIncrement: 0.02, afMax: 0.2 },
    kc: { emaPeriod: 20, atrPeriod: 10, multiplier: 2 },
  },
};

// 每次调用返回全新对象：fallback 若共享引用，调用方的原地 mutation 会污染后续 fallback
function createDefaultWatchlistGroups(): WatchlistGroup[] {
  const now = Date.now();
  return [
    {
      id: 'default',
      name: '默认分组',
      codes: [],
      itemMeta: {},
      createdAt: now,
      updatedAt: now,
    },
  ];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWatchlistItemMeta(value: unknown): value is WatchlistItemMeta {
  return (
    isPlainObject(value) &&
    typeof value.addedAt === 'number' &&
    typeof value.reason === 'string' &&
    (value.addedPrice === null || typeof value.addedPrice === 'number')
  );
}

function createWatchlistItemMeta(options?: AddToWatchlistOptions): WatchlistItemMeta {
  const price = options?.addedPrice;
  return {
    addedAt: Date.now(),
    reason: (options?.reason ?? '').trim(),
    addedPrice:
      price == null || !Number.isFinite(price) || price <= 0 ? null : price,
  };
}

function normalizeItemMeta(
  codes: string[],
  raw: unknown
): { meta: Record<string, WatchlistItemMeta>; changed: boolean } {
  const meta: Record<string, WatchlistItemMeta> = {};
  let changed = false;
  const source = isPlainObject(raw) ? raw : null;
  if (!source) changed = true;

  for (const code of codes) {
    const existing = source?.[code];
    if (isWatchlistItemMeta(existing)) {
      meta[code] = existing;
      continue;
    }
    // 旧数据只有 codes：补空元数据，日期未知
    meta[code] = { addedAt: 0, reason: '', addedPrice: null };
    changed = true;
  }

  if (source) {
    for (const key of Object.keys(source)) {
      if (!codes.includes(key)) {
        changed = true;
        break;
      }
    }
  }

  return { meta, changed };
}

function isWatchlistGroupArray(value: unknown): value is WatchlistGroup[] {
  return (
    Array.isArray(value) &&
    value.every(
      (g) =>
        isPlainObject(g) &&
        typeof g.id === 'string' &&
        Array.isArray(g.codes) &&
        (g.codes as unknown[]).every((c) => typeof c === 'string')
    )
  );
}

/**
 * 安全读取 JSON；validator 校验形状，不通过一律回退 fallback（防旧版本/手改脏数据打崩渲染）
 */
function safeJsonParse<T>(
  value: string | null,
  fallback: T,
  isValid?: (parsed: unknown) => boolean
): T {
  if (!value) return fallback;
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || parsed === undefined) return fallback;
    if (isValid && !isValid(parsed)) return fallback;
    return parsed as T;
  } catch {
    return fallback;
  }
}

function safeSetItem(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    noteLocalWrite(key, value);
    return true;
  } catch (error) {
    console.warn(`localStorage write failed: ${key}`, error);
    return false;
  }
}

// ========== 自选分组 ==========

/**
 * 获取所有自选分组
 */
export function getWatchlistGroups(): WatchlistGroup[] {
  const data = localStorage.getItem(STORAGE_KEYS.WATCHLIST_GROUPS);
  const groups = safeJsonParse(data, createDefaultWatchlistGroups(), isWatchlistGroupArray);
  let changed = false;

  const normalizedGroups = groups.map((group) => {
    let groupChanged = false;
    const seen = new Set<string>();
    const codeRemap = new Map<string, string>();
    const normalizedCodes = group.codes
      .map((code) => {
        const normalized = normalizeStockCode(code);
        if (normalized !== code) {
          groupChanged = true;
          if (normalized) codeRemap.set(code, normalized);
        }
        return normalized;
      })
      .filter((code) => {
        if (!code) {
          groupChanged = true;
          return false;
        }
        if (seen.has(code)) {
          groupChanged = true;
          return false;
        }
        seen.add(code);
        return true;
      });

    // 代码规范化后，把旧 key 的 meta 迁到新 code
    let rawMeta: unknown = group.itemMeta;
    if (codeRemap.size > 0 && isPlainObject(group.itemMeta)) {
      const remapped: Record<string, unknown> = { ...group.itemMeta };
      for (const [from, to] of codeRemap) {
        if (remapped[from] != null && remapped[to] == null) {
          remapped[to] = remapped[from];
        }
        delete remapped[from];
      }
      rawMeta = remapped;
      groupChanged = true;
    }

    const { meta, changed: metaChanged } = normalizeItemMeta(normalizedCodes, rawMeta);
    if (metaChanged) groupChanged = true;

    if (groupChanged || normalizedCodes.length !== group.codes.length) {
      changed = true;
      return { ...group, codes: normalizedCodes, itemMeta: meta };
    }

    return { ...group, itemMeta: meta };
  });

  if (changed) {
    saveWatchlistGroups(normalizedGroups);
  }

  return normalizedGroups;
}

/**
 * 保存自选分组
 */
export function saveWatchlistGroups(groups: WatchlistGroup[]): void {
  safeSetItem(STORAGE_KEYS.WATCHLIST_GROUPS, groups);
}

/**
 * 添加股票到自选
 */
export function addToWatchlist(
  code: string,
  groupId = 'default',
  options?: AddToWatchlistOptions
): void {
  const normalizedCode = normalizeStockCode(code);
  if (!normalizedCode) return;
  const groups = getWatchlistGroups();
  const group = groups.find((g) => g.id === groupId);
  if (group && !group.codes.includes(normalizedCode)) {
    group.codes.push(normalizedCode);
    group.itemMeta = {
      ...(group.itemMeta || {}),
      [normalizedCode]: createWatchlistItemMeta(options),
    };
    group.updatedAt = Date.now();
    saveWatchlistGroups(groups);
  }
}

/**
 * 从自选移除股票
 */
export function removeFromWatchlist(code: string, groupId?: string): void {
  const normalizedCode = normalizeStockCode(code);
  if (!normalizedCode) return;
  const groups = getWatchlistGroups();
  if (groupId) {
    const group = groups.find((g) => g.id === groupId);
    if (group) {
      group.codes = group.codes.filter((c) => c !== normalizedCode);
      if (group.itemMeta) delete group.itemMeta[normalizedCode];
      group.updatedAt = Date.now();
    }
  } else {
    // 从所有分组移除
    groups.forEach((group) => {
      group.codes = group.codes.filter((c) => c !== normalizedCode);
      if (group.itemMeta) delete group.itemMeta[normalizedCode];
      group.updatedAt = Date.now();
    });
  }
  saveWatchlistGroups(groups);
}

/**
 * 更新自选加入理由
 */
export function updateWatchlistItemReason(
  code: string,
  reason: string,
  groupId?: string
): void {
  const normalizedCode = normalizeStockCode(code);
  if (!normalizedCode) return;
  const groups = getWatchlistGroups();
  const targets = groupId
    ? groups.filter((g) => g.id === groupId)
    : groups.filter((g) => g.codes.includes(normalizedCode));
  let changed = false;
  targets.forEach((group) => {
    if (!group.codes.includes(normalizedCode)) return;
    const prev = group.itemMeta?.[normalizedCode];
    group.itemMeta = {
      ...(group.itemMeta || {}),
      [normalizedCode]: {
        addedAt: prev?.addedAt ?? 0,
        reason: reason.trim(),
        addedPrice: prev?.addedPrice ?? null,
      },
    };
    group.updatedAt = Date.now();
    changed = true;
  });
  if (changed) saveWatchlistGroups(groups);
}

/**
 * 补写加入时价格（仅当尚未记录时）
 */
export function fillWatchlistAddedPrice(
  updates: Array<{ code: string; price: number }>,
  groupId?: string
): void {
  if (!updates.length) return;
  const groups = getWatchlistGroups();
  const targets = groupId ? groups.filter((g) => g.id === groupId) : groups;
  let changed = false;
  updates.forEach(({ code, price }) => {
    const normalizedCode = normalizeStockCode(code);
    if (!normalizedCode || !Number.isFinite(price) || price <= 0) return;
    targets.forEach((group) => {
      if (!group.codes.includes(normalizedCode)) return;
      const prev = group.itemMeta?.[normalizedCode];
      if (prev?.addedPrice != null && prev.addedPrice > 0) return;
      group.itemMeta = {
        ...(group.itemMeta || {}),
        [normalizedCode]: {
          addedAt: prev?.addedAt ?? 0,
          reason: prev?.reason ?? '',
          addedPrice: price,
        },
      };
      changed = true;
    });
  });
  if (changed) {
    targets.forEach((g) => {
      g.updatedAt = Date.now();
    });
    saveWatchlistGroups(groups);
  }
}

/**
 * 创建分组
 */
export function createWatchlistGroup(name: string): WatchlistGroup {
  const groups = getWatchlistGroups();
  const newGroup: WatchlistGroup = {
    id: `group_${Date.now()}`,
    name,
    codes: [],
    itemMeta: {},
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  groups.push(newGroup);
  saveWatchlistGroups(groups);
  return newGroup;
}

/**
 * 删除分组
 */
export function deleteWatchlistGroup(groupId: string): void {
  if (groupId === 'default') return; // 默认分组不可删除
  const groups = getWatchlistGroups().filter((g) => g.id !== groupId);
  saveWatchlistGroups(groups);
}

/**
 * 重命名分组
 */
export function renameWatchlistGroup(groupId: string, name: string): void {
  const groups = getWatchlistGroups();
  const group = groups.find((g) => g.id === groupId);
  if (group) {
    group.name = name;
    group.updatedAt = Date.now();
    saveWatchlistGroups(groups);
  }
}

/**
 * 批量从自选移除股票
 */
export function batchRemoveFromWatchlist(codes: string[], groupId: string): void {
  const normalizedCodes = codes.map(normalizeStockCode).filter(Boolean) as string[];
  if (normalizedCodes.length === 0) return;
  
  const groups = getWatchlistGroups();
  const group = groups.find((g) => g.id === groupId);
  if (group) {
    group.codes = group.codes.filter((c) => !normalizedCodes.includes(c));
    if (group.itemMeta) {
      normalizedCodes.forEach((code) => {
        delete group.itemMeta![code];
      });
    }
    group.updatedAt = Date.now();
    saveWatchlistGroups(groups);
  }
}

/**
 * 批量添加股票到自选
 * options.reason 为共用理由；options.prices 可按代码补写加入价
 */
export function batchAddToWatchlist(
  codes: string[],
  groupId = 'default',
  options?: AddToWatchlistOptions & {
    prices?: Record<string, number | null | undefined>;
  }
): number {
  const groups = getWatchlistGroups();
  const group = groups.find((g) => g.id === groupId);
  if (!group) return 0;
  
  let addedCount = 0;
  codes.forEach((code) => {
    const normalizedCode = normalizeStockCode(code);
    if (normalizedCode && !group.codes.includes(normalizedCode)) {
      group.codes.push(normalizedCode);
      const price =
        options?.prices?.[normalizedCode] ??
        options?.prices?.[code] ??
        options?.addedPrice;
      group.itemMeta = {
        ...(group.itemMeta || {}),
        [normalizedCode]: createWatchlistItemMeta({
          reason: options?.reason,
          addedPrice: price,
        }),
      };
      addedCount++;
    }
  });
  
  if (addedCount > 0) {
    group.updatedAt = Date.now();
    saveWatchlistGroups(groups);
  }
  
  return addedCount;
}

/**
 * 将股票从一组移到另一组（保留 itemMeta；目标组已有则只从源组移除）
 */
export function moveWatchlistCodesToGroup(
  codes: string[],
  fromGroupId: string,
  toGroupId: string
): number {
  if (!codes.length || fromGroupId === toGroupId) return 0;
  const groups = getWatchlistGroups();
  const from = groups.find((g) => g.id === fromGroupId);
  const to = groups.find((g) => g.id === toGroupId);
  if (!from || !to) return 0;

  let moved = 0;
  codes.forEach((code) => {
    const normalizedCode = normalizeStockCode(code);
    if (!normalizedCode || !from.codes.includes(normalizedCode)) return;

    const meta = from.itemMeta?.[normalizedCode] ?? {
      addedAt: 0,
      reason: '',
      addedPrice: null,
    };
    from.codes = from.codes.filter((c) => c !== normalizedCode);
    if (from.itemMeta) delete from.itemMeta[normalizedCode];

    if (!to.codes.includes(normalizedCode)) {
      to.codes.push(normalizedCode);
      to.itemMeta = {
        ...(to.itemMeta || {}),
        [normalizedCode]: meta,
      };
    }
    moved += 1;
  });

  if (moved > 0) {
    const now = Date.now();
    from.updatedAt = now;
    to.updatedAt = now;
    saveWatchlistGroups(groups);
  }
  return moved;
}

/**
 * 更新分组内股票顺序
 */
export function moveWatchlistCode(groupId: string, code: string, beforeCode: string | null): void {
  const normalizedCode = normalizeStockCode(code);
  const normalizedBefore = beforeCode ? normalizeStockCode(beforeCode) : null;
  if (normalizedCode === normalizedBefore) return;
  const groups = getWatchlistGroups();
  const group = groups.find((g) => g.id === groupId);
  if (!group || !group.codes.includes(normalizedCode)) return;
  const codes = group.codes.filter((c) => c !== normalizedCode);
  const targetIndex = normalizedBefore ? codes.indexOf(normalizedBefore) : -1;
  codes.splice(targetIndex === -1 ? codes.length : targetIndex, 0, normalizedCode);
  group.codes = codes;
  group.updatedAt = Date.now();
  saveWatchlistGroups(groups);
}

// ========== 告警规则 ==========

/**
 * 获取所有告警规则
 */
export function getAlertRules(): AlertRule[] {
  const data = localStorage.getItem(STORAGE_KEYS.ALERTS);
  return safeJsonParse<AlertRule[]>(data, [], Array.isArray);
}

/**
 * 保存告警规则
 */
export function saveAlertRules(rules: AlertRule[]): void {
  safeSetItem(STORAGE_KEYS.ALERTS, rules);
}

/**
 * 添加告警规则
 */
export function addAlertRule(rule: Omit<AlertRule, 'id' | 'createdAt'>): AlertRule {
  const rules = getAlertRules();
  const newRule: AlertRule = {
    ...rule,
    id: `alert_${Date.now()}`,
    createdAt: Date.now(),
  };
  rules.push(newRule);
  saveAlertRules(rules);
  return newRule;
}

/**
 * 删除告警规则
 */
export function deleteAlertRule(ruleId: string): void {
  const rules = getAlertRules().filter((r) => r.id !== ruleId);
  saveAlertRules(rules);
}

/**
 * 更新告警规则
 */
export function markAlertRulesTriggered(ruleIds: string[], triggeredAt: number): void {
  const ids = new Set(ruleIds);
  const rules = getAlertRules();
  rules.forEach((rule) => {
    if (ids.has(rule.id)) rule.lastTriggeredAt = triggeredAt;
  });
  saveAlertRules(rules);
}

// ========== 应用设置 ==========

/** 避免 localStorage 里 ma/rsi 为 null 等脏值覆盖默认数组后导致 Settings 页 .join 崩溃 */
function asPositiveNumberArray(value: unknown, fallback: number[]): number[] {
  if (!Array.isArray(value)) return fallback;
  const next = value
    .map((item) => Number(item))
    .filter((item) => Number.isFinite(item) && item > 0);
  return next.length > 0 ? next : fallback;
}

function asPlainObject(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

/**
 * 获取应用设置
 */
export function getSettings(): AppSettings {
  const data = localStorage.getItem(STORAGE_KEYS.SETTINGS);
  const legacyHeatmapConfig = safeJsonParse(
    localStorage.getItem(STORAGE_KEYS.HEATMAP_CONFIG),
    DEFAULT_SETTINGS.heatmapConfig,
    isPlainObject
  );
  const legacyIndicatorConfig = safeJsonParse(
    localStorage.getItem(STORAGE_KEYS.INDICATOR_CONFIG),
    DEFAULT_SETTINGS.indicatorConfig,
    isPlainObject
  );
  const parsed = safeJsonParse<Partial<AppSettings>>(data, {}, isPlainObject);
  const parsedIndicator = asPlainObject(parsed.indicatorConfig);
  const legacyIndicator = asPlainObject(legacyIndicatorConfig);

  const cacheMode =
    parsed.cacheMode === 'speed' ||
    parsed.cacheMode === 'balanced' ||
    parsed.cacheMode === 'realtime'
      ? parsed.cacheMode
      : DEFAULT_SETTINGS.cacheMode;
  let quoteSource =
    parsed.quoteSource === 'auto' ||
    parsed.quoteSource === 'local' ||
    parsed.quoteSource === 'network'
      ? parsed.quoteSource
      : DEFAULT_SETTINGS.quoteSource;

  // 总览「缓存」曾误写成 local（禁止联网同步），空库时行情页全挂；一次性纠正为 auto。
  // 仍需「仅本地」可在设置页重新选择。
  const portalLocalFixKey = 'settings.quoteSource.portalLocalFix.v1';
  try {
    if (quoteSource === 'local' && !localStorage.getItem(portalLocalFixKey)) {
      quoteSource = 'auto';
      localStorage.setItem(portalLocalFixKey, '1');
      const next = { ...parsed, quoteSource: 'auto' as const };
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify({ ...DEFAULT_SETTINGS, ...next }));
    } else if (!localStorage.getItem(portalLocalFixKey)) {
      localStorage.setItem(portalLocalFixKey, '1');
    }
  } catch {
    /* ignore */
  }

  // 「仅联网」会跳过本机快照，自选首屏常被东财偶发拖慢；一次性改回 auto。
  // 仍需纯联网可在设置页重新选择。
  const networkToAutoFixKey = 'settings.quoteSource.networkToAutoFix.v1';
  try {
    if (quoteSource === 'network' && !localStorage.getItem(networkToAutoFixKey)) {
      quoteSource = 'auto';
      localStorage.setItem(networkToAutoFixKey, '1');
      const next = { ...parsed, quoteSource: 'auto' as const };
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify({ ...DEFAULT_SETTINGS, ...next }));
    } else if (!localStorage.getItem(networkToAutoFixKey)) {
      localStorage.setItem(networkToAutoFixKey, '1');
    }
  } catch {
    /* ignore */
  }

  return {
    ...DEFAULT_SETTINGS,
    ...parsed,
    cacheMode,
    quoteSource,
    refreshInterval: {
      ...DEFAULT_SETTINGS.refreshInterval,
      ...asPlainObject(parsed.refreshInterval),
    },
    heatmapConfig: {
      ...DEFAULT_SETTINGS.heatmapConfig,
      ...asPlainObject(legacyHeatmapConfig),
      ...asPlainObject(parsed.heatmapConfig),
    },
    indicatorConfig: {
      ...DEFAULT_SETTINGS.indicatorConfig,
      ...legacyIndicator,
      ...parsedIndicator,
      // null/非数组会覆盖默认 ma/rsi，必须最后强制纠正
      ma: asPositiveNumberArray(
        parsedIndicator.ma ?? legacyIndicator.ma,
        DEFAULT_SETTINGS.indicatorConfig.ma
      ),
      rsi: asPositiveNumberArray(
        parsedIndicator.rsi ?? legacyIndicator.rsi,
        DEFAULT_SETTINGS.indicatorConfig.rsi
      ),
      macd: {
        ...DEFAULT_SETTINGS.indicatorConfig.macd,
        ...asPlainObject(legacyIndicator.macd),
        ...asPlainObject(parsedIndicator.macd),
      },
      boll: {
        ...DEFAULT_SETTINGS.indicatorConfig.boll,
        ...asPlainObject(legacyIndicator.boll),
        ...asPlainObject(parsedIndicator.boll),
      },
      kdj: {
        ...DEFAULT_SETTINGS.indicatorConfig.kdj,
        ...asPlainObject(legacyIndicator.kdj),
        ...asPlainObject(parsedIndicator.kdj),
      },
      dmi: {
        ...DEFAULT_SETTINGS.indicatorConfig.dmi,
        ...asPlainObject(legacyIndicator.dmi),
        ...asPlainObject(parsedIndicator.dmi),
      },
      sar: {
        ...DEFAULT_SETTINGS.indicatorConfig.sar,
        ...asPlainObject(legacyIndicator.sar),
        ...asPlainObject(parsedIndicator.sar),
      },
      kc: {
        ...DEFAULT_SETTINGS.indicatorConfig.kc,
        ...asPlainObject(legacyIndicator.kc),
        ...asPlainObject(parsedIndicator.kc),
      },
    },
  };
}

/**
 * 保存应用设置
 */
export function saveSettings(settings: AppSettings): void {
  safeSetItem(STORAGE_KEYS.SETTINGS, settings);
  safeSetItem(STORAGE_KEYS.HEATMAP_CONFIG, settings.heatmapConfig);
  safeSetItem(STORAGE_KEYS.INDICATOR_CONFIG, settings.indicatorConfig);
}

/**
 * 更新部分设置
 */
export function updateSettings(updates: Partial<AppSettings>): void {
  const settings = getSettings();
  Object.assign(settings, updates);
  saveSettings(settings);
}

// ========== 表格列配置 ==========

/**
 * 获取表格列配置
 */
export function getTableColumns(pageKey: string): ColumnConfig[] | null {
  const data = localStorage.getItem(STORAGE_KEYS.TABLE_COLUMNS);
  const allConfigs = safeJsonParse<Record<string, ColumnConfig[]>>(data, {}, isPlainObject);
  const columns = allConfigs[pageKey];
  return Array.isArray(columns) ? columns : null;
}

/**
 * 保存表格列配置
 */
export function saveTableColumns(pageKey: string, columns: ColumnConfig[]): void {
  const data = localStorage.getItem(STORAGE_KEYS.TABLE_COLUMNS);
  const allConfigs = safeJsonParse<Record<string, ColumnConfig[]>>(data, {}, isPlainObject);
  allConfigs[pageKey] = columns;
  safeSetItem(STORAGE_KEYS.TABLE_COLUMNS, allConfigs);
}

// ========== 尾盘选股页面状态 ==========

const EOD_KEY_MAP = {
  filters: STORAGE_KEYS.EOD_FILTERS,
  schemes: STORAGE_KEYS.EOD_SCHEMES,
  recent: STORAGE_KEYS.EOD_RECENT,
  preset: STORAGE_KEYS.EOD_PRESET,
  horizon: STORAGE_KEYS.EOD_HORIZON,
  vprChecks: STORAGE_KEYS.EOD_VPR_CHECKS,
  universeScope: STORAGE_KEYS.EOD_UNIVERSE_SCOPE,
} as const;

export function getEodPickerState<T>(kind: keyof typeof EOD_KEY_MAP, fallback: T): T {
  const data = localStorage.getItem(EOD_KEY_MAP[kind]);
  const isValid =
    kind === 'filters' || kind === 'vprChecks'
      ? isPlainObject
      : kind === 'preset' || kind === 'horizon' || kind === 'universeScope'
        ? (v: unknown): v is string => typeof v === 'string'
        : Array.isArray;
  return safeJsonParse(data, fallback, isValid);
}

export function saveEodPickerState(kind: keyof typeof EOD_KEY_MAP, value: unknown): boolean {
  return safeSetItem(EOD_KEY_MAP[kind], value);
}

// ========== 搜索历史 ==========

const MAX_SEARCH_HISTORY = 20;

/**
 * 获取搜索历史
 */
export function getSearchHistory(): SearchHistoryItem[] {
  const data = localStorage.getItem(STORAGE_KEYS.SEARCH_HISTORY);
  return safeJsonParse<SearchHistoryItem[]>(data, [], Array.isArray);
}

/**
 * 添加搜索历史
 */
export function addSearchHistory(item: Omit<SearchHistoryItem, 'timestamp'>): void {
  let history = getSearchHistory();
  // 移除重复项
  history = history.filter((h) => h.code !== item.code);
  // 添加到开头
  history.unshift({ ...item, timestamp: Date.now() });
  // 限制数量
  if (history.length > MAX_SEARCH_HISTORY) {
    history = history.slice(0, MAX_SEARCH_HISTORY);
  }
  safeSetItem(STORAGE_KEYS.SEARCH_HISTORY, history);
}

/**
 * 清除搜索历史
 */
export function clearSearchHistory(): void {
  localStorage.removeItem(STORAGE_KEYS.SEARCH_HISTORY);
}
