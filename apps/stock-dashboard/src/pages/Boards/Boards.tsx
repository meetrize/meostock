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
  startEmBoardSync,
  getEmBoardSyncProgress,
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
  { key: 'all', label: '合并全部' },
];

function sourceBadgeClass(sources?: string[]): string {
  const set = new Set((sources || []).map((s) => String(s).toLowerCase()));
  const hasEm = set.has('eastmoney');
  const hasThs = set.has('ths');
  if (hasEm && hasThs) return styles.sourceBoth;
  if (hasThs) return styles.sourceThs;
  return styles.sourceEm;
}

function sourceBadgeText(sources?: string[]): string {
  const set = new Set((sources || []).map((s) => String(s).toLowerCase()));
  const parts: string[] = [];
  if (set.has('ths')) parts.push('同花顺');
  if (set.has('eastmoney')) parts.push('东财');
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
  return (
    item.industryIndex != null ||
    item.inflow != null ||
    item.outflow != null ||
    item.zjjlr != null ||
    (item.memberCount != null && String(item.quoteSource || '').startsWith('ths_'))
  );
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
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<BoardConceptSyncProgress | null>(null);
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
    void refreshStats();
    void refreshNewNotice();
    let cancelled = false;
    let wasActive = false;
    const tick = async () => {
      try {
        const [thsP, emP, boardP] = await Promise.all([
          getThsConceptSyncProgress(),
          getEmBoardSyncProgress(),
          getBoardConceptsSyncProgress(),
        ]);
        if (cancelled) return;
        const active = Boolean(thsP.active || emP.active || boardP.active);
        setSyncing(active);
        setSyncProgress(
          thsP.active ? thsP : emP.active ? emP : boardP.active ? boardP : thsP
        );
        if (
          wasActive &&
          !active &&
          (thsP.phase === 'done' || emP.phase === 'done' || boardP.phase === 'done')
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
    const id = window.setInterval(() => void tick(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [load, refreshStats, refreshNewNotice]);

  const handleThsSync = async () => {
    if (syncing) return;
    try {
      setSyncing(true);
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
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const handleThsStocksSync = async () => {
    if (syncing) return;
    try {
      setSyncing(true);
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
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const handleEmStocksSync = async () => {
    if (syncing) return;
    try {
      setSyncing(true);
      setPlatform('eastmoney');
      const p = await startEmBoardSync();
      setSyncProgress(p);
      if (p.reason === 'already_running') {
        toast.info('东财概念个股同步已在进行中');
      } else {
        toast.success('已开始同步东方财富概念个股（目录+全库对齐）');
      }
    } catch (e) {
      setSyncing(false);
      toast.error(e instanceof Error ? e.message : String(e));
    }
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
          <button
            type="button"
            className={`${styles.syncBtn} ${styles.syncBtnPrimary}`}
            onClick={() => void handleThsSync()}
            disabled={syncing}
            title="抓取同花顺概念目录 + 资金流行情（字母表 / gnSection / gnzjl），每天 11:00 自动同步"
          >
            {syncing ? <RefreshCw size={14} className={styles.spin} /> : <RefreshCw size={14} />}
            {syncing ? '同步中…' : '同步同花顺概念'}
          </button>
          <button
            type="button"
            className={styles.syncBtn}
            onClick={() => void handleThsStocksSync()}
            disabled={syncing}
            title="同花顺：概念目录 + 全库个股概念严格对齐（较慢）"
          >
            <Database size={14} />
            同步同花顺概念个股
          </button>
          <button
            type="button"
            className={styles.syncBtn}
            onClick={() => void handleEmStocksSync()}
            disabled={syncing}
            title="东财：行业/概念目录 + 全库个股板块严格对齐（较慢）"
          >
            <Database size={14} />
            同步东财概念个股
          </button>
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
              : statsText || '默认同花顺 · 蓝=东财 · 橙=同花顺 · 紫=双源 · 每日 11:00 自动同步'}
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
              <h4>3. 同步东财概念个股</h4>
              <p>先同步东财行业/概念目录，再对全库每只股票拉 F10「所属板块」对齐。</p>
              <ul className={styles.sourceHelpList}>
                <li>
                  <span className={styles.sourceHelpLabel}>概念 / 行业目录（clist）</span>
                  <a
                    href="https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=20&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m:90+t:3+f:!50&fields=f12,f14,f3"
                    target="_blank"
                    rel="noreferrer"
                  >
                    https://push2.eastmoney.com/api/qt/clist/get?…&fs=m:90+t:3+f:!50
                    <ExternalLink size={12} />
                  </a>
                  <span className={styles.sourceHelpNote}>
                    概念 <code>fs=m:90+t:3+f:!50</code>；行业把 <code>t:3</code> 换成{' '}
                    <code>t:2</code>。分页参数 <code>pn</code>。
                  </span>
                </li>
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
          </aside>
        </div>
      ) : null}

      <Card padding="none">
        {loading ? (
          <Loading text="加载板块数据..." />
        ) : error ? (
          <Empty title="加载失败" description={error} />
        ) : filteredData.length === 0 ? (
          <Empty title="未找到匹配的板块" />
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

                  {hasThsFundsFields(item) ? (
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
                      </div>

                      <div className={styles.boardStats}>
                        <span className={styles.companyCount}>
                          {item.memberCount != null ? `${item.memberCount}成份` : '--成份'}
                        </span>
                        <span className="text-rise">{item.riseCount ?? '--'}涨</span>
                        <span className="text-fall">{item.fallCount ?? '--'}跌</span>
                      </div>

                      <div className={styles.compactFooter}>
                        <span className={styles.leaderLabel}>领涨</span>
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
