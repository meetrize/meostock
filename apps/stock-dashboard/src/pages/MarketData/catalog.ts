/**
 * 数据模块目录 — 各平台采集数据的展示入口 / Portal 面板定义
 */

import type { LayoutItem } from 'react-grid-layout';
import { MARKET_DATA_COLS } from './types';

export type MarketDataWidgetType = 'fed-rate-forecast';

export type MarketDataMenuLink = {
  id: string;
  label: string;
  href: string;
};

export type MarketDataItem = {
  id: MarketDataWidgetType;
  title: string;
  blurb: string;
  source: string;
  path: string;
  tags?: string[];
  menuLinks?: MarketDataMenuLink[];
  defaultLayout: Pick<LayoutItem, 'w' | 'h' | 'minW' | 'minH' | 'maxW' | 'maxH'>;
};

export const MARKET_DATA_CATALOG: MarketDataItem[] = [
  {
    id: 'fed-rate-forecast',
    title: '美联储利率预测',
    blurb: 'CME FedWatch 目标利率区间概率（金十长图转载）；默认展示最近会议日饼图。',
    source: '金十 mp-api long-pictures',
    path: '/data/fed-rate-forecast',
    tags: ['宏观', '利率', 'FedWatch'],
    menuLinks: [
      {
        id: 'cme-fedwatch',
        label: '打开 CME FedWatch',
        href: 'https://www.cmegroup.com/markets/interest-rates/cme-fedwatch-tool.html',
      },
      {
        id: 'jin10-longpic',
        label: '打开金十利率预测长图',
        href: 'https://www.jin10.com/minipro/index.html#/pages_sub/longPic/stockLongPic?id=68546&category=interestRateForecast',
      },
    ],
    // 24 列栅格：默认约 1/3 宽，最小 2 列（更窄可调）
    defaultLayout: {
      w: 8,
      h: 9,
      minW: 2,
      minH: 4,
      maxW: MARKET_DATA_COLS,
      maxH: 28,
    },
  },
];

export const MARKET_DATA_BY_ID = Object.fromEntries(
  MARKET_DATA_CATALOG.map((item) => [item.id, item])
) as Record<MarketDataWidgetType, MarketDataItem>;
