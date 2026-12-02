/**
 * 自选管理页
 * 列表样式对齐行情页：单行、代码前置、概念标签、涨跌停原因
 */

import {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Plus,
  Trash2,
  Edit3,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  CheckSquare,
  Square,
  X,
  Download,
  Upload,
  GripVertical,
  Columns3,
  Bell,
  LayoutGrid,
  PanelLeft,
  PanelLeftClose,
} from 'lucide-react';
import { Card, Button, Empty, useToast } from '@/components/common';
import { usePolling, useWatchlistState } from '@/hooks';
import { useAppSettings } from '@/contexts';
import { getQuotesByCodesPreferCache } from '@/services/quoteCache';
import {
  getLimitReasonMap,
  isLimitReasonLoading,
  peekLimitReasonMap,
  subscribeLimitReasonMap,
  type LimitReasonInfo,
  type LimitReasonMap,
} from '@/services/limitReasonCache';
import { noteLocalWrite } from '@/services/prefSync';
import { getTableColumns, saveTableColumns } from '@/services/storage';
import { watchlistActions, watchlistStore } from '@/services/watchlistStore';
import { getStockConcepts, type StockConceptItem } from '@/services/sdk';
import {
  formatPrice,
  formatPercent,
  formatAmount,
  formatTurnover,
  getChangeColorClass,
  normalizeStockCode,
} from '@/utils/format';
import { openMultipanel } from '@/utils/multipanel';
import type { AlertRule, ColumnConfig, WatchlistItemMeta } from '@/types';
import type { FullQuote } from 'stock-sdk';
import styles from './Watchlist.module.css';

/** 概念列固定展示数量，避免测量后宽度跳动 */
const CONCEPT_VISIBLE_MAX = 2;

type SortField =
  | 'default'
  | 'changePercent'
  | 'amount'
  | 'turnoverRate'
  | 'totalMarketCap'
  | 'sinceAdded'
  | 'addedAt'
  | 'fundScore';
type SortOrder = 'asc' | 'desc';

const SORT_OPTIONS: { field: SortField; label: string }[] = [
  { field: 'default', label: '默认' },
  { field: 'fundScore', label: '五层质地分' },
  { field: 'changePercent', label: '涨幅' },
  { field: 'sinceAdded', label: '加入后涨幅' },
  { field: 'addedAt', label: '加入日期' },
  { field: 'amount', label: '成交额' },
  { field: 'turnoverRate', label: '换手率' },
  { field: 'totalMarketCap', label: '市值' },
];

const DEFAULT_COLUMNS: ColumnConfig[] = [
  { key: 'code', label: '代码', visible: true },
  { key: 'name', label: '名称', visible: true },
  { key: 'concept', label: '概念', visible: true },
  { key: 'limitReason', label: '涨跌停原因', visible: true },
  { key: 'price', label: '现价', visible: true },
  { key: 'change', label: '涨跌幅', visible: true },
  { key: 'amount', label: '成交额', visible: true },
  { key: 'turnover', label: '换手', visible: true },
  { key: 'addedAt', label: '加入日期', visible: true },
  { key: 'reason', label: '加入理由', visible: true },
  { key: 'sinceAdded', label: '加入后涨幅', visible: true },
  { key: 'fundScore', label: '五层分', visible: true },
];

function createInitialColumns() {
  const storedColumns = getTableColumns('watchlist');
  const base = storedColumns
    ? DEFAULT_COLUMNS.map((column) => ({
        ...column,
        ...storedColumns.find((item) => item.key === column.key),
      }))
    : DEFAULT_COLUMNS;

  // 旧版「名称/代码」合并列迁移为 code + name
  const hasLegacyName = base.some((c) => c.key === 'name' && c.label === '名称/代码');
  if (hasLegacyName || !base.some((c) => c.key === 'code')) {
    return DEFAULT_COLUMNS.map((column) => {
      const stored = storedColumns?.find((item) => item.key === column.key);
      if (column.key === 'code' || column.key === 'name') {
        return { ...column, visible: stored?.visible ?? true };
      }
      return { ...column, ...stored };
    });
  }
  return base;
}

function matchesAlertRule(rule: AlertRule, quote: FullQuote) {
  if (!quote.price) return false;
  switch (rule.type) {
    case 'price_gte':
      return quote.price >= rule.value;
    case 'price_lte':
      return quote.price <= rule.value;
    case 'change_percent_gte':
      return quote.changePercent >= rule.value;
    case 'change_percent_lte':
      return quote.changePercent <= rule.value;
    case 'amount_gte':
      return (quote.amount ?? 0) >= rule.value;
    case 'near_limit_up':
      return quote.limitUp !== null && quote.price >= quote.limitUp * (1 - rule.value / 100);
    case 'near_limit_down':
      return (
        quote.limitDown !== null && quote.price <= quote.limitDown * (1 + rule.value / 100)
      );
    default:
      return false;
  }
}

function formatAlertRule(rule: AlertRule) {
  switch (rule.type) {
    case 'price_gte':
      return `价格 >= ${rule.value}`;
    case 'price_lte':
      return `价格 <= ${rule.value}`;
    case 'change_percent_gte':
      return `涨幅 >= ${rule.value}%`;
    case 'change_percent_lte':
      return `涨幅 <= ${rule.value}%`;
    case 'amount_gte':
      return `成交额 >= ${rule.value}`;
    case 'near_limit_up':
      return `接近涨停 ${rule.value}%`;
    case 'near_limit_down':
      return `接近跌停 ${rule.value}%`;
    default:
      return rule.type;
  }
}

