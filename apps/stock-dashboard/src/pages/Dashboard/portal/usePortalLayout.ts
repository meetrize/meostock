/**
 * Portal 布局持久化与增删
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Layout } from 'react-grid-layout';
import {
  buildCustomStockConfig,
  isCustomStockWidget,
  readCustomStockConfig,
} from './customStock';
import { createDefaultPersistedState, createDefaultWatchPreset } from './defaultLayouts';
import { applyCatalogConstraints, WIDGET_CATALOG } from './widgetCatalog';
import {
  PORTAL_LEGACY_STORAGE_KEYS,
  PORTAL_STORAGE_KEY,
  type PortalLayoutItem,
  type PortalPersistedState,
  type PortalWidgetInstance,
  type PortalWidgetType,
} from './types';

export type AddWidgetOptions = {
  title?: string;
  config?: Record<string, unknown>;
};

function isLayoutItem(value: unknown): value is PortalLayoutItem {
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

function isWidget(value: unknown): value is PortalWidgetInstance {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && typeof v.type === 'string' && v.type in WIDGET_CATALOG;
}

/** v7→v8：指数/spark 若仍为 h=2，抬到 h=3 以容纳面积图 */
function bumpSparkHeights(
  layout: PortalLayoutItem[],
  widgets: PortalWidgetInstance[]
): PortalLayoutItem[] {
  const byId = new Map(widgets.map((w) => [w.id, w]));
  return layout.map((item) => {
    const w = byId.get(item.i);
    if (!w) return item;
    const t = w.type;
    if (
      (t.startsWith('index.') || t.startsWith('spark.')) &&
      item.h === 2
    ) {
      return { ...item, h: 3 };
    }
    return item;
  });
}

function parseState(raw: string | null): PortalPersistedState | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as PortalPersistedState & {
      indexDisplayMode?: unknown;
    };
    if (data?.version !== 1 || !Array.isArray(data.presets) || data.presets.length === 0) {
      return null;
    }
    const presets = data.presets
      .map((p) => {
        if (!p || typeof p.id !== 'string' || !Array.isArray(p.layout) || !Array.isArray(p.widgets)) {
          return null;
        }
        const widgets = p.widgets.filter(isWidget);
        const widgetIds = new Set(widgets.map((w) => w.id));
        const layout = bumpSparkHeights(
          p.layout
            .filter(isLayoutItem)
            .filter((item) => widgetIds.has(item.i))
            .map((item) => {
              const widget = widgets.find((w) => w.id === item.i)!;
              return applyCatalogConstraints(widget.type, item);
            }),
          widgets
        );
        if (layout.length === 0 || widgets.length === 0) return null;
        return { id: p.id, name: p.name || '未命名', layout, widgets };
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);

    if (presets.length === 0) return null;

    const activePresetId =
      presets.find((p) => p.id === data.activePresetId)?.id ?? presets[0].id;

    return {
      version: 1,
      density: data.density === 'comfortable' ? 'comfortable' : 'tight',
      activePresetId,
      presets,
    };
  } catch {
    return null;
  }
}

/**
 * 仅用于 v7/v8 → v9 一次性迁移：旧布局若尚无宏观利率则补上。
 * 不可在每次 load 时调用，否则用户移除后刷新又会被加回来。
 */
function ensureMacroRatesOnce(state: PortalPersistedState): PortalPersistedState {
  const catalog = WIDGET_CATALOG['macro.rates'];
  if (!catalog) return state;
  let changed = false;
  const presets = state.presets.map((preset) => {
    if (preset.widgets.some((w) => w.type === 'macro.rates')) return preset;
    changed = true;
    const id = 'macro-rates';
    const w = catalog.defaultLayout.w;
    const h = catalog.defaultLayout.h;
    const pos = findDropPosition(preset.layout, w, h);
    const layoutItem = applyCatalogConstraints('macro.rates', {
      i: id,
      x: pos.x,
      y: pos.y,
      w,
      h,
    });
    return {
      ...preset,
      widgets: [...preset.widgets, { id, type: 'macro.rates' as const }],
      layout: [...preset.layout, layoutItem],
    };
  });
  return changed ? { ...state, presets } : state;
}

function ensureSparkOnce(
  state: PortalPersistedState,
  opts: {
    flag: string;
    type: 'spark.au9999' | 'spark.xag';
    id: string;
  }
): PortalPersistedState {
  const { flag, type, id } = opts;
  try {
    if (localStorage.getItem(flag) === '1') return state;
  } catch {
    /* ignore */
  }
  const catalog = WIDGET_CATALOG[type];
  if (!catalog) return state;
  let changed = false;
  const presets = state.presets.map((preset) => {
    if (preset.widgets.some((w) => w.type === type)) return preset;
    changed = true;
    const w = catalog.defaultLayout.w;
    const h = catalog.defaultLayout.h;
    const pos = findDropPosition(preset.layout, w, h);
    const layoutItem = applyCatalogConstraints(type, {
      i: id,
      x: pos.x,
      y: pos.y,
      w,
      h,
    });
    return {
      ...preset,
      widgets: [...preset.widgets, { id, type }],
      layout: [...preset.layout, layoutItem],
    };
  });
  try {
    localStorage.setItem(flag, '1');
  } catch {
    /* ignore */
  }
  return changed ? { ...state, presets } : state;
}

