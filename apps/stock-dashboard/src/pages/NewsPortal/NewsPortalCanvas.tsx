/**
 * 资讯 Portal 画布：拖拽 / 缩放宽高
 */

import { useCallback, useEffect, useRef } from 'react';
import GridLayout, {
  useContainerWidth,
  verticalCompactor,
  type Layout,
  type LayoutItem,
} from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import { WidgetChrome } from '@/pages/Dashboard/portal/WidgetChrome';
import { ClsColumnPanel } from './ClsColumnPanel';
import {
  BUILTIN_NEWS_PANEL_IDS,
  NEWS_PORTAL_COLS,
  NEWS_PORTAL_GUTTER,
  NEWS_PORTAL_ROW_HEIGHT,
  type NewsLayoutItem,
  type NewsPanelConfig,
} from './types';
import styles from './NewsPortal.module.css';

type ResizeAxis = 'e' | 's' | 'se';

interface ResizeSession {
  i: string;
  axis: ResizeAxis;
  snapshot: Layout;
}

function detectResizeAxis(target: EventTarget | null): ResizeAxis | null {
  const el = target instanceof Element ? target : null;
  if (!el) return null;
  if (el.closest('.react-resizable-handle-se')) return 'se';
  if (el.closest('.react-resizable-handle-e')) return 'e';
  if (el.closest('.react-resizable-handle-s')) return 's';
  return null;
}

function snapActiveItemToPlaceholder(root: HTMLElement | null) {
  if (!root) return;
  const item = root.querySelector(
    '.react-grid-item.resizing, .react-grid-item.react-draggable-dragging'
  ) as HTMLElement | null;
  const ph = root.querySelector('.react-grid-placeholder') as HTMLElement | null;
  if (!item || !ph) return;
  const w = ph.offsetWidth;
  const h = ph.offsetHeight;
  if (w < 8 || h < 8) return;
  if (h > Math.max(window.innerHeight * 1.5, 1200)) return;
  item.style.width = `${w}px`;
  item.style.height = `${h}px`;
  const tf = ph.style.transform;
  if (tf && tf !== 'none') {
    item.style.transform = tf;
    if (ph.style.top) item.style.top = ph.style.top;
    if (ph.style.left) item.style.left = ph.style.left;
  } else {
    if (ph.style.top) item.style.top = ph.style.top;
    if (ph.style.left) item.style.left = ph.style.left;
  }
}

function applyResizeSnapshot(next: Layout, session: ResizeSession | null): Layout {
  if (!session) return next;
  const snapById = new Map(session.snapshot.map((item) => [item.i, item]));
  const nextById = new Map(next.map((item) => [item.i, item]));
  const restored = session.snapshot.map((snap) => {
    const cur = nextById.get(snap.i);
    if (!cur) return { ...snap };
    if (snap.i !== session.i) return { ...snap };
    if (session.axis === 'e') return { ...snap, w: cur.w, x: cur.x };
    if (session.axis === 's') return { ...snap, h: cur.h, y: cur.y };
    return { ...snap, w: cur.w, h: cur.h, x: cur.x, y: cur.y };
  });
  for (const item of next) {
    if (!snapById.has(item.i)) restored.push(item);
  }
  return restored;
}

interface Props {
  editing: boolean;
  layout: NewsLayoutItem[];
  panels: NewsPanelConfig[];
  onLayoutChange: (layout: Layout) => void;
  onHide: (id: string) => void;
  onRemove: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onColumnTitle: (id: string, title: string) => void;
}

