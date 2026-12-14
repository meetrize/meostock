/**
 * 资讯 Portal 布局：拖拽/显隐/URL 配置，防抖写入 localStorage
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Layout } from 'react-grid-layout';
import {
  BUILTIN_NEWS_PANEL_IDS,
  DEFAULT_FENGKOU_YANBAO_URL,
  DEFAULT_PANEL_LAYOUT,
  DEFAULT_PANZHONGBAO_URL,
  NEWS_PORTAL_STORAGE_KEY,
  type NewsLayoutItem,
  type NewsPanelConfig,
  type NewsPortalPersistedState,
} from './types';

function applyConstraints(item: NewsLayoutItem): NewsLayoutItem {
  const d = DEFAULT_PANEL_LAYOUT;
  const next = { ...item };
  next.minW = d.minW;
  next.minH = d.minH;
  next.maxW = d.maxW;
  next.maxH = d.maxH;
  if (next.w < d.minW) next.w = d.minW;
  if (next.h < d.minH) next.h = d.minH;
  if (next.w > d.maxW) next.w = d.maxW;
  if (next.h > d.maxH) next.h = d.maxH;
  return next;
}

function createDefaultState(): NewsPortalPersistedState {
  const left = 'panzhongbao';
  const right = 'fengkouyanbao';
  return {
    version: 1,
    panels: [
      {
        id: left,
        title: '盘中宝',
        url: DEFAULT_PANZHONGBAO_URL,
        visible: true,
      },
      {
        id: right,
        title: '风口研报',
        url: DEFAULT_FENGKOU_YANBAO_URL,
        visible: true,
      },
    ],
    layout: [
      applyConstraints({
        i: left,
        x: 0,
        y: 0,
        w: DEFAULT_PANEL_LAYOUT.w,
        h: DEFAULT_PANEL_LAYOUT.h,
      }),
      applyConstraints({
        i: right,
        x: 12,
        y: 0,
        w: DEFAULT_PANEL_LAYOUT.w,
        h: DEFAULT_PANEL_LAYOUT.h,
      }),
    ],
  };
}

function isLayoutItem(value: unknown): value is NewsLayoutItem {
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

function isPanel(value: unknown): value is NewsPanelConfig {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.title === 'string' &&
    typeof v.url === 'string' &&
    typeof v.visible === 'boolean'
  );
}

function ensureBuiltinPanels(state: NewsPortalPersistedState): NewsPortalPersistedState {
  const fresh = createDefaultState();
  const panels = [...state.panels];
  const layout = state.layout.map(applyConstraints);
  const existingIds = new Set(panels.map((p) => p.id));

  for (const panel of fresh.panels) {
    if (existingIds.has(panel.id)) continue;
    panels.push(panel);
    const preferred = fresh.layout.find((l) => l.i === panel.id)!;
    const conflict = layout.some(
      (l) =>
        preferred.x < l.x + l.w &&
        preferred.x + preferred.w > l.x &&
        preferred.y < l.y + l.h &&
        preferred.y + preferred.h > l.y
    );
    layout.push(
      applyConstraints(conflict ? { ...placeNewItem(layout), i: panel.id } : preferred)
    );
    existingIds.add(panel.id);
  }

  return { version: 1, panels, layout };
}

function loadState(): NewsPortalPersistedState {
  try {
    const raw = localStorage.getItem(NEWS_PORTAL_STORAGE_KEY);
    if (!raw) return createDefaultState();
    const data = JSON.parse(raw) as {
      version?: number;
      layout?: unknown;
      panels?: unknown;
    };
    if (data?.version !== 1 || !Array.isArray(data.layout) || !Array.isArray(data.panels)) {
      return createDefaultState();
    }
    const panels = data.panels.filter(isPanel);
    const panelIds = new Set(panels.map((p) => p.id));
    const layout = data.layout
      .filter(isLayoutItem)
      .filter((item) => panelIds.has(item.i))
      .map(applyConstraints);
    if (panels.length === 0) return createDefaultState();
    const next = ensureBuiltinPanels({ version: 1, layout, panels });
    // 补齐内置面板后立刻落盘，避免刷新丢失
    if (next.panels.length !== panels.length || next.layout.length !== layout.length) {
      saveState(next);
    }
    return next;
  } catch {
    return createDefaultState();
  }
}

function saveState(state: NewsPortalPersistedState) {
  try {
    localStorage.setItem(NEWS_PORTAL_STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('news portal save failed', e);
  }
}

function nextPanelId(panels: NewsPanelConfig[]): string {
  let n = panels.length + 1;
  while (panels.some((p) => p.id === `panel-${n}`)) n += 1;
  return `panel-${n}`;
}

function placeNewItem(layout: NewsLayoutItem[]): NewsLayoutItem {
  let maxY = 0;
  for (const item of layout) {
    maxY = Math.max(maxY, item.y + item.h);
  }
  return applyConstraints({
    i: '',
    x: 0,
    y: maxY,
    w: DEFAULT_PANEL_LAYOUT.w,
    h: DEFAULT_PANEL_LAYOUT.h,
  });
}

export function useNewsPortalLayout() {
  const [state, setState] = useState<NewsPortalPersistedState>(() => loadState());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persist = useCallback((next: NewsPortalPersistedState) => {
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
      const visibleIds = new Set(prev.panels.filter((p) => p.visible).map((p) => p.id));
      const updatedVisible = nextLayout
        .filter((item) => visibleIds.has(item.i))
        .map((item) => {
          const prevItem = prev.layout.find((l) => l.i === item.i);
          return applyConstraints({
            ...(prevItem ?? {}),
            i: item.i,
            x: item.x,
            y: item.y,
            w: item.w,
            h: Math.max(1, item.h),
            static: item.static ?? prevItem?.static,
          });
        });
      const hiddenLayout = prev.layout.filter((item) => !visibleIds.has(item.i));
      const next: NewsPortalPersistedState = {
        ...prev,
        version: 1,
        layout: [...updatedVisible, ...hiddenLayout],
      };
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => saveState(next), 200);
      return next;
    });
  }, []);

  const hidePanel = useCallback(
    (id: string) => {
      persist({
        ...state,
        panels: state.panels.map((p) => (p.id === id ? { ...p, visible: false } : p)),
      });
    },
    [persist, state]
  );

  const showPanel = useCallback(
    (id: string) => {
      const panel = state.panels.find((p) => p.id === id);
      if (!panel) return;
      let layout = state.layout;
      if (!layout.some((l) => l.i === id)) {
        const placed = placeNewItem(layout.filter((l) => state.panels.find((p) => p.id === l.i)?.visible));
        layout = [...layout, { ...placed, i: id }];
      }
      persist({
        ...state,
        panels: state.panels.map((p) => (p.id === id ? { ...p, visible: true } : p)),
        layout,
      });
    },
    [persist, state]
  );

  const updatePanel = useCallback(
    (id: string, patch: Partial<Pick<NewsPanelConfig, 'title' | 'url'>>) => {
      persist({
        ...state,
        panels: state.panels.map((p) => (p.id === id ? { ...p, ...patch } : p)),
      });
    },
    [persist, state]
  );

  const addPanel = useCallback(
    (input?: Partial<Pick<NewsPanelConfig, 'title' | 'url'>>) => {
      const id = nextPanelId(state.panels);
      const visibleLayout = state.layout.filter((l) =>
        state.panels.find((p) => p.id === l.i)?.visible
      );
      const placed = placeNewItem(visibleLayout);
      const panel: NewsPanelConfig = {
        id,
        title: input?.title?.trim() || '新资讯面板',
        url: input?.url?.trim() || DEFAULT_PANZHONGBAO_URL,
        visible: true,
      };
      persist({
        ...state,
        panels: [...state.panels, panel],
        layout: [...state.layout, { ...placed, i: id }],
      });
      return id;
    },
    [persist, state]
  );

  const removePanel = useCallback(
    (id: string) => {
      if (BUILTIN_NEWS_PANEL_IDS.has(id)) {
        hidePanel(id);
        return;
      }
      persist({
        ...state,
        panels: state.panels.filter((p) => p.id !== id),
        layout: state.layout.filter((l) => l.i !== id),
      });
    },
    [hidePanel, persist, state]
  );

  const resetToDefault = useCallback(() => {
    const fresh = createDefaultState();
    persist(fresh);
    saveState(fresh);
  }, [persist]);

  const visiblePanels = state.panels.filter((p) => p.visible);
  const visibleIds = new Set(visiblePanels.map((p) => p.id));
  const visibleLayout = state.layout.filter((l) => visibleIds.has(l.i));

  return {
    panels: state.panels,
    visiblePanels,
    layout: visibleLayout,
    onLayoutChange,
    hidePanel,
    showPanel,
    updatePanel,
    addPanel,
    removePanel,
    resetToDefault,
  };
}
