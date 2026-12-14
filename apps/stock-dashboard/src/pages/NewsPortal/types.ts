/**
 * 资讯 Portal 布局与面板类型
 */

import type { LayoutItem } from 'react-grid-layout';

export interface NewsPanelConfig {
  id: string;
  title: string;
  /** 上游完整 URL（财联社专栏 detail 等） */
  url: string;
  /** 是否在画布上显示；关闭后进「已隐藏」可再添加 */
  visible: boolean;
}

export interface NewsLayoutItem extends LayoutItem {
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

export interface NewsPortalPersistedState {
  version: 1;
  layout: NewsLayoutItem[];
  panels: NewsPanelConfig[];
}

export const NEWS_PORTAL_STORAGE_KEY = 'stock-dashboard:news-portal:v1';

export const NEWS_PORTAL_COLS = 24;
export const NEWS_PORTAL_ROW_HEIGHT = 28;
export const NEWS_PORTAL_GUTTER = 6;

export const DEFAULT_PANZHONGBAO_URL =
  'https://i.cls.cn/featured/v2/column/detail?province_code=3201&mb=OnePlus-PJA110&os=android&ov=36&sv=8.8.6&app=cailianpress&net=&uid=5720331&sign=10c46458fa82ab33f39a07f21a43727a&type=20015&motif=0&token=8qxDQj0hpGsvz0Xs9csG17MP4R0qCEFJ5720331&channel=19';

export const DEFAULT_FENGKOU_YANBAO_URL =
  'https://i.cls.cn/featured/v2/column/detail?province_code=3201&mb=OnePlus-PJA110&os=android&ov=36&sv=8.8.6&app=cailianpress&net=&uid=5720331&sign=8e4e41127002b5f03a2ec3a31c9d00ec&type=20021&motif=0&token=8qxDQj0hpGsvz0Xs9csG17MP4R0qCEFJ5720331&channel=19';

/** 内置面板：可关闭，不可删除 */
export const BUILTIN_NEWS_PANEL_IDS = new Set(['panzhongbao', 'fengkouyanbao']);

export const DEFAULT_PANEL_LAYOUT = {
  w: 12,
  h: 16,
  minW: 6,
  minH: 8,
  maxW: 24,
  maxH: 40,
} as const;