function pureAshareCode(raw: unknown): string {
  const s = String(raw ?? '').trim();
  const m = s.match(/(\d{6})/);
  return m ? m[1] : s.replace(/^(sh|sz|bj|hk|us)/i, '').replace(/\.(SS|SZ|BJ)$/i, '');
}

function displayCodeOf(code: string): string {
  const normalized = normalizeStockCode(code) || code;
  if (/^us/i.test(normalized)) {
    return normalized.replace(/^us/i, '').replace(/\.(OQ|N|A|O|P|OB|PK|OTC)$/i, '');
  }
  if (/^hk/i.test(normalized)) {
    const pure = normalized.replace(/^hk/i, '').replace(/\D/g, '');
    return pure.length <= 5 ? pure.padStart(5, '0') : pure;
  }
  return normalized.replace(/^(sh|sz|bj)/i, '') || normalized;
}

function formatAddedDate(ts: number | undefined): string {
  if (!ts) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function calcSinceAdded(
  currentPrice: number | null | undefined,
  addedPrice: number | null | undefined
): number | null {
  if (
    currentPrice == null ||
    addedPrice == null ||
    !Number.isFinite(currentPrice) ||
    !Number.isFinite(addedPrice) ||
    addedPrice <= 0 ||
    currentPrice <= 0
  ) {
    return null;
  }
  return ((currentPrice - addedPrice) / addedPrice) * 100;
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

/** 概念标签：固定最多展示 N 个，不做宽度测量，避免列宽跳动 */
function ConceptTagsCell({ items }: { items: StockConceptItem[] }) {
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });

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

  if (!items.length) return <span className={styles.muted}>--</span>;

  const visible = items.slice(0, CONCEPT_VISIBLE_MAX);
  const restCount = Math.max(0, items.length - CONCEPT_VISIBLE_MAX);

  return (
    <>
      <span className={styles.conceptCell}>
        <span className={styles.conceptRow}>
          {visible.map((item) => (
            <span
              key={item.name}
              className={`${styles.conceptTag} ${conceptSourceClass(item.sources)}`}
              title={`${item.name} · ${conceptSourceLabel(item.sources)}`}
            >
              {item.name}
            </span>
          ))}
          {restCount > 0 && (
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
            <div className={styles.conceptOverflowTitle}>概念（{items.length}）</div>
            <div className={styles.conceptOverflowList}>
              {items.map((item) => (
                <span
                  key={item.name}
                  className={`${styles.conceptTag} ${conceptSourceClass(item.sources)}`}
                  title={`${item.name} · ${conceptSourceLabel(item.sources)}`}
                >
                  {item.name}
                </span>
              ))}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

function LimitReasonCell({
  info,
  loading,
}: {
  info: LimitReasonInfo | null | undefined;
  loading?: boolean;
}) {
  if (!info || (!info.theme && !info.drive && !info.reason)) {
    return (
      <span className={styles.limitReasonEmpty} title={loading ? '涨跌停原因加载中' : undefined}>
        {loading ? '…' : '--'}
      </span>
    );
  }
  return (
    <span className={styles.limitReasonCell}>
      {info.theme ? (
        <span
          className={`${styles.limitThemeTag} ${
            info.side === 'up' ? styles.limitThemeUp : styles.limitThemeDown
          }`}
          title={info.theme}
        >
          {info.theme}
        </span>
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

const GROUP_SIDEBAR_KEY = 'ui.watchlist.groupSidebarCollapsed';

function getGroupSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(GROUP_SIDEBAR_KEY) === '1';
  } catch {
    return false;
  }
}

function persistGroupSidebarCollapsed(collapsed: boolean): void {
  try {
    const v = collapsed ? '1' : '0';
    localStorage.setItem(GROUP_SIDEBAR_KEY, v);
    noteLocalWrite(GROUP_SIDEBAR_KEY, v);
  } catch {
    /* ignore */
  }
}

function ReasonCell({
  code,
  groupId,
  reason,
}: {
  code: string;
  groupId: string;
  reason: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(reason);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(reason);
  }, [reason, editing]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const save = () => {
    const next = draft.trim();
    if (next !== reason) {
      watchlistActions.updateReason(code, next, groupId);
    }
    setEditing(false);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        className={styles.reasonInput}
        value={draft}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            save();
          }
          if (e.key === 'Escape') {
            setDraft(reason);
            setEditing(false);
          }
        }}
        placeholder="加入理由…"
      />
    );
  }

  return (
    <button
      type="button"
      className={styles.reasonBtn}
      title={reason || '点击编辑加入理由'}
      onClick={(e) => {
        e.stopPropagation();
        setEditing(true);
      }}
    >
      <span className={reason ? styles.reasonText : styles.reasonPlaceholder}>
        {reason || '点击填写理由'}
      </span>
      <Edit3 size={11} className={styles.reasonEditIcon} />
    </button>
  );
}

export function Watchlist() {
  const navigate = useNavigate();
  const toast = useToast();
  const { getRefreshInterval } = useAppSettings();

  const { groups, alerts } = useWatchlistState();

  const [selectedGroupId, setSelectedGroupId] = useState(() => groups[0]?.id ?? 'default');
  const [groupSidebarCollapsed, setGroupSidebarCollapsed] = useState(getGroupSidebarCollapsed);
  const [quotes, setQuotes] = useState<Map<string, FullQuote>>(new Map());
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState('');

  const [sortField, setSortField] = useState<SortField>('default');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [fundScoreMap, setFundScoreMap] = useState<Record<string, number>>({});

  const [selectedStocks, setSelectedStocks] = useState<Set<string>>(new Set());
  const [showSelectMode, setShowSelectMode] = useState(false);

  const [showImportModal, setShowImportModal] = useState(false);
  const [importText, setImportText] = useState('');
  const [columns, setColumns] = useState<ColumnConfig[]>(createInitialColumns);
  const [showColumnPanel, setShowColumnPanel] = useState(false);
  const [showAlertPanel, setShowAlertPanel] = useState(false);

  const [draggedCode, setDraggedCode] = useState<string | null>(null);
  const [dragPreviewCodes, setDragPreviewCodes] = useState<string[] | null>(null);
  /** 拖到左侧分组时的高亮目标 */
  const [dropGroupId, setDropGroupId] = useState<string | null>(null);
  /** 已落在分组上，阻止表格内排序 drop 再写一次 */
  const droppedOnGroupRef = useRef(false);
  const [conceptMap, setConceptMap] = useState<Record<string, StockConceptItem[]>>({});
  const [limitReasonMap, setLimitReasonMap] = useState<LimitReasonMap>(
    () => peekLimitReasonMap({ allowStale: true }) ?? {}
  );
  const [limitReasonLoading, setLimitReasonLoading] = useState(
    () => isLimitReasonLoading()
  );

  const activeGroup =
    groups.find((g) => g.id === selectedGroupId) ??
    groups.find((g) => g.id === 'default') ??
    groups[0];
  const activeGroupId = activeGroup?.id ?? 'default';
  const activeCodes = useMemo(() => activeGroup?.codes || [], [activeGroup?.codes]);
  const activeItemMeta = useMemo(
    () => activeGroup?.itemMeta || {},
    [activeGroup?.itemMeta]
  );
  const visibleColumns = useMemo(
    () => columns.filter((column) => column.visible).map((column) => column.key),
    [columns]
  );

  const normalizedActiveCodes = useMemo(() => {
    const codes = new Set<string>();
    activeCodes.forEach((code) => {
      const normalized = normalizeStockCode(code);
      if (normalized) codes.add(normalized);
    });
    return Array.from(codes);
  }, [activeCodes]);

  useEffect(() => {
    if (!normalizedActiveCodes.length) {
      setFundScoreMap({});
      return;
    }
    let cancelled = false;
    fetch('/api/research/fundamental/batch-score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        codes: normalizedActiveCodes.slice(0, 40),
        limit: 40,
        concurrency: 4,
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const next: Record<string, number> = {};
        for (const row of data?.results || []) {
          if (!row?.ok || row.model_total == null) continue;
          const sym = String(row.symbol || '');
          const bare = sym.replace(/\.(SH|SZ|BJ)$/i, '');
          const n = Number(row.model_total);
          next[sym] = n;
          next[bare] = n;
          next[normalizeStockCode(bare)] = n;
        }
        setFundScoreMap(next);
      })
      .catch(() => {
        if (!cancelled) setFundScoreMap({});
      });
    return () => {
      cancelled = true;
    };
  }, [normalizedActiveCodes.join('|')]);

  const groupAlerts = useMemo(
    () =>
      alerts.filter((rule) =>
        normalizedActiveCodes.includes(normalizeStockCode(rule.code))
      ),
    [alerts, normalizedActiveCodes]
  );

  const applyQuotesMap = useCallback((data: FullQuote[]) => {
    const map = new Map<string, FullQuote>();
    data.forEach((q) => {
      if (q && q.code) {
        const normalized = normalizeStockCode(q.code);
        map.set(normalized, q);
        map.set(q.code, q);
        map.set(q.code.toLowerCase(), q);
        const bare = normalized.replace(/^(sh|sz|bj|hk|us)/i, '');
        if (bare && !map.has(bare)) map.set(bare, q);
      }
    });
    setQuotes(map);
    return map;
  }, []);

  const evaluateAlerts = useCallback(
    (map: Map<string, FullQuote>) => {
      const now = Date.now();
      const triggered: AlertRule[] = [];

      watchlistStore
        .getSnapshot()
        .alerts.filter((rule) => rule.enabled)
        .forEach((rule) => {
          const normalized = normalizeStockCode(rule.code);
          const currentQuote = map.get(normalized);
          if (!currentQuote) return;
          if (now - rule.lastTriggeredAt < rule.cooldownSec * 1000) return;
          if (!matchesAlertRule(rule, currentQuote)) return;
          triggered.push(rule);
        });

      if (triggered.length > 0) {
        watchlistActions.markAlertsTriggered(
          triggered.map((rule) => rule.id),
          now
        );
      }

      const MAX_ALERT_TOASTS = 2;
      triggered.slice(0, MAX_ALERT_TOASTS).forEach((rule) => {
        toast.info(`${rule.name} 触发告警: ${formatAlertRule(rule)}`);
      });
      if (triggered.length > MAX_ALERT_TOASTS) {
        toast.info(`另有 ${triggered.length - MAX_ALERT_TOASTS} 条告警触发，详见告警面板`);
      }
    },
    [toast]
  );

  const fetchQuotes = useCallback(async () => {
    if (normalizedActiveCodes.length === 0) {
      setQuotes(new Map());
      return;
    }

    try {
      const data = await getQuotesByCodesPreferCache(normalizedActiveCodes, {
        onPartial: (partial) => {
          applyQuotesMap(partial);
        },
      });
      const map = applyQuotesMap(data);
      evaluateAlerts(map);
    } catch (error) {
      console.error('Fetch quotes error:', error);
    }
  }, [normalizedActiveCodes, applyQuotesMap, evaluateAlerts]);

  const activeCodesKey = normalizedActiveCodes.join(',');

  usePolling(fetchQuotes, {
    interval: getRefreshInterval('list'),
    enabled: normalizedActiveCodes.length > 0,
    immediate: true,
    refreshKey: activeCodesKey,
  });

  useEffect(() => {
    if (normalizedActiveCodes.length === 0) {
      setQuotes(new Map());
    }
  }, [normalizedActiveCodes.length]);

  // 拉取 A 股概念
  useEffect(() => {
    const ashare = normalizedActiveCodes.filter((c) => /^(sh|sz|bj)\d{6}$/i.test(c));
    if (!ashare.length) {
      setConceptMap({});
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const map = await getStockConcepts(ashare);
        if (!cancelled) setConceptMap(map);
      } catch (err) {
        console.warn('[Watchlist] concepts failed', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeCodesKey, normalizedActiveCodes]);

  // 涨跌停原因：先展示 stale/session，涨停先到先刷，不等跌停超时
  useEffect(() => {
    const peeked = peekLimitReasonMap({ allowStale: true });
    if (peeked) setLimitReasonMap(peeked);
    setLimitReasonLoading(isLimitReasonLoading() || !peeked);
    const unsub = subscribeLimitReasonMap((map) => {
      setLimitReasonMap(map);
      setLimitReasonLoading(isLimitReasonLoading());
    });
    void getLimitReasonMap()
      .then((map) => {
        setLimitReasonMap(map);
        setLimitReasonLoading(false);
      })
      .catch((err) => {
        console.warn('[Watchlist] limit reason pool failed', err);
        setLimitReasonLoading(false);
      });
    return unsub;
  }, []);

  const toggleGroupSidebar = useCallback(() => {
    setGroupSidebarCollapsed((prev) => {
      const next = !prev;
      persistGroupSidebarCollapsed(next);
      return next;
    });
  }, []);

  const handleCreateGroup = () => {
    if (!newGroupName.trim()) return;
    const newGroup = watchlistActions.createGroup(newGroupName.trim());
    setSelectedGroupId(newGroup.id);
    setNewGroupName('');
  };

  const handleDeleteGroup = (groupId: string) => {
    if (groupId === 'default') return;
    if (confirm('确定删除该分组？分组内的股票将被移除。')) {
      watchlistActions.deleteGroup(groupId);
      if (activeGroupId === groupId) {
        setSelectedGroupId('default');
      }
    }
  };

  const handleRenameGroup = (groupId: string, name: string) => {
    watchlistActions.renameGroup(groupId, name);
    setEditingGroup(null);
  };

  const handleRemoveStock = (code: string) => {
    watchlistActions.remove(code, activeGroupId);
  };

  const handleStockClick = (code: string) => {
    navigate(`/s/${normalizeStockCode(code) || code}`);
  };

  const openMultipanelFromWatchlist = () => {
    const picked =
      selectedStocks.size > 0 ? Array.from(selectedStocks) : normalizedActiveCodes;
    if (!picked.length) {
      toast.info('当前分组暂无自选');
      return;
    }
    openMultipanel(picked, { period: '1d' });
  };

  const handleSortChange = useCallback(
    (field: SortField) => {
      if (field === sortField) {
        setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
      } else {
        setSortField(field);
        setSortOrder('desc');
      }
    },
    [sortField]
  );

  const handleToggleSelect = useCallback((code: string) => {
    setSelectedStocks((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    if (selectedStocks.size === normalizedActiveCodes.length) {
      setSelectedStocks(new Set());
    } else {
      setSelectedStocks(new Set(normalizedActiveCodes));
    }
  }, [selectedStocks.size, normalizedActiveCodes]);

  const handleBatchDelete = useCallback(() => {
    if (selectedStocks.size === 0) return;
    watchlistActions.batchRemove(Array.from(selectedStocks), activeGroupId);
    toast.success(`已删除 ${selectedStocks.size} 只股票`);
    setSelectedStocks(new Set());
    setShowSelectMode(false);
  }, [selectedStocks, activeGroupId, toast]);

  const handleExport = useCallback(() => {
    const codes = normalizedActiveCodes.join('\n');
    navigator.clipboard
      .writeText(codes)
      .then(() => {
        toast.success(`已复制 ${normalizedActiveCodes.length} 只股票代码到剪贴板`);
      })
      .catch(() => {
        const blob = new Blob([codes], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `watchlist_${activeGroup?.name || 'default'}.txt`;
        a.click();
        URL.revokeObjectURL(url);
        toast.success('已导出股票代码');
      });
  }, [normalizedActiveCodes, activeGroup?.name, toast]);

  const handleImport = useCallback(() => {
    if (!importText.trim()) {
      toast.info('请输入股票代码');
      return;
    }
    const codes = importText
      .split(/[\s,;，；\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (codes.length === 0) {
      toast.info('未识别到有效的股票代码');
      return;
    }

    const validCodes = new Set<string>();
    const invalidCodes = new Set<string>();

    codes.forEach((code) => {
      const normalized = normalizeStockCode(code);
      if (
        /^(sh|sz|bj)\d{6}$/i.test(normalized) ||
        /^hk\d{5}$/i.test(normalized) ||
        /^us[a-z][a-z0-9.\-]{0,9}$/i.test(normalized)
      ) {
        validCodes.add(normalized);
      } else {
        invalidCodes.add(code);
      }
    });

    if (validCodes.size === 0) {
      toast.warning('未识别到有效的股票代码（支持 A 股 / 港股 / 美股）');
      return;
    }

    const addedCount = watchlistActions.batchAdd(Array.from(validCodes), {
      groupId: activeGroupId,
      reason: '导入加入',
    });
    setImportText('');
    setShowImportModal(false);

    if (addedCount > 0) {
      const suffix =
        invalidCodes.size > 0 ? `，已跳过 ${invalidCodes.size} 个无效代码` : '';
      toast.success(`已导入 ${addedCount} 只股票${suffix}`);
    } else if (invalidCodes.size > 0) {
      toast.warning(`未导入新股票，且跳过了 ${invalidCodes.size} 个无效代码`);
    } else {
      toast.info('所有股票已在自选中');
    }
  }, [importText, activeGroupId, toast]);

  const handleDragStart = useCallback(
    (e: React.DragEvent, code: string) => {
      droppedOnGroupRef.current = false;
      setDropGroupId(null);
      setDraggedCode(code);
      setDragPreviewCodes(sortField === 'default' ? normalizedActiveCodes : null);
      try {
        e.dataTransfer.setData('text/plain', code);
        e.dataTransfer.effectAllowed = 'move';
      } catch {
        // 部分环境 setData 可能失败，仍靠 state 拖拽
      }
    },
    [normalizedActiveCodes, sortField]
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent, targetCode: string) => {
      e.preventDefault();
      // 仅默认排序时做组内重排预览
      if (sortField !== 'default' || !draggedCode || draggedCode === targetCode) return;
      if (dropGroupId) return;

      setDragPreviewCodes((prev) => {
        const currentCodes = [...(prev ?? normalizedActiveCodes)];
        const dragIndex = currentCodes.indexOf(draggedCode);
        const targetIndex = currentCodes.indexOf(targetCode);
        if (dragIndex === -1 || targetIndex === -1) return prev;

        currentCodes.splice(dragIndex, 1);
        currentCodes.splice(targetIndex, 0, draggedCode);
        return currentCodes;
      });
    },
    [draggedCode, dropGroupId, normalizedActiveCodes, sortField]
  );

  const handleDrop = useCallback(() => {
    if (droppedOnGroupRef.current) {
      droppedOnGroupRef.current = false;
      setDraggedCode(null);
      setDragPreviewCodes(null);
      setDropGroupId(null);
      return;
    }
    if (sortField === 'default') {
      const draggedIndex =
        draggedCode && dragPreviewCodes ? dragPreviewCodes.indexOf(draggedCode) : -1;
      if (draggedCode && dragPreviewCodes && draggedIndex !== -1) {
        watchlistActions.move(
          activeGroupId,
          draggedCode,
          dragPreviewCodes[draggedIndex + 1] ?? null
        );
      }
    }
    setDraggedCode(null);
    setDragPreviewCodes(null);
    setDropGroupId(null);
  }, [draggedCode, dragPreviewCodes, activeGroupId, sortField]);

  const handleDragEnd = useCallback(() => {
    setDraggedCode(null);
    setDragPreviewCodes(null);
    setDropGroupId(null);
    droppedOnGroupRef.current = false;
  }, []);

  const handleGroupDragOver = useCallback(
    (e: React.DragEvent, groupId: string) => {
      if (!draggedCode) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      if (dropGroupId !== groupId) setDropGroupId(groupId);
      // 拖到分组时取消组内排序预览，避免松手后误改顺序
      setDragPreviewCodes(null);
    },
    [draggedCode, dropGroupId]
  );

  const handleGroupDragLeave = useCallback((e: React.DragEvent, groupId: string) => {
    const next = e.relatedTarget as Node | null;
    if (next && (e.currentTarget as HTMLElement).contains(next)) return;
    setDropGroupId((prev) => (prev === groupId ? null : prev));
  }, []);

  const handleDropOnGroup = useCallback(
    (e: React.DragEvent, groupId: string) => {
      e.preventDefault();
      e.stopPropagation();
      droppedOnGroupRef.current = true;

      const code =
        draggedCode ||
        (() => {
          try {
            return normalizeStockCode(e.dataTransfer.getData('text/plain'));
          } catch {
            return '';
          }
        })();

      setDropGroupId(null);

      if (!code) {
        setDraggedCode(null);
        setDragPreviewCodes(null);
        return;
      }

      if (groupId === activeGroupId) {
        toast.info('已在当前分组');
        setDraggedCode(null);
        setDragPreviewCodes(null);
        return;
      }

      const target = groups.find((g) => g.id === groupId);
      const codesToMove =
        selectedStocks.has(code) && selectedStocks.size > 1
          ? Array.from(selectedStocks)
          : [code];

      const moved = watchlistActions.moveToGroup(codesToMove, activeGroupId, groupId);
      if (moved > 0) {
        toast.success(
          moved === 1
            ? `已移入「${target?.name || '目标分组'}」`
            : `已将 ${moved} 只移入「${target?.name || '目标分组'}」`
        );
        setSelectedStocks((prev) => {
          const next = new Set(prev);
          codesToMove.forEach((c) => next.delete(c));
          return next;
        });
      } else {
        toast.info('未能移动到该分组');
      }

      setDraggedCode(null);
      setDragPreviewCodes(null);
    },
    [activeGroupId, draggedCode, groups, selectedStocks, toast]
  );

  const handleToggleColumn = useCallback((columnKey: string) => {
    setColumns((prev) => {
      const next = prev.map((column) =>
        column.key === columnKey ? { ...column, visible: !column.visible } : column
      );
      saveTableColumns('watchlist', next);
      return next;
    });
  }, []);

  const getMeta = useCallback(
    (code: string): WatchlistItemMeta =>
      activeItemMeta[code] ?? { addedAt: 0, reason: '', addedPrice: null },
    [activeItemMeta]
  );

  const sortedStocks = useMemo(() => {
    const orderedCodes = dragPreviewCodes ?? normalizedActiveCodes;
    const stockList = orderedCodes.map((code) => {
      const hit = quotes.get(code) || quotes.get(code.toLowerCase());
      const meta = getMeta(code);
      const quote =
        hit ||
        ({
          code,
          name: displayCodeOf(code),
          price: 0,
          change: 0,
          changePercent: 0,
          volume: 0,
          amount: 0,
        } as FullQuote);
      const sinceAdded = calcSinceAdded(quote.price, meta.addedPrice);
      return { quote, meta, sinceAdded, rowCode: code };
    });

    if (sortField === 'default') return stockList;

    return [...stockList].sort((a, b) => {
      let aVal = 0;
      let bVal = 0;
      if (sortField === 'sinceAdded') {
        aVal = a.sinceAdded ?? -Infinity;
        bVal = b.sinceAdded ?? -Infinity;
      } else if (sortField === 'addedAt') {
        aVal = a.meta.addedAt || 0;
        bVal = b.meta.addedAt || 0;
      } else if (sortField === 'fundScore') {
        aVal = fundScoreMap[a.rowCode] ?? fundScoreMap[normalizeStockCode(a.rowCode)] ?? -Infinity;
        bVal = fundScoreMap[b.rowCode] ?? fundScoreMap[normalizeStockCode(b.rowCode)] ?? -Infinity;
      } else {
        aVal = (a.quote[sortField as keyof FullQuote] as number) ?? 0;
        bVal = (b.quote[sortField as keyof FullQuote] as number) ?? 0;
      }
      return sortOrder === 'desc' ? bVal - aVal : aVal - bVal;
    });
  }, [
    dragPreviewCodes,
    normalizedActiveCodes,
    quotes,
    sortField,
    sortOrder,
    getMeta,
    fundScoreMap,
  ]);

  const colVisible = (key: string) => visibleColumns.includes(key);

  return (
    <div
      className={`${styles.watchlist}${groupSidebarCollapsed ? ` ${styles.groupSidebarCollapsed}` : ''}`}
    >
      <aside
        className={styles.sidebar}
        aria-hidden={groupSidebarCollapsed}
        aria-label="自选分组"
      >
        <div className={styles.sidebarHeader}>
          <h3>分组</h3>
        </div>

        <div className={styles.groupList}>
          {groups.map((group) => (
            <div
              key={group.id}
              className={`${styles.groupItem} ${activeGroupId === group.id ? styles.active : ''} ${
                dropGroupId === group.id ? styles.dropTarget : ''
              }`}
              onClick={() => setSelectedGroupId(group.id)}
              onDragOver={(e) => handleGroupDragOver(e, group.id)}
              onDragLeave={(e) => handleGroupDragLeave(e, group.id)}
              onDrop={(e) => handleDropOnGroup(e, group.id)}
              title={draggedCode ? `移入「${group.name}」` : undefined}
            >
              {editingGroup === group.id ? (
                <input
                  type="text"
                  className={styles.groupInput}
                  defaultValue={group.name}
                  autoFocus
                  onBlur={(e) => handleRenameGroup(group.id, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      handleRenameGroup(group.id, e.currentTarget.value);
                    }
                    if (e.key === 'Escape') {
                      setEditingGroup(null);
                    }
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <>
                  <span className={styles.groupName}>{group.name}</span>
                  <span className={styles.groupCount}>{group.codes.length}</span>
                  {group.id !== 'default' && (
                    <div className={styles.groupActions}>
                      <button
                        className={styles.actionBtn}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingGroup(group.id);
                        }}
                      >
                        <Edit3 size={12} />
                      </button>
                      <button
                        className={styles.actionBtn}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteGroup(group.id);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>

        <div className={styles.addGroup}>
          <input
            type="text"
            className={styles.addGroupInput}
            placeholder="新建分组..."
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleCreateGroup();
            }}
          />
          <button
            type="button"
            className={styles.addGroupBtn}
            onClick={handleCreateGroup}
            disabled={!newGroupName.trim()}
            title="添加分组"
            aria-label="添加分组"
          >
            <Plus size={14} />
          </button>
        </div>
      </aside>

      <div className={styles.main}>
        <Card
          title={
            <div className={styles.mainTitle}>
              <button
                type="button"
                className={styles.sidebarToggle}
                onClick={toggleGroupSidebar}
                title={groupSidebarCollapsed ? '展开分组面板' : '折叠分组面板'}
                aria-label={groupSidebarCollapsed ? '展开分组面板' : '折叠分组面板'}
                aria-pressed={!groupSidebarCollapsed}
              >
                {groupSidebarCollapsed ? <PanelLeft size={14} /> : <PanelLeftClose size={14} />}
              </button>
              <span className={styles.mainTitleText}>{activeGroup?.name || '自选股'}</span>
            </div>
          }
          padding="sm"
          extra={
            <div className={styles.mainActions}>
              <span className={styles.stockCount}>共 {activeCodes.length} 只</span>
              {activeCodes.length > 0 && (
                <>
                  <button
                    className={styles.toolBtn}
                    onClick={openMultipanelFromWatchlist}
                    title={
                      selectedStocks.size > 0
                        ? `多面板（已选 ${selectedStocks.size}）`
                        : '多面板（当前分组）'
                    }
                  >
                    <LayoutGrid size={14} />
                  </button>
                  <button
                    className={styles.toolBtn}
                    onClick={() => setShowImportModal(true)}
                    title="导入"
                  >
                    <Upload size={14} />
                  </button>
                  <button
                    className={styles.toolBtn}
                    onClick={handleExport}
                    title="导出"
                  >
                    <Download size={14} />
                  </button>
                  <button
                    className={`${styles.toolBtn} ${showSelectMode ? styles.active : ''}`}
                    onClick={() => {
                      setShowSelectMode(!showSelectMode);
                      if (showSelectMode) setSelectedStocks(new Set());
                    }}
                    title={showSelectMode ? '取消选择' : '批量选择'}
                  >
                    {showSelectMode ? <X size={14} /> : <CheckSquare size={14} />}
                  </button>
                  <button
                    className={`${styles.toolBtn} ${showColumnPanel ? styles.active : ''}`}
                    onClick={() => setShowColumnPanel((prev) => !prev)}
                    title="列设置"
                  >
                    <Columns3 size={14} />
                  </button>
                  <button
                    className={`${styles.toolBtn} ${showAlertPanel ? styles.active : ''}`}
                    onClick={() => setShowAlertPanel((prev) => !prev)}
                    title="告警中心"
                  >
                    <Bell size={14} />
                  </button>
                </>
              )}
            </div>
          }
        >
          {activeCodes.length === 0 ? (
            <Empty
              title="暂无自选股"
              description="搜索添加股票到当前分组"
              action={
                <Button size="sm" onClick={() => setShowImportModal(true)}>
                  <Upload size={14} />
                  导入股票
                </Button>
              }
            />
          ) : (
            <>
              {showColumnPanel && (
                <div className={styles.columnPanel}>
                  {columns.map((column) => (
                    <label key={column.key} className={styles.columnOption}>
                      <input
                        type="checkbox"
                        checked={column.visible}
                        onChange={() => handleToggleColumn(column.key)}
                      />
                      <span>{column.label}</span>
                    </label>
                  ))}
                </div>
              )}

              {showAlertPanel && (
                <div className={styles.alertPanel}>
                  {groupAlerts.length === 0 ? (
                    <span className={styles.alertEmpty}>当前分组暂无本地告警</span>
                  ) : (
                    groupAlerts.map((rule) => (
                      <div key={rule.id} className={styles.alertRow}>
                        <div className={styles.alertInfo}>
                          <span className={styles.alertName}>{rule.name}</span>
                          <span className={styles.alertDesc}>{formatAlertRule(rule)}</span>
                        </div>
                        <button
                          className={styles.alertRemoveBtn}
                          onClick={() => watchlistActions.deleteAlert(rule.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}

              <div className={styles.sortBar}>
                <div className={styles.sortSection}>
                  <ArrowUpDown size={14} />
                  <span className={styles.sortLabel}>排序：</span>
                  {SORT_OPTIONS.map((option) => (
                    <button
                      key={option.field}
                      className={`${styles.sortOption} ${sortField === option.field ? styles.active : ''}`}
                      onClick={() => handleSortChange(option.field)}
                    >
                      {option.label}
                      {sortField === option.field && option.field !== 'default' && (
                        sortOrder === 'desc' ? (
                          <ArrowDown size={12} />
                        ) : (
                          <ArrowUp size={12} />
                        )
                      )}
                    </button>
                  ))}
                </div>
                {showSelectMode && (
                  <div className={styles.batchSection}>
                    <button className={styles.selectAllBtn} onClick={handleSelectAll}>
                      {selectedStocks.size === normalizedActiveCodes.length
                        ? '取消全选'
                        : '全选'}
                    </button>
                    <button
                      className={styles.batchDeleteBtn}
                      onClick={handleBatchDelete}
                      disabled={selectedStocks.size === 0}
                    >
                      <Trash2 size={14} />
                      删除 ({selectedStocks.size})
                    </button>
                  </div>
                )}
              </div>

              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      {showSelectMode && <th className={styles.colSelect} />}
                      {!showSelectMode && <th className={styles.colDrag} />}
                      {colVisible('code') && (
                        <th className={`${styles.left} ${styles.colCode}`}>代码</th>
                      )}
                      {colVisible('name') && (
                        <th className={`${styles.left} ${styles.colName}`}>名称</th>
                      )}
                      {colVisible('concept') && (
                        <th className={`${styles.left} ${styles.conceptCol}`}>概念</th>
                      )}
                      {colVisible('limitReason') && (
                        <th className={`${styles.left} ${styles.limitReasonCol}`}>
                          涨跌停原因
                        </th>
                      )}
                      {colVisible('price') && (
                        <th className={`${styles.right} ${styles.colPrice}`}>现价</th>
                      )}
                      {colVisible('change') && (
                        <th className={`${styles.right} ${styles.colChange}`}>涨跌幅</th>
                      )}
                      {colVisible('amount') && (
                        <th className={`${styles.right} ${styles.colAmount}`}>成交额</th>
                      )}
                      {colVisible('turnover') && (
                        <th className={`${styles.right} ${styles.colTurnover}`}>换手</th>
                      )}
                      {colVisible('addedAt') && (
                        <th className={`${styles.left} ${styles.colAddedAt}`}>加入日期</th>
                      )}
                      {colVisible('reason') && (
                        <th className={`${styles.left} ${styles.reasonCol}`}>加入理由</th>
                      )}
                      {colVisible('sinceAdded') && (
                        <th className={`${styles.right} ${styles.colSinceAdded}`}>
                          加入后涨幅
                        </th>
                      )}
                      {colVisible('fundScore') && (
                        <th className={`${styles.right} ${styles.colSinceAdded}`}>五层分</th>
                      )}
                      <th className={styles.colAction} />
                    </tr>
                  </thead>
                  <tbody>
                    {sortedStocks.map(({ quote, meta, sinceAdded, rowCode }) => {
                      const isSelected = selectedStocks.has(rowCode);
                      const pure = pureAshareCode(rowCode);
                      const concepts = conceptMap[pure] || conceptMap[rowCode] || [];
                      return (
                        <tr
                          key={rowCode}
                          className={`${styles.tableRow} ${isSelected ? styles.selected : ''} ${
                            draggedCode === rowCode ? styles.dragging : ''
                          }`}
                          onClick={() => !showSelectMode && handleStockClick(rowCode)}
                          draggable={!showSelectMode}
                          onDragStart={(e) => handleDragStart(e, rowCode)}
                          onDragOver={(e) => handleDragOver(e, rowCode)}
                          onDrop={handleDrop}
                          onDragEnd={handleDragEnd}
                        >
                          {showSelectMode && (
                            <td className={styles.colSelect}>
                              <button
                                type="button"
                                className={styles.selectBtn}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleSelect(rowCode);
                                }}
                              >
                                {isSelected ? (
                                  <CheckSquare size={14} />
                                ) : (
                                  <Square size={14} />
                                )}
                              </button>
                            </td>
                          )}
                          {!showSelectMode && (
                            <td className={styles.colDrag}>
                              <span
                                className={styles.dragHandle}
                                title={
                                  sortField === 'default'
                                    ? '拖拽排序，或拖到左侧分组'
                                    : '拖到左侧分组可移入'
                                }
                              >
                                <GripVertical size={12} />
                              </span>
                            </td>
                          )}
                          {colVisible('code') && (
                            <td
                              className={`${styles.left} ${styles.colCode} ${styles.codeCell}`}
                            >
                              {displayCodeOf(rowCode)}
                            </td>
                          )}
                          {colVisible('name') && (
                            <td className={`${styles.left} ${styles.colName}`}>
                              {quote.name || '--'}
                            </td>
                          )}
                          {colVisible('concept') && (
                            <td className={`${styles.left} ${styles.conceptCol}`}>
                              <ConceptTagsCell items={concepts} />
                            </td>
                          )}
                          {colVisible('limitReason') && (
                            <td className={`${styles.left} ${styles.limitReasonCol}`}>
                              <LimitReasonCell
                                info={limitReasonMap[pure]}
                                loading={
                                  limitReasonLoading &&
                                  Object.keys(limitReasonMap).length === 0
                                }
                              />
                            </td>
                          )}
                          {colVisible('price') && (
                            <td
                              className={`${styles.right} ${styles.colPrice} ${getChangeColorClass(
                                quote.changePercent
                              )}`}
                            >
                              {formatPrice(quote.price)}
                            </td>
                          )}
                          {colVisible('change') && (
                            <td
                              className={`${styles.right} ${styles.colChange} ${getChangeColorClass(
                                quote.changePercent
                              )}`}
                            >
                              {formatPercent(quote.changePercent)}
                            </td>
                          )}
                          {colVisible('amount') && (
                            <td className={`${styles.right} ${styles.colAmount}`}>
                              {formatAmount(quote.amount)}
                            </td>
                          )}
                          {colVisible('turnover') && (
                            <td className={`${styles.right} ${styles.colTurnover}`}>
                              {formatTurnover(quote.turnoverRate)}
                            </td>
                          )}
                          {colVisible('addedAt') && (
                            <td
                              className={`${styles.left} ${styles.colAddedAt} ${styles.dateCell}`}
                            >
                              {formatAddedDate(meta.addedAt)}
                            </td>
                          )}
                          {colVisible('reason') && (
                            <td className={`${styles.left} ${styles.reasonCol}`}>
                              <ReasonCell
                                code={rowCode}
                                groupId={activeGroupId}
                                reason={meta.reason}
                              />
                            </td>
                          )}
                          {colVisible('sinceAdded') && (
                            <td
                              className={`${styles.right} ${styles.colSinceAdded} ${getChangeColorClass(
                                sinceAdded
                              )}`}
                            >
                              {formatPercent(sinceAdded)}
                            </td>
                          )}
                          {colVisible('fundScore') && (
                            <td className={`${styles.right} ${styles.colSinceAdded}`}>
                              {(() => {
                                const score =
                                  fundScoreMap[rowCode] ??
                                  fundScoreMap[normalizeStockCode(rowCode)];
                                return score != null && Number.isFinite(score)
                                  ? score.toFixed(1)
                                  : '--';
                              })()}
                            </td>
                          )}
                          <td className={styles.colAction}>
                            <button
                              type="button"
                              className={styles.removeBtn}
                              title="移出自选"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveStock(rowCode);
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>

        <AnimatePresence>
          {showImportModal && (
            <motion.div
              className={styles.modalOverlay}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowImportModal(false)}
            >
              <motion.div
                className={styles.modal}
                initial={{ opacity: 0, scale: 0.9, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: 20 }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className={styles.modalHeader}>
                  <h3>导入股票</h3>
                  <button
                    className={styles.modalClose}
                    onClick={() => setShowImportModal(false)}
                  >
                    <X size={18} />
                  </button>
                </div>
                <div className={styles.modalBody}>
                  <p className={styles.modalHint}>
                    输入股票代码，支持以下格式：
                    <br />
                    • A 股：000001, sh600000
                    <br />
                    • 港股：00700, hk00700
                    <br />
                    • 美股：AAPL, usAAPL
                    <br />
                    • 多个代码用逗号、空格或换行分隔
                  </p>
                  <textarea
                    className={styles.importTextarea}
                    placeholder="请输入股票代码..."
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    rows={6}
                  />
                </div>
                <div className={styles.modalFooter}>
                  <Button variant="ghost" onClick={() => setShowImportModal(false)}>
                    取消
                  </Button>
                  <Button variant="primary" onClick={handleImport}>
                    导入
                  </Button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
