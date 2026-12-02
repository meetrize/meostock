/**
 * 数据模块 Portal 布局：拖拽/缩放后防抖写入 localStorage
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Layout } from 'react-grid-layout';
import { MARKET_DATA_BY_ID, MARKET_DATA_CATALOG, type MarketDataWidgetType } from './catalog';
import {
  MARKET_DATA_COLS,
  MARKET_DATA_LEGACY_STORAGE_KEY,
  MARKET_DATA_STORAGE_KEY,
  type MarketDataLayoutItem,
  type MarketDataPersistedState,
  type MarketDataWidgetInstance,
} from './types';

function applyConstraints(
  type: MarketDataWidgetType,
  item: MarketDataLayoutItem
): MarketDataLayoutItem {
  const d = MARKET_DATA_BY_ID[type]?.defaultLayout;
  if (!d) return item;
  const next = { ...item };
  if (d.minW != null) next.minW = d.minW;
  if (d.minH != null) next.minH = d.minH;
  if (d.maxW != null) next.maxW = d.maxW;
  if (d.maxH != null) next.maxH = d.maxH;
  if (next.minW != null && next.w < next.minW) next.w = next.minW;
  if (next.minH != null && next.h < next.minH) next.h = next.minH;
  if (next.maxW != null && next.w > next.maxW) next.w = next.maxW;
  if (next.maxH != null && next.h > next.maxH) next.h = next.maxH;
  return next;
}

function createDefaultState(): MarketDataPersistedState {
  let x = 0;
  let y = 0;
  const widgets: MarketDataWidgetInstance[] = [];
  const layout: MarketDataLayoutItem[] = [];

  for (const item of MARKET_DATA_CATALOG) {
    const id = item.id;
    const w = item.defaultLayout.w ?? 8;
    const h = item.defaultLayout.h ?? 9;
    if (x + w > MARKET_DATA_COLS) {
      x = 0;
      y += h;
    }
    widgets.push({ id, type: item.id, title: item.title });
    layout.push(
      applyConstraints(item.id, {
        i: id,
        x,
        y,
        w,
        h,
        minW: item.defaultLayout.minW,
        minH: item.defaultLayout.minH,
        maxW: item.defaultLayout.maxW,
        maxH: item.defaultLayout.maxH,
      })
    );
    x += w;
  }

  return { version: 2, layout, widgets };
}

function isLayoutItem(value: unknown): value is MarketDataLayoutItem {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.i === 'string' &&
    typeof v.x === 'number' &&
    typeof v.y === 'number' &&
    typeof v.w === 'number' &&
    typeof v.h === 'number'
  );
}

function isWidget(value: unknown): value is MarketDataWidgetInstance {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.type === 'string' &&
    v.type in MARKET_DATA_BY_ID
  );
}

/** 12 列布局 → 24 列（x/w 翻倍，高度按行高比例略放大） */
function migrateV1ToV2(data: {
  layout: MarketDataLayoutItem[];
  widgets: MarketDataWidgetInstance[];
}): MarketDataPersistedState {
  const layout = data.layout.map((item) => {
    const widget = data.widgets.find((w) => w.id === item.i);
    const scaled: MarketDataLayoutItem = {
      ...item,
      x: item.x * 2,
      w: Math.max(2, item.w * 2),
      h: Math.max(4, Math.round(item.h * (36 / 28))),
    };
    return widget ? applyConstraints(widget.type, scaled) : scaled;
  });
  return { version: 2, layout, widgets: data.widgets };
}

function ensureCatalogWidgets(state: MarketDataPersistedState): MarketDataPersistedState {
  const existing = new Set(state.widgets.map((w) => w.type));
  const missing = MARKET_DATA_CATALOG.filter((c) => !existing.has(c.id));
  if (missing.length === 0) {
    return {
      ...state,
      version: 2,
      layout: state.layout.map((item) => {
        const widget = state.widgets.find((w) => w.id === item.i);
        return widget ? applyConstraints(widget.type, item) : item;
      }),
    };
  }

  let maxY = 0;
  for (const item of state.layout) {
    maxY = Math.max(maxY, item.y + item.h);
  }

  const widgets = [...state.widgets];
  const layout = [...state.layout];
  let x = 0;
  let y = maxY;

  for (const item of missing) {
    const w = item.defaultLayout.w ?? 8;
    const h = item.defaultLayout.h ?? 9;
    if (x + w > MARKET_DATA_COLS) {
      x = 0;
      y += h;
    }
    widgets.push({ id: item.id, type: item.id, title: item.title });
    layout.push(
      applyConstraints(item.id, {
        i: item.id,
        x,
        y,
        w,
        h,
        minW: item.defaultLayout.minW,
        minH: item.defaultLayout.minH,
        maxW: item.defaultLayout.maxW,
        maxH: item.defaultLayout.maxH,
      })
    );
    x += w;
  }

  return { version: 2, layout, widgets };
}

function parseStored(raw: string | null, expectVersion: 1 | 2): MarketDataPersistedState | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as {
      version?: number;
      layout?: unknown;
      widgets?: unknown;
    };
    if (data?.version !== expectVersion || !Array.isArray(data.layout) || !Array.isArray(data.widgets)) {
      return null;
    }
    const widgets = data.widgets.filter(isWidget);
    const widgetIds = new Set(widgets.map((w) => w.id));
    const layout = data.layout
      .filter(isLayoutItem)
      .filter((item) => widgetIds.has(item.i));
    if (layout.length === 0 || widgets.length === 0) return null;
    if (expectVersion === 1) {
      return ensureCatalogWidgets(migrateV1ToV2({ layout, widgets }));
    }
    return ensureCatalogWidgets({ version: 2, layout, widgets });
  } catch {
    return null;
  }
}

function loadState(): MarketDataPersistedState {
  const v2 = parseStored(localStorage.getItem(MARKET_DATA_STORAGE_KEY), 2);
  if (v2) return v2;
  const v1 = parseStored(localStorage.getItem(MARKET_DATA_LEGACY_STORAGE_KEY), 1);
  if (v1) {
    saveState(v1);
    return v1;
  }
  return createDefaultState();
}

function saveState(state: MarketDataPersistedState) {
  try {
    localStorage.setItem(MARKET_DATA_STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('market-data portal save failed', e);
  }
}

export function useMarketDataLayout() {
  const [state, setState] = useState<MarketDataPersistedState>(() => loadState());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persist = useCallback((next: MarketDataPersistedState) => {
    setState(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => saveState(next), 200);
  }, []);

  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, []);

  const onLayoutChange = useCallback((nextLayout: Layout) => {
    setState((prev) => {
      const next: MarketDataPersistedState = {
        ...prev,
        version: 2,
        layout: nextLayout.map((item) => {
          const prevItem = prev.layout.find((l) => l.i === item.i);
          const widget = prev.widgets.find((w) => w.id === item.i);
          const base: MarketDataLayoutItem = {
            ...(prevItem ?? {}),
            i: item.i,
            x: item.x,
            y: item.y,
            w: item.w,
            h: Math.max(1, item.h),
            static: item.static ?? prevItem?.static,
          };
          return widget ? applyConstraints(widget.type, base) : base;
        }),
      };
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => saveState(next), 200);
      return next;
    });
  }, []);

  const resetToDefault = useCallback(() => {
    const fresh = createDefaultState();
    persist(fresh);
    saveState(fresh);
  }, [persist]);

  return {
    layout: state.layout,
    widgets: state.widgets,
    onLayoutChange,
    resetToDefault,
  };
}