export function NewsPortalCanvas({
  editing,
  layout,
  panels,
  onLayoutChange,
  onHide,
  onRemove,
  onOpenSettings,
  onColumnTitle,
}: Props) {
  const { width, containerRef, mounted } = useContainerWidth({
    measureBeforeMount: true,
  });
  const sessionRef = useRef<ResizeSession | null>(null);
  const axisHintRef = useRef<ResizeAxis | null>(null);
  const pendingClearRef = useRef<number | null>(null);
  const activeRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const layoutMap = new Map(layout.map((item) => [item.i, item]));

  const stopSnapLoop = useCallback(() => {
    activeRef.current = false;
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const startSnapLoop = useCallback(() => {
    activeRef.current = true;
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    const tick = () => {
      if (!activeRef.current) return;
      snapActiveItemToPlaceholder(containerRef.current);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [containerRef]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root || !editing) return;
    const onDown = (e: MouseEvent) => {
      axisHintRef.current = detectResizeAxis(e.target);
    };
    root.addEventListener('mousedown', onDown, true);
    return () => root.removeEventListener('mousedown', onDown, true);
  }, [editing, containerRef, mounted, width]);

  useEffect(
    () => () => {
      stopSnapLoop();
      if (pendingClearRef.current != null) cancelAnimationFrame(pendingClearRef.current);
    },
    [stopSnapLoop]
  );

  const commitLayout = useCallback(
    (next: Layout) => {
      if (next.length === 0 && panels.length > 0) return;
      onLayoutChange(applyResizeSnapshot(next, sessionRef.current));
    },
    [onLayoutChange, panels.length]
  );

  const handleResizeStart = useCallback(
    (_layout: Layout, oldItem: LayoutItem | null) => {
      if (!oldItem) return;
      if (pendingClearRef.current != null) {
        cancelAnimationFrame(pendingClearRef.current);
        pendingClearRef.current = null;
      }
      sessionRef.current = {
        i: oldItem.i,
        axis: axisHintRef.current ?? 'se',
        snapshot: layout.map((item) => ({ ...item })),
      };
      startSnapLoop();
    },
    [layout, startSnapLoop]
  );

  const handleResizeStop = useCallback(
    (nextLayout: Layout) => {
      stopSnapLoop();
      commitLayout(nextLayout);
      pendingClearRef.current = requestAnimationFrame(() => {
        pendingClearRef.current = requestAnimationFrame(() => {
          sessionRef.current = null;
          axisHintRef.current = null;
          pendingClearRef.current = null;
        });
      });
    },
    [commitLayout, stopSnapLoop]
  );

  return (
    <div
      ref={containerRef}
      className={`${styles.canvasWrap} ${editing ? styles.canvasEditing : ''}`}
    >
      {mounted && width > 0 && (
        <GridLayout
          width={width}
          layout={layout}
          gridConfig={{
            cols: NEWS_PORTAL_COLS,
            rowHeight: NEWS_PORTAL_ROW_HEIGHT,
            margin: [NEWS_PORTAL_GUTTER, NEWS_PORTAL_GUTTER],
            containerPadding: [0, 0],
            maxRows: 160,
          }}
          dragConfig={{
            enabled: editing,
            handle: '.widget-drag-handle',
            cancel: 'button, a, input, textarea, select',
          }}
          resizeConfig={{
            enabled: editing,
            handles: ['e', 's', 'se'],
          }}
          compactor={verticalCompactor}
          onLayoutChange={commitLayout}
          onResizeStart={handleResizeStart}
          onResize={() => snapActiveItemToPlaceholder(containerRef.current)}
          onResizeStop={handleResizeStop}
          onDragStart={startSnapLoop}
          onDrag={() => snapActiveItemToPlaceholder(containerRef.current)}
          onDragStop={stopSnapLoop}
        >
          {panels.map((panel) => {
            const item = layoutMap.get(panel.id);
            if (!item) return null;
            return (
              <div key={panel.id} className={styles.gridItem}>
                <WidgetChrome
                  title={panel.title}
                  editing={editing}
                  compact
                  onRemove={() => onHide(panel.id)}
                  menuItems={[
                    {
                      id: 'settings',
                      label: '设置源 URL',
                      onClick: () => onOpenSettings(panel.id),
                    },
                    {
                      id: 'hide',
                      label: '关闭面板',
                      onClick: () => onHide(panel.id),
                    },
                    ...(!BUILTIN_NEWS_PANEL_IDS.has(panel.id)
                      ? [
                          {
                            id: 'delete',
                            label: '删除面板',
                            danger: true,
                            onClick: () => onRemove(panel.id),
                          },
                        ]
                      : []),
                  ]}
                >
                  <ClsColumnPanel
                    url={panel.url}
                    onColumnTitle={(t) => onColumnTitle(panel.id, t)}
                  />
                </WidgetChrome>
              </div>
            );
          })}
        </GridLayout>
      )}
    </div>
  );
}