/** 一次性把「现货黄金」(XAU) 面板补进已保存布局；之后尊重用户删除 */
function ensureSpotGoldOnce(state: PortalPersistedState): PortalPersistedState {
  return ensureSparkOnce(state, {
    flag: 'mootdx.portal.ensure.au9999.v2',
    type: 'spark.au9999',
    id: 'spark-au9999',
  });
}

/** 一次性把「现货白银」(XAG) 面板补进已保存布局；之后尊重用户删除 */
function ensureSpotSilverOnce(state: PortalPersistedState): PortalPersistedState {
  return ensureSparkOnce(state, {
    flag: 'mootdx.portal.ensure.xag.v1',
    type: 'spark.xag',
    id: 'spark-xag',
  });
}

/** 北向日频净买入已停更：从已持久化布局中移除，避免继续展示误导口径 */
function stripNorthboundWidget(state: PortalPersistedState): PortalPersistedState {
  let changed = false;
  const presets = state.presets.map((preset) => {
    const removeIds = new Set(
      preset.widgets.filter((w) => w.type === 'stat.northbound').map((w) => w.id)
    );
    if (removeIds.size === 0) return preset;
    changed = true;
    return {
      ...preset,
      widgets: preset.widgets.filter((w) => !removeIds.has(w.id)),
      layout: preset.layout.filter((item) => !removeIds.has(item.i)),
    };
  });
  return changed ? { ...state, presets } : state;
}

/** 纠正自选个股历史脏码（如搜索写入的 usSOXL.AM） */
function normalizeCustomStockWidgets(
  state: PortalPersistedState
): PortalPersistedState {
  let changed = false;
  const presets = state.presets.map((preset) => {
    let presetChanged = false;
    const widgets = preset.widgets.map((w) => {
      if (!isCustomStockWidget(w)) return w;
      const cfg = readCustomStockConfig(w);
      if (!cfg) return w;
      const next = buildCustomStockConfig(cfg);
      const prevCode = String(w.config?.code || '');
      const prevKline = String(w.config?.klineSymbol || '');
      if (prevCode === next.code && prevKline === next.klineSymbol) return w;
      presetChanged = true;
      return {
        ...w,
        title: w.title || next.name,
        config: { ...(w.config ?? {}), ...next },
      };
    });
    if (!presetChanged) return preset;
    changed = true;
    return { ...preset, widgets };
  });
  return changed ? { ...state, presets } : state;
}

function upgradePortalState(state: PortalPersistedState): PortalPersistedState {
  return ensureSpotSilverOnce(
    ensureSpotGoldOnce(normalizeCustomStockWidgets(stripNorthboundWidget(state)))
  );
}

function loadState(): PortalPersistedState {
  try {
    const parsed = parseState(localStorage.getItem(PORTAL_STORAGE_KEY));
    if (parsed) {
      const ensured = upgradePortalState(parsed);
      if (ensured !== parsed) saveState(ensured);
      return ensured;
    }
    for (const key of PORTAL_LEGACY_STORAGE_KEYS) {
      const legacy = parseState(localStorage.getItem(key));
      if (legacy) {
        // 旧 key 迁入 v9：补一次宏观利率，之后尊重用户增删
        const ensured = upgradePortalState(ensureMacroRatesOnce(legacy));
        saveState(ensured);
        return ensured;
      }
    }
  } catch {
    // ignore
  }
  return createDefaultPersistedState();
}

function saveState(state: PortalPersistedState) {
  try {
    localStorage.setItem(PORTAL_STORAGE_KEY, JSON.stringify(state));
    void import('@/services/prefSync')
      .then((m) => m.noteLocalWrite(PORTAL_STORAGE_KEY, state))
      .catch(() => undefined);
  } catch {
    // ignore quota / private mode
  }
}

