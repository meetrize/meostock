/**
 * 行情浏览：左侧市场类型，右侧可排序分页列表，点击行打开 K 线
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Plus,
  Check,
  RefreshCw,
  LayoutGrid,
  Database,
  Layers,
  Newspaper,
  Columns3,
  RotateCcw,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  X,
} from 'lucide-react';
import { Card, Loading, Empty, useToast } from '@/components/common';
import { useIsInWatchlist } from '@/hooks';
import { watchlistActions } from '@/services/watchlistStore';
import {
  getFullQuotes,
  getHkQuotes,
  getUsQuotes,
  getFundQuotes,
  getFuturesLastBar,
  getAllHKQuotes,
  getAllUSQuotes,
  getDomesticFuturesSpotMap,
  getStockConcepts,
  getCodesByConceptNames,
  getCodesByControllerPerson,
  getCodesByControllerType,
  getUltimateControllersByCodes,
  type StockConceptItem,
  type UltimateControllerInfo,
} from '@/services/sdk';
import { ControllerCell } from '@/components/quotes/ControllerCell';
import { getTableColumns, saveTableColumns } from '@/services/storage';
import {
  getLimitReasonMap,
  peekLimitReasonMap,
  subscribeLimitReasonMap,
} from '@/services/limitReasonCache';
import { useAppSettings, useSyncStatus } from '@/contexts';
import {
  formatPrice,
  formatPercent,
  formatAmount,
  formatVolume,
  formatMarketCap,
  getChangeColorClass,
  normalizeStockCode,
  parseStockCode,
} from '@/utils/format';
import { openKlineTool, openMultipanel } from '@/utils/multipanel';
import {
  fetchTushareCatalog,
  fetchTushareMarket,
  fetchTushareTradeDate,
  isTushareMarketId,
  type TushareCol,
  type TushareNavGroup,
} from '@/services/tushare';
import { LANE_META, laneOf } from '@/services/sourceLanes';
import type { ColumnConfig } from '@/types';
import styles from './QuotesMarket.module.css';

/** 身份列默认不可隐藏 */
const LOCKED_COLUMN_KEYS = new Set(['code', 'name']);

/** 表格操作列：加入自选（仅列设置控制显隐，不参与数据列渲染） */
const ACTION_WATCHLIST_KEY = '_watchlist';
const ACTION_WATCHLIST_COL: TushareCol = {
  key: ACTION_WATCHLIST_KEY,
  label: '加入自选',
  align: 'left',
};

function withActionColumns(defaults: TushareCol[]): TushareCol[] {
  if (!defaults.length) return defaults;
  if (defaults.some((col) => col.key === ACTION_WATCHLIST_KEY)) return defaults;
  return [ACTION_WATCHLIST_COL, ...defaults];
}

function quotesColumnStorageKey(marketId: string): string {
  return `quotes:${marketId}`;
}

/** 竖屏无用户列偏好时的默认可见列 */
const COMPACT_DEFAULT_VISIBLE = new Set(['code', 'name', 'changePercent', 'price']);

const QUOTES_COMPACT_MQ =
  '(max-width: 719px), ((orientation: portrait) and (max-width: 900px))';

const COMPACT_QUICK_MARKETS: Array<{ id: string; label: string }> = [
  { id: 'cn', label: 'A股' },
  { id: 'hk', label: '港股' },
  { id: 'us', label: '美股' },
  { id: 'ts:limit', label: '涨跌停' },
];

function defaultsToPrefs(
  defaults: TushareCol[],
  opts?: { compact?: boolean }
): ColumnConfig[] {
  const compact = !!opts?.compact;
  return defaults.map((col) => ({
    key: col.key,
    label: col.label,
    visible: compact ? COMPACT_DEFAULT_VISIBLE.has(col.key) : true,
  }));
}

/** 按市场合并已存列偏好（顺序 + 显隐）；新列默认显示并追加到末尾 */
function mergeQuotesColumnPrefs(
  marketId: string,
  defaults: TushareCol[],
  opts?: { compact?: boolean }
): ColumnConfig[] {
  if (!defaults.length) return [];
  const stored = getTableColumns(quotesColumnStorageKey(marketId));
  if (!stored?.length) return defaultsToPrefs(defaults, opts);

  const byKey = new Map(defaults.map((col) => [col.key, col]));
  const next: ColumnConfig[] = [];
  const seen = new Set<string>();

  for (const item of stored) {
    const base = byKey.get(item.key);
    if (!base) continue;
    const locked = LOCKED_COLUMN_KEYS.has(base.key);
    next.push({
      key: base.key,
      label: base.label,
      visible: locked ? true : item.visible !== false,
    });
    seen.add(base.key);
  }
  // 新列按 defaults 顺序插入：紧跟在「已出现的前一个默认列」之后（如涨幅后跟多日涨幅）
  for (const col of defaults) {
    if (seen.has(col.key)) continue;
    const pref: ColumnConfig = { key: col.key, label: col.label, visible: true };
    const defaultIdx = defaults.findIndex((c) => c.key === col.key);
    let insertAt = next.length;
    for (let i = defaultIdx - 1; i >= 0; i -= 1) {
      const prevKey = defaults[i].key;
      const at = next.findIndex((c) => c.key === prevKey);
      if (at >= 0) {
        insertAt = at + 1;
        break;
      }
    }
    next.splice(insertAt, 0, pref);
    seen.add(col.key);
  }
  return next;
}

/** 原 cache/sdk 市场 + Tushare 节点（ts:*） */
type MarketId = string;

interface MarketDef {
  id: MarketId;
  label: string;
  group: 'stock-sdk' | 'yfinance' | 'tushare';
  kind?: 'legacy' | 'tushare' | 'placeholder';
  table?: 'quote' | 'topic';
  hint?: string;
}

interface QuoteRow {
  code: string;
  name: string;
  klineSymbol: string;
  /** 已尝试补齐行情（成功或失败），避免空数据死循环重试 */
  quoteReady?: boolean;
  price: number | null;
  change: number | null;
  changePercent: number | null;
  changePercent5d: number | null;
  changePercent10d: number | null;
  changePercent20d: number | null;
  changePercent60d: number | null;
  changePercentYtd: number | null;
  volume: number | null;
  amount: number | null;
  pb: number | null;
  pe: number | null;
  peDynamic: number | null;
  peStatic: number | null;
  totalMarketCap: number | null;
  circulatingMarketCap: number | null;
  open: number | null;
  prevClose: number | null;
  high: number | null;
  low: number | null;
  turnoverRate: number | null;
  volumeRatio: number | null;
  amplitude: number | null;
  riseSpeed: number | null;
  outerVolume: number | null;
  innerVolume: number | null;
  orderDiff: number | null;
  avgPrice: number | null;
  limitUp: number | null;
  limitDown: number | null;
  high52w: number | null;
  low52w: number | null;
  floatShares: number | null;
  totalShares: number | null;
  quoteTime: string | null;
  stockType: string | null;
  currency: string | null;
  suspended: number | null;
  /** A 股所属概念（拼接文本，便于排序） */
  concept?: string | null;
  /** A 股所属概念名（去重后） */
  concepts?: string[] | null;
  /** A 股概念详情（含多源 sources） */
  conceptItems?: StockConceptItem[] | null;
}

/** 腾讯快照扩展字段（不含五档盘口） */
const TENCENT_EXTRA_KEYS = [
  'changePercent10d',
  'riseSpeed',
  'outerVolume',
  'innerVolume',
  'orderDiff',
  'avgPrice',
  'limitUp',
  'limitDown',
  'peDynamic',
  'peStatic',
  'high52w',
  'low52w',
  'floatShares',
  'totalShares',
  'quoteTime',
  'stockType',
  'currency',
  'suspended',
] as const;

function pickExtraFields(src: Record<string, unknown> | object): Partial<QuoteRow> {
  const out: Record<string, unknown> = {};
  const rec = src as Record<string, unknown>;
  for (const key of TENCENT_EXTRA_KEYS) {
    const v = rec[key];
    if (key === 'quoteTime' || key === 'stockType' || key === 'currency') {
      out[key] = v == null || v === '' ? null : String(v);
    } else if (v == null || v === '') {
      out[key] = null;
    } else {
      const n = typeof v === 'number' ? v : Number(v);
      out[key] = Number.isFinite(n) ? n : null;
    }
  }
  return out as Partial<QuoteRow>;
}

function formatShares(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '--';
  const abs = Math.abs(value);
  if (abs >= 1e8) return `${(value / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${(value / 1e4).toFixed(2)}万`;
  return value.toFixed(0);
}

function formatQuoteTime(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!/^\d{14}$/.test(s)) return s || '--';
  return `${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}`;
}

type SortKey = string;

type SortState = { key: SortKey; dir: 1 | -1 };

type TopicRow = Record<string, unknown> & {
  code?: string;
  name?: string;
  klineSymbol?: string;
};

/** 分页常用条数 */
const PAGE_SIZE_OPTIONS = [20, 25, 50, 100, 200] as const;
const DEFAULT_PAGE_SIZE = 50;
const PAGE_SIZE_STORAGE_KEY = 'ui.quotesPageSize';

function readPageSize(): number {
  try {
    const raw = localStorage.getItem(PAGE_SIZE_STORAGE_KEY);
    const n = raw ? Number(raw) : DEFAULT_PAGE_SIZE;
    if (PAGE_SIZE_OPTIONS.includes(n as (typeof PAGE_SIZE_OPTIONS)[number])) return n;
  } catch {
    /* ignore */
  }
  return DEFAULT_PAGE_SIZE;
}

function writePageSize(size: number): void {
  try {
    localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(size));
  } catch {
    /* ignore */
  }
}

/** 非美股默认：涨幅降序 */
const DEFAULT_SORT: SortState = { key: 'changePercent', dir: -1 };
/** stock-sdk 美股默认：总市值降序 */
const US_DEFAULT_SORT: SortState = { key: 'totalMarketCap', dir: -1 };
const US_SORT_STORAGE_KEY = 'ui.quotesUsSort';

const QUOTE_SORT_KEYS = new Set<string>([
  'code',
  'name',
  'concept',
  'limitReason',
  'price',
  'change',
  'changePercent',
  'changePercent5d',
  'changePercent10d',
  'changePercent20d',
  'changePercent60d',
  'changePercentYtd',
  ...TENCENT_EXTRA_KEYS,
  'volume',
  'amount',
  'pb',
  'pe',
  'totalMarketCap',
  'circulatingMarketCap',
  'open',
  'prevClose',
  'high',
  'low',
  'turnoverRate',
  'volumeRatio',
  'amplitude',
]);

function readUsSort(): SortState {
  try {
    const raw = localStorage.getItem(US_SORT_STORAGE_KEY);
    if (!raw) return US_DEFAULT_SORT;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return US_DEFAULT_SORT;
    const key = (parsed as { key?: unknown }).key;
    const dir = (parsed as { dir?: unknown }).dir;
    if (typeof key === 'string' && QUOTE_SORT_KEYS.has(key) && (dir === 1 || dir === -1)) {
      return { key: key as SortKey, dir };
    }
  } catch {
    /* ignore */
  }
  return US_DEFAULT_SORT;
}

function writeUsSort(sort: SortState): void {
  try {
    localStorage.setItem(US_SORT_STORAGE_KEY, JSON.stringify(sort));
  } catch {
    /* ignore */
  }
}

function nextSortState(prev: SortState, key: SortKey): SortState {
  if (prev.key === key) {
    return { key, dir: prev.dir === 1 ? -1 : 1 };
  }
  return { key, dir: key === 'name' || key === 'code' ? 1 : -1 };
}

const FALLBACK_TREE: TushareNavGroup[] = [
  {
    id: 'g_cn',
    label: '沪深京',
    children: [
      { id: 'cn', label: '全部A股', kind: 'legacy', table: 'quote' },
      { id: 'ts:limit', label: '涨跌停', kind: 'tushare', table: 'topic' },
      { id: 'ts:stk_limit', label: '涨跌停价', kind: 'tushare', table: 'topic' },
      { id: 'ts:suspend', label: '停复牌', kind: 'tushare', table: 'topic' },
      { id: 'ts:new_share', label: '新股', kind: 'tushare', table: 'topic' },
    ],
  },
  {
    id: 'g_hkus',
    label: '港美与扩展',
    children: [
      { id: 'hk', label: '港股', kind: 'legacy', table: 'quote' },
      { id: 'us', label: '美股', kind: 'legacy', table: 'quote' },
      { id: 'yf:METALS', label: '贵金属/能源', kind: 'legacy', table: 'quote' },
      { id: 'yf:COMMODITIES', label: '大宗商品', kind: 'legacy', table: 'quote' },
      { id: 'yf:CURRENCIES', label: '外汇', kind: 'legacy', table: 'quote' },
      { id: 'yf:CRYPTOCURRENCIES', label: '加密货币', kind: 'legacy', table: 'quote' },
      { id: 'yf:RATES', label: '利率', kind: 'legacy', table: 'quote' },
      { id: 'yf:US', label: '美国', kind: 'legacy', table: 'quote' },
      { id: 'yf:EUROPE', label: '欧洲', kind: 'legacy', table: 'quote' },
      { id: 'yf:ASIA', label: '亚洲', kind: 'legacy', table: 'quote' },
      { id: 'yf:GB', label: '英国', kind: 'legacy', table: 'quote' },
    ],
  },
  {
    id: 'g_board',
    label: '板块指数',
    children: [
      { id: 'ts:sw', label: '申万行业', kind: 'tushare', table: 'quote' },
      { id: 'ts:ths', label: '同花顺板块', kind: 'tushare', table: 'topic' },
      { id: 'ts:dc', label: '东财板块', kind: 'tushare', table: 'topic' },
    ],
  },
  {
    id: 'g_index',
    label: '指数 / 基金 / 衍生品',
    children: [
      { id: 'index', label: '国内指数', kind: 'legacy', table: 'quote' },
      { id: 'fund', label: '公募/场内基金', kind: 'legacy', table: 'quote' },
      { id: 'ts:etf', label: 'ETF日线', kind: 'tushare', table: 'quote' },
      { id: 'futures', label: '国内期货', kind: 'legacy', table: 'quote' },
      { id: 'ts:cb', label: '可转债', kind: 'tushare', table: 'quote' },
      { id: 'ts:opt', label: '期权合约', kind: 'tushare', table: 'topic' },
    ],
  },
  {
    id: 'g_flow',
    label: '资金与异动',
    children: [
      { id: 'ts:moneyflow', label: '个股资金流', kind: 'tushare', table: 'topic' },
      { id: 'ts:hsgt', label: '沪深港通', kind: 'tushare', table: 'topic' },
      { id: 'ts:top_list', label: '龙虎榜', kind: 'tushare', table: 'topic' },
      { id: 'ts:block_trade', label: '大宗交易', kind: 'tushare', table: 'topic' },
      { id: 'ts:margin', label: '两融汇总', kind: 'tushare', table: 'topic' },
      { id: 'ts:margin_detail', label: '两融明细', kind: 'tushare', table: 'topic' },
    ],
  },
  {
    id: 'g_research',
    label: '专题（二期）',
    children: [
      {
        id: 'ts:ph:fina',
        label: '财务与股东',
        kind: 'placeholder',
        table: 'topic',
        hint: '一期占位：财务/股东见开发计划 P2',
      },
      {
        id: 'ts:ph:news',
        label: '资讯公告',
        kind: 'placeholder',
        table: 'topic',
        hint: '一期占位：资讯额度单独评估',
      },
      {
        id: 'ts:ph:macro',
        label: '宏观利率',
        kind: 'placeholder',
        table: 'topic',
        hint: '一期占位：宏观列入 P1',
      },
    ],
  },
];

