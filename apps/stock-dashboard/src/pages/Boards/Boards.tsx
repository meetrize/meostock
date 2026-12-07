/**
 * 板块页面：概念默认优先同花顺；支持手动/定时同步同花顺概念目录
 */

import { useState, useMemo, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Building2,
  Lightbulb,
  Search,
  RefreshCw,
  Database,
  Sparkles,
  X,
  Info,
  ExternalLink,
} from 'lucide-react';
import { Card, Tabs, Loading, Empty, useToast } from '@/components/common';
import {
  getConceptList,
  getIndustryList,
  getBoardConceptsSyncProgress,
  getBoardConceptsStats,
  startThsConceptSync,
  getThsConceptSyncProgress,
  getThsConceptNewNotice,
  dismissThsConceptNewNotice,
  startEmCatalogSync,
  startEmStocksSync,
  getEmBoardSyncProgress,
  startXgbConceptSync,
  getXgbConceptSyncProgress,
  getXgbSurgePlates,
  type BoardConceptSyncProgress,
  type BoardDataSource,
  type BoardListItem,
  type ThsConceptNewNotice,
} from '@/services/sdk';
import {
  formatPercent,
  formatMarketCap,
  formatTurnover,
  getChangeColorClass,
} from '@/utils/format';
import styles from './Boards.module.css';

const BOARD_TYPES = [
  { key: 'concept', label: '概念板块', icon: <Lightbulb size={14} /> },
  { key: 'industry', label: '行业板块', icon: <Building2 size={14} /> },
];

const PLATFORM_TABS: { key: BoardDataSource; label: string }[] = [
  { key: 'ths', label: '同花顺' },
  { key: 'eastmoney', label: '东方财富' },
  { key: 'xuangubao', label: '选股宝' },
  { key: 'all', label: '合并全部' },
];

function sourceBadgeClass(sources?: string[]): string {
  const set = new Set((sources || []).map((s) => String(s).toLowerCase()));
  const hasEm = set.has('eastmoney');
  const hasThs = set.has('ths');
  const hasXgb = set.has('xuangubao');
  if (hasXgb && !hasEm && !hasThs) return styles.sourceXgb;
  if (hasEm && hasThs) return styles.sourceBoth;
  if (hasThs) return styles.sourceThs;
  if (hasXgb) return styles.sourceXgb;
  return styles.sourceEm;
}

function sourceBadgeText(sources?: string[]): string {
  const set = new Set((sources || []).map((s) => String(s).toLowerCase()));
  const parts: string[] = [];
  if (set.has('ths')) parts.push('同花顺');
  if (set.has('eastmoney')) parts.push('东财');
  if (set.has('xuangubao')) parts.push('选股宝');
  if (set.has('sina')) parts.push('新浪');
  return parts.join('+') || '未知';
}