function nextId(type: PortalWidgetType): string {
  return `${type.replace(/\./g, '-')}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function findDropPosition(
  layout: PortalLayoutItem[],
  w: number,
  h: number,
  cols = 12
): { x: number; y: number } {
  const maxY = layout.reduce((m, item) => Math.max(m, item.y + item.h), 0);
  for (let y = 0; y <= maxY; y += 1) {
    for (let x = 0; x <= cols - w; x += 1) {
      const collides = layout.some(
        (item) =>
          x < item.x + item.w &&
          x + w > item.x &&
          y < item.y + item.h &&
          y + h > item.y
      );
      if (!collides) return { x, y };
    }
  }
  return { x: 0, y: maxY };
}

export function usePortalLayout() {
  const [state, setState] = useState<PortalPersistedState>(() => loadState());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onPrefs = () => setState(loadState());
    window.addEventListener('meo:prefs-applied', onPrefs);
    return () => window.removeEventListener('meo:prefs-applied', onPrefs);
  }, []);

  const activePreset = useMemo(() => {
    return (
      state.presets.find((p) => p.id === state.activePresetId) ??
      state.presets[0] ??
      createDefaultWatchPreset()
    );
  }, [state]);

  const persist = useCallback((next: PortalPersistedState) => {
    setState(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => saveState(next), 300);
  }, []);

  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, []);

  const updateActivePreset = useCallback(
    (
      updater: (preset: {
        layout: PortalLayoutItem[];
        widgets: PortalWidgetInstance[];
      }) => { layout: PortalLayoutItem[]; widgets: PortalWidgetInstance[] }
    ) => {
      const current =
        state.presets.find((p) => p.id === state.activePresetId) ?? state.presets[0];
      if (!current) return;
      const updated = updater({ layout: current.layout, widgets: current.widgets });
      persist({
        ...state,
        presets: state.presets.map((p) =>
          p.id === current.id
            ? { ...p, layout: updated.layout, widgets: updated.widgets }
            : p
        ),
      });
    },
    [persist, state]
  );

  const onLayoutChange = useCallback(
    (nextLayout: Layout) => {
      updateActivePreset(({ layout, widgets }) => {
        const byId = new Map(layout.map((item) => [item.i, item]));
        const merged = nextLayout.map((item) => {
          const prev = byId.get(item.i);
          const widget = widgets.find((w) => w.id === item.i);
          const base: PortalLayoutItem = {
            ...(prev ?? {}),
            i: item.i,
            x: item.x,
            y: item.y,
            w: item.w,
            h: Math.max(1, item.h),
            static: item.static ?? prev?.static,
          };
          const constrained = widget
            ? applyCatalogConstraints(widget.type, base)
            : base;
          if (constrained.maxH != null && constrained.h > constrained.maxH) {
            constrained.h = constrained.maxH;
          }
          if (constrained.maxW != null && constrained.w > constrained.maxW) {
            constrained.w = constrained.maxW;
          }
          return constrained;
        });
        return { layout: merged, widgets };
      });
    },
    [updateActivePreset]
  );

  const removeWidget = useCallback(
    (id: string) => {
      updateActivePreset(({ layout, widgets }) => ({
        layout: layout.filter((item) => item.i !== id),
        widgets: widgets.filter((w) => w.id !== id),
      }));
    },
    [updateActivePreset]
  );

  const updateWidget = useCallback(
    (id: string, patch: Partial<PortalWidgetInstance>) => {
      updateActivePreset(({ layout, widgets }) => ({
        layout,
        widgets: widgets.map((w) =>
          w.id === id ? { ...w, ...patch, id: w.id, type: w.type } : w
        ),
      }));
    },
    [updateActivePreset]
  );

  const addWidget = useCallback(
    (type: PortalWidgetType, opts?: AddWidgetOptions): string => {
      const catalog = WIDGET_CATALOG[type];
      const id = nextId(type);
      const { w, h } = catalog.defaultLayout;
      updateActivePreset(({ layout, widgets }) => {
        const { x, y } = findDropPosition(layout, w, h);
        const layoutItem = applyCatalogConstraints(type, {
          i: id,
          x,
          y,
          w,
          h,
        });
        const widget: PortalWidgetInstance = {
          id,
          type,
          ...(type === 'embed.iframe'
            ? { title: '网页', config: { url: '' } }
            : {}),
          ...(opts?.title ? { title: opts.title } : {}),
          ...(opts?.config ? { config: opts.config } : {}),
        };
        return {
          layout: [...layout, layoutItem],
          widgets: [...widgets, widget],
        };
      });
      return id;
    },
    [updateActivePreset]
  );

  const resetToDefault = useCallback(() => {
    const fresh = createDefaultPersistedState();
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setState(fresh);
    saveState(fresh);
  }, []);

  const layoutById = useMemo(() => {
    const map = new Map<string, PortalLayoutItem>();
    for (const item of activePreset.layout) map.set(item.i, item);
    return map;
  }, [activePreset.layout]);

  return {
    density: state.density,
    layout: activePreset.layout,
    widgets: activePreset.widgets,
    layoutById,
    onLayoutChange,
    removeWidget,
    updateWidget,
    addWidget,
    resetToDefault,
  };
}