function flattenNav(tree: TushareNavGroup[]): MarketDef[] {
  const out: MarketDef[] = [];
  for (const g of tree) {
    for (const c of g.children || []) {
      out.push({
        id: c.id,
        label: c.label,
        group: c.kind === 'legacy' ? (c.id.startsWith('yf:') ? 'yfinance' : 'stock-sdk') : 'tushare',
        kind: c.kind,
        table: c.table,
        hint: c.hint,
      });
    }
  }
  return out;
}

/** 按重要性排列的列（本地 cache 行情默认） */
const COLUMNS: TushareCol[] = [
  { key: 'code', label: '代码', align: 'left' },
  { key: 'name', label: '名称', align: 'left' },
  { key: 'changePercent', label: '涨幅', align: 'right' },
  { key: 'riseSpeed', label: '涨速', align: 'right' },
  { key: 'changePercent5d', label: '5日涨幅', align: 'right' },
  { key: 'changePercent10d', label: '10日涨幅', align: 'right' },
  { key: 'changePercent20d', label: '20日涨幅', align: 'right' },
  { key: 'changePercent60d', label: '60日涨幅', align: 'right' },
  { key: 'changePercentYtd', label: '年初至今', align: 'right' },
  { key: 'price', label: '现价', align: 'right' },
  { key: 'change', label: '涨跌', align: 'right' },
  { key: 'avgPrice', label: '均价', align: 'right' },
  { key: 'volume', label: '成交量', align: 'right' },
  { key: 'amount', label: '成交额', align: 'right' },
  { key: 'outerVolume', label: '外盘', align: 'right' },
  { key: 'innerVolume', label: '内盘', align: 'right' },
  { key: 'orderDiff', label: '委差', align: 'right' },
  { key: 'turnoverRate', label: '换手率', align: 'right' },
  { key: 'volumeRatio', label: '量比', align: 'right' },
  { key: 'amplitude', label: '振幅', align: 'right' },
  { key: 'pe', label: '市盈率(TTM)', align: 'right' },
  { key: 'peDynamic', label: '市盈(动)', align: 'right' },
  { key: 'peStatic', label: '市盈(静)', align: 'right' },
  { key: 'pb', label: '市净率', align: 'right' },
  { key: 'totalMarketCap', label: '总市值', align: 'right' },
  { key: 'circulatingMarketCap', label: '流通市值', align: 'right' },
  { key: 'floatShares', label: '流通股本', align: 'right' },
  { key: 'totalShares', label: '总股本', align: 'right' },
  { key: 'open', label: '今开', align: 'right' },
  { key: 'prevClose', label: '昨收', align: 'right' },
  { key: 'high', label: '最高', align: 'right' },
  { key: 'low', label: '最低', align: 'right' },
  { key: 'limitUp', label: '涨停价', align: 'right' },
  { key: 'limitDown', label: '跌停价', align: 'right' },
  { key: 'high52w', label: '52周最高', align: 'right' },
  { key: 'low52w', label: '52周最低', align: 'right' },
  { key: 'quoteTime', label: '行情时间', align: 'right' },
  { key: 'stockType', label: '类型', align: 'left' },
  { key: 'currency', label: '币种', align: 'left' },
  { key: 'suspended', label: '停牌', align: 'right' },
];

/** A 股：名称后增加最终实控人 + 类型 + 概念列（板块模块同源）+ 涨跌停原因（选股宝池） */
const CN_COLUMNS: TushareCol[] = [
  { key: 'code', label: '代码', align: 'left' },
  { key: 'name', label: '名称', align: 'left' },
  { key: 'ultimateController', label: '最终实控人', align: 'left' },
  { key: 'controllerType', label: '实控人类型', align: 'left' },
  { key: 'concept', label: '概念', align: 'left' },
  { key: 'limitReason', label: '涨跌停原因', align: 'left' },
  ...COLUMNS.filter((c) => c.key !== 'code' && c.key !== 'name'),
];

/** 选股宝涨/跌停池：主题 + 驱动理由 + 个股原因 */
type LimitReasonInfo = {
  side: 'up' | 'down';
  theme: string;
  drive: string;
  reason: string;
  /** 相关题材名（过滤用，含主题材） */
  themes: string[];
};

type LimitReasonMap = Record<string, LimitReasonInfo>;

function pureAshareCode(raw: unknown): string {
  const s = String(raw ?? '').trim();
  const m = s.match(/(\d{6})/);
  return m ? m[1] : s.replace(/^(sh|sz|bj)/i, '').replace(/\.(SS|SZ|BJ)$/i, '');
}

/** 新浪 A 股图：分时 / 日 K（如 sh601138） */
function toSinaAshareSymbol(code: unknown): string | null {
  const pure = pureAshareCode(code);
  if (!/^\d{6}$/.test(pure)) return null;
  const { market, symbol } = parseStockCode(pure);
  if (market !== 'sh' && market !== 'sz' && market !== 'bj') return null;
  return `${market}${symbol}`;
}

function sinaMinChartUrl(sinaSymbol: string): string {
  return `https://image.sinajs.cn/newchart/min/n/${sinaSymbol}.gif`;
}

function sinaDailyChartUrl(sinaSymbol: string): string {
  return `https://image.sinajs.cn/newchart/daily/n/${sinaSymbol}.gif`;
}

type ChartPreviewState = {
  sinaSymbol: string;
  name: string;
  code: string;
  top: number;
  left: number;
};

function formatConceptNames(names: string[] | undefined | null): string {
  if (!names?.length) return '';
  return names.join('、');
}

