/**
 * 板块详情页
 */

import { useState, useEffect, useEffectEvent, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, Plus, Check, ArrowUp, ArrowDown, ArrowUpDown } from 'lucide-react';
import { Card, Tabs, Loading, Button, Empty, useToast } from '@/components/common';
import {
  getIndustryConstituents,
  getConceptConstituents,
  getIndustryKline,
  getConceptKline,
  getIndustrySpot,
  getConceptSpot,
  getSectorFundFlowHistory,
  getBoardDetailFromDb,
  getStockConcepts,
  type BoardDetailConstituent,
  type BoardListItem,
  type StockConceptItem,
} from '@/services/sdk';
import {
  getLimitReasonMap,
  peekLimitReasonMap,
  subscribeLimitReasonMap,
  type LimitReasonMap,
} from '@/services/limitReasonCache';
import { watchlistActions } from '@/services/watchlistStore';
import { useBoardData, useAppSettings } from '@/contexts';
import { useIsInWatchlist, useTheme } from '@/hooks';
import { getChartColors } from '@/components/charts/chartTheme';
import {
  ConceptTagsCell,
  LimitReasonCell,
  pureAshareCode,
  conceptLimitStyles,
} from '@/components/quotes/ConceptLimitCells';
import {
  formatPrice,
  formatPercent,
  formatAmount,
  formatMarketCap,
  formatTurnover,
  formatVolume,
  formatVolumeRatio,
  formatYuanAmount,
  getChangeColorClass,
  normalizeStockCode,
} from '@/utils/format';
import type {
  IndustryBoardKline,
  ConceptBoardKline,
  IndustryBoardSpot,
  ConceptBoardSpot,
} from 'stock-sdk';
import { LazyEChart } from '@/components/charts/LazyEChart';
import styles from './BoardDetail.module.css';

type BoardFundFlowHistoryRows = Awaited<ReturnType<typeof getSectorFundFlowHistory>>;

// K线周期
const KLINE_PERIODS = [
  { key: 'daily', label: '日K' },
  { key: 'weekly', label: '周K' },
  { key: 'monthly', label: '月K' },
];

type ConstituentColKey =
  | keyof BoardDetailConstituent
  | 'action'
  | 'concept'
  | 'limitReason';

type ConstituentCol = {
  key: ConstituentColKey;
  label: string;
  align: 'left' | 'right';
};

/** 对齐行情页常用列，单行展示 */
const CONSTITUENT_COLUMNS: ConstituentCol[] = [
  { key: 'code', label: '代码', align: 'left' },
  { key: 'name', label: '名称', align: 'left' },
  { key: 'concept', label: '概念', align: 'left' },
  { key: 'limitReason', label: '涨跌停原因', align: 'left' },
  { key: 'changePercent', label: '涨幅', align: 'right' },
  { key: 'riseSpeed', label: '涨速', align: 'right' },
  { key: 'price', label: '现价', align: 'right' },
  { key: 'change', label: '涨跌', align: 'right' },
  { key: 'amount', label: '成交额', align: 'right' },
  { key: 'volume', label: '成交量', align: 'right' },
  { key: 'turnoverRate', label: '换手率', align: 'right' },
  { key: 'volumeRatio', label: '量比', align: 'right' },
  { key: 'amplitude', label: '振幅', align: 'right' },
  { key: 'pe', label: '市盈率', align: 'right' },
  { key: 'pb', label: '市净率', align: 'right' },
  { key: 'totalMarketCap', label: '总市值', align: 'right' },
  { key: 'circulatingMarketCap', label: '流通市值', align: 'right' },
  { key: 'open', label: '今开', align: 'right' },
  { key: 'high', label: '最高', align: 'right' },
  { key: 'low', label: '最低', align: 'right' },
  { key: 'prevClose', label: '昨收', align: 'right' },
  { key: 'changePercent5d', label: '5日涨幅', align: 'right' },
  { key: 'changePercent10d', label: '10日涨幅', align: 'right' },
  { key: 'changePercent20d', label: '20日涨幅', align: 'right' },
];