function fmtIndex(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '--';
  return Number(v).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtYi(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '--';
  const n = Number(v);
  const body = Math.abs(n).toFixed(2);
  if (n > 0) return `+${body}`;
  if (n < 0) return `-${body}`;
  return body;
}

function hasThsFundsFields(item: BoardListItem): boolean {
  const qs = String(item.quoteSource || '');
  if (qs.startsWith('xgb_')) return false;
  const sources = item.sources?.length
    ? item.sources
    : item.source
      ? [item.source]
      : [];
  if (sources.includes('xuangubao') && sources.length === 1) return false;
  return (
    item.industryIndex != null ||
    item.inflow != null ||
    item.outflow != null ||
    item.zjjlr != null ||
    (item.memberCount != null && qs.startsWith('ths_'))
  );
}

function hasXgbFields(item: BoardListItem): boolean {
  const qs = String(item.quoteSource || '');
  if (qs.startsWith('xgb_')) return true;
  const sources = item.sources?.length
    ? item.sources
    : item.source
      ? [item.source]
      : [];
  return sources.includes('xuangubao') && sources.length === 1;
}

export function Boards() {
  const navigate = useNavigate();
  const toast = useToast();
  const [boardType, setBoardType] = useState<'industry' | 'concept'>('concept');
  // 概念默认优先同花顺
  const [platform, setPlatform] = useState<BoardDataSource>('ths');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [items, setItems] = useState<BoardListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  type SyncKind =
    | 'ths_catalog'
    | 'ths_stocks'
    | 'em_catalog'
    | 'em_stocks'
    | 'xgb_catalog'
    | null;
  const [syncing, setSyncing] = useState(false);
  const [syncKind, setSyncKind] = useState<SyncKind>(null);
  const [syncProgress, setSyncProgress] = useState<BoardConceptSyncProgress | null>(null);
  const [surgeById, setSurgeById] = useState<Record<string, string>>({});

  const resolveSyncKind = (
    thsP: BoardConceptSyncProgress,
    emP: BoardConceptSyncProgress,
    xgbP: BoardConceptSyncProgress
  ): SyncKind => {
    if (thsP.active) {
      const mode = String(thsP.mode || '');
      const phase = String(thsP.phase || '');
      if (mode === 'stocks' || phase === 'stocks') return 'ths_stocks';
      return 'ths_catalog';
    }
    if (emP.active) {
      const mode = String(emP.mode || '');
      const phase = String(emP.phase || '');
      if (mode === 'stocks' || phase === 'stocks') return 'em_stocks';
      return 'em_catalog';
    }
    if (xgbP.active) return 'xgb_catalog';
    return null;
  };
  const [statsText, setStatsText] = useState('');
  const [newNotice, setNewNotice] = useState<ThsConceptNewNotice | null>(null);
  const [sourceHelpOpen, setSourceHelpOpen] = useState(false);

  const refreshStats = useCallback(async () => {
    try {
      const s = await getBoardConceptsStats();
      if (s.catalog || s.stocks) {
        setStatsText(
          `库内：目录 ${s.catalog ?? 0} · 股票 ${s.stocks ?? 0} · 概念行 ${s.concept_rows ?? 0} · 板块行 ${s.board_rows ?? 0}`
        );
      }
    } catch {
      /* ignore */
    }
  }, []);

  const refreshNewNotice = useCallback(async () => {
    try {
      const n = await getThsConceptNewNotice();
      setNewNotice(n.count > 0 ? n : null);
    } catch {
      /* ignore */
    }
  }, []);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError('');
    try {
      // 行业暂无同花顺目录时，合并/同花顺回退东财
      const source: BoardDataSource =
        boardType === 'industry' && (platform === 'ths' || platform === 'all')
          ? platform === 'ths'
            ? 'eastmoney'
            : 'all'
          : platform;
      const list =
        boardType === 'industry'
          ? await getIndustryList(source === 'all' ? 'eastmoney' : source)
          : await getConceptList(source, { force });
      setItems(list as BoardListItem[]);
      void refreshStats();
      void refreshNewNotice();
    } catch (e) {
      setItems([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [boardType, platform, refreshStats, refreshNewNotice]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (boardType !== 'concept' || platform !== 'xuangubao') return;
    let cancelled = false;
    void getXgbSurgePlates()
      .then((list) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const p of list) {
          if (p.id && p.description) map[p.id] = p.description;
        }
        setSurgeById(map);
      })
      .catch(() => {
        if (!cancelled) setSurgeById({});
      });
    return () => {
      cancelled = true;
    };
  }, [boardType, platform]);

  useEffect(() => {
    void refreshStats();
    void refreshNewNotice();
    let cancelled = false;
    let wasActive = false;
    const tick = async () => {
      try {
        const [thsP, emP, xgbP, boardP] = await Promise.all([
          getThsConceptSyncProgress(),
          getEmBoardSyncProgress(),
          getXgbConceptSyncProgress(),
          getBoardConceptsSyncProgress(),
        ]);
        if (cancelled) return;
        const active = Boolean(thsP.active || emP.active || xgbP.active || boardP.active);
        const kind = resolveSyncKind(thsP, emP, xgbP);
        setSyncing(active);
        setSyncKind(kind);
        setSyncProgress(
          thsP.active
            ? thsP
            : emP.active
              ? emP
              : xgbP.active
                ? xgbP
                : boardP.active
                  ? boardP
                  : thsP
        );
        if (
          wasActive &&
          !active &&
          (thsP.phase === 'done' ||
            emP.phase === 'done' ||
            xgbP.phase === 'done' ||
            boardP.phase === 'done')
        ) {
          void load(true);
          void refreshNewNotice();
        }
        wasActive = active;
        if ((thsP.new_count || 0) > 0) {
          setNewNotice({
            count: thsP.new_count || 0,
            items: thsP.new_concepts || [],
          });
        }
      } catch {
        /* ignore */
      }
    };
    void tick();
    // 同步中 1s 刷新，便于按钮展示 done/total
    const id = window.setInterval(() => void tick(), syncing ? 1000 : 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [load, refreshStats, refreshNewNotice, syncing]);

  const handleThsSync = async () => {
    if (syncing) return;
    try {
      setSyncing(true);
      setSyncKind('ths_catalog');
      setPlatform('ths');
      const p = await startThsConceptSync(true);
      setSyncProgress(p);
      if (p.reason === 'already_running') {
        toast.info('同花顺概念同步已在进行中');
      } else {
        toast.success('已开始同步同花顺概念目录');
      }
    } catch (e) {
      setSyncing(false);
      setSyncKind(null);
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const handleThsStocksSync = async () => {
    if (syncing) return;
    try {
      setSyncing(true);
      setSyncKind('ths_stocks');
      setPlatform('ths');
      const p = await startThsConceptSync(false);
      setSyncProgress(p);
      if (p.reason === 'already_running') {
        toast.info('同花顺概念个股同步已在进行中');
      } else {
        toast.success('已开始同步同花顺概念个股（目录+全库对齐）');
      }
    } catch (e) {
      setSyncing(false);
      setSyncKind(null);
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const handleEmCatalogSync = async () => {
    if (syncing) return;
    try {
      setSyncing(true);
      setSyncKind('em_catalog');
      setPlatform('eastmoney');
      const p = await startEmCatalogSync();
      setSyncProgress(p);
      if (p.reason === 'already_running') {
        toast.info('东财概念目录同步已在进行中');
      } else {
        toast.success('已开始同步东财概念资金流目录');
      }
    } catch (e) {
      setSyncing(false);
      setSyncKind(null);
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const handleEmStocksSync = async () => {
    if (syncing) return;
    try {
      setSyncing(true);
      setSyncKind('em_stocks');
      setPlatform('eastmoney');
      const p = await startEmStocksSync();
      setSyncProgress(p);
      if (p.reason === 'already_running') {
        toast.info('东财概念个股同步已在进行中');
      } else {
        toast.success('已开始同步东方财富概念个股（仅 F10，不刷目录）');
      }
    } catch (e) {
      setSyncing(false);
      setSyncKind(null);
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const handleXgbSync = async () => {
    if (syncing) return;
    try {
      setSyncing(true);
      setSyncKind('xgb_catalog');
      setPlatform('xuangubao');
      const p = await startXgbConceptSync(true);
      setSyncProgress(p);
      if (p.reason === 'already_running') {
        toast.info('选股宝概念同步已在进行中');
      } else {
        toast.success('已开始同步选股宝全概念（目录+成份）');
      }
    } catch (e) {
      setSyncing(false);
      setSyncKind(null);
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const thsCatalogBusy = syncKind === 'ths_catalog';
  const thsStocksBusy = syncKind === 'ths_stocks';
  const emCatalogBusy = syncKind === 'em_catalog';
  const emStocksBusy = syncKind === 'em_stocks';
  const xgbCatalogBusy = syncKind === 'xgb_catalog';

  const syncBtnLabel = (busy: boolean, idle: string) => {
    if (!busy) return idle;
    const done = Number(syncProgress?.done ?? 0);
    const total = Number(syncProgress?.total ?? 0);
    const phase = String(syncProgress?.phase || '');
    const msg = String(syncProgress?.message || '');
    if (phase === 'probe' || /探测/.test(msg)) {
      if (total > 0) return `探${done}/${total}`;
      return '探测中';
    }
    if (phase === 'catalog') return '目录中';
    if (phase === 'quotes') {
      if (total > 0) return `补${done}/${total}`;
      return '补缺中';
    }
    if (phase === 'funds') {
      if (total > 0) return `${done}/${total}`;
      return '资金流';
    }
    if (total > 0) return `${done}/${total}`;
    return '同步中';
  };

  const syncBtnTitle = (idleTitle: string, busy: boolean) => {
    if (!busy) return idleTitle;
    const msg = String(syncProgress?.message || '').trim();
    const done = Number(syncProgress?.done ?? 0);
    const total = Number(syncProgress?.total ?? 0);
    const frac = total > 0 ? `${done}/${total}` : '';
    return [msg, frac].filter(Boolean).join(' · ') || idleTitle;
  };

  const handleDismissNew = async () => {
    try {
      await dismissThsConceptNewNotice();
      setNewNotice(null);
    } catch {
      setNewNotice(null);
    }
  };

  const newCodeSet = useMemo(() => {
    const set = new Set<string>();
    for (const it of newNotice?.items || []) {
      if (it.code) set.add(String(it.code));
      if (it.name) set.add(String(it.name));
    }
    return set;
  }, [newNotice]);

  const filteredData = useMemo(() => {
    let list = items;
    if (searchKeyword.trim()) {
      const keyword = searchKeyword.toLowerCase();
      list = list.filter(
        (item) =>
          item.name.toLowerCase().includes(keyword) ||
          item.leadingStock?.toLowerCase().includes(keyword)
      );
    }
    // 合并视图：同花顺相关排前；新增概念置顶
    if (boardType === 'concept') {
      list = [...list].sort((a, b) => {
        const aNew = newCodeSet.has(a.code) || newCodeSet.has(a.name) ? 0 : 1;
        const bNew = newCodeSet.has(b.code) || newCodeSet.has(b.name) ? 0 : 1;
        if (aNew !== bNew) return aNew - bNew;
        if (platform === 'all') {
          const score = (it: BoardListItem) => {
            const src = new Set(
              (it.sources?.length ? it.sources : [it.source || '']).map((s) =>
                String(s).toLowerCase()
              )
            );
            if (src.has('ths') && src.has('eastmoney')) return 0;
            if (src.has('ths')) return 1;
            return 2;
          };
          const d = score(a) - score(b);
          if (d !== 0) return d;
        }
        return 0;
      });
    }
    return list;
  }, [items, searchKeyword, platform, boardType, newCodeSet]);

  const handleBoardClick = (item: BoardListItem) => {
    const code = String(item.code || '');
    if (!code) return;
    // 选股宝概念 → 成分股详情页（/dashboard/plate/{id}）
    const sources = (item.sources?.length ? item.sources : [item.source || '']).map((s) =>
      String(s).toLowerCase()
    );
    const isXgb =
      code.startsWith('xgb:') ||
      sources.includes('xuangubao') ||
      platform === 'xuangubao';
    if (isXgb) {
      const plateId = code.replace(/^xgb:/i, '').replace(/\D/g, '');
      if (plateId) {
        navigate(`/plate/${plateId}`);
        return;
      }
    }
    navigate(`/boards/${boardType}/${encodeURIComponent(code)}`);
  };

  return (
    <div className={styles.boards}>
      {newNotice && newNotice.count > 0 ? (
        <div className={styles.newBanner} role="status">
          <Sparkles size={16} />
          <div className={styles.newBannerBody}>
            <strong>发现 {newNotice.count} 个新同花顺概念</strong>
            <span className={styles.newBannerList}>
              {(newNotice.items || [])
                .slice(0, 8)
                .map((it) => it.name || it.code)
                .filter(Boolean)
                .join('、')}
              {newNotice.count > 8 ? '…' : ''}
            </span>
          </div>
          <button type="button" className={styles.newBannerClose} onClick={() => void handleDismissNew()}>
            <X size={14} />
          </button>
        </div>
      ) : null}

      <div className={styles.controls}>
        <Tabs
          items={BOARD_TYPES}
          activeKey={boardType}
          onChange={(key) => setBoardType(key as 'industry' | 'concept')}
        />

        <div className={styles.searchWrapper}>
          <Search size={14} className={styles.searchIcon} />
          <input
            type="text"
            className={styles.searchInput}
            placeholder="搜索板块..."
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
          />
        </div>
      </div>

      <div className={styles.platformBar}>
        {boardType === 'concept' ? (
          <Tabs
            items={PLATFORM_TABS}
            activeKey={platform}
            onChange={(key) => setPlatform(key as BoardDataSource)}
          />
        ) : (
          <span className={styles.platformHint}>行业板块（东财）</span>
        )}
        <div className={styles.syncActions}>
          <div className={styles.syncGroup} aria-label="同花顺同步">
            <span className={styles.syncGroupLabel}>同花顺</span>
            <button
              type="button"
              className={`${styles.syncBtn} ${styles.syncBtnPrimary}`}
              onClick={() => void handleThsSync()}
              disabled={syncing}
              title={syncBtnTitle(
                '抓取同花顺概念目录 + 资金流行情（字母表 / gnSection / gnzjl），每天 11:00 自动同步',
                thsCatalogBusy
              )}
            >
              {thsCatalogBusy ? (
                <RefreshCw size={14} className={styles.spin} />
              ) : (
                <RefreshCw size={14} />
              )}
              {syncBtnLabel(thsCatalogBusy, '概念目录')}
            </button>
            <button
              type="button"
              className={styles.syncBtn}
              onClick={() => void handleThsStocksSync()}
              disabled={syncing}
              title={syncBtnTitle(
                '同花顺：概念目录 + 全库个股概念严格对齐（较慢）',
                thsStocksBusy
              )}
            >
              {thsStocksBusy ? (
                <RefreshCw size={14} className={styles.spin} />
              ) : (
                <Database size={14} />
              )}
              {syncBtnLabel(thsStocksBusy, '概念个股')}
            </button>
          </div>
          <div className={styles.syncGroup} aria-label="东财同步">
            <span className={styles.syncGroupLabel}>东财</span>
            <button
              type="button"
              className={styles.syncBtn}
              onClick={() => void handleEmCatalogSync()}
              disabled={syncing}
              title={syncBtnTitle(
                '抓取东财概念资金流目录（涨跌幅/主力净流入/最大股）+ 行业目录',
                emCatalogBusy
              )}
            >
              {emCatalogBusy ? (
                <RefreshCw size={14} className={styles.spin} />
              ) : (
                <RefreshCw size={14} />
              )}
              {syncBtnLabel(emCatalogBusy, '概念目录')}
            </button>
            <button
              type="button"
              className={styles.syncBtn}
              onClick={() => void handleEmStocksSync()}
              disabled={syncing}
              title={syncBtnTitle(
                '仅全库个股 F10 所属板块对齐（较慢，不刷新概念目录）',
                emStocksBusy
              )}
            >
              {emStocksBusy ? (
                <RefreshCw size={14} className={styles.spin} />
              ) : (
                <Database size={14} />
              )}
              {syncBtnLabel(emStocksBusy, '概念个股')}
            </button>
          </div>
          <div className={styles.syncGroup} aria-label="选股宝同步">
            <span className={styles.syncGroupLabel}>选股宝</span>
            <button
              type="button"
              className={`${styles.syncBtn} ${styles.syncBtnPrimary}`}
              onClick={() => void handleXgbSync()}
              disabled={syncing}
              title={syncBtnTitle(
                '拉取选股宝全概念目录+成份（plate/rank + plate/data），每天 23:00 自动同步',
                xgbCatalogBusy
              )}
            >
              {xgbCatalogBusy ? (
                <RefreshCw size={14} className={styles.spin} />
              ) : (
                <RefreshCw size={14} />
              )}
              {syncBtnLabel(xgbCatalogBusy, '同步选股宝')}
            </button>
          </div>
          <button
            type="button"
            className={styles.syncBtn}
            onClick={() => setSourceHelpOpen(true)}
            title="查看各同步按钮的网页数据来源，便于手动核对"
          >
            <Info size={14} />
            数据来源说明
          </button>
          <span className={styles.platformHint}>
            {syncing && syncProgress
              ? `${syncProgress.message || ''} ${syncProgress.done ?? 0}/${syncProgress.total ?? 0}`
              : statsText ||
                '默认同花顺 · 选股宝每天 23:00 · 同花顺 11:00 · 蓝=东财 · 橙=同花顺 · 青=选股宝'}
          </span>
        </div>
      </div>

      {sourceHelpOpen ? (
        <div
          className={styles.sourceHelpBackdrop}
          role="presentation"
          onClick={() => setSourceHelpOpen(false)}
        >
          <aside
            className={styles.sourceHelpPanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="boards-source-help-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.sourceHelpHeader}>
              <h3 id="boards-source-help-title">同步按钮 · 数据来源说明</h3>
              <button
                type="button"
                className={styles.sourceHelpClose}
                onClick={() => setSourceHelpOpen(false)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <p className={styles.sourceHelpIntro}>
              以下为当前实现实际抓取的网址，可直接打开核对字段与页面是否一致。
            </p>

            <section className={styles.sourceHelpBlock}>
              <h4>1. 同步同花顺概念（目录 + 行情）</h4>
              <p>两路互补：概念名单来自概念列表页；涨跌幅/资金流来自概念资金流分页。</p>
              <ul className={styles.sourceHelpList}>
                <li>
                  <span className={styles.sourceHelpLabel}>概念名单 / gnSection</span>
                  <a
                    href="https://q.10jqka.com.cn/gn/index/field/addtime/order/desc/page/1/ajax/1/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://q.10jqka.com.cn/gn/index/field/addtime/order/desc/page/1/ajax/1/
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    解析隐藏域 <code>#gnSection</code>：概念名、platecode、cid；ajax 若
                    401，会回退首页{' '}
                    <a href="https://q.10jqka.com.cn/gn/" target="_blank" rel="noreferrer">
                      https://q.10jqka.com.cn/gn/
                    </a>{' '}
                    字母索引 + 同页 gnSection。
                  </span>
                </li>
                <li>
                  <span className={styles.sourceHelpLabel}>行业指数 / 涨跌幅 / 资金流</span>
                  <a
                    href="http://data.10jqka.com.cn/funds/gnzjl/field/tradezdf/order/desc/page/1/ajax/1/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    http://data.10jqka.com.cn/funds/gnzjl/field/tradezdf/order/desc/page/1/ajax/1/
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    第 2 页把 <code>page/1/</code> 换成 <code>page/2/</code>，一直翻到空页。
                    ajax 若被拦，用同路径去掉 <code>/ajax/1/</code> 的整页（如{' '}
                    <a
                      href="http://data.10jqka.com.cn/funds/gnzjl/field/tradezdf/order/desc/page/1/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      …/page/1/
                    </a>
                    ）。字段：行业指数、涨跌幅、流入、流出、净额、公司家数、领涨股。
                  </span>
                </li>
              </ul>
            </section>

            <section className={styles.sourceHelpBlock}>
              <h4>2. 同步同花顺概念个股</h4>
              <p>先跑上面的目录同步，再对全库每只股票拉「所属概念」并严格对齐入库。</p>
              <ul className={styles.sourceHelpList}>
                <li>
                  <span className={styles.sourceHelpLabel}>优先 JSON 接口</span>
                  <a
                    href="https://basic.10jqka.com.cn/api/stockph/concept.php?code=600519"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://basic.10jqka.com.cn/api/stockph/concept.php?code=600519
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    把 <code>600519</code> 换成任意 6 位代码即可验证该股概念列表。
                  </span>
                </li>
                <li>
                  <span className={styles.sourceHelpLabel}>回退 F10 网页</span>
                  <a
                    href="https://basic.10jqka.com.cn/600519/concept.html"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://basic.10jqka.com.cn/600519/concept.html
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    JSON 为空或失败时解析此页概念链接。
                  </span>
                </li>
              </ul>
            </section>

            <section className={styles.sourceHelpBlock}>
              <h4>3. 同步东财概念（目录）</h4>
              <p>
                概念走板块资金流 clist（涨跌幅、主力净流入、主力净流入最大股）；行业仍用原行情目录。
              </p>
              <ul className={styles.sourceHelpList}>
                <li>
                  <span className={styles.sourceHelpLabel}>网页来源</span>
                  <a
                    href="https://data.eastmoney.com/bkzj/gn.html"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://data.eastmoney.com/bkzj/gn.html
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    东财「概念资金流」页面；下方接口即该页列表数据。
                  </span>
                </li>
                <li>
                  <span className={styles.sourceHelpLabel}>概念目录接口（clist）</span>
                  <a
                    href="https://push2.eastmoney.com/api/qt/clist/get?fid=f3&po=1&pz=50&pn=1&np=1&fltt=2&invt=2&ut=8dec03ba335b81bf4ebdf7b29ec27d15&fs=m:90+t:3&fields=f12,f14,f2,f3,f62,f184,f204,f205,f124,f1,f13"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://push2.eastmoney.com/api/qt/clist/get?fid=f3&po=1&pz=50&pn=1&np=1&fltt=2&invt=2&ut=8dec03ba335b81bf4ebdf7b29ec27d15&fs=m:90+t:3&fields=f12,f14,f2,f3,f62,f184,f204,f205,f124,f1,f13
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    实际抓取地址。入库 <code>f12/f14</code> 代码名称、<code>f3</code> 涨跌幅、
                    <code>f62/f184</code> 主力净流入额/占比、<code>f204</code>{' '}
                    主力净流入最大股；不采超大单及以后字段。第 2 页把 <code>pn=1</code> 换成{' '}
                    <code>pn=2</code>，先探测 <code>data.total</code> 再翻到空页。
                  </span>
                </li>
                <li>
                  <span className={styles.sourceHelpLabel}>行业目录接口（clist）</span>
                  <a
                    href="https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&ut=bd1d9ddb04089700cf9c27f6f7426281&fs=m:90+t:2+f:!50&fields=f12,f14,f2,f3,f4,f8,f20,f104,f105,f128,f136"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&ut=bd1d9ddb04089700cf9c27f6f7426281&fs=m:90+t:2+f:!50&fields=f12,f14,f2,f3,f4,f8,f20,f104,f105,f128,f136
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    行业 <code>fs=m:90+t:2+f:!50</code>，分页参数 <code>pn</code>。
                  </span>
                </li>
              </ul>
            </section>

            <section className={styles.sourceHelpBlock}>
              <h4>4. 同步东财概念个股</h4>
              <p>
                独立接口，只对全库个股拉 F10「所属板块」对齐，不刷新概念/行业目录；可与目录同步分开点。
              </p>
              <ul className={styles.sourceHelpList}>
                <li>
                  <span className={styles.sourceHelpLabel}>个股所属板块（F10）</span>
                  <a
                    href="https://emweb.securities.eastmoney.com/PC_HSF10/CoreConception/PageAjax?code=SH600519"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://emweb.securities.eastmoney.com/PC_HSF10/CoreConception/PageAjax?code=SH600519
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    沪市 <code>SH</code>+代码，深市 <code>SZ</code>+代码，北交所{' '}
                    <code>BJ</code>+代码。返回里的 <code>ssbk</code> 为所属板块；可再对照网页{' '}
                    <a
                      href="https://emweb.securities.eastmoney.com/PC_HSF10/CoreConception/Index?type=web&code=SH600519"
                      target="_blank"
                      rel="noreferrer"
                    >
                      F10 核心题材页
                    </a>
                    。
                  </span>
                </li>
              </ul>
            </section>

            <section className={styles.sourceHelpBlock}>
              <h4>5. 同步选股宝概念</h4>
              <p>
                一次拉全量题材 ID，再批量拉名称/涨跌幅/资金流/成分代码；写入本库并映射成份。每天
                23:00 自动跑，也可在本页手动点「同步选股宝」。
              </p>
              <ul className={styles.sourceHelpList}>
                <li>
                  <span className={styles.sourceHelpLabel}>概念 ID 列表</span>
                  <a
                    href="https://flash-api.xuangubao.cn/api/plate/rank?count=10000&field=core_avg_pcp"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://flash-api.xuangubao.cn/api/plate/rank?count=10000&field=core_avg_pcp
                    <ExternalLink size={12} />
                  </a>
                </li>
                <li>
                  <span className={styles.sourceHelpLabel}>概念详情 / 成份</span>
                  <a
                    href="https://flash-api.xuangubao.cn/api/plate/data?plates=72262350&fields=plate_name,core_avg_pcp,rise_count,fall_count,stay_count,limit_up_count,fund_flow,stocks,top_n_stocks"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://flash-api.xuangubao.cn/api/plate/data?plates=…&fields=…（含 top_n_stocks 领涨）
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    每批最多约 40 个 plate_id；入库代码形如 <code>xgb:72262350</code>。
                  </span>
                </li>
              </ul>
            </section>
          </aside>
        </div>
      ) : null}

      <Card padding="none">
        {loading ? (
          <Loading text="加载板块数据..." />
        ) : error ? (
          <Empty title="加载失败" description={error} />
        ) : filteredData.length === 0 ? (
          <Empty
            title={platform === 'xuangubao' ? '暂无选股宝概念' : '未找到匹配的板块'}
            description={
              platform === 'xuangubao'
                ? '请点击上方「同步选股宝」，或等待每天 23:00 定时同步'
                : undefined
            }
          />
        ) : (
          <div className={styles.boardGrid}>
            {filteredData.map((item, index) => {
              const sources = item.sources?.length
                ? item.sources
                : item.source
                  ? [String(item.source)]
                  : ['eastmoney'];
              const thsOnly = sources.length === 1 && sources[0] === 'ths';
              const isNew =
                newCodeSet.has(item.code) || newCodeSet.has(item.name);
              return (
                <motion.div
                  key={`${item.code}-${item.name}`}
                  className={`${styles.boardCard} ${sourceBadgeClass(sources)} ${isNew ? styles.boardCardNew : ''}`}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ delay: Math.min(index, 20) * 0.02 }}
                  onClick={() => handleBoardClick(item)}
                  title={
                    thsOnly
                      ? '同花顺概念（涨跌幅/资金来自同花顺同步）'
                      : undefined
                  }
                >
                  <div className={styles.boardHeader}>
                    <span className={styles.boardRank}>{item.rank}</span>
                    <div className={styles.boardTitleBlock}>
                      <h4 className={styles.boardName}>{item.name}</h4>
                      {item.platecode ? (
                        <span className={styles.platecode}>{item.platecode}</span>
                      ) : null}
                    </div>
                    {isNew ? <span className={styles.newBadge}>新</span> : null}
                    <span className={styles.sourceBadge}>{sourceBadgeText(sources)}</span>
                  </div>

                  {hasXgbFields(item) ? (
                    <>
                      <div
                        className={`${styles.boardChange} ${getChangeColorClass(item.changePercent)}`}
                      >
                        {formatPercent(item.changePercent)}
                      </div>

                      <div className={styles.fundsGrid}>
                        <div className={styles.fundsCell}>
                          <span className={styles.compactLabel}>成份</span>
                          <span className={styles.fundsVal}>
                            {item.memberCount != null ? item.memberCount : '--'}
                          </span>
                        </div>
                        <div className={styles.fundsCell}>
                          <span className={styles.compactLabel}>涨停</span>
                          <span className={`${styles.fundsVal} text-rise`}>
                            {item.limitUpCount ?? '--'}
                          </span>
                        </div>
                        <div className={styles.fundsCell}>
                          <span className={styles.compactLabel}>资金净额</span>
                          <span
                            className={`${styles.fundsVal} ${getChangeColorClass(item.zjjlr)}`}
                          >
                            {fmtYi(item.zjjlr)}
                          </span>
                        </div>
                      </div>

                      <div className={styles.boardStats}>
                        <span className="text-rise">{item.riseCount ?? '--'}涨</span>
                        <span className="text-fall">{item.fallCount ?? '--'}跌</span>
                        <span className={styles.companyCount}>
                          {item.stayCount != null ? `${item.stayCount}平` : '--平'}
                        </span>
                      </div>

                      <div className={styles.boardLeader}>
                        <span className={styles.leaderLabel}>领涨</span>
                        <span className={styles.leaderName}>{item.leadingStock || '--'}</span>
                        <span className={getChangeColorClass(item.leadingStockChangePercent)}>
                          {formatPercent(item.leadingStockChangePercent)}
                        </span>
                      </div>
                      {(() => {
                        const pid = String(item.code || '').replace(/^xgb:/i, '');
                        const cat = surgeById[pid];
                        if (!cat) return null;
                        return (
                          <div className={styles.surgeLine} title={cat}>
                            {cat}
                          </div>
                        );
                      })()}
                    </>
                  ) : hasThsFundsFields(item) ? (
                    <>
                      <div className={styles.compactHero}>
                        <div className={styles.compactHeroIndex}>
                          <span className={styles.compactLabel}>指数</span>
                          <span className={styles.compactIndexVal}>
                            {fmtIndex(item.industryIndex ?? item.price)}
                          </span>
                        </div>
                        <div
                          className={`${styles.compactHeroChg} ${getChangeColorClass(item.changePercent)}`}
                        >
                          {formatPercent(item.changePercent)}
                        </div>
                      </div>

                      <div className={styles.fundsGrid}>
                        <div className={styles.fundsCell}>
                          <span className={styles.compactLabel}>流入</span>
                          <span className={styles.fundsVal}>
                            {item.inflow != null && Number.isFinite(item.inflow)
                              ? Number(item.inflow).toFixed(2)
                              : '--'}
                          </span>
                        </div>
                        <div className={styles.fundsCell}>
                          <span className={styles.compactLabel}>流出</span>
                          <span className={styles.fundsVal}>
                            {item.outflow != null && Number.isFinite(item.outflow)
                              ? Number(item.outflow).toFixed(2)
                              : '--'}
                          </span>
                        </div>
                        <div className={styles.fundsCell}>
                          <span className={styles.compactLabel}>净额</span>
                          <span
                            className={`${styles.fundsVal} ${getChangeColorClass(item.zjjlr)}`}
                          >
                            {fmtYi(item.zjjlr)}
                          </span>
                        </div>
                        {item.mainNetInflowPercent != null ? (
                          <div className={styles.fundsCell}>
                            <span className={styles.compactLabel}>净占比</span>
                            <span
                              className={`${styles.fundsVal} ${getChangeColorClass(
                                item.mainNetInflowPercent
                              )}`}
                            >
                              {formatPercent(item.mainNetInflowPercent)}
                            </span>
                          </div>
                        ) : null}
                      </div>

                      <div className={styles.boardStats}>
                        <span className={styles.companyCount}>
                          {item.memberCount != null ? `${item.memberCount}成份` : '--成份'}
                        </span>
                        <span className="text-rise">{item.riseCount ?? '--'}涨</span>
                        <span className="text-fall">{item.fallCount ?? '--'}跌</span>
                      </div>

                      <div className={styles.compactFooter}>
                        <span className={styles.leaderLabel}>
                          {item.quoteSource === 'em_bkzj' ? '净流入最大' : '领涨'}
                        </span>
                        <span className={styles.leaderName}>{item.leadingStock || '--'}</span>
                        <span
                          className={`${styles.leaderChg} ${getChangeColorClass(item.leadingStockChangePercent)}`}
                        >
                          {formatPercent(item.leadingStockChangePercent)}
                        </span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div
                        className={`${styles.boardChange} ${getChangeColorClass(item.changePercent)}`}
                      >
                        {formatPercent(item.changePercent)}
                      </div>

                      <div className={styles.boardMeta}>
                        <div className={styles.metaItem}>
                          <span className={styles.metaLabel}>总市值</span>
                          <span className={styles.metaValue}>
                            {formatMarketCap(item.totalMarketCap)}
                          </span>
                        </div>
                        <div className={styles.metaItem}>
                          <span className={styles.metaLabel}>换手率</span>
                          <span className={styles.metaValue}>
                            {formatTurnover(item.turnoverRate)}
                          </span>
                        </div>
                      </div>

                      <div className={styles.boardStats}>
                        <span className="text-rise">{item.riseCount ?? '--'} 涨</span>
                        <span className="text-fall">{item.fallCount ?? '--'} 跌</span>
                      </div>

                      <div className={styles.boardLeader}>
                        <span className={styles.leaderLabel}>领涨</span>
                        <span className={styles.leaderName}>{item.leadingStock || '--'}</span>
                        <span className={getChangeColorClass(item.leadingStockChangePercent)}>
                          {formatPercent(item.leadingStockChangePercent)}
                        </span>
                      </div>
                    </>
                  )}
                </motion.div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
