/**
 * 板块详情页
 */

import { useState, useEffect, useEffectEvent, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, Plus, Check } from 'lucide-react';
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
  type BoardListItem,
} from '@/services/sdk';
import { watchlistActions } from '@/services/watchlistStore';
import { useBoardData, useAppSettings } from '@/contexts';
import { useIsInWatchlist, useTheme } from '@/hooks';
import { getChartColors } from '@/components/charts/chartTheme';
import {
  formatPrice,
  formatPercent,
  formatAmount,
  formatMarketCap,
  formatTurnover,
  formatYuanAmount,
  getChangeColorClass,
  normalizeStockCode,
} from '@/utils/format';
import type {
  IndustryBoardConstituent,
  ConceptBoardConstituent,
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
  const [constituents, setConstituents] = useState<(IndustryBoardConstituent | ConceptBoardConstituent)[]>([]);
  const [klineData, setKlineData] = useState<(IndustryBoardKline | ConceptBoardKline)[]>([]);
  const [spotData, setSpotData] = useState<(IndustryBoardSpot | ConceptBoardSpot)[]>([]);
  const [fundFlowHistory, setFundFlowHistory] = useState<BoardFundFlowHistoryRows>([]);

  // UI 状态
  const [loading, setLoading] = useState(true);
  /** K线/spot/资金流后挂，不挡首屏 */
  const [secondaryLoading, setSecondaryLoading] = useState(false);
  const [klinePeriod, setKlinePeriod] = useState('daily');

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
        setConstituents(
          (detail.items || []).map((row) => ({
            rank: row.rank,
            code: row.code,
            name: row.name,
            price: row.price ?? 0,
            changePercent: row.changePercent ?? 0,
            amount: row.amount ?? 0,
            turnoverRate: row.turnoverRate ?? 0,
            pe: row.pe ?? null,
          })) as (IndustryBoardConstituent | ConceptBoardConstituent)[]
        );
        return;
      }
      const data = isIndustry
        ? await getIndustryConstituents(decodedCode)
        : await getConceptConstituents(decodedCode);
      setConstituents(data);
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

        {/* 成分股 */}
        <Card title={`成分股 (${constituents.length})`}>
          <div className={styles.stockTable}>
            <div className={styles.tableHeader}>
              <span className={styles.colRank}>排名</span>
              <span className={styles.colName}>名称/代码</span>
              <span className={styles.colPrice}>现价</span>
              <span className={styles.colChangePercent}>涨跌幅</span>
              <span className={styles.colAmount}>成交额</span>
              <span className={styles.colTurnover}>换手</span>
              <span className={styles.colPe}>PE</span>
              <span className={styles.colAction}>操作</span>
            </div>
            <div className={styles.tableBody}>
              {constituents.map((stock) => (
                <div
                  key={stock.code}
                  className={styles.tableRow}
                  onClick={() => handleStockClick(stock.code)}
                >
                  <span className={styles.colRank}>
                    <span className={`${styles.rankNum} ${stock.rank <= 3 ? styles.top3 : ''}`}>
                      {stock.rank}
                    </span>
                  </span>
                  <div className={styles.colName}>
                    <span className={styles.stockName}>{stock.name}</span>
                    <span className={styles.stockCode}>{stock.code}</span>
                  </div>
                  <span className={`${styles.colPrice} ${getChangeColorClass(stock.changePercent)}`}>
                    {formatPrice(stock.price)}
                  </span>
                  <span className={`${styles.colChangePercent} ${getChangeColorClass(stock.changePercent)}`}>
                    {formatPercent(stock.changePercent)}
                  </span>
                  <span className={styles.colAmount}>
                    {formatAmount(stock.amount)}
                  </span>
                  <span className={styles.colTurnover}>
                    {formatTurnover(stock.turnoverRate)}
                  </span>
                  <span className={styles.colPe}>
                    {stock.pe?.toFixed(2) ?? '--'}
                  </span>
                  <div className={styles.colAction}>
                    <button
                      className={`${styles.addBtn} ${checkIsAdded(stock.code) ? styles.added : ''}`}
                      onClick={(e) => handleAddWatchlist(stock.code, stock.name, e)}
                      disabled={checkIsAdded(stock.code)}
                    >
                      {checkIsAdded(stock.code) ? <Check size={14} /> : <Plus size={14} />}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