function numOf(row: BoardDetailConstituent, key: ConstituentColKey): number | null {
  if (key === 'action' || key === 'concept' || key === 'limitReason') return null;
  const v = row[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function formatConstituentCell(key: ConstituentColKey, row: BoardDetailConstituent) {
  switch (key) {
    case 'code':
      return String(row.code || '--');
    case 'name':
      return String(row.name || '--');
    case 'changePercent':
    case 'riseSpeed':
    case 'changePercent5d':
    case 'changePercent10d':
    case 'changePercent20d': {
      const n = numOf(row, key);
      return <span className={getChangeColorClass(n)}>{formatPercent(n)}</span>;
    }
    case 'turnoverRate':
    case 'amplitude':
      return formatPercent(numOf(row, key), false);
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
      return formatPrice(numOf(row, key));
    case 'amount':
      return formatAmount(numOf(row, key));
    case 'volume':
      return formatVolume(numOf(row, key));
    case 'volumeRatio':
      return formatVolumeRatio(numOf(row, key));
    case 'pe':
    case 'pb': {
      const n = numOf(row, key);
      return n == null ? '--' : n.toFixed(2);
    }
    case 'totalMarketCap':
    case 'circulatingMarketCap':
      return formatMarketCap(numOf(row, key));
    default:
      return '--';
  }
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

function hasThsFundsFields(info: BoardListItem | null | undefined): boolean {
  if (!info) return false;
  return (
    info.industryIndex != null ||
    info.inflow != null ||
    info.outflow != null ||
    info.zjjlr != null ||
    String(info.quoteSource || '').startsWith('ths_')
  );
}

export function BoardDetail() {
  const { type, code } = useParams<{ type: 'industry' | 'concept'; code: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { industryList, conceptList, loading: boardLoading } = useBoardData();
  const { theme } = useTheme();
  const { settings } = useAppSettings();
  const chartColors = useMemo(
    () => getChartColors(theme, settings.colorMode),
    [theme, settings.colorMode]
  );

  // 数据状态
  const [constituents, setConstituents] = useState<BoardDetailConstituent[]>([]);
  const [klineData, setKlineData] = useState<(IndustryBoardKline | ConceptBoardKline)[]>([]);
  const [spotData, setSpotData] = useState<(IndustryBoardSpot | ConceptBoardSpot)[]>([]);
  const [fundFlowHistory, setFundFlowHistory] = useState<BoardFundFlowHistoryRows>([]);

  // UI 状态
  const [loading, setLoading] = useState(true);
  /** K线/spot/资金流后挂，不挡首屏 */
  const [secondaryLoading, setSecondaryLoading] = useState(false);
  const [klinePeriod, setKlinePeriod] = useState('daily');
  const [sortKey, setSortKey] = useState<ConstituentColKey>('changePercent');
  const [sortDir, setSortDir] = useState<1 | -1>(-1);
  const [conceptByCode, setConceptByCode] = useState<Record<string, StockConceptItem[]>>(
    {}
  );
  const [conceptFilters, setConceptFilters] = useState<string[]>([]);
  const [limitReasonMap, setLimitReasonMap] = useState<LimitReasonMap>({});
  const [limitThemeFilter, setLimitThemeFilter] = useState<string | null>(null);

  const isIndustry = type === 'industry';
  const decodedCode = useMemo(() => (code ? decodeURIComponent(code) : ''), [code]);
  const isThsBoard = decodedCode.startsWith('ths:');
  const isDbBoard = isThsBoard || /^BK\d+/i.test(decodedCode);
  const [dbBoardInfo, setDbBoardInfo] = useState<BoardListItem | null>(null);

  const boardInfo = useMemo((): BoardListItem | null => {
    if (!decodedCode) return null;
    if (dbBoardInfo) return dbBoardInfo;
    const list = isIndustry ? industryList : conceptList;
    const hit = list.find((item) => item.code === decodedCode || item.code === code);
    return (hit as BoardListItem | undefined) ?? null;
  }, [code, decodedCode, conceptList, industryList, isIndustry, dbBoardInfo]);

  // 加载成分股
  const fetchConstituents = useCallback(async () => {
    if (!decodedCode) return;
    try {
      if (isDbBoard) {
        const detail = await getBoardDetailFromDb(
          isIndustry ? 'industry' : 'concept',
          decodedCode
        );
        setDbBoardInfo(detail.board);
        setConstituents(detail.items || []);
        return;
      }
      const data = isIndustry
        ? await getIndustryConstituents(decodedCode)
        : await getConceptConstituents(decodedCode);
      setConstituents(
        (data || []).map((row, i) => ({
          rank: row.rank ?? i + 1,
          code: String(row.code || ''),
          name: String(row.name || ''),
          price: row.price ?? null,
          changePercent: row.changePercent ?? null,
          amount: row.amount ?? null,
          turnoverRate: row.turnoverRate ?? null,
          pe: row.pe ?? null,
        }))
      );
    } catch (error) {
      console.error('Fetch constituents error:', error);
    }
  }, [decodedCode, isIndustry, isDbBoard]);

  // 加载 K 线
  const fetchKline = useCallback(async () => {
    if (!decodedCode || isThsBoard) {
      setKlineData([]);
      return;
    }
    try {
      const data = isIndustry
        ? await getIndustryKline(decodedCode, { period: klinePeriod as 'daily' | 'weekly' | 'monthly' })
        : await getConceptKline(decodedCode, { period: klinePeriod as 'daily' | 'weekly' | 'monthly' });
      // 只保留最近 60 条 K 线数据
      setKlineData(data.slice(-60));
    } catch (error) {
      console.error('Fetch kline error:', error);
    }
  }, [decodedCode, isIndustry, isThsBoard, klinePeriod]);

  // 加载 Spot 指标
  const fetchSpot = useCallback(async () => {
    if (!decodedCode || isThsBoard) {
      setSpotData([]);
      return;
    }
    try {
      const data = isIndustry
        ? await getIndustrySpot(decodedCode)
        : await getConceptSpot(decodedCode);
      setSpotData(data);
    } catch (error) {
      console.error('Fetch spot error:', error);
    }
  }, [decodedCode, isIndustry, isThsBoard]);

  const fetchFundFlowHistory = useCallback(async () => {
    if (!decodedCode || isThsBoard) {
      setFundFlowHistory([]);
      return;
    }
    try {
      const data = await getSectorFundFlowHistory(decodedCode, { period: 'daily' });
      setFundFlowHistory(data.slice(-30));
    } catch (error) {
      console.error('Fetch board fund flow error:', error);
    }
  }, [decodedCode, isThsBoard]);

  // 首屏只等本库成分（含标题）；K线/spot/资金流后挂，避免东财拖垮打开速度
  const loadAll = useEffectEvent(async () => {
    setLoading(true);
    setSecondaryLoading(false);
    setDbBoardInfo(null);
    setKlineData([]);
    setSpotData([]);
    setFundFlowHistory([]);
    await fetchConstituents();
    setLoading(false);
    setSecondaryLoading(true);
    try {
      await Promise.all([fetchSpot(), fetchFundFlowHistory(), fetchKline()]);
    } finally {
      setSecondaryLoading(false);
    }
  });

  useEffect(() => {
    loadAll();
  }, [code, isIndustry]);

  // 周期变化时重新加载 K 线（不触发全页 loading）
  const reloadKline = useEffectEvent(() => {
    if (!loading && code) {
      void fetchKline();
    }
  });

  useEffect(() => {
    reloadKline();
  }, [klinePeriod]);

  // K线图配置
  const klineChartOption = useMemo(() => {
    if (!klineData.length) return {};

    const {
      rise: riseColor,
      fall: fallColor,
      borderPrimary,
      borderSecondary,
      textTertiary,
      bgElevated,
      textPrimary,
    } = chartColors;

    const dates = klineData.map((d) => d.date);
    const ohlc = klineData.map((d) => [d.open, d.close, d.low, d.high]);

    return {
      animation: false,
      grid: { left: 60, right: 20, top: 20, bottom: 30 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: borderPrimary } },
        axisLabel: { color: textTertiary, fontSize: 10 },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value',
        scale: true,
        axisLine: { show: false },
        axisLabel: { 
          color: textTertiary, 
          fontSize: 10,
          formatter: (value: number) => value.toFixed(2),
        },
        splitLine: { lineStyle: { color: borderSecondary, type: 'dashed' } },
      },
      series: [
        {
          type: 'candlestick',
          data: ohlc,
          itemStyle: {
            color: riseColor,
            color0: fallColor,
            borderColor: riseColor,
            borderColor0: fallColor,
          },
        },
      ],
      tooltip: {
        trigger: 'axis',
        backgroundColor: bgElevated,
        borderColor: borderPrimary,
        textStyle: { color: textPrimary, fontSize: 12 },
      },
      dataZoom: [
        { type: 'inside', start: 70, end: 100 },
        { type: 'slider', start: 70, end: 100, height: 20, bottom: 0 },
      ],
    };
  }, [klineData, chartColors]);

  const latestFundFlow = fundFlowHistory.at(-1) ?? null;

  const fundFlowChartOption = useMemo(() => {
    if (!fundFlowHistory.length) return {};

    const {
      rise: riseColor,
      fall: fallColor,
      borderPrimary,
      borderSecondary,
      textTertiary,
      bgElevated,
      textPrimary,
    } = chartColors;

    return {
      animation: false,
      grid: { left: 60, right: 50, top: 20, bottom: 30 },
      xAxis: {
        type: 'category',
        data: fundFlowHistory.map((item) => item.date),
        axisLine: { lineStyle: { color: borderPrimary } },
        axisLabel: { color: textTertiary, fontSize: 10 },
      },
      yAxis: [
        {
          type: 'value',
          axisLine: { show: false },
          axisLabel: {
            color: textTertiary,
            fontSize: 10,
            formatter: (value: number) => `${value.toFixed(1)}亿`,
          },
          splitLine: { lineStyle: { color: borderSecondary, type: 'dashed' } },
        },
        {
          type: 'value',
          axisLine: { show: false },
          axisLabel: {
            color: textTertiary,
            fontSize: 10,
            formatter: (value: number) => `${value.toFixed(1)}%`,
          },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: '主力净流入',
          type: 'bar',
          data: fundFlowHistory.map((item) =>
            item.mainNetInflow === null ? null : item.mainNetInflow / 100000000
          ),
          itemStyle: {
            color: (params: { value: number }) => (params.value >= 0 ? riseColor : fallColor),
          },
          barMaxWidth: 18,
        },
        {
          name: '净占比',
          type: 'line',
          yAxisIndex: 1,
          data: fundFlowHistory.map((item) => item.mainNetInflowPercent),
          symbol: 'none',
          lineStyle: { width: 1.5, color: chartColors.accent },
        },
      ],
      tooltip: {
        trigger: 'axis',
        backgroundColor: bgElevated,
        borderColor: borderPrimary,
        textStyle: { color: textPrimary, fontSize: 12 },
      },
    };
  }, [fundFlowHistory, chartColors]);

  // 跳转个股（带 sh/sz/bj 前缀）
  const handleStockClick = (stockCode: string) => {
    navigate(`/s/${normalizeStockCode(stockCode) || stockCode}`);
  };

  // 加入自选
  const handleAddWatchlist = (stockCode: string, stockName: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (checkIsAdded(stockCode)) return;
    watchlistActions.add(stockCode);
    toast.success(`已将 ${stockName} 加入自选`);
  };

  // 检查是否已加自选
  const checkIsAdded = useIsInWatchlist();

  // 成份股概念（东财+同花顺，同行情页）
  useEffect(() => {
    if (!constituents.length) {
      setConceptByCode({});
      return;
    }
    let cancelled = false;
    const codes = constituents.map((r) => pureAshareCode(r.code)).filter(Boolean);
    void (async () => {
      try {
        const map = await getStockConcepts(codes);
        if (!cancelled) setConceptByCode(map);
      } catch (err) {
        console.warn('[BoardDetail] concepts failed', err);
        if (!cancelled) setConceptByCode({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [constituents]);

  // 涨跌停原因（与行情/自选共用缓存）
  useEffect(() => {
    const peeked = peekLimitReasonMap({ allowStale: true });
    if (peeked) setLimitReasonMap(peeked);
    const unsub = subscribeLimitReasonMap((map) => setLimitReasonMap(map));
    void getLimitReasonMap().catch((err) => {
      console.warn('[BoardDetail] limit reason failed', err);
      if (!peeked) setLimitReasonMap({});
    });
    return unsub;
  }, []);

  const handleConceptTagClick = useCallback(
    (name: string, e: React.MouseEvent) => {
      e.stopPropagation();
      setConceptFilters((prev) =>
        prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
      );
    },
    []
  );

  const handleLimitThemeClick = useCallback((theme: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setLimitThemeFilter((prev) => (prev === theme ? null : theme));
  }, []);

  const handleConstituentSort = (key: ConstituentColKey) => {
    if (key === 'action') return;
    if (sortKey === key) {
      setSortDir((d) => (d === 1 ? -1 : 1));
      return;
    }
    setSortKey(key);
    setSortDir(key === 'code' || key === 'name' || key === 'concept' ? 1 : -1);
  };

  const sortedConstituents = useMemo(() => {
    let list = [...constituents];
    if (conceptFilters.length) {
      list = list.filter((row) => {
        const items = conceptByCode[pureAshareCode(row.code)] || [];
        const names = new Set(items.map((x) => x.name));
        return conceptFilters.every((n) => names.has(n));
      });
    }
    if (limitThemeFilter) {
      list = list.filter((row) => {
        const info = limitReasonMap[pureAshareCode(row.code)];
        return Boolean(info?.themes?.includes(limitThemeFilter) || info?.theme === limitThemeFilter);
      });
    }
    list.sort((a, b) => {
      if (sortKey === 'code' || sortKey === 'name') {
        const av = String(a[sortKey] ?? '');
        const bv = String(b[sortKey] ?? '');
        return av.localeCompare(bv, 'zh-CN') * sortDir;
      }
      if (sortKey === 'concept') {
        const av = (conceptByCode[pureAshareCode(a.code)] || [])
          .map((x) => x.name)
          .join('、');
        const bv = (conceptByCode[pureAshareCode(b.code)] || [])
          .map((x) => x.name)
          .join('、');
        return av.localeCompare(bv, 'zh-CN') * sortDir;
      }
      if (sortKey === 'limitReason') {
        const av = limitReasonMap[pureAshareCode(a.code)]?.theme || '';
        const bv = limitReasonMap[pureAshareCode(b.code)]?.theme || '';
        return av.localeCompare(bv, 'zh-CN') * sortDir;
      }
      const av = numOf(a, sortKey);
      const bv = numOf(b, sortKey);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return (av - bv) * sortDir;
    });
    return list;
  }, [
    constituents,
    sortKey,
    sortDir,
    conceptByCode,
    conceptFilters,
    limitReasonMap,
    limitThemeFilter,
  ]);

  // DB 板块（BK* / ths:）标题来自 detail，不必等全局行业+概念全表
  if (loading || (!isDbBoard && boardLoading)) {
    return <Loading fullScreen text="加载板块数据..." />;
  }

  if (!boardInfo) {
    return (
      <div className={styles.notFound}>
        <p>未找到板块 {decodedCode || code}</p>
        <Button onClick={() => navigate(-1)}>返回</Button>
      </div>
    );
  }

  return (
    <div className={styles.detail}>
      {/* 头部 */}
      <motion.header
        className={`${styles.header} ${hasThsFundsFields(boardInfo) ? styles.headerThs : ''}`}
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <div className={styles.headerTop}>
          <button className={styles.backBtn} onClick={() => navigate(-1)}>
            <ArrowLeft size={20} />
          </button>

          <div className={styles.boardHeader}>
            <div className={styles.boardTitleRow}>
              <h1 className={styles.boardName}>{boardInfo.name}</h1>
              {boardInfo.platecode ? (
                <span className={styles.platecode}>{boardInfo.platecode}</span>
              ) : null}
            </div>
            <span className={styles.boardType}>
              {isThsBoard
                ? hasThsFundsFields(boardInfo)
                  ? '同花顺概念（涨跌幅/资金同步 · 成份/涨跌家数本库）'
                  : '同花顺概念（本库）'
                : isIndustry
                  ? '行业板块'
                  : '概念板块'}
            </span>
          </div>

          <div className={`${styles.boardChange} ${getChangeColorClass(boardInfo.changePercent)}`}>
            {formatPercent(boardInfo.changePercent)}
          </div>
        </div>

        {hasThsFundsFields(boardInfo) ? (
          <div className={styles.metricsPanel}>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>行业指数</span>
              <span>{fmtIndex(boardInfo.industryIndex ?? boardInfo.price)}</span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>涨跌幅</span>
              <span className={getChangeColorClass(boardInfo.changePercent)}>
                {formatPercent(boardInfo.changePercent)}
              </span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>流入资金(亿)</span>
              <span>
                {boardInfo.inflow != null && Number.isFinite(boardInfo.inflow)
                  ? Number(boardInfo.inflow).toFixed(2)
                  : '--'}
              </span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>流出资金(亿)</span>
              <span>
                {boardInfo.outflow != null && Number.isFinite(boardInfo.outflow)
                  ? Number(boardInfo.outflow).toFixed(2)
                  : '--'}
              </span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>净额(亿)</span>
              <span className={getChangeColorClass(boardInfo.zjjlr)}>
                {fmtYi(boardInfo.zjjlr)}
              </span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>同花顺家数</span>
              <span>
                {boardInfo.thsCompanyCount ?? '--'}
              </span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>成份股</span>
              <span>{boardInfo.memberCount ?? constituents.length}</span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>涨/跌</span>
              <span>
                <span className="text-rise">{boardInfo.riseCount ?? '--'}</span>
                {' / '}
                <span className="text-fall">{boardInfo.fallCount ?? '--'}</span>
              </span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>领涨股</span>
              <span>
                {boardInfo.leadingStock || '--'}{' '}
                <span className={getChangeColorClass(boardInfo.leadingStockChangePercent)}>
                  {formatPercent(boardInfo.leadingStockChangePercent)}
                </span>
              </span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>总市值</span>
              <span>{formatMarketCap(boardInfo.totalMarketCap)}</span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>换手率</span>
              <span>{formatTurnover(boardInfo.turnoverRate)}</span>
            </div>
          </div>
        ) : (
          <div className={styles.boardMeta}>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>总市值</span>
              <span>{formatMarketCap(boardInfo.totalMarketCap)}</span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>换手率</span>
              <span>{formatTurnover(boardInfo.turnoverRate)}</span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>成份股</span>
              <span>{boardInfo.memberCount ?? constituents.length}</span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>涨/跌</span>
              <span>
                <span className="text-rise">{boardInfo.riseCount ?? '--'}</span>
                {' / '}
                <span className="text-fall">{boardInfo.fallCount ?? '--'}</span>
              </span>
            </div>
            {boardInfo.leadingStock ? (
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>领涨股</span>
                <span>
                  {boardInfo.leadingStock}{' '}
                  <span className={getChangeColorClass(boardInfo.leadingStockChangePercent)}>
                    {formatPercent(boardInfo.leadingStockChangePercent)}
                  </span>
                </span>
              </div>
            ) : null}
          </div>
        )}
      </motion.header>

      <div className={styles.content}>
        {/* K线图（同花顺库内聚合暂无板块指数 K） */}
        {!isThsBoard && (
          <Card
            title="K线走势"
            extra={
              <Tabs
                items={KLINE_PERIODS}
                activeKey={klinePeriod}
                onChange={setKlinePeriod}
                size="sm"
              />
            }
          >
            <div className={styles.chartContainer}>
              {klineData.length > 0 ? (
                <LazyEChart
                  option={klineChartOption}
                  style={{ height: '100%', width: '100%' }}
                  notMerge
                />
              ) : secondaryLoading ? (
                <Loading text="加载K线..." />
              ) : (
                <Empty title="暂无K线数据" />
              )}
            </div>
          </Card>
        )}

        {/* Spot 指标 */}
        {spotData.length > 0 && (
          <Card title="实时指标">
            <div className={styles.spotGrid}>
              {spotData.map((spot) => (
                <div key={spot.item} className={styles.spotItem}>
                  <span className={styles.spotLabel}>{spot.item}</span>
                  <span className={styles.spotValue}>
                    {spot.value?.toLocaleString() ?? '--'}
                  </span>
                </div>
              ))}
            </div>
          </Card>
        )}

        {fundFlowHistory.length > 0 && latestFundFlow && (
          <Card title="板块资金流">
            <div className={styles.flowSummary}>
              <div className={styles.flowSummaryItem}>
                <span className={styles.flowSummaryLabel}>主力净流入</span>
                <span
                  className={`${styles.flowSummaryValue} ${getChangeColorClass(
                    latestFundFlow.mainNetInflow
                  )}`}
                >
                  {formatYuanAmount(latestFundFlow.mainNetInflow)}
                </span>
              </div>
              <div className={styles.flowSummaryItem}>
                <span className={styles.flowSummaryLabel}>净占比</span>
                <span
                  className={`${styles.flowSummaryValue} ${getChangeColorClass(
                    latestFundFlow.mainNetInflowPercent
                  )}`}
                >
                  {formatPercent(latestFundFlow.mainNetInflowPercent)}
                </span>
              </div>
              <div className={styles.flowSummaryItem}>
                <span className={styles.flowSummaryLabel}>超大单净流入</span>
                <span
                  className={`${styles.flowSummaryValue} ${getChangeColorClass(
                    latestFundFlow.superLargeNetInflow
                  )}`}
                >
                  {formatYuanAmount(latestFundFlow.superLargeNetInflow)}
                </span>
              </div>
              <div className={styles.flowSummaryItem}>
                <span className={styles.flowSummaryLabel}>小单净流入</span>
                <span
                  className={`${styles.flowSummaryValue} ${getChangeColorClass(
                    latestFundFlow.smallNetInflow
                  )}`}
                >
                  {formatYuanAmount(latestFundFlow.smallNetInflow)}
                </span>
              </div>
            </div>
            <div className={styles.flowChart}>
              <LazyEChart
                option={fundFlowChartOption}
                style={{ height: '100%', width: '100%' }}
                notMerge
              />
            </div>
          </Card>
        )}

        {/* 成分股：行情页同款单行表格 */}
        <Card
          title={`成分股 (${sortedConstituents.length}${
            sortedConstituents.length !== constituents.length
              ? ` / ${constituents.length}`
              : ''
          })`}
          extra={
            conceptFilters.length || limitThemeFilter ? (
              <div className={styles.filterChips}>
                {conceptFilters.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className={styles.filterChip}
                    onClick={() =>
                      setConceptFilters((prev) => prev.filter((x) => x !== name))
                    }
                    title="取消概念过滤"
                  >
                    {name}
                    <span aria-hidden>×</span>
                  </button>
                ))}
                {limitThemeFilter ? (
                  <button
                    type="button"
                    className={`${styles.filterChip} ${styles.filterChipLimit}`}
                    onClick={() => setLimitThemeFilter(null)}
                    title="取消涨跌停主题过滤"
                  >
                    {limitThemeFilter}
                    <span aria-hidden>×</span>
                  </button>
                ) : null}
              </div>
            ) : null
          }
        >
          {sortedConstituents.length === 0 ? (
            <Empty
              title="暂无成份股"
              description={
                conceptFilters.length || limitThemeFilter
                  ? '当前过滤无匹配，可关闭过滤标签后重试'
                  : undefined
              }
            />
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.quoteTable}>
                <thead>
                  <tr>
                    <th className={styles.actionCol} title="加入自选" />
                    {CONSTITUENT_COLUMNS.map((col) => {
                      const active = sortKey === col.key;
                      const alignCls = col.align === 'left' ? styles.left : styles.right;
                      const colCls =
                        col.key === 'concept'
                          ? `${alignCls} ${conceptLimitStyles.conceptCol}`
                          : col.key === 'limitReason'
                            ? `${alignCls} ${conceptLimitStyles.limitReasonCol}`
                            : alignCls;
                      return (
                        <th
                          key={col.key}
                          className={colCls}
                          onClick={() => handleConstituentSort(col.key)}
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
                  </tr>
                </thead>
                <tbody>
                  {sortedConstituents.map((stock) => {
                    const starred = checkIsAdded(stock.code);
                    const pure = pureAshareCode(stock.code);
                    return (
                      <tr
                        key={stock.code}
                        onClick={() => handleStockClick(stock.code)}
                        title="打开个股"
                      >
                        <td className={styles.actionCol}>
                          <button
                            type="button"
                            className={`${styles.addBtn} ${starred ? styles.added : ''}`}
                            title={starred ? '已在自选' : '加入自选'}
                            onClick={(e) => handleAddWatchlist(stock.code, stock.name, e)}
                            disabled={starred}
                          >
                            {starred ? <Check size={14} /> : <Plus size={14} />}
                          </button>
                        </td>
                        {CONSTITUENT_COLUMNS.map((col) => {
                          if (col.key === 'concept') {
                            return (
                              <td
                                key={col.key}
                                className={`${styles.left} ${conceptLimitStyles.conceptCol}`}
                              >
                                <ConceptTagsCell
                                  items={conceptByCode[pure] || []}
                                  activeFilters={conceptFilters}
                                  onTagClick={handleConceptTagClick}
                                />
                              </td>
                            );
                          }
                          if (col.key === 'limitReason') {
                            return (
                              <td
                                key={col.key}
                                className={`${styles.left} ${conceptLimitStyles.limitReasonCol}`}
                              >
                                <LimitReasonCell
                                  info={limitReasonMap[pure]}
                                  activeTheme={limitThemeFilter}
                                  onThemeClick={handleLimitThemeClick}
                                />
                              </td>
                            );
                          }
                          return (
                            <td
                              key={col.key}
                              className={col.align === 'left' ? styles.left : styles.right}
                            >
                              {formatConstituentCell(col.key, stock)}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