function parseConceptItems(row: TopicRow): StockConceptItem[] {
  const items = row.conceptItems;
  if (Array.isArray(items) && items.length) {
    return items.filter((x) => x && String(x.name || '').trim());
  }
  const arr = row.concepts;
  if (Array.isArray(arr) && arr.length) {
    return arr
      .map((x) => String(x).trim())
      .filter(Boolean)
      .map((name) => ({ name, sources: ['eastmoney'] }));
  }
  const text = String(row.concept ?? '').trim();
  if (!text) return [];
  return text
    .split(/[、,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((name) => ({ name, sources: ['eastmoney'] }));
}

function parseConcepts(row: TopicRow): string[] {
  return parseConceptItems(row).map((x) => x.name);
}

function conceptSourceClass(sources: string[] | undefined): string {
  const set = new Set((sources || []).map((s) => String(s).toLowerCase()));
  const hasEm = set.has('eastmoney');
  const hasThs = set.has('ths');
  if (hasEm && hasThs) return styles.conceptTagBoth;
  if (hasThs) return styles.conceptTagThs;
  return styles.conceptTagEm;
}

function conceptSourceLabel(sources: string[] | undefined): string {
  const set = new Set((sources || []).map((s) => String(s).toLowerCase()));
  const parts: string[] = [];
  if (set.has('eastmoney')) parts.push('东财');
  if (set.has('ths')) parts.push('同花顺');
  return parts.length ? parts.join('+') : '未知来源';
}

function isLegacyMarket(m: MarketId): boolean {
  return !isTushareMarketId(m);
}

/** 去掉市场前缀与美股交易所后缀，便于 ORCL / usORCL / ORCL.OQ 互搜 */
function bareTicker(raw: string): string {
  let s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^(sh|sz|bj|hk|us)/, '');
  s = s.replace(/\.(oq|n|a|o|p|ob|pk|otc)$/i, '');
  return s;
}

/** 子序列模糊：needle 字符按序出现在 hay 中（短码/中文名容错） */
function fuzzySubsequence(hay: string, needle: string): boolean {
  if (!needle) return true;
  if (hay.includes(needle)) return true;
  if (needle.length < 2) return false;
  let i = 0;
  for (const ch of hay) {
    if (ch === needle[i]) i += 1;
    if (i >= needle.length) return true;
  }
  return false;
}

function rowMatchesQuery(
  row: { code?: string; name?: string; klineSymbol?: string },
  qRaw: string
): boolean {
  const q = qRaw.trim().toLowerCase();
  if (!q) return true;
  const code = String(row.code ?? '').toLowerCase();
  const name = String(row.name ?? '').toLowerCase();
  const kline = String(row.klineSymbol ?? '').toLowerCase();
  const codeBare = bareTicker(code);
  const klineBare = bareTicker(kline);
  const qBare = bareTicker(q);
  return (
    code.includes(q) ||
    name.includes(q) ||
    kline.includes(q) ||
    codeBare.includes(qBare) ||
    klineBare.includes(qBare) ||
    fuzzySubsequence(codeBare, qBare) ||
    fuzzySubsequence(name, q) ||
    fuzzySubsequence(klineBare, qBare)
  );
}

function searchRank(
  row: { code?: string; name?: string; klineSymbol?: string },
  qRaw: string
): number {
  const q = qRaw.trim().toLowerCase();
  const qBare = bareTicker(q);
  const codeBare = bareTicker(String(row.code ?? ''));
  const name = String(row.name ?? '').toLowerCase();
  if (codeBare === qBare) return 0;
  if (name === q) return 1;
  if (codeBare.startsWith(qBare)) return 2;
  if (name.startsWith(q)) return 3;
  if (codeBare.includes(qBare)) return 4;
  if (name.includes(q)) return 5;
  return 6;
}

function emptyRow(partial: Partial<QuoteRow> & Pick<QuoteRow, 'code' | 'name' | 'klineSymbol'>): QuoteRow {
  return {
    price: null,
    change: null,
    changePercent: null,
    changePercent5d: null,
    changePercent10d: null,
    changePercent20d: null,
    changePercent60d: null,
    changePercentYtd: null,
    volume: null,
    amount: null,
    pb: null,
    pe: null,
    peDynamic: null,
    peStatic: null,
    totalMarketCap: null,
    circulatingMarketCap: null,
    open: null,
    prevClose: null,
    high: null,
    low: null,
    turnoverRate: null,
    volumeRatio: null,
    amplitude: null,
    riseSpeed: null,
    outerVolume: null,
    innerVolume: null,
    orderDiff: null,
    avgPrice: null,
    limitUp: null,
    limitDown: null,
    high52w: null,
    low52w: null,
    floatShares: null,
    totalShares: null,
    quoteTime: null,
    stockType: null,
    currency: null,
    suspended: null,
    ...partial,
  };
}

function fromFullQuote(q: {
  code: string;
  name: string;
  price?: number;
  change?: number;
  changePercent?: number;
  changePercent5d?: number | null;
  changePercent20d?: number | null;
  changePercent60d?: number | null;
  changePercentYtd?: number | null;
  volume?: number;
  amount?: number;
  pb?: number | null;
  pe?: number | null;
  totalMarketCap?: number | null;
  circulatingMarketCap?: number | null;
  open?: number;
  prevClose?: number;
  high?: number;
  low?: number;
  turnoverRate?: number | null;
  volumeRatio?: number | null;
  amplitude?: number | null;
  market?: string;
} & Partial<QuoteRow>): QuoteRow {
  const raw = normalizeStockCode(q.code) || q.code;
  let displayCode = raw.replace(/^(sh|sz|bj|hk|us)/i, '') || raw;
  let klineSymbol = raw;
  if (q.market === 'HK' || /^hk/i.test(raw)) {
    // K 线页用 hk00700，避免与 A 股数字码混淆
    const pure = (raw.replace(/^hk/i, '') || raw).replace(/\D/g, '') || raw;
    const padded = pure.length <= 5 ? pure.padStart(5, '0') : pure;
    displayCode = padded;
    klineSymbol = `hk${padded}`;
  } else if (q.market === 'US' || /^us/i.test(raw)) {
    // 行情常返回 AAPL.OQ；K 线要 usAAPL（去掉交易所后缀）
    let ticker = raw.replace(/^us/i, '').toUpperCase();
    ticker = ticker.replace(/\.(OQ|N|A|O|P|OB|PK|OTC)$/i, '');
    displayCode = ticker;
    klineSymbol = `us${ticker}`;
  }
  return emptyRow({
    code: displayCode,
    name: q.name,
    klineSymbol,
    price: q.price ?? null,
    change: q.change ?? null,
    changePercent: q.changePercent ?? null,
    changePercent5d: q.changePercent5d ?? null,
    changePercent20d: q.changePercent20d ?? null,
    changePercent60d: q.changePercent60d ?? null,
    changePercentYtd: q.changePercentYtd ?? null,
    volume: q.volume ?? null,
    amount: q.amount ?? null,
    pb: q.pb ?? null,
    pe: q.pe ?? null,
    totalMarketCap: q.totalMarketCap ?? null,
    circulatingMarketCap: q.circulatingMarketCap ?? null,
    open: q.open ?? null,
    prevClose: q.prevClose ?? null,
    high: q.high ?? null,
    low: q.low ?? null,
    turnoverRate: q.turnoverRate ?? null,
    volumeRatio: q.volumeRatio ?? null,
    amplitude: q.amplitude ?? null,
    ...pickExtraFields(q),
  });
}

interface CacheSnapshotMeta {
  asOf: number | null;
  syncedAt: number | null;
  stale: boolean;
  syncing: boolean;
  source: string | null;
  total: number;
}

function itemToQuoteRow(item: Record<string, unknown>): QuoteRow {
  return emptyRow({
    code: String(item.code || ''),
    name: String(item.name || item.code || ''),
    klineSymbol: String(item.klineSymbol || item.code || ''),
    quoteReady: item.quoteReady !== false,
    price: (item.price as number | null) ?? null,
    change: (item.change as number | null) ?? null,
    changePercent: (item.changePercent as number | null) ?? null,
    changePercent5d: (item.changePercent5d as number | null) ?? null,
    changePercent20d: (item.changePercent20d as number | null) ?? null,
    changePercent60d: (item.changePercent60d as number | null) ?? null,
    changePercentYtd: (item.changePercentYtd as number | null) ?? null,
    volume: (item.volume as number | null) ?? null,
    amount: (item.amount as number | null) ?? null,
    pb: (item.pb as number | null) ?? null,
    pe: (item.pe as number | null) ?? null,
    totalMarketCap: (item.totalMarketCap as number | null) ?? null,
    circulatingMarketCap: (item.circulatingMarketCap as number | null) ?? null,
    open: (item.open as number | null) ?? null,
    prevClose: (item.prevClose as number | null) ?? null,
    high: (item.high as number | null) ?? null,
    low: (item.low as number | null) ?? null,
    turnoverRate: (item.turnoverRate as number | null) ?? null,
    volumeRatio: (item.volumeRatio as number | null) ?? null,
    amplitude: (item.amplitude as number | null) ?? null,
    ...pickExtraFields(item),
  });
}

/** 同源本地缓存快照；syncing 时短轮询直到行数稳定或超时 */
async function fetchCacheSnapshot(
  market: MarketId,
  force = false,
  onProgress?: ProgressFn
): Promise<{ rows: QuoteRow[]; meta: CacheSnapshotMeta }> {
  const qs = new URLSearchParams({ market: String(market), slim: '1' });
  if (force) qs.set('force', '1');

  const loadOnce = async () => {
    const res = await fetch(`/api/cache/snapshot?${qs}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '本地缓存读取失败');
    const items = (data.items || []) as Array<Record<string, unknown>>;
    const rows = items.map(itemToQuoteRow);
    const meta: CacheSnapshotMeta = {
      asOf: typeof data.as_of === 'number' ? data.as_of : null,
      syncedAt: typeof data.synced_at === 'number' ? data.synced_at : null,
      stale: Boolean(data.stale),
      syncing: Boolean(data.syncing),
      source: data.source ? String(data.source) : null,
      total: Number(data.total) || rows.length,
    };
    return { rows, meta };
  };

  let { rows, meta } = await loadOnce();
  onProgress?.(rows.length, Math.max(meta.total, rows.length, 1));

  // 已有缓存：立刻返回，后台 sync 不阻塞首屏（期货/yf 以前会在此干等）
  if (rows.length > 0) {
    return { rows, meta };
  }

  // 冷启动无数据：短轮询等待首批落库
  const deadline = Date.now() + 45_000;
  let stable = 0;
  let lastLen = 0;
  while (meta.syncing && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    const next = await loadOnce();
    rows = next.rows;
    meta = next.meta;
    onProgress?.(rows.length, Math.max(meta.total, rows.length, 1));
    if (rows.length > 0) {
      return { rows, meta };
    }
    if (rows.length === lastLen) {
      stable += 1;
      if (stable >= 6) break;
    } else {
      stable = 0;
      lastLen = rows.length;
    }
    if (!meta.syncing) break;
  }

  if (!rows.length && meta.syncing) {
    throw new Error('行情同步中，请稍后刷新');
  }
  if (!rows.length) {
    throw new Error(
      '本地缓存暂无数据。若设置了「仅本地」请改为「自动」或总览菜单切回「缓存（优先快照）」后再刷新'
    );
  }
  return { rows, meta };
}

/** 把前端补齐的行情写回本机 SQLite */
async function persistQuotesToCache(market: MarketId, rows: QuoteRow[]): Promise<void> {
  const items = rows
    .filter((r) => r.quoteReady && r.price != null)
    .map((r) => ({
      code: r.code,
      name: r.name,
      klineSymbol: r.klineSymbol,
      quoteReady: true,
      price: r.price,
      change: r.change,
      changePercent: r.changePercent,
      changePercent5d: r.changePercent5d,
      changePercent20d: r.changePercent20d,
      changePercent60d: r.changePercent60d,
      changePercentYtd: r.changePercentYtd,
      open: r.open,
      prevClose: r.prevClose,
      high: r.high,
      low: r.low,
      volume: r.volume,
      amount: r.amount,
      turnoverRate: r.turnoverRate,
      volumeRatio: r.volumeRatio,
      amplitude: r.amplitude,
      pe: r.pe,
      pb: r.pb,
      totalMarketCap: r.totalMarketCap,
      circulatingMarketCap: r.circulatingMarketCap,
      ...pickExtraFields(r),
    }));
  if (!items.length) return;
  try {
    await fetch('/api/cache/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ market: String(market), items, source: 'client' }),
    });
  } catch {
    /* 忽略回写失败 */
  }
}

function formatCacheTime(ts: number | null): string {
  if (ts == null || !Number.isFinite(ts)) return '--';
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function applyQuotePatch(row: QuoteRow, patch: Partial<QuoteRow>): QuoteRow {
  const nextName =
    patch.name && patch.name !== row.code
      ? patch.name
      : row.name !== row.code
        ? row.name
        : patch.name || row.name;
  return {
    ...row,
    ...patch,
    // 保留列表侧的代码/K 线符号（指数带 sh/sz 前缀等）
    code: row.code,
    klineSymbol: row.klineSymbol,
    name: nextName,
    quoteReady: true,
  };
}

function mergeQuoteMap(
  prev: QuoteRow[],
  map: Map<string, Partial<QuoteRow>>,
  requested: QuoteRow[]
): QuoteRow[] {
  const requestedCodes = new Set(requested.map((r) => r.code));
  return prev.map((row) => {
    const hit =
      map.get(row.code) ||
      map.get(row.klineSymbol) ||
      map.get(row.code.replace(/^0+/, '') || row.code);
    if (hit) return applyQuotePatch(row, hit);
    // 已请求但无数据：标记 ready，避免死循环
    if (requestedCodes.has(row.code) && !row.quoteReady) {
      return { ...row, quoteReady: true };
    }
    return row;
  });
}

type ProgressFn = (done: number, total: number) => void;

/** 按市场批量补齐行情，返回 code → patch */
async function fetchQuotesForMarket(
  market: MarketId,
  rows: QuoteRow[],
  onProgress?: ProgressFn,
  force = false
): Promise<Map<string, Partial<QuoteRow>>> {
  const map = new Map<string, Partial<QuoteRow>>();
  if (!rows.length) return map;
  const codes = rows.map((r) => r.code);
  const total = rows.length;
  onProgress?.(0, total);

  if (String(market).startsWith('yf:')) {
    const qs = new URLSearchParams({ symbols: codes.join(',') });
    if (force) qs.set('refresh', '1');
    const qRes = await fetch(`/api/yf/quotes?${qs}`);
    const qData = await qRes.json();
    if (!qData.ok) {
      onProgress?.(total, total);
      return map;
    }
    for (const q of (qData.quotes || []) as Array<Record<string, number | null | string>>) {
      map.set(String(q.code), {
        price: (q.price as number | null) ?? null,
        change: (q.change as number | null) ?? null,
        changePercent: (q.changePercent as number | null) ?? null,
        open: (q.open as number | null) ?? null,
        prevClose: (q.prevClose as number | null) ?? null,
        high: (q.high as number | null) ?? null,
        low: (q.low as number | null) ?? null,
        volume: (q.volume as number | null) ?? null,
        amount: (q.amount as number | null) ?? null,
        amplitude: (q.amplitude as number | null) ?? null,
      });
    }
    onProgress?.(total, total);
    return map;
  }

  if (market === 'cn' || market === 'index') {
    const req = rows.map((r) => r.klineSymbol || r.code);
    const quotes = await getFullQuotes(req, false);
    for (const q of quotes) {
      const row = fromFullQuote(q);
      map.set(row.code, row);
      map.set(String(q.code).replace(/^(sh|sz|bj)/i, ''), row);
    }
    onProgress?.(total, total);
    return map;
  }

  if (market === 'hk') {
    const req = codes.map((c) => c.replace(/\D/g, '').padStart(5, '0'));
    const quotes = await getHkQuotes(req);
    for (const q of quotes) {
      const row = fromFullQuote({ ...q, market: 'HK' });
      map.set(row.code, row);
      map.set(row.code.replace(/^0+/, '') || row.code, row);
    }
    onProgress?.(total, total);
    return map;
  }

  if (market === 'us') {
    const quotes = await getUsQuotes(codes);
    for (const q of quotes) {
      const row = fromFullQuote({ ...q, market: 'US' });
      map.set(row.code, row);
      map.set(String(q.code).replace(/\.\w+$/, ''), row);
    }
    onProgress?.(total, total);
    return map;
  }

  if (market === 'fund') {
    const quotes = await getFundQuotes(codes);
    for (const q of quotes) {
      map.set(q.code, {
        name: q.name,
        price: q.nav ?? null,
        change: q.change ?? null,
        changePercent: q.change ?? null,
        prevClose: q.accNav ?? null,
      });
    }
    onProgress?.(total, total);
    return map;
  }

  if (market === 'futures') {
    // 优先 futsseapi 现货（push2his/kline 常断）；再按需回退日 K
    try {
      const spot = await getDomesticFuturesSpotMap({ force });
      let done = 0;
      for (const r of rows) {
        const hit = spot.get(r.code.toLowerCase());
        if (hit && hit.price != null) {
          map.set(r.code, {
            name: hit.name || r.name,
            price: hit.price,
            change: hit.change,
            changePercent: hit.changePercent,
            open: hit.open,
            high: hit.high,
            low: hit.low,
            prevClose: hit.prevClose,
            volume: hit.volume,
            amount: hit.amount,
          });
        }
        done += 1;
        onProgress?.(done, total);
      }
    } catch {
      /* spot 失败再走日 K */
    }

    const missing = rows.filter((r) => !map.has(r.code));
    if (missing.length) {
      let done = rows.length - missing.length;
      const concurrency = 4;
      for (let i = 0; i < missing.length; i += concurrency) {
        const chunk = missing.slice(i, i + concurrency);
        await Promise.all(
          chunk.map(async (r) => {
            try {
              const last = await getFuturesLastBar(r.code);
              if (!last) return;
              map.set(r.code, {
                name: last.name || r.name,
                price: last.close ?? null,
                change: last.change ?? null,
                changePercent: last.changePercent ?? null,
                open: last.open ?? null,
                high: last.high ?? null,
                low: last.low ?? null,
                volume: last.volume ?? null,
                amount: last.amount != null ? Number(last.amount) / 10000 : null,
                amplitude: last.amplitude ?? null,
                prevClose:
                  last.close != null && last.change != null
                    ? Number(last.close) - Number(last.change)
                    : null,
              });
            } catch {
              /* ignore */
            } finally {
              done += 1;
              onProgress?.(done, total);
            }
          })
        );
      }
    }
    onProgress?.(total, total);
    return map;
  }

  onProgress?.(total, total);
  return map;
}

async function loadFromSdkBatch(
  m: 'hk' | 'us',
  onProgress?: ProgressFn,
  force = false
): Promise<{ rows: QuoteRow[]; meta: CacheSnapshotMeta }> {
  // 文档 quotes.hk / quotes.us 同源腾讯；全市场用 batch（与 sdk.ts getAll* 一致）
  // 注意：仅本地缓存为空时作回退；勿在日常刷新走此路径（美股 1 万+ 会卡死页面）
  const quotes =
    m === 'hk'
      ? await getAllHKQuotes({ onProgress, force })
      : await getAllUSQuotes({ onProgress, force });
  const marketTag = m === 'hk' ? 'HK' : 'US';
  const rows = (Array.isArray(quotes) ? quotes : []).map((q) => {
    const row = fromFullQuote({ ...(q as Parameters<typeof fromFullQuote>[0]), market: marketTag });
    return { ...row, quoteReady: true };
  });
  void persistQuotesToCache(m, rows);
  const now = Date.now() / 1000;
  return {
    rows,
    meta: {
      asOf: now,
      syncedAt: now,
      stale: false,
      syncing: false,
      source: 'stock-sdk',
      total: rows.length,
    },
  };
}

/** 港美：读本地快照（slim）；空/失败返回 null，不阻塞 */
async function peekCacheSnapshot(
  market: 'hk' | 'us',
  force = false
): Promise<{
  rows: QuoteRow[];
  meta: CacheSnapshotMeta;
} | null> {
  try {
    const qs = new URLSearchParams({ market, slim: '1' });
    if (force) qs.set('force', '1');
    const res = await fetch(`/api/cache/snapshot?${qs}`);
    const data = await res.json();
    if (!data.ok) return null;
    const items = (data.items || []) as Array<Record<string, unknown>>;
    if (!items.length) return null;
    return {
      rows: items.map(itemToQuoteRow),
      meta: {
        asOf: typeof data.as_of === 'number' ? data.as_of : null,
        syncedAt: typeof data.synced_at === 'number' ? data.synced_at : null,
        stale: Boolean(data.stale),
        syncing: Boolean(data.syncing),
        source: data.source ? String(data.source) : null,
        total: Number(data.total) || items.length,
      },
    };
  } catch {
    return null;
  }
}

async function loadMarketRows(
  m: MarketId,
  onProgress?: ProgressFn,
  force = false
): Promise<{ rows: QuoteRow[]; meta: CacheSnapshotMeta }> {
  // 港美：始终先读本机 SQLite（force 只触发后台同步）；仅缓存为空才回退浏览器全市场批拉
  if (m === 'hk' || m === 'us') {
    const cached = await peekCacheSnapshot(m, force);
    if (cached?.rows.length) {
      onProgress?.(cached.rows.length, cached.rows.length);
      return cached;
    }
    return loadFromSdkBatch(m, onProgress, force);
  }
  return fetchCacheSnapshot(m, force, onProgress);
}

function watchlistCodeOf(row: QuoteRow, market: MarketId): string | null {
  // 自选统一存带市场前缀的 klineSymbol（sh/sz/bj/hk/us）；yfinance/期货暂不支持
  if (String(market).startsWith('yf:') || market === 'futures') return null;
  if (market === 'cn' || market === 'fund' || market === 'index') {
    return normalizeStockCode(row.klineSymbol) || row.code;
  }
  if (market === 'hk') {
    return normalizeStockCode(row.klineSymbol) || normalizeStockCode(`hk${row.code}`);
  }
  if (market === 'us') {
    return normalizeStockCode(row.klineSymbol) || normalizeStockCode(`us${row.code}`);
  }
  return null;
}

function compareValues(a: unknown, b: unknown, dir: 1 | -1): number {
  const av = a;
  const bv = b;
  const aNull = av === null || av === undefined || av === '';
  const bNull = bv === null || bv === undefined || bv === '';
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;
  if (typeof av === 'number' && typeof bv === 'number') {
    return (av - bv) * dir;
  }
  return String(av).localeCompare(String(bv), 'zh-CN') * dir;
}

function numOf(row: TopicRow, key: string): number | null {
  const v = row[key];
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function formatCell(key: SortKey, row: TopicRow): ReactNode {
  switch (key) {
    case 'code':
      return String(row.code ?? '--');
    case 'name':
      return String(row.name ?? '--');
    case 'concept': {
      const text = String(row.concept ?? '').trim();
      return text || '--';
    }
    case 'ultimateController': {
      const text = String(row.ultimateController ?? '').trim();
      return text || '--';
    }
    case 'controllerType': {
      const text = String(row.controllerType ?? '').trim();
      return text || '--';
    }
    case 'changePercent':
    case 'changePercent5d':
    case 'changePercent10d':
    case 'changePercent20d':
    case 'changePercent60d':
    case 'changePercentYtd':
    case 'riseSpeed':
    case 'pctChg':
    case 'pctChange': {
      const n =
        numOf(row, key) ??
        (key === 'pctChg' || key === 'pctChange' ? numOf(row, 'changePercent') : null);
      return <span className={getChangeColorClass(n)}>{formatPercent(n)}</span>;
    }
    case 'change': {
      const n = numOf(row, 'change');
      return (
        <span className={getChangeColorClass(n)}>
          {n == null ? '--' : `${n > 0 ? '+' : ''}${n.toFixed(2)}`}
        </span>
      );
    }
    case 'price':
    case 'open':
    case 'prevClose':
    case 'high':
    case 'low':
    case 'close':
    case 'avgPrice':
    case 'limitUp':
    case 'limitDown':
    case 'high52w':
    case 'low52w':
    case 'upLimit':
    case 'downLimit':
    case 'exercisePrice':
      return formatPrice(numOf(row, key));
    case 'volume':
    case 'outerVolume':
    case 'innerVolume':
    case 'orderDiff':
      return formatVolume(numOf(row, key));
    case 'amount':
    case 'fdAmount':
    case 'lBuy':
    case 'lSell':
    case 'netAmount':
    case 'netMfAmount':
    case 'rzye':
    case 'rzmre':
    case 'rzche':
    case 'rqye':
    case 'rzrqye':
    case 'buySmAmount':
    case 'sellSmAmount':
    case 'buyMdAmount':
    case 'sellMdAmount':
    case 'buyLgAmount':
    case 'sellLgAmount':
    case 'buyElgAmount':
    case 'sellElgAmount':
    case 'northMoney':
    case 'southMoney':
    case 'hgt':
    case 'sgt':
    case 'ggtSs':
    case 'ggtSz':
      return formatAmount(numOf(row, key));
    case 'pb':
    case 'pe':
    case 'peDynamic':
    case 'peStatic':
    case 'volumeRatio':
    case 'bondOverRate':
    case 'extra':
    case 'vol':
    case 'rqmcl':
    case 'openTimes':
    case 'limitTimes':
    case 'count': {
      const n = numOf(row, key);
      return n == null ? '--' : n.toFixed(key === 'count' || key === 'openTimes' || key === 'limitTimes' ? 0 : 2);
    }
    case 'turnoverRate':
    case 'amplitude':
      return formatPercent(numOf(row, key), false);
    case 'totalMarketCap':
    case 'circulatingMarketCap':
      return formatMarketCap(numOf(row, key));
    case 'floatShares':
    case 'totalShares':
      return formatShares(numOf(row, key));
    case 'quoteTime':
      return formatQuoteTime(row.quoteTime);
    case 'suspended': {
      const n = numOf(row, 'suspended');
      if (n == null) return '--';
      return n ? '是' : '否';
    }
    default: {
      const v = row[key];
      if (v == null || v === '') return '--';
      if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '--';
      return String(v);
    }
  }
}

function quoteToTopic(row: QuoteRow): TopicRow {
  return { ...row };
}

/** 概念标签：单行展示，放不下时省略号弹出剩余；颜色区分来源 */
function ConceptTagsCell({
  items,
  activeFilters,
  onTagClick,
}: {
  items: StockConceptItem[];
  activeFilters: string[];
  onTagClick: (name: string, e: ReactMouseEvent) => void;
}) {
  const cellRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState(items.length);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });

  const tagClass = useCallback(
    (item: StockConceptItem) =>
      `${styles.conceptTag} ${conceptSourceClass(item.sources)}${
        activeFilters.includes(item.name) ? ` ${styles.conceptTagActive}` : ''
      }`,
    [activeFilters]
  );

  const updateVisible = useCallback(() => {
    const cell = cellRef.current;
    const measure = measureRef.current;
    if (!cell || !measure || items.length === 0) {
      setVisibleCount(items.length);
      return;
    }
    const avail = cell.clientWidth;
    if (avail <= 0) {
      setVisibleCount(items.length);
      return;
    }
    const kids = Array.from(measure.children) as HTMLElement[];
    const gap = 4;
    const moreW = 28;
    let used = 0;
    let count = 0;
    for (let i = 0; i < kids.length; i++) {
      const w = kids[i].offsetWidth;
      const isLast = i === kids.length - 1;
      const budget = isLast ? avail : avail - moreW - gap;
      const next = used + (count > 0 ? gap : 0) + w;
      if (next <= budget) {
        used = next;
        count += 1;
      } else {
        break;
      }
    }
    if (count >= items.length) {
      setVisibleCount(items.length);
      return;
    }
    setVisibleCount(count);
  }, [items]);

  useLayoutEffect(() => {
    updateVisible();
  }, [updateVisible, items, activeFilters]);

  useEffect(() => {
    const cell = cellRef.current;
    if (!cell || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateVisible());
    ro.observe(cell);
    return () => ro.disconnect();
  }, [updateVisible]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t)) return;
      if (moreBtnRef.current?.contains(t)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const openMenu = (e: ReactMouseEvent) => {
    e.stopPropagation();
    const btn = moreBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = 260;
    const maxH = Math.min(280, window.innerHeight - 16);
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - width - 8)
    );
    let top = rect.bottom + 4;
    if (top + maxH > window.innerHeight - 8) {
      top = Math.max(8, rect.top - maxH - 4);
    }
    setMenuPos({ top, left });
    setMenuOpen((v) => !v);
  };

  if (!items.length) return <>--</>;

  const visible = items.slice(0, visibleCount);
  const restCount = Math.max(0, items.length - visibleCount);
  const showMore = restCount > 0;

  return (
    <>
      <span className={styles.conceptCell} ref={cellRef}>
        <span className={styles.conceptMeasure} ref={measureRef} aria-hidden>
          {items.map((item) => (
            <span key={item.name} className={`${styles.conceptTag} ${conceptSourceClass(item.sources)}`}>
              {item.name}
            </span>
          ))}
        </span>
        <span className={styles.conceptRow}>
          {visible.map((item) => (
            <button
              key={item.name}
              type="button"
              className={tagClass(item)}
              title={`${item.name} · ${conceptSourceLabel(item.sources)}`}
              onClick={(e) => onTagClick(item.name, e)}
            >
              {item.name}
            </button>
          ))}
          {showMore && (
            <button
              type="button"
              ref={moreBtnRef}
              className={styles.conceptMoreBtn}
              title={`还有 ${restCount} 个概念`}
              aria-label={`还有 ${restCount} 个概念`}
              aria-expanded={menuOpen}
              onClick={openMenu}
            >
              …
            </button>
          )}
        </span>
      </span>
      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            className={styles.conceptOverflowMenu}
            style={{ top: menuPos.top, left: menuPos.left }}
            role="menu"
            aria-label="更多概念"
          >
            <div className={styles.conceptOverflowTitle}>
              概念（{items.length}）
              {activeFilters.length > 0 ? ` · 已选 ${activeFilters.length}` : ''}
              <span className={styles.conceptLegend}>
                <i className={styles.conceptTagEm} />东财
                <i className={styles.conceptTagThs} />同花顺
                <i className={styles.conceptTagBoth} />双源
              </span>
            </div>
            <div className={styles.conceptOverflowList}>
              {items.map((item) => {
                const selected = activeFilters.includes(item.name);
                return (
                  <button
                    key={item.name}
                    type="button"
                    role="menuitem"
                    className={`${tagClass(item)}`}
                    title={`${item.name} · ${conceptSourceLabel(item.sources)}`}
                    aria-pressed={selected}
                    onClick={(e) => {
                      onTagClick(item.name, e);
                      setMenuOpen(false);
                    }}
                  >
                    {item.name}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

/** 涨跌停原因：主题标签 + 驱动理由 + 个股原因（截断，悬停看全文） */
function LimitReasonCell({
  info,
  activeTheme,
  onThemeClick,
}: {
  info: LimitReasonInfo | null | undefined;
  activeTheme: string | null;
  onThemeClick: (theme: string, e: ReactMouseEvent) => void;
}) {
  if (!info || (!info.theme && !info.drive && !info.reason)) {
    return <span className={styles.limitReasonEmpty}>--</span>;
  }
  const themeActive = Boolean(info.theme && activeTheme === info.theme);
  return (
    <span className={styles.limitReasonCell}>
      {info.theme ? (
        <button
          type="button"
          className={`${styles.limitThemeTag} ${
            info.side === 'up' ? styles.limitThemeUp : styles.limitThemeDown
          }${themeActive ? ` ${styles.limitThemeActive}` : ''}`}
          title={`按涨跌停主题过滤：${info.theme}`}
          onClick={(e) => onThemeClick(info.theme, e)}
        >
          {info.theme}
        </button>
      ) : null}
      {info.drive ? (
        <span className={styles.limitDrive} title={info.drive}>
          {info.drive}
        </span>
      ) : null}
      {info.reason ? (
        <span className={styles.limitStockReason} title={info.reason}>
          {info.reason}
        </span>
      ) : null}
    </span>
  );
}

export function QuotesMarket() {
  const toast = useToast();
  const isInWatchlist = useIsInWatchlist();
  const { settings } = useAppSettings();
  const {
    tracks,
    softVersion,
    completedLanes,
    requestSyncMarket,
    requestSyncLane,
  } = useSyncStatus();
  const [navTree, setNavTree] = useState<TushareNavGroup[]>(FALLBACK_TREE);
  const markets = useMemo(() => flattenNav(navTree), [navTree]);
  const [market, setMarket] = useState<MarketId>('cn');
  const [rows, setRows] = useState<TopicRow[]>([]);
  const [baseColumns, setBaseColumns] = useState<TushareCol[]>(() =>
    withActionColumns(CN_COLUMNS)
  );
  const [columnPrefs, setColumnPrefs] = useState<ColumnConfig[]>(() =>
    mergeQuotesColumnPrefs('cn', withActionColumns(CN_COLUMNS))
  );
  const [showColumnPanel, setShowColumnPanel] = useState(false);
  const [pageFullscreen, setPageFullscreen] = useState(false);
  const [isCompact, setIsCompact] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(QUOTES_COMPACT_MQ).matches : false
  );
  const [marketSheetOpen, setMarketSheetOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuWrapRef = useRef<HTMLDivElement>(null);
  /** A 股概念 AND 过滤 */
  const [conceptFilters, setConceptFilters] = useState<string[]>([]);
  const [showConceptPicker, setShowConceptPicker] = useState(false);
  const [conceptPickerQuery, setConceptPickerQuery] = useState('');
  /** 涨跌停主题过滤（来自选股宝涨/跌停池） */
  const [limitReasonMap, setLimitReasonMap] = useState<LimitReasonMap>({});
  const [ultimateControllerMap, setUltimateControllerMap] = useState<
    Record<string, UltimateControllerInfo>
  >({});
  /** A 股最终实控人分段姓名过滤（如「梁俊丰;梁健锋」中的单人） */
  const [controllerFilter, setControllerFilter] = useState<string | null>(null);
  const [controllerFilterCodes, setControllerFilterCodes] = useState<Set<string> | null>(
    null
  );
  /** A 股实控人类型过滤（国有 / 自然人 等） */
  const [controllerTypeFilter, setControllerTypeFilter] = useState<string | null>(null);
  const [controllerTypeFilterCodes, setControllerTypeFilterCodes] = useState<Set<string> | null>(
    null
  );
  const [limitThemeFilter, setLimitThemeFilter] = useState<string | null>(null);
  /** 悬停代码/名称：新浪分时+日 K 预览 */
  const [chartPreview, setChartPreview] = useState<ChartPreviewState | null>(null);
  const chartPreviewHideTimerRef = useRef<number | null>(null);
  const [conceptPickerPos, setConceptPickerPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });
  const conceptAddBtnRef = useRef<HTMLButtonElement>(null);
  const conceptPickerRef = useRef<HTMLDivElement>(null);
  const [tableKind, setTableKind] = useState<'quote' | 'topic'>('quote');
  const [tradeDate, setTradeDate] = useState('');
  const [tradeDateInput, setTradeDateInput] = useState('');
  const [placeholderHint, setPlaceholderHint] = useState('');
  const [loading, setLoading] = useState(true);
  const [pageLoading, setPageLoading] = useState(false);
  const [loadHint, setLoadHint] = useState('加载中…');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');
  const [cacheMeta, setCacheMeta] = useState<CacheSnapshotMeta | null>(null);
  /** 本轨刚同步完成时短暂展示「同步成功」（不以 snapshot 的 sticky syncing 为准） */
  const [syncSucceeded, setSyncSucceeded] = useState(false);
  /** A 股日 K 全量入库进度 */
  const [klineBulk, setKlineBulk] = useState<{
    active: boolean;
    total: number;
    done: number;
    ok: number;
    skip: number;
    fail: number;
    message: string;
    current: string | null;
  } | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>(DEFAULT_SORT.key);
  const [sortDir, setSortDir] = useState<1 | -1>(DEFAULT_SORT.dir);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(readPageSize);
  const [query, setQuery] = useState('');
  /** 代码表搜索补缺（快照里没有的标的，如美股 ORCL） */
  const [catalogHits, setCatalogHits] = useState<TopicRow[]>([]);
  /** 刷新后下一次补行情跳过服务端日 K 缓存 */
  const forceQuotesRef = useRef(false);
  /** 离开美股前记住的非美股排序，切回其他市场时恢复 */
  const nonUsSortRef = useRef<SortState>(DEFAULT_SORT);
  const marketLane = laneOf(market);
  const laneTrack = tracks.find((t) => t.lane === marketLane);
  /** 真实后台同步：仅顶栏轨进度 active，不用 snapshot 乐观 syncing */
  const nodeSyncing = Boolean(laneTrack?.active);

  const displayColumns = useMemo(() => {
    const byKey = new Map(baseColumns.map((col) => [col.key, col]));
    return columnPrefs
      .filter((pref) => pref.visible && pref.key !== ACTION_WATCHLIST_KEY)
      .map((pref) => byKey.get(pref.key))
      .filter((col): col is TushareCol => Boolean(col));
  }, [baseColumns, columnPrefs]);

  const showWatchlistCol = useMemo(
    () => columnPrefs.some((pref) => pref.key === ACTION_WATCHLIST_KEY && pref.visible),
    [columnPrefs]
  );

  const applyMarketColumns = useCallback((marketId: MarketId, defaults: TushareCol[]) => {
    const cols = withActionColumns(defaults);
    const compact =
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('quotes-compact');
    setBaseColumns(cols);
    setColumnPrefs(mergeQuotesColumnPrefs(marketId, cols, { compact }));
  }, []);

  const persistColumnPrefs = useCallback(
    (marketId: MarketId, next: ColumnConfig[]) => {
      setColumnPrefs(next);
      saveTableColumns(quotesColumnStorageKey(marketId), next);
    },
    []
  );

  useEffect(() => {
    const mq = window.matchMedia(QUOTES_COMPACT_MQ);
    const sync = () => {
      const on = mq.matches;
      setIsCompact(on);
      document.documentElement.classList.toggle('quotes-compact', on);
      if (!on) {
        setMarketSheetOpen(false);
        setMoreMenuOpen(false);
      }
    };
    sync();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync);
      return () => {
        mq.removeEventListener('change', sync);
        document.documentElement.classList.remove('quotes-compact');
      };
    }
    mq.addListener(sync);
    return () => {
      mq.removeListener(sync);
      document.documentElement.classList.remove('quotes-compact');
    };
  }, []);

  // 竖屏且无已存列偏好时，套用四列默认（不覆盖用户自定义）
  useEffect(() => {
    if (!isCompact || !baseColumns.length) return;
    if (getTableColumns(quotesColumnStorageKey(market))?.length) return;
    setColumnPrefs(mergeQuotesColumnPrefs(market, baseColumns, { compact: true }));
  }, [isCompact, market, baseColumns]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!moreMenuWrapRef.current?.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreMenuOpen(false);
        setMarketSheetOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen, marketSheetOpen]);

  const handleResetColumns = useCallback(() => {
    const next = defaultsToPrefs(baseColumns, { compact: isCompact });
    persistColumnPrefs(market, next);
  }, [baseColumns, isCompact, market, persistColumnPrefs]);

  const handleToggleColumn = useCallback(
    (columnKey: string) => {
      if (LOCKED_COLUMN_KEYS.has(columnKey)) return;
      const next = columnPrefs.map((col) =>
        col.key === columnKey ? { ...col, visible: !col.visible } : col
      );
      if (!next.some((col) => col.visible)) return;
      persistColumnPrefs(market, next);
    },
    [columnPrefs, market, persistColumnPrefs]
  );

  const handleMoveColumn = useCallback(
    (columnKey: string, direction: -1 | 1) => {
      const index = columnPrefs.findIndex((col) => col.key === columnKey);
      if (index < 0) return;
      const target = index + direction;
      if (target < 0 || target >= columnPrefs.length) return;
      const next = [...columnPrefs];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      persistColumnPrefs(market, next);
    },
    [columnPrefs, market, persistColumnPrefs]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const cat = await fetchTushareCatalog();
      if (!cancelled && cat?.tree?.length) setNavTree(cat.tree);
      const td = await fetchTushareTradeDate();
      if (!cancelled && td.trade_date) {
        setTradeDate(td.trade_date);
        setTradeDateInput(td.trade_date);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadMarket = useCallback(
    async (m: MarketId, force = false, dateOverride?: string, soft = false) => {
      const def = markets.find((x) => x.id === m);
      const label = def?.label || String(m);
      if (!soft) {
        setLoading(true);
        setPageLoading(false);
        setError('');
        setCacheMeta(null);
        setPlaceholderHint('');
        setProgress({ done: 0, total: 0 });
      }

      // 占位节点
      if (def?.kind === 'placeholder' || m.startsWith('ts:ph:')) {
        setRows([]);
        setTableKind('topic');
        applyMarketColumns(m, []);
        setPlaceholderHint(def?.hint || '一期占位，后续迭代开通');
        setLoadHint(label);
        setLoading(false);
        return;
      }

      // Tushare 专题 / 新市场
      if (isTushareMarketId(m)) {
        const td = dateOverride || tradeDateInput || tradeDate;
        if (!soft) setLoadHint(`正在加载${label}${td ? `（${td}）` : ''}…`);
        try {
          const data = await fetchTushareMarket(m, td || undefined);
          if (!data.ok) {
            if (!soft) {
              setRows([]);
              setError(data.error || '加载失败');
              applyMarketColumns(m, COLUMNS);
              setTableKind('topic');
            }
            return;
          }
          if (data.placeholder) {
            setRows([]);
            setPlaceholderHint(data.hint || '一期占位');
            applyMarketColumns(m, []);
            setTableKind('topic');
            setLoadHint(label);
            return;
          }
          if (data.trade_date) {
            setTradeDate(data.trade_date);
            setTradeDateInput(data.trade_date);
          }
          const cols = (data.columns && data.columns.length ? data.columns : COLUMNS) as TushareCol[];
          applyMarketColumns(m, cols);
          setTableKind((data.table as 'quote' | 'topic') || 'topic');
          setRows((data.items || []) as TopicRow[]);
          setCacheMeta({
            asOf: typeof data.as_of === 'number' ? data.as_of : Date.now() / 1000,
            syncedAt:
              typeof data.synced_at === 'number' ? data.synced_at : Date.now() / 1000,
            stale: Boolean(data.stale),
            syncing: Boolean(data.syncing),
            source: data.source ? `tushare:${data.source}` : 'tushare',
            total: data.total || (data.items || []).length,
          });
          if (!soft) setPage(1);
          setLoadHint(`${label}加载完成（${data.total ?? data.items?.length ?? 0} 条）`);
          setProgress({
            done: data.total || 0,
            total: data.total || 0,
          });
        } catch (e) {
          if (!soft) {
            setRows([]);
            setError(e instanceof Error ? e.message : String(e));
          }
        } finally {
          if (!soft) setLoading(false);
        }
        return;
      }

      // 本地 cache / sdk 原路径
      const fullSnap = m === 'cn' || m === 'hk' || m === 'us';
      if (!soft) {
        applyMarketColumns(m, m === 'cn' ? CN_COLUMNS : COLUMNS);
        setTableKind('quote');
        setLoadHint(
          force
            ? `正在刷新${label}本地缓存…`
            : fullSnap
              ? `正在加载${label}行情（本地缓存）…`
              : `正在加载${label}列表…`
        );
      }
      try {
        const { rows: next, meta } = await loadMarketRows(
          m,
          (done, total) => {
            setProgress({ done, total });
            setLoadHint(`正在同步${label}行情 ${done}/${total}…`);
          },
          force
        );
        // 先展示行情；概念仅 A 股按页补齐。港美全市场（1万+）避免二次 Map 合并卡主线程
        if (m === 'cn') {
          setRows((prev) => {
            const prevBy = new Map(
              prev.map((r) => [String(r.code || '').replace(/^(sh|sz|bj)/i, ''), r])
            );
            return next.map((row) => {
              const topic = quoteToTopic(row);
              const pure = String(topic.code || '').replace(/^(sh|sz|bj)/i, '');
              const old = prevBy.get(pure);
              if (old?.conceptItems && Array.isArray(old.conceptItems) && old.conceptItems.length) {
                return {
                  ...topic,
                  conceptItems: old.conceptItems,
                  concepts: old.concepts ?? null,
                  concept: old.concept ?? null,
                };
              }
              return topic;
            });
          });
        } else {
          setRows(next.map(quoteToTopic));
        }
        setCacheMeta(meta);
        if (!soft) setPage(1);
        if (fullSnap) {
          setLoadHint(
            meta.stale
              ? `${label}已显示缓存（${next.length} 只）`
              : `${label}行情加载完成（${next.length} 只）`
          );
          setProgress({ done: next.length, total: next.length });
        } else {
          setLoadHint('列表已就绪，正在加载行情…');
          setProgress({ done: 0, total: Math.min(pageSize, next.length) });
        }
      } catch (e) {
        if (!soft) {
          setRows([]);
          setCacheMeta(null);
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (!soft) setLoading(false);
      }
    },
    [markets, tradeDate, tradeDateInput, applyMarketColumns, pageSize]
  );

  useEffect(() => {
    loadMarket(market, false);
    // 仅市场切换触发；交易日由手动应用
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market]);

  useEffect(() => {
    if (!pageFullscreen) {
      delete document.documentElement.dataset.pageFullscreen;
      return;
    }
    document.documentElement.dataset.pageFullscreen = '1';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showConceptPicker) {
          setShowConceptPicker(false);
          return;
        }
        setPageFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      delete document.documentElement.dataset.pageFullscreen;
    };
  }, [pageFullscreen, showConceptPicker]);

  const updateConceptPickerPos = useCallback(() => {
    const btn = conceptAddBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = 240;
    const maxH = Math.min(320, window.innerHeight - 16);
    const gap = 4;
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - width - 8)
    );
    let top = rect.bottom + gap;
    if (top + maxH > window.innerHeight - 8) {
      top = Math.max(8, rect.top - maxH - gap);
    }
    setConceptPickerPos({ top, left });
  }, []);

  useEffect(() => {
    if (!showConceptPicker) return;
    updateConceptPickerPos();
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (conceptPickerRef.current?.contains(t)) return;
      if (conceptAddBtnRef.current?.contains(t)) return;
      setShowConceptPicker(false);
    };
    const onReposition = () => updateConceptPickerPos();
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [showConceptPicker, updateConceptPickerPos]);

  // 后台同步完成后 softReload 当前市场（无蒙层）+ 提示同步成功
  useEffect(() => {
    if (!softVersion || !completedLanes.length) return;
    if (!completedLanes.includes(marketLane)) return;
    setSyncSucceeded(true);
    void loadMarket(market, false, undefined, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [softVersion]);

  // snapshot 可能乐观返回 syncing=true；轨已空闲时清掉粘住的标记
  useEffect(() => {
    if (nodeSyncing) {
      setSyncSucceeded(false);
      return;
    }
    setCacheMeta((prev) => (prev?.syncing ? { ...prev, syncing: false } : prev));
  }, [nodeSyncing]);

  // 切换市场时复位成功提示
  useEffect(() => {
    setSyncSucceeded(false);
  }, [market]);

  const handleRefresh = () => {
    if (loading || pageLoading) return;
    forceQuotesRef.current = true;
    void loadMarket(market, true);
  };

  const handleSyncNode = useCallback(async () => {
    if (nodeSyncing || marketLane === 'placeholder') return;
    try {
      await requestSyncMarket(
        market,
        isTushareMarketId(market)
          ? { tradeDate: tradeDateInput || tradeDate || undefined }
          : undefined
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, [
    nodeSyncing,
    marketLane,
    requestSyncMarket,
    market,
    tradeDateInput,
    tradeDate,
    toast,
  ]);

  const handleSyncCurrentLane = useCallback(async () => {
    if (nodeSyncing || marketLane === 'placeholder') return;
    try {
      await requestSyncLane(marketLane);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, [nodeSyncing, marketLane, requestSyncLane, toast]);

  const refreshKlineBulk = useCallback(async () => {
    try {
      const res = await fetch('/api/cache/kline/bulk-sync/progress');
      const data = await res.json();
      if (!data?.ok) return;
      setKlineBulk({
        active: Boolean(data.active),
        total: Number(data.total) || 0,
        done: Number(data.done) || 0,
        ok: Number(data.ok_count ?? data.ok) || 0,
        skip: Number(data.skip_count ?? data.skip) || 0,
        fail: Number(data.fail_count ?? data.fail) || 0,
        message: String(data.message || ''),
        current: data.current ? String(data.current) : null,
      });
    } catch {
      /* ignore */
    }
  }, []);

  const klineBulkMarket = market === 'cn' || market === 'us' ? market : null;

  useEffect(() => {
    if (!klineBulkMarket) return;
    void refreshKlineBulk();
  }, [klineBulkMarket, refreshKlineBulk]);

  useEffect(() => {
    if (!klineBulkMarket || !klineBulk?.active) return;
    const id = window.setInterval(() => void refreshKlineBulk(), 1200);
    return () => window.clearInterval(id);
  }, [klineBulkMarket, klineBulk?.active, refreshKlineBulk]);

  const handleKlineBulkSync = useCallback(async () => {
    if (!klineBulkMarket || klineBulk?.active) return;
    try {
      const res = await fetch('/api/cache/kline/bulk-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          market: klineBulkMarket,
          period: '1d',
          min_bars: 120,
          force: false,
          concurrency: klineBulkMarket === 'us' ? 2 : 3,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const detail =
          data.error ||
          data.message ||
          (typeof data.detail === 'string' ? data.detail : '') ||
          `HTTP ${res.status}`;
        throw new Error(
          detail === 'Not Found' || res.status === 404
            ? '接口未加载，请重启后端服务后再试'
            : detail === 'already_running'
              ? '日K入库正在进行中'
              : detail || '启动失败'
        );
      }
      toast.success(
        data.message ||
          (klineBulkMarket === 'us' ? '美股精选日K入库已开始' : '日K全量入库已开始')
      );
      void refreshKlineBulk();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, [klineBulkMarket, klineBulk?.active, toast, refreshKlineBulk]);

  const handleKlineBulkCancel = useCallback(async () => {
    try {
      const res = await fetch('/api/cache/kline/bulk-sync/cancel', { method: 'POST' });
      const data = await res.json();
      toast.info(data.message || '已请求取消');
      void refreshKlineBulk();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, [toast, refreshKlineBulk]);

  // 仅首次空表加载显示蒙层；同步绝不挡 UI
  const showOverlay = (loading || pageLoading) && rows.length === 0 && !placeholderHint;
  const overlayDone = progress.done;
  const overlayTotal = progress.total;
  const progressPct =
    overlayTotal > 0
      ? Math.min(100, Math.round((overlayDone / overlayTotal) * 1000) / 10)
      : loading
        ? 8
        : 0;
  const overlayHint = loadHint;
  const overlayMeta =
    overlayTotal > 0 ? `${overlayDone} / ${overlayTotal}（${progressPct}%）` : '准备中…';

  // 概念过滤：读库反查成分，避免「仅当前页补过概念」导致命中偏少
  const [conceptFilterCodes, setConceptFilterCodes] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (market !== 'cn' || !conceptFilters.length) {
      setConceptFilterCodes(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const codes = await getCodesByConceptNames(conceptFilters, {
          category: 'concept',
          match: 'and',
        });
        if (cancelled) return;
        setConceptFilterCodes(new Set(codes));
      } catch {
        if (!cancelled) setConceptFilterCodes(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [market, conceptFilters]);

  // 实控人过滤：读库按分段姓名反查（与列展示的「最新一条」一致）
  useEffect(() => {
    if (market !== 'cn' || !controllerFilter) {
      setControllerFilterCodes(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const codes = await getCodesByControllerPerson(controllerFilter);
        if (cancelled) return;
        setControllerFilterCodes(new Set(codes));
      } catch {
        if (!cancelled) setControllerFilterCodes(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [market, controllerFilter]);

  // 实控人类型过滤：读库按类型标签反查
  useEffect(() => {
    if (market !== 'cn' || !controllerTypeFilter) {
      setControllerTypeFilterCodes(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const codes = await getCodesByControllerType(controllerTypeFilter);
        if (cancelled) return;
        setControllerTypeFilterCodes(new Set(codes));
      } catch {
        if (!cancelled) setControllerTypeFilterCodes(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [market, controllerTypeFilter]);

  // A 股：涨跌停原因（与自选共用缓存；涨停先到先刷，stale 秒开）
  useEffect(() => {
    if (market !== 'cn') {
      setLimitReasonMap({});
      setLimitThemeFilter(null);
      setControllerFilter(null);
      setControllerTypeFilter(null);
      return;
    }
    const peeked = peekLimitReasonMap({ allowStale: true });
    if (peeked) setLimitReasonMap(peeked as LimitReasonMap);
    const unsub = subscribeLimitReasonMap((map) => {
      setLimitReasonMap(map as LimitReasonMap);
    });
    void getLimitReasonMap().catch((err) => {
      console.warn('[QuotesMarket] limit reason pool failed', err);
      if (!peeked) setLimitReasonMap({});
    });
    return unsub;
    // softVersion 不重拉原因列：行情 softReload 会反复取消/重试，叠加上游跌停超时会到几十秒
  }, [market]);

  const limitThemeCodes = useMemo(() => {
    if (!limitThemeFilter) return null;
    const set = new Set<string>();
    for (const [code, info] of Object.entries(limitReasonMap)) {
      if (info.themes.includes(limitThemeFilter) || info.theme === limitThemeFilter) {
        set.add(code);
      }
    }
    return set;
  }, [limitReasonMap, limitThemeFilter]);

  // 有搜索词时：向代码表补缺（解决快照缺 ORCL 等仍可搜到）
  useEffect(() => {
    const q = query.trim();
    if (!q || !isLegacyMarket(market) || (market !== 'cn' && market !== 'hk' && market !== 'us')) {
      setCatalogHits([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const qs = new URLSearchParams({
            market,
            q,
            limit: '80',
          });
          const res = await fetch(`/api/cache/symbols/search?${qs}`, { cache: 'no-store' });
          const data = await res.json();
          if (cancelled || !data?.ok || !Array.isArray(data.items)) {
            if (!cancelled) setCatalogHits([]);
            return;
          }
          const hits = (data.items as Array<Record<string, unknown>>).map((item) =>
            quoteToTopic(
              itemToQuoteRow({
                ...item,
                // 美股代码表多为 ORCL；统一成页面展示码
                code:
                  market === 'us'
                    ? bareTicker(String(item.code || '')).toUpperCase()
                    : String(item.code || ''),
                klineSymbol:
                  String(item.klineSymbol || item.symbol || '') ||
                  (market === 'us'
                    ? `us${bareTicker(String(item.code || '')).toUpperCase()}`
                    : String(item.code || '')),
              })
            )
          );
          if (!cancelled) setCatalogHits(hits);
        } catch {
          if (!cancelled) setCatalogHits([]);
        }
      })();
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, market]);

  const filtered = useMemo(() => {
    const q = query.trim();
    // 概念/实控人过滤未拿到库反查结果前不落回「仅当前页」，避免假结果
    if (conceptFilters.length && !conceptFilterCodes) return [];
    if (controllerFilter && !controllerFilterCodes) return [];
    if (controllerTypeFilter && !controllerTypeFilterCodes) return [];

    const passExtraFilters = (r: TopicRow) => {
      if (conceptFilters.length && conceptFilterCodes) {
        const pure = pureAshareCode(r.code);
        if (!conceptFilterCodes.has(pure)) return false;
      }
      if (controllerFilter && controllerFilterCodes) {
        const pure = pureAshareCode(r.code);
        if (!controllerFilterCodes.has(pure)) return false;
      }
      if (controllerTypeFilter && controllerTypeFilterCodes) {
        const pure = pureAshareCode(r.code);
        if (!controllerTypeFilterCodes.has(pure)) return false;
      }
      if (limitThemeFilter && limitThemeCodes) {
        const pure = pureAshareCode(r.code);
        if (!limitThemeCodes.has(pure)) return false;
      }
      return true;
    };

    const fromRows = rows.filter((r) => {
      if (!passExtraFilters(r)) return false;
      if (!q) return true;
      return rowMatchesQuery(r, q);
    });

    if (!q) return fromRows;

    // 合并代码表命中：快照没有的标的也显示
    const seen = new Set(
      fromRows.map((r) => bareTicker(String(r.code || '')).toUpperCase())
    );
    const extras: TopicRow[] = [];
    for (const hit of catalogHits) {
      if (!passExtraFilters(hit)) continue;
      if (!rowMatchesQuery(hit, q)) continue;
      const key = bareTicker(String(hit.code || '')).toUpperCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      extras.push(hit);
    }

    const merged = [...fromRows, ...extras];
    merged.sort((a, b) => {
      const ra = searchRank(a, q);
      const rb = searchRank(b, q);
      if (ra !== rb) return ra - rb;
      return String(a.code || '').localeCompare(String(b.code || ''), 'en');
    });
    return merged;
  }, [
    rows,
    catalogHits,
    query,
    conceptFilters,
    conceptFilterCodes,
    controllerFilter,
    controllerFilterCodes,
    controllerTypeFilter,
    controllerTypeFilterCodes,
    limitThemeFilter,
    limitThemeCodes,
  ]);

  const allConcepts = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      for (const c of parseConcepts(r)) set.add(c);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [rows]);

  const pickerConcepts = useMemo(() => {
    const q = conceptPickerQuery.trim().toLowerCase();
    const list = allConcepts.filter((c) => !conceptFilters.includes(c));
    if (!q) return list;
    return list.filter((c) => c.toLowerCase().includes(q));
  }, [allConcepts, conceptFilters, conceptPickerQuery]);

  const addConceptFilter = useCallback((name: string) => {
    const n = name.trim();
    if (!n) return;
    setConceptFilters((prev) => (prev.includes(n) ? prev : [...prev, n]));
    setShowConceptPicker(false);
    setConceptPickerQuery('');
    setPage(1);
  }, []);

  const removeConceptFilter = useCallback((name: string) => {
    setConceptFilters((prev) => prev.filter((x) => x !== name));
    setPage(1);
  }, []);

  const handleConceptTagClick = useCallback((name: string, e: ReactMouseEvent) => {
    e.stopPropagation();
    const n = name.trim();
    if (!n) return;
    // 单元格点击：以该概念作为过滤（替换当前组合）
    setConceptFilters([n]);
    setShowConceptPicker(false);
    setPage(1);
  }, []);

  const handleLimitThemeClick = useCallback((theme: string, e: ReactMouseEvent) => {
    e.stopPropagation();
    const n = theme.trim();
    if (!n) return;
    setLimitThemeFilter((prev) => (prev === n ? null : n));
    setPage(1);
  }, []);

  const clearLimitThemeFilter = useCallback(() => {
    setLimitThemeFilter(null);
    setPage(1);
  }, []);

  const handleControllerPersonClick = useCallback((person: string, e: ReactMouseEvent) => {
    e.stopPropagation();
    const n = person.trim();
    if (!n) return;
    setControllerFilter((prev) => (prev === n ? null : n));
    setPage(1);
  }, []);

  const clearControllerFilter = useCallback(() => {
    setControllerFilter(null);
    setPage(1);
  }, []);

  const handleControllerTypeClick = useCallback((typeLabel: string, e: ReactMouseEvent) => {
    e.stopPropagation();
    const n = typeLabel.trim();
    if (!n) return;
    setControllerTypeFilter((prev) => (prev === n ? null : n));
    setPage(1);
  }, []);

  const clearControllerTypeFilter = useCallback(() => {
    setControllerTypeFilter(null);
    setPage(1);
  }, []);

  const clearChartPreviewHideTimer = useCallback(() => {
    if (chartPreviewHideTimerRef.current != null) {
      window.clearTimeout(chartPreviewHideTimerRef.current);
      chartPreviewHideTimerRef.current = null;
    }
  }, []);

  const showChartPreview = useCallback(
    (row: TopicRow, anchor: HTMLElement) => {
      if (market !== 'cn') return;
      const sinaSymbol = toSinaAshareSymbol(row.code);
      if (!sinaSymbol) return;
      clearChartPreviewHideTimer();
      const rect = anchor.getBoundingClientRect();
      const panelW = 340;
      const panelH = 420;
      const gutter = 8;
      let left = rect.right + gutter;
      let top = rect.top;
      if (left + panelW > window.innerWidth - gutter) {
        left = Math.max(gutter, rect.left - panelW - gutter);
      }
      if (top + panelH > window.innerHeight - gutter) {
        top = Math.max(gutter, window.innerHeight - panelH - gutter);
      }
      setChartPreview({
        sinaSymbol,
        code: pureAshareCode(row.code),
        name: String(row.name || ''),
        top,
        left,
      });
    },
    [clearChartPreviewHideTimer, market]
  );

  const scheduleHideChartPreview = useCallback(() => {
    clearChartPreviewHideTimer();
    chartPreviewHideTimerRef.current = window.setTimeout(() => {
      setChartPreview(null);
      chartPreviewHideTimerRef.current = null;
    }, 120);
  }, [clearChartPreviewHideTimer]);

  useEffect(() => {
    return () => clearChartPreviewHideTimer();
  }, [clearChartPreviewHideTimer]);

  useEffect(() => {
    setChartPreview(null);
  }, [market, page, pageSize]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    if (sortKey === 'limitReason') {
      list.sort((a, b) => {
        const ta = limitReasonMap[pureAshareCode(a.code)]?.theme || '';
        const tb = limitReasonMap[pureAshareCode(b.code)]?.theme || '';
        return compareValues(ta, tb, sortDir);
      });
    } else {
      list.sort((a, b) => compareValues(a[sortKey], b[sortKey], sortDir));
    }
    return list;
  }, [filtered, sortKey, sortDir, limitReasonMap]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageRows = sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  // 仅给当前页补概念（东财+同花顺），翻页再补
  const pageConceptKey = pageRows
    .map((r) => String(r.code || '').replace(/^(sh|sz|bj)/i, ''))
    .join(',');
  useEffect(() => {
    if (market !== 'cn' || !pageRows.length) return;
    const need = pageRows
      .filter((r) => parseConceptItems(r).length === 0)
      .map((r) => String(r.code || '').replace(/^(sh|sz|bj)/i, ''))
      .filter(Boolean);
    if (!need.length) return;
    let cancelled = false;
    void (async () => {
      try {
        const conceptMap = await getStockConcepts(need);
        if (cancelled || !Object.keys(conceptMap).length) return;
        setRows((prev) =>
          prev.map((row) => {
            const pure = String(row.code || '').replace(/^(sh|sz|bj)/i, '');
            const items = conceptMap[pure];
            if (!items?.length) return row;
            const names = items.map((x) => x.name);
            return {
              ...row,
              conceptItems: items,
              concepts: names,
              concept: formatConceptNames(names) || null,
            };
          })
        );
      } catch (conceptErr) {
        console.warn('[QuotesMarket] page concepts failed', conceptErr);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 按页码/代码集合触发
  }, [market, currentPage, pageSize, pageConceptKey]);

  // 当前页补最终实控人（读库，仅显示排序第一）；无数据也记空串避免翻页重打
  useEffect(() => {
    if (market !== 'cn' || !pageRows.length) return;
    const need = pageRows
      .map((r) => pureAshareCode(r.code))
      .filter((code) => code && ultimateControllerMap[code] === undefined);
    if (!need.length) return;
    let cancelled = false;
    void (async () => {
      try {
        const map = await getUltimateControllersByCodes(need);
        if (cancelled) return;
        setUltimateControllerMap((prev) => {
          const next = { ...prev };
          for (const code of need) {
            next[code] = map[code] ?? { name: '' };
          }
          return next;
        });
      } catch (err) {
        console.warn('[QuotesMarket] page ultimate controllers failed', err);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 按页码/代码集合触发；map 用闭包快照判缺
  }, [market, currentPage, pageSize, pageConceptKey]);

  const handlePageSizeChange = useCallback((next: number) => {
    if (!PAGE_SIZE_OPTIONS.includes(next as (typeof PAGE_SIZE_OPTIONS)[number])) return;
    setPageSize(next);
    writePageSize(next);
    setPage(1);
  }, []);

  const pageNeedRows = useMemo(() => {
    if (!isLegacyMarket(market) || market === 'cn' || market === 'hk' || market === 'us') {
      return [] as QuoteRow[];
    }
    return pageRows
      .filter((r) => r.quoteReady === false)
      .map((r) => r as unknown as QuoteRow);
  }, [market, pageRows]);
  const pageNeedKey = pageNeedRows.map((r) => r.code).join(',');

  // 本地 lazy 市场：先出列表，再补当前页行情
  useEffect(() => {
    if (!isLegacyMarket(market) || !pageNeedKey) {
      setPageLoading(false);
      return;
    }
    const needRows = pageNeedRows;
    let cancelled = false;
    setPageLoading(true);
    setLoadHint(`正在加载第 ${currentPage} 页行情…`);
    setProgress({ done: 0, total: needRows.length });
    const forceQuotes = forceQuotesRef.current;
    forceQuotesRef.current = false;
    (async () => {
      try {
        const map = await fetchQuotesForMarket(
          market,
          needRows,
          (done, total) => {
            if (!cancelled) setProgress({ done, total });
          },
          forceQuotes
        );
        if (cancelled) return;
        const patched = needRows
          .map((r) => {
            const hit =
              map.get(r.code) ||
              map.get(r.klineSymbol) ||
              map.get(r.code.replace(/^0+/, '') || r.code);
            return hit ? applyQuotePatch(r, hit) : null;
          })
          .filter((r): r is QuoteRow => r != null);
        setRows((prev) =>
          mergeQuoteMap(
            prev.map((x) => x as unknown as QuoteRow),
            map,
            needRows
          ).map(quoteToTopic)
        );
        void persistQuotesToCache(market, patched);
        setLoadHint('行情加载完成');
        setProgress({ done: needRows.length, total: needRows.length });
      } catch {
        if (!cancelled) {
          setRows((prev) =>
            mergeQuoteMap(
              prev.map((x) => x as unknown as QuoteRow),
              new Map(),
              needRows
            ).map(quoteToTopic)
          );
        }
      } finally {
        if (!cancelled) setPageLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market, currentPage, pageNeedKey]);

  // 后台按批补齐（仅本地 lazy 市场）
  useEffect(() => {
    if (!isLegacyMarket(market)) return;
    if (market === 'cn' || market === 'hk' || market === 'us') return;
    if (!rows.length) return;
    const pending = rows
      .filter((r) => r.quoteReady === false)
      .map((r) => r as unknown as QuoteRow);
    if (!pending.length) return;
    const bgLimit = market === 'fund' ? 200 : pending.length;
    const queue = pending.slice(0, bgLimit);
    let cancelled = false;
    (async () => {
      const batch = market === 'futures' ? 8 : market.toString().startsWith('yf:') ? 12 : 20;
      for (let i = 0; i < queue.length; i += batch) {
        if (cancelled) return;
        const chunk = queue.slice(i, i + batch);
        try {
          const map = await fetchQuotesForMarket(market, chunk);
          if (cancelled) return;
          const patched = chunk
            .map((r) => {
              const hit = map.get(r.code) || map.get(r.klineSymbol);
              return hit ? applyQuotePatch(r, hit) : null;
            })
            .filter((r): r is QuoteRow => r != null);
          setRows((prev) =>
            mergeQuoteMap(
              prev.map((x) => x as unknown as QuoteRow),
              map,
              chunk
            ).map(quoteToTopic)
          );
          void persistQuotesToCache(market, patched);
        } catch {
          if (!cancelled) {
            setRows((prev) =>
              mergeQuoteMap(
                prev.map((x) => x as unknown as QuoteRow),
                new Map(),
                chunk
              ).map(quoteToTopic)
            );
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在切换市场/列表就绪时跑
  }, [market, rows.length]);

  const handleSort = (key: SortKey) => {
    const next = nextSortState({ key: sortKey, dir: sortDir }, key);
    setSortKey(next.key);
    setSortDir(next.dir);
    if (market === 'us') {
      writeUsSort(next);
    } else {
      nonUsSortRef.current = next;
    }
    setPage(1);
  };

  const selectMarket = (next: MarketId) => {
    if (next === market) return;
    if (market === 'us') {
      writeUsSort({ key: sortKey, dir: sortDir });
    } else {
      nonUsSortRef.current = { key: sortKey, dir: sortDir };
    }
    if (next === 'us') {
      const us = readUsSort();
      setSortKey(us.key);
      setSortDir(us.dir);
    } else {
      const other = nonUsSortRef.current;
      setSortKey(other.key);
      setSortDir(other.dir);
    }
    setConceptFilters([]);
    setShowConceptPicker(false);
    setConceptPickerQuery('');
    setLimitThemeFilter(null);
    setControllerFilter(null);
    setControllerTypeFilter(null);
    setMarket(next);
  };

  const renderConceptFilterBar = () => {
    if (market !== 'cn') return null;
    return (
      <div className={styles.conceptFilterBar}>
        {limitThemeFilter && (
          <button
            type="button"
            className={`${styles.conceptFilterChip} ${styles.limitThemeFilterChip}`}
            title={`点击取消涨跌停主题过滤：${limitThemeFilter}`}
            onClick={clearLimitThemeFilter}
          >
            <span className={styles.conceptFilterLabel}>涨跌停·{limitThemeFilter}</span>
            <span
              className={styles.conceptFilterClose}
              aria-hidden
              title="移除涨跌停主题过滤"
            >
              <X size={12} />
            </span>
          </button>
        )}
        {controllerFilter && (
          <button
            type="button"
            className={`${styles.conceptFilterChip} ${styles.controllerFilterChip}`}
            title={`点击取消控制人过滤：${controllerFilter}`}
            aria-label={`取消控制人过滤 ${controllerFilter}`}
            onClick={clearControllerFilter}
          >
            <span className={styles.conceptFilterLabel}>控制人·{controllerFilter}</span>
            <span className={styles.conceptFilterClose} aria-hidden title="移除实控人过滤">
              <X size={12} />
            </span>
          </button>
        )}
        {controllerTypeFilter && (
          <button
            type="button"
            className={`${styles.conceptFilterChip} ${styles.controllerTypeFilterChip}`}
            title={`点击取消实控人类型过滤：${controllerTypeFilter}`}
            aria-label={`取消实控人类型过滤 ${controllerTypeFilter}`}
            onClick={clearControllerTypeFilter}
          >
            <span className={styles.conceptFilterLabel}>类型·{controllerTypeFilter}</span>
            <span className={styles.conceptFilterClose} aria-hidden title="移除实控人类型过滤">
              <X size={12} />
            </span>
          </button>
        )}
        {conceptFilters.map((name) => (
          <button
            key={name}
            type="button"
            className={styles.conceptFilterChip}
            title={`点击移除概念过滤：${name}`}
            aria-label={`移除概念过滤 ${name}`}
            onClick={() => removeConceptFilter(name)}
          >
            <span className={styles.conceptFilterLabel}>{name}</span>
            <span className={styles.conceptFilterClose} aria-hidden title="移除该概念过滤">
              <X size={12} />
            </span>
          </button>
        ))}
        <div className={styles.conceptAddWrap}>
          <button
            type="button"
            ref={conceptAddBtnRef}
            className={styles.conceptAddBtn}
            onClick={() => {
              setShowConceptPicker((v) => {
                const next = !v;
                if (next) {
                  // 下一帧再量位置，确保按钮已渲染
                  requestAnimationFrame(() => updateConceptPickerPos());
                }
                return next;
              });
            }}
            title="添加概念组合过滤（同时满足）"
            aria-label="添加概念过滤"
            aria-expanded={showConceptPicker}
          >
            <Plus size={14} />
          </button>
          {showConceptPicker &&
            createPortal(
              <div
                ref={conceptPickerRef}
                className={styles.conceptPicker}
                role="listbox"
                aria-label="选择概念"
                style={{ top: conceptPickerPos.top, left: conceptPickerPos.left }}
              >
                <input
                  className={styles.conceptPickerSearch}
                  value={conceptPickerQuery}
                  onChange={(e) => setConceptPickerQuery(e.target.value)}
                  placeholder="搜索概念"
                  autoFocus
                />
                <div className={styles.conceptPickerList}>
                  {pickerConcepts.length === 0 ? (
                    <div className={styles.conceptPickerEmpty}>
                      {allConcepts.length === 0 ? '暂无概念数据' : '无匹配概念'}
                    </div>
                  ) : (
                    pickerConcepts.map((name) => (
                      <button
                        key={name}
                        type="button"
                        className={styles.conceptPickerItem}
                        onClick={() => addConceptFilter(name)}
                      >
                        {name}
                      </button>
                    ))
                  )}
                </div>
              </div>,
              document.body
            )}
        </div>
        {(conceptFilters.length > 0 ||
          limitThemeFilter ||
          controllerFilter ||
          controllerTypeFilter) && (
          <span className={styles.conceptFilterHint}>
            {(conceptFilters.length > 0 && !conceptFilterCodes) ||
            (controllerFilter && !controllerFilterCodes) ||
            (controllerTypeFilter && !controllerTypeFilterCodes)
              ? '查询成分中…'
              : [
                  limitThemeFilter && limitThemeCodes
                    ? `涨跌停主题 · ${limitThemeCodes.size} 只`
                    : null,
                  controllerFilter && controllerFilterCodes
                    ? `控制人 · ${controllerFilterCodes.size} 只`
                    : null,
                  controllerTypeFilter && controllerTypeFilterCodes
                    ? `类型 · ${controllerTypeFilterCodes.size} 只`
                    : null,
                  conceptFilters.length > 0 && conceptFilterCodes
                    ? conceptFilters.length > 1
                      ? `概念同时满足 · ${conceptFilterCodes.size} 只`
                      : `概念 · ${conceptFilterCodes.size} 只`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
          </span>
        )}
      </div>
    );
  };

  const openKline = (row: TopicRow) => {
    const sym = String(row.klineSymbol || row.code || '');
    if (!sym) {
      toast.info('当前行无可打开的 K 线标的');
      return;
    }
    const codes = sorted
      .map((r) => String(r.klineSymbol || r.code || ''))
      .filter(Boolean);
    let index = codes.indexOf(sym);
    if (index < 0) {
      index = sorted.findIndex(
        (r) =>
          String(r.klineSymbol || '') === sym || String(r.code || '') === sym
      );
    }
    openKlineTool(sym, '1d', {
      symbols: codes,
      index: index >= 0 ? index : 0,
    });
  };

  const openNews = (e: React.MouseEvent, row: TopicRow) => {
    e.stopPropagation();
    const sym = String(row.klineSymbol || row.code || '');
    if (!sym) {
      toast.info('当前行无可打开的资讯标的');
      return;
    }
    const name = String(row.name || '');
    const qs = new URLSearchParams({ symbol: sym });
    if (name) qs.set('name', name);
    window.open(`/dashboard/news/timeline?${qs.toString()}`, '_blank', 'noopener,noreferrer');
  };

  /** 用当前筛选排序结果打开多面板（可超一屏，多面板内翻页） */
  const openMultipanelFromPage = () => {
    const codes = sorted
      .map((r) => String(r.klineSymbol || r.code || ''))
      .filter(Boolean);
    if (!codes.length) {
      toast.info('当前列表暂无标的');
      return;
    }
    openMultipanel(codes, { period: '1d' });
  };

  const handleToggleWatchlist = (e: React.MouseEvent, row: TopicRow) => {
    e.stopPropagation();
    if (!isLegacyMarket(market)) {
      toast.info('Tushare 专题表暂不支持加入自选');
      return;
    }
    const code = watchlistCodeOf(row as unknown as QuoteRow, market);
    if (!code) {
      toast.info('当前市场暂不支持加入自选');
      return;
    }
    if (isInWatchlist(code)) {
      watchlistActions.remove(code);
      toast.success(`已将 ${String(row.name || code)} 移出自选`);
      return;
    }
    const price = numOf(row, 'price');
    watchlistActions.add(code, {
      reason: '行情页加入',
      addedPrice: price,
    });
    toast.success(`已将 ${String(row.name || code)} 加入自选`);
  };

  const activeLabel = markets.find((m) => m.id === market)?.label || market;
  const showTradeDate = isTushareMarketId(market);
  const canSyncNode = marketLane !== 'placeholder';

  const applyTradeDate = () => {
    const d = tradeDateInput.replace(/\D/g, '');
    if (d.length !== 8) {
      toast.info('请输入 YYYYMMDD 交易日');
      return;
    }
    setTradeDate(d);
    setTradeDateInput(d);
    void loadMarket(market, true, d);
  };

  const pickMarket = (next: MarketId) => {
    selectMarket(next);
    setMarketSheetOpen(false);
    setMoreMenuOpen(false);
  };

  return (
    <div
      className={`${styles.page}${pageFullscreen ? ` ${styles.pageFullscreen}` : ''}${
        isCompact ? ` ${styles.pageCompact}` : ''
      }`}
    >
      {!pageFullscreen && !isCompact && (
        <aside className={styles.sidebar}>
          <div className={styles.sidebarHeader}>
            <h3>行情分类</h3>
            <button
              type="button"
              className={styles.syncAllBtn}
              onClick={() => void handleSyncCurrentLane()}
              disabled={nodeSyncing || marketLane === 'placeholder'}
              title={`同步本轨：${LANE_META[marketLane].title}（进度见顶栏）`}
            >
              <Layers size={13} />
              同步本轨
            </button>
          </div>
          <div className={styles.navScroll}>
            {navTree.map((g) => (
              <div key={g.id} className={styles.groupBlock}>
                <div className={styles.groupLabel}>{g.label}</div>
                {(g.children || []).map((m) => {
                  const lane = laneOf(m.id);
                  const meta = LANE_META[lane];
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={`${styles.marketItem} ${market === m.id ? styles.active : ''}`}
                      onClick={() => selectMarket(m.id)}
                      title={`${meta.title} · ${m.id}`}
                    >
                      <span
                        className={styles.laneBadge}
                        style={{ background: meta.colorVar }}
                        aria-hidden
                      />
                      <span className={styles.marketLabel}>{m.label}</span>
                      <span className={styles.laneTag}>{meta.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </aside>
      )}

      <div className={styles.main}>
        {!pageFullscreen && isCompact && (
          <div className={styles.compactMarketBar}>
            <button
              type="button"
              className={styles.compactMarketBtn}
              onClick={() => {
                setMoreMenuOpen(false);
                setMarketSheetOpen(true);
              }}
              aria-haspopup="dialog"
              aria-expanded={marketSheetOpen}
            >
              <span>{activeLabel}</span>
              <span className={styles.compactCaret} aria-hidden>
                ▾
              </span>
            </button>
            <div className={styles.compactQuickChips}>
              {COMPACT_QUICK_MARKETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`${styles.compactChip} ${
                    market === item.id ? styles.compactChipActive : ''
                  }`}
                  onClick={() => pickMarket(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {pageFullscreen && (
          <div className={styles.fullscreenBar}>
            <div className={styles.fullscreenBarLeft}>
              <span className={styles.fullscreenTitle}>{activeLabel}行情</span>
              {renderConceptFilterBar()}
            </div>
            <button
              type="button"
              className={styles.refreshBtn}
              onClick={() => setPageFullscreen(false)}
              title="退出页面全屏（Esc）"
            >
              <Minimize2 size={14} />
              退出全屏
            </button>
          </div>
        )}
        <Card
          title={pageFullscreen || isCompact ? undefined : `${activeLabel}行情`}
          padding="sm"
          className={pageFullscreen ? styles.fullscreenCard : undefined}
          extra={
            pageFullscreen ? undefined : (
            <div className={styles.toolbar}>
              {showTradeDate && (
                <div className={`${styles.tradeDateBox} ${styles.desktopOnlyTool}`}>
                  <input
                    className={styles.tradeDateInput}
                    value={tradeDateInput}
                    onChange={(e) => setTradeDateInput(e.target.value)}
                    placeholder="YYYYMMDD"
                    title="Tushare 交易日"
                  />
                  <button
                    type="button"
                    className={styles.refreshBtn}
                    onClick={applyTradeDate}
                    disabled={loading}
                  >
                    应用日期
                  </button>
                </div>
              )}
              <input
                className={styles.search}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="模糊搜索代码/中文名"
              />
              {renderConceptFilterBar()}
              <button
                type="button"
                className={`${styles.refreshBtn} ${styles.desktopOnlyTool}`}
                onClick={openMultipanelFromPage}
                disabled={loading || pageRows.length === 0 || tableKind !== 'quote'}
                title="用当前筛选列表打开多面板（超出一屏可翻页）"
              >
                <LayoutGrid size={14} />
                多面板
              </button>
              {canSyncNode && (
                <button
                  type="button"
                  className={`${styles.refreshBtn} ${styles.desktopOnlyTool}`}
                  onClick={() => void handleSyncNode()}
                  disabled={nodeSyncing}
                  title="后台同步本节点（进度见顶栏，不打断浏览）"
                >
                  <Database size={14} className={nodeSyncing ? styles.spin : undefined} />
                  同步本节点
                </button>
              )}
              {klineBulkMarket && (
                <span className={styles.desktopOnlyTool}>
                  <button
                    type="button"
                    className={styles.refreshBtn}
                    onClick={() => void handleKlineBulkSync()}
                    disabled={Boolean(klineBulk?.active)}
                    title={
                      klineBulkMarket === 'us'
                        ? '美股精选池（宽基ETF+大盘+近期访问）约半年日K，非全市场'
                        : '按代码表后台入库约半年日K（≥120根），方便翻页秒开'
                    }
                  >
                    <Database
                      size={14}
                      className={klineBulk?.active ? styles.spin : undefined}
                    />
                    {klineBulk?.active
                      ? '日K入库中…'
                      : klineBulkMarket === 'us'
                        ? '美股精选日K'
                        : '日K全量入库'}
                  </button>
                  {klineBulk?.active && (
                    <button
                      type="button"
                      className={styles.refreshBtn}
                      onClick={() => void handleKlineBulkCancel()}
                      title="取消日K入库"
                    >
                      取消入库
                    </button>
                  )}
                </span>
              )}
              <button
                type="button"
                className={styles.refreshBtn}
                onClick={handleRefresh}
                disabled={loading || pageLoading}
                title="重新加载当前市场列表"
              >
                <RefreshCw
                  size={14}
                  className={loading || pageLoading ? styles.spin : undefined}
                />
                <span className={styles.desktopOnlyLabel}>刷新</span>
              </button>
              <button
                type="button"
                className={`${styles.refreshBtn} ${styles.desktopOnlyTool} ${
                  showColumnPanel ? styles.refreshBtnActive : ''
                }`}
                onClick={() => setShowColumnPanel((prev) => !prev)}
                disabled={!baseColumns.length}
                title="自定义当前市场表格列（显隐 / 顺序）"
              >
                <Columns3 size={14} />
                列设置
              </button>
              <button
                type="button"
                className={`${styles.refreshBtn} ${styles.desktopOnlyTool}`}
                onClick={() => setPageFullscreen(true)}
                title="页面全屏：只显示表格"
              >
                <Maximize2 size={14} />
                全屏
              </button>
              <div
                className={`${styles.moreMenuWrap} ${styles.compactOnlyTool}`}
                ref={moreMenuWrapRef}
              >
                <button
                  type="button"
                  className={`${styles.refreshBtn} ${moreMenuOpen ? styles.refreshBtnActive : ''}`}
                  onClick={() => {
                    setMarketSheetOpen(false);
                    setMoreMenuOpen((v) => !v);
                  }}
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  title="更多"
                >
                  <MoreHorizontal size={14} />
                </button>
                {moreMenuOpen && (
                  <div className={styles.moreMenu} role="menu">
                    {showTradeDate && (
                      <div className={styles.moreMenuTradeDate}>
                        <input
                          className={styles.tradeDateInput}
                          value={tradeDateInput}
                          onChange={(e) => setTradeDateInput(e.target.value)}
                          placeholder="YYYYMMDD"
                        />
                        <button
                          type="button"
                          className={styles.refreshBtn}
                          onClick={() => {
                            applyTradeDate();
                            setMoreMenuOpen(false);
                          }}
                          disabled={loading}
                        >
                          应用日期
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      className={styles.moreMenuItem}
                      role="menuitem"
                      disabled={loading || pageRows.length === 0 || tableKind !== 'quote'}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        openMultipanelFromPage();
                      }}
                    >
                      多面板
                    </button>
                    {canSyncNode && (
                      <button
                        type="button"
                        className={styles.moreMenuItem}
                        role="menuitem"
                        disabled={nodeSyncing}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void handleSyncNode();
                        }}
                      >
                        同步本节点
                      </button>
                    )}
                    {klineBulkMarket && (
                      <button
                        type="button"
                        className={styles.moreMenuItem}
                        role="menuitem"
                        disabled={Boolean(klineBulk?.active)}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void handleKlineBulkSync();
                        }}
                      >
                        {klineBulkMarket === 'us' ? '美股精选日K' : '日K全量入库'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.moreMenuItem}
                      role="menuitem"
                      disabled={!baseColumns.length}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setShowColumnPanel((prev) => !prev);
                      }}
                    >
                      列设置
                    </button>
                    <button
                      type="button"
                      className={styles.moreMenuItem}
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setPageFullscreen(true);
                      }}
                    >
                      全屏
                    </button>
                    <button
                      type="button"
                      className={styles.moreMenuItem}
                      role="menuitem"
                      disabled={nodeSyncing || marketLane === 'placeholder'}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void handleSyncCurrentLane();
                      }}
                    >
                      同步本轨
                    </button>
                  </div>
                )}
              </div>
              <span className={`${styles.count} ${styles.desktopOnlyTool}`}>
                共 {sorted.length} 条
              </span>
              {klineBulkMarket && klineBulk && (klineBulk.active || klineBulk.done > 0) && (
                <span
                  className={`${styles.cacheHint} ${styles.desktopOnlyTool}`}
                  title={klineBulk.message || '日K入库'}
                >
                  {klineBulk.active
                    ? `日K入库 ${klineBulk.done}/${klineBulk.total}`
                    : klineBulk.message ||
                      `日K入库完成 · 成功${klineBulk.ok} 跳过${klineBulk.skip} 失败${klineBulk.fail}`}
                </span>
              )}
              {cacheMeta && (
                <span
                  className={`${styles.cacheHint} ${styles.desktopOnlyTool}`}
                  title={`模式 ${settings.cacheMode || 'balanced'} · 源 ${cacheMeta.source || '--'} · ${LANE_META[marketLane].title}`}
                >
                  {nodeSyncing
                    ? '后台同步中 · '
                    : syncSucceeded
                      ? '同步成功 · '
                      : cacheMeta.stale
                        ? '缓存 · '
                        : ''}
                  {formatCacheTime(cacheMeta.asOf ?? cacheMeta.syncedAt)}
                </span>
              )}
            </div>
            )
          }
        >
          <div className={styles.panel}>
            {showOverlay && (
              <div className={styles.overlay} role="status" aria-live="polite">
                <div className={styles.overlayCard}>
                  <Loading size="md" text={overlayHint} />
                  <div className={styles.progressTrack}>
                    <div
                      className={styles.progressBar}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className={styles.progressMeta}>{overlayMeta}</div>
                </div>
              </div>
            )}
          {showColumnPanel && !pageFullscreen && baseColumns.length > 0 && (
            <div className={styles.columnPanel}>
              <div className={styles.columnPanelHeader}>
                <span>自定义「{activeLabel}」列（仅本市场生效）</span>
                <button
                  type="button"
                  className={styles.columnResetBtn}
                  onClick={handleResetColumns}
                  title="恢复默认列"
                >
                  <RotateCcw size={12} />
                  重置
                </button>
              </div>
              <div className={styles.columnOptions}>
                {columnPrefs.map((column, index) => {
                  const locked = LOCKED_COLUMN_KEYS.has(column.key);
                  return (
                    <div key={column.key} className={styles.columnOption}>
                      <label className={styles.columnCheck}>
                        <input
                          type="checkbox"
                          checked={column.visible}
                          disabled={locked}
                          onChange={() => handleToggleColumn(column.key)}
                        />
                        <span>{column.label}</span>
                      </label>
                      <div className={styles.columnOrderBtns}>
                        <button
                          type="button"
                          className={styles.columnOrderBtn}
                          disabled={index === 0}
                          onClick={() => handleMoveColumn(column.key, -1)}
                          title="前移"
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          type="button"
                          className={styles.columnOrderBtn}
                          disabled={index === columnPrefs.length - 1}
                          onClick={() => handleMoveColumn(column.key, 1)}
                          title="后移"
                        >
                          <ArrowDown size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {error ? (
            <Empty title="加载失败" description={error} />
          ) : placeholderHint ? (
            <Empty title={activeLabel} description={placeholderHint} />
          ) : !loading && sorted.length === 0 ? (
            <Empty
              title="暂无数据"
              description={
                limitThemeFilter
                  ? '当前涨跌停主题过滤无匹配股票，可关闭过滤标签后重试'
                  : conceptFilters.length
                    ? '当前概念过滤无匹配股票，可关闭过滤标签后重试'
                    : showTradeDate
                      ? '该交易日可能无事件，或可换日期重试'
                      : '换一个市场或清空搜索试试'
              }
            />
          ) : (
            <>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      {showWatchlistCol && <th className={styles.actionCol} title="加入自选" />}
                      {displayColumns.map((col) => {
                        const active = sortKey === col.key;
                        const alignCls = col.align === 'left' ? styles.left : styles.right;
                        return (
                          <th
                            key={col.key}
                            className={
                              col.key === 'concept'
                                ? `${alignCls} ${styles.conceptCol}`
                                : col.key === 'limitReason'
                                  ? `${alignCls} ${styles.limitReasonCol}`
                                  : col.key === 'ultimateController'
                                    ? `${alignCls} ${styles.controllerCol}`
                                    : col.key === 'controllerType'
                                      ? `${alignCls} ${styles.controllerTypeCol}`
                                      : alignCls
                            }
                            onClick={() => handleSort(col.key)}
                          >
                            <span className={styles.thInner}>
                              {col.label}
                              {active ? (
                                sortDir === 1 ? (
                                  <ArrowUp size={12} />
                                ) : (
                                  <ArrowDown size={12} />
                                )
                              ) : (
                                <ArrowUpDown size={12} className={styles.thIconMuted} />
                              )}
                            </span>
                          </th>
                        );
                      })}
                      <th className={styles.actionCol} title="资讯" />
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((row, index) => {
                      const wlCode = isLegacyMarket(market)
                        ? watchlistCodeOf(row as unknown as QuoteRow, market)
                        : null;
                      const starred = wlCode ? isInWatchlist(wlCode) : false;
                      return (
                        <tr
                          key={`${String(row.klineSymbol || "")}~${String(row.code || "")}~${String(row.tradeDate || row.reason || index)}`}
                          onClick={() => openKline(row)}
                          title="打开 K 线图"
                        >
                          {showWatchlistCol && (
                            <td className={styles.actionCol}>
                              <button
                                type="button"
                                className={`${styles.addBtn} ${starred ? styles.added : ''}`}
                                title={
                                  wlCode
                                    ? starred
                                      ? '移出自选'
                                      : '加入自选'
                                    : '当前市场暂不支持自选'
                                }
                                onClick={(e) => handleToggleWatchlist(e, row)}
                              >
                                {starred ? <Check size={14} /> : <Plus size={14} />}
                              </button>
                            </td>
                          )}
                          {displayColumns.map((col) => {
                            if (col.key === 'concept') {
                              return (
                                <td
                                  key={col.key}
                                  className={`${styles.left} ${styles.conceptCol}`}
                                >
                                  <ConceptTagsCell
                                    items={parseConceptItems(row)}
                                    activeFilters={conceptFilters}
                                    onTagClick={handleConceptTagClick}
                                  />
                                </td>
                              );
                            }
                            if (col.key === 'ultimateController') {
                              const info = ultimateControllerMap[pureAshareCode(row.code)];
                              return (
                                <td
                                  key={col.key}
                                  className={`${styles.left} ${styles.controllerCol}`}
                                >
                                  <ControllerCell
                                    info={info}
                                    companyName={String(row.name ?? '').trim()}
                                    activeFilter={controllerFilter}
                                    onPersonClick={handleControllerPersonClick}
                                  />
                                </td>
                              );
                            }
                            if (col.key === 'controllerType') {
                              const info = ultimateControllerMap[pureAshareCode(row.code)];
                              const labels = (info?.type_labels || [])
                                .map((x) => String(x || '').trim())
                                .filter(Boolean);
                              return (
                                <td
                                  key={col.key}
                                  className={`${styles.left} ${styles.controllerTypeCol}`}
                                  title={labels.join('、') || undefined}
                                >
                                  {labels.length ? (
                                    <span className={styles.controllerTypeCell}>
                                      {labels.map((label) => {
                                        const active = controllerTypeFilter === label;
                                        return (
                                          <button
                                            key={label}
                                            type="button"
                                            className={`${styles.controllerTypeTag} ${
                                              label.includes('国有')
                                                ? styles.controllerTypeState
                                                : label.includes('自然人')
                                                  ? styles.controllerTypePerson
                                                  : label.includes('外资')
                                                    ? styles.controllerTypeForeign
                                                    : label.includes('集体')
                                                      ? styles.controllerTypeCollective
                                                      : styles.controllerTypeOther
                                            }${active ? ` ${styles.controllerTypeTagActive}` : ''}`}
                                            title={`按实控人类型过滤：${label}`}
                                            aria-pressed={active}
                                            onClick={(e) => handleControllerTypeClick(label, e)}
                                          >
                                            {label}
                                          </button>
                                        );
                                      })}
                                    </span>
                                  ) : (
                                    '--'
                                  )}
                                </td>
                              );
                            }
                            if (col.key === 'limitReason') {
                              const info = limitReasonMap[pureAshareCode(row.code)];
                              return (
                                <td
                                  key={col.key}
                                  className={`${styles.left} ${styles.limitReasonCol}`}
                                >
                                  <LimitReasonCell
                                    info={info}
                                    activeTheme={limitThemeFilter}
                                    onThemeClick={handleLimitThemeClick}
                                  />
                                </td>
                              );
                            }
                            if (market === 'cn' && (col.key === 'code' || col.key === 'name')) {
                              return (
                                <td
                                  key={col.key}
                                  className={`${
                                    col.align === 'left' ? styles.left : styles.right
                                  } ${styles.chartHoverCell}`}
                                  onMouseEnter={
                                    isCompact
                                      ? undefined
                                      : (e) => showChartPreview(row, e.currentTarget)
                                  }
                                  onMouseLeave={isCompact ? undefined : scheduleHideChartPreview}
                                >
                                  {formatCell(col.key, row)}
                                </td>
                              );
                            }
                            return (
                              <td
                                key={col.key}
                                className={col.align === 'left' ? styles.left : styles.right}
                              >
                                {formatCell(col.key, row)}
                              </td>
                            );
                          })}
                          <td className={styles.actionCol}>
                            <button
                              type="button"
                              className={styles.addBtn}
                              title="相关资讯"
                              onClick={(e) => openNews(e, row)}
                            >
                              <Newspaper size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className={styles.pager}>
                <button
                  type="button"
                  className={styles.pageBtn}
                  disabled={currentPage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={14} />
                  上一页
                </button>
                <span className={styles.pageInfo}>
                  第 {currentPage} / {totalPages} 页
                </span>
                <label className={styles.pageSizeBox}>
                  <span>每页</span>
                  <select
                    className={styles.pageSizeSelect}
                    value={pageSize}
                    onChange={(e) => handlePageSizeChange(Number(e.target.value))}
                    title="每页显示条数"
                  >
                    {PAGE_SIZE_OPTIONS.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                  <span>条</span>
                </label>
                <button
                  type="button"
                  className={styles.pageBtn}
                  disabled={currentPage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  下一页
                  <ChevronRight size={14} />
                </button>
              </div>
            </>
          )}
          </div>
        </Card>
      </div>

      {marketSheetOpen &&
        createPortal(
          <div
            className={styles.marketSheetMask}
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setMarketSheetOpen(false);
            }}
          >
            <div className={styles.marketSheet} role="dialog" aria-label="选择行情分类">
              <div className={styles.marketSheetHd}>
                <span>选择市场</span>
                <button
                  type="button"
                  className={styles.marketSheetClose}
                  onClick={() => setMarketSheetOpen(false)}
                  aria-label="关闭"
                >
                  ×
                </button>
              </div>
              <div className={styles.compactQuickChips}>
                {COMPACT_QUICK_MARKETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`${styles.compactChip} ${
                      market === item.id ? styles.compactChipActive : ''
                    }`}
                    onClick={() => pickMarket(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className={styles.marketSheetBody}>
                {navTree.map((g) => (
                  <div key={g.id} className={styles.marketSheetGroup}>
                    <div className={styles.marketSheetGroupLabel}>{g.label}</div>
                    <div className={styles.marketSheetItems}>
                      {(g.children || []).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`${styles.marketSheetItem} ${
                            market === m.id ? styles.marketSheetItemActive : ''
                          }`}
                          onClick={() => pickMarket(m.id)}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}

      {chartPreview &&
        !isCompact &&
        createPortal(
          <div
            className={styles.chartPreview}
            style={{ top: chartPreview.top, left: chartPreview.left }}
            onMouseEnter={clearChartPreviewHideTimer}
            onMouseLeave={scheduleHideChartPreview}
            role="dialog"
            aria-label={`${chartPreview.name || chartPreview.code} 分时与日K预览`}
          >
            <div className={styles.chartPreviewTitle}>
              <span className={styles.chartPreviewName}>
                {chartPreview.name || chartPreview.code}
              </span>
              <span className={styles.chartPreviewCode}>{chartPreview.code}</span>
            </div>
            <div className={styles.chartPreviewBlock}>
              <img
                src={sinaMinChartUrl(chartPreview.sinaSymbol)}
                alt={`${chartPreview.name} 分时`}
                className={styles.chartPreviewImg}
                loading="eager"
                decoding="async"
                referrerPolicy="no-referrer"
              />
            </div>
            <div className={styles.chartPreviewBlock}>
              <img
                src={sinaDailyChartUrl(chartPreview.sinaSymbol)}
                alt={`${chartPreview.name} 日K`}
                className={styles.chartPreviewImg}
                loading="eager"
                decoding="async"
                referrerPolicy="no-referrer"
              />
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
