/**
 * 数据模块 Portal 布局类型
 */

import type { LayoutItem } from 'react-grid-layout';
import type { MarketDataWidgetType } from './catalog';

export interface MarketDataWidgetInstance {
  id: string;
  type: MarketDataWidgetType;
  title?: string;
}

export interface MarketDataLayoutItem extends LayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
}

export interface MarketDataPersistedState {
  /** v2：24 列细栅格 */
  version: 2;
  layout: MarketDataLayoutItem[];
  widgets: MarketDataWidgetInstance[];
}

export const MARKET_DATA_STORAGE_KEY = 'stock-dashboard:market-data-portal:v2';
export const MARKET_DATA_LEGACY_STORAGE_KEY = 'stock-dashboard:market-data-portal:v1';

/** 列数越多，单格越窄，宽度调节越细 */
export const MARKET_DATA_COLS = 24;
export const MARKET_DATA_ROW_HEIGHT = 28;
export const MARKET_DATA_GUTTER = 6;
