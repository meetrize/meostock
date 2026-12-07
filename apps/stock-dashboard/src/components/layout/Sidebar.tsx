/**
 * 侧边栏导航组件（主菜单可拖拽排序，登录用户同步云端）
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Grid3X3,
  BarChart3,
  Layers,
  Star,
  Settings,
  TrendingUp,
  CandlestickChart,
  Flame,
  Cloud,
  ExternalLink,
  Clock,
  CalendarDays,
  Bookmark,
  PanelsTopLeft,
  ChevronDown,
  Plus,
  Wrench,
  Bot,
  Microscope,
  History,
  FileWarning,
  GitBranch,
  GripVertical,
  Database,
} from 'lucide-react';
import { Logo } from '@/components/common';
import {
  createWorkspaceStandalone,
  peekLastOpenedId,
  peekWorkspaces,
  subscribeWorkspaces,
} from '@/pages/Workspaces';
import type { Workspace } from '@/pages/Workspaces/types';
import { loadNavOrder, saveNavOrder } from '@/services/navOrder';
import styles from './Sidebar.module.css';

interface NavItem {
  path: string;
  label: string;
  icon: ReactNode;
  /** 外链：新标签打开（如 /dapan/ 大盘云图） */
  external?: boolean;
}

const DEFAULT_NAV_ITEMS: NavItem[] = [
  { path: '/', label: '总览', icon: <LayoutDashboard size={18} /> },
  { path: '/research', label: '研判', icon: <Microscope size={18} /> },
  { path: '/data', label: '数据', icon: <Database size={18} /> },
  { path: '/announcement-impact', label: '公告异动', icon: <FileWarning size={18} /> },
  { path: '/industrial-chain', label: '产业链', icon: <GitBranch size={18} /> },
  { path: '/quotes', label: '行情', icon: <CandlestickChart size={18} /> },
  { path: '/limit-up', label: '涨停池', icon: <Flame size={18} /> },
  { path: '/zt-history', label: '涨跌停历史', icon: <Flame size={18} /> },
  { path: '/fupan', label: '复盘', icon: <Flame size={18} /> },
  { path: '/zt', label: '涨停异动', icon: <Flame size={18} /> },
  { path: '/heatmap', label: '热力图', icon: <Grid3X3 size={18} /> },
  {
    path: '/dapan/',
    label: '大盘云图',
    icon: <Cloud size={18} />,
    external: true,
  },
  { path: '/rankings', label: '榜单', icon: <BarChart3 size={18} /> },
  { path: '/boards', label: '板块概念', icon: <Layers size={18} /> },
  { path: '/watchlist', label: '自选', icon: <Star size={18} /> },
  { path: '/calendar', label: '财经日历', icon: <CalendarDays size={18} /> },
  { path: '/favorites', label: '收藏夹', icon: <Bookmark size={18} /> },
  { path: '/scanner', label: '扫描', icon: <TrendingUp size={18} /> },
  { path: '/eod-picker', label: '策略选股', icon: <TrendingUp size={18} /> },
  { path: '/pattern-backtest', label: '形态回测', icon: <History size={18} /> },
  { path: '/scheduler', label: '定时任务', icon: <Clock size={18} /> },
  { path: '/agent', label: 'AI Agent', icon: <Bot size={18} /> },
];

const DEFAULT_NAV_PATHS = DEFAULT_NAV_ITEMS.map((item) => item.path);

const bottomItems: NavItem[] = [
  { path: '/settings', label: '设置', icon: <Settings size={18} /> },
];

interface SidebarProps {
  collapsed?: boolean;
  /** 窄屏抽屉内点击导航后回调（用于关闭抽屉） */
  onNavigate?: () => void;
}

export function Sidebar({ collapsed = false, onNavigate }: SidebarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => peekWorkspaces());
  const [lastOpenedId, setLastOpenedId] = useState<string | null>(() => peekLastOpenedId());
  const onWorkspaceRoute =
    location.pathname === '/workspaces' ||
    location.pathname.startsWith('/workspaces/');
  const [wsOpen, setWsOpen] = useState(onWorkspaceRoute);
  const [navOrder, setNavOrder] = useState<string[]>(() => loadNavOrder(DEFAULT_NAV_PATHS));
  const [dragPath, setDragPath] = useState<string | null>(null);
  /** 拖动预览顺序；未拖动时为 null，避免无谓重排 */
  const [previewOrder, setPreviewOrder] = useState<string[] | null>(null);
  const [ghostMeta, setGhostMeta] = useState<{ w: number } | null>(null);
  const dragPathRef = useRef<string | null>(null);
  const navOrderRef = useRef(navOrder);
  const previewOrderRef = useRef<string[] | null>(null);
  const previewKeyRef = useRef('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const ghostOffsetRef = useRef({ x: 12, y: 14 });
  const listTopRef = useRef(0);
  const rowStepRef = useRef(40);
  const dragListenersRef = useRef<{
    move: (ev: PointerEvent) => void;
    up: (ev: PointerEvent) => void;
  } | null>(null);

  navOrderRef.current = navOrder;

  const navByPath = useMemo(() => {
    const map = new Map<string, NavItem>();
    DEFAULT_NAV_ITEMS.forEach((item) => map.set(item.path, item));
    return map;
  }, []);

  const displayOrder = previewOrder ?? navOrder;

  const orderedNavItems = useMemo(() => {
    return displayOrder
      .map((path) => navByPath.get(path))
      .filter((item): item is NavItem => Boolean(item));
  }, [displayOrder, navByPath]);

  const draggingItem = dragPath ? navByPath.get(dragPath) ?? null : null;

  useEffect(() => {
    return subscribeWorkspaces(() => {
      setWorkspaces(peekWorkspaces());
      setLastOpenedId(peekLastOpenedId());
    });
  }, []);

  useEffect(() => {
    if (onWorkspaceRoute) setWsOpen(true);
  }, [onWorkspaceRoute]);

  useEffect(() => {
    const reloadOrder = () => setNavOrder(loadNavOrder(DEFAULT_NAV_PATHS));
    window.addEventListener('meo:prefs-applied', reloadOrder);
    window.addEventListener('storage', reloadOrder);
    return () => {
      window.removeEventListener('meo:prefs-applied', reloadOrder);
      window.removeEventListener('storage', reloadOrder);
    };
  }, []);

  const updateGhostPosition = (clientX: number, clientY: number) => {
    const el = ghostRef.current;
    if (!el) return;
    const x = clientX - ghostOffsetRef.current.x;
    const y = clientY - ghostOffsetRef.current.y;
    el.style.transform = `translate(${x}px, ${y}px)`;
  };

  const applyPreviewFromY = useCallback((clientY: number) => {
    const from = dragPathRef.current;
    if (!from) return;
    const order = navOrderRef.current;
    const n = order.length;
    if (n === 0) return;
    const step = rowStepRef.current || 40;
    let toIdx = Math.floor((clientY - listTopRef.current) / step);
    toIdx = Math.max(0, Math.min(n - 1, toIdx));
    const next = order.filter((p) => p !== from);
    next.splice(toIdx, 0, from);
    const key = next.join('\0');
    if (key === previewKeyRef.current) return;
    previewKeyRef.current = key;
    previewOrderRef.current = next;
    setPreviewOrder(next);
  }, []);

  const detachDragListeners = useCallback(() => {
    const listeners = dragListenersRef.current;
    if (!listeners) return;
    window.removeEventListener('pointermove', listeners.move);
    window.removeEventListener('pointerup', listeners.up);
    window.removeEventListener('pointercancel', listeners.up);
    dragListenersRef.current = null;
  }, []);

  const finishPointerDrag = useCallback(() => {
    detachDragListeners();
    const next = previewOrderRef.current;
    const from = dragPathRef.current;
    if (from && next && next.join('\0') !== navOrderRef.current.join('\0')) {
      setNavOrder(next);
      saveNavOrder(next);
    }
    dragPathRef.current = null;
    previewOrderRef.current = null;
    previewKeyRef.current = '';
    setDragPath(null);
    setPreviewOrder(null);
    setGhostMeta(null);
  }, [detachDragListeners]);

  useEffect(() => () => detachDragListeners(), [detachDragListeners]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>, path: string) => {
    if (e.button !== 0 || collapsed) return;
    e.preventDefault();
    e.stopPropagation();
    const row = (e.currentTarget as HTMLElement).closest(
      `.${styles.navItem}`
    ) as HTMLElement | null;
    const listEl = listRef.current;
    const width = row?.getBoundingClientRect().width ?? 200;
    if (row) {
      const rect = row.getBoundingClientRect();
      ghostOffsetRef.current = {
        x: Math.min(28, Math.max(8, e.clientX - rect.left)),
        y: Math.min(rect.height - 4, Math.max(8, e.clientY - rect.top)),
      };
      rowStepRef.current = Math.max(32, rect.height + 4);
    }
    if (listEl) {
      listTopRef.current = listEl.getBoundingClientRect().top;
    }
    const initial = [...navOrderRef.current];
    dragPathRef.current = path;
    previewOrderRef.current = initial;
    previewKeyRef.current = initial.join('\0');
    setDragPath(path);
    setPreviewOrder(initial);
    setGhostMeta({ w: width });

    detachDragListeners();
    const onMove = (ev: PointerEvent) => {
      if (!dragPathRef.current) return;
      updateGhostPosition(ev.clientX, ev.clientY);
      applyPreviewFromY(ev.clientY);
    };
    const onUp = () => {
      finishPointerDrag();
    };
    dragListenersRef.current = { move: onMove, up: onUp };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    // 下一帧挂上幽灵后再定位，避免首帧闪到 (0,0)
    requestAnimationFrame(() => {
      updateGhostPosition(e.clientX, e.clientY);
    });
  };

  const isNavActive = (item: NavItem): boolean => {
    const poolPaths = [
      '/limit-up',
      '/limit-down',
      '/yesterday-limit-up',
      '/limit-up-broken',
      '/xgb-surge',
      '/continuous-limit-up',
      '/almost-limit-up',
      '/almost-limit-down',
      '/near-inflow',
      '/near-outflow',
      '/new-stock',
    ];
    if (item.path === '/') return location.pathname === '/';
    if (item.path === '/limit-up') {
      return poolPaths.some((p) => location.pathname === p || location.pathname.startsWith(p + '/'));
    }
    if (item.path === '/zt-history') {
      return location.pathname === '/zt-history' || location.pathname.startsWith('/zt-history/');
    }
    if (item.path === '/industrial-chain') {
      return (
        location.pathname === '/industrial-chain' ||
        location.pathname === '/chains' ||
        location.pathname.startsWith('/industrial-chain/')
      );
    }
    return location.pathname.startsWith(item.path);
  };

  const renderNavLink = (item: NavItem) => {
    if (item.external) {
      return (
        <a
          href={item.path}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.navLink}
          title={`${item.label}（新窗口）`}
          onClick={() => onNavigate?.()}
        >
          <span className={styles.icon}>{item.icon}</span>
          <span className={styles.label}>{item.label}</span>
          <ExternalLink size={12} className={styles.externalIcon} aria-hidden />
        </a>
      );
    }

    const active = isNavActive(item);
    return (
      <NavLink
        to={item.path}
        className={`${styles.navLink} ${active ? styles.active : ''}`}
        onClick={() => onNavigate?.()}
      >
        {active && <span className={styles.activeIndicator} />}
        <span className={styles.icon}>{item.icon}</span>
        <span className={styles.label}>{item.label}</span>
      </NavLink>
    );
  };

  const renderDraggableNavItem = (item: NavItem) => {
    const isPlaceholder = dragPath === item.path;
    if (isPlaceholder) {
      return (
        <div
          key={item.path}
          className={styles.navPlaceholder}
          data-nav-path={item.path}
          aria-hidden
        />
      );
    }
    return (
      <div key={item.path} className={styles.navItem} data-nav-path={item.path}>
        {!collapsed && (
          <button
            type="button"
            className={styles.dragHandle}
            title="拖动调整顺序"
            aria-label={`拖动调整「${item.label}」顺序`}
            onPointerDown={(e) => handlePointerDown(e, item.path)}
            onClick={(e) => e.preventDefault()}
          >
            <GripVertical size={14} aria-hidden />
          </button>
        )}
        {renderNavLink(item)}
      </div>
    );
  };

  const renderBottomItem = (item: NavItem) => {
    const active = isNavActive(item);
    return (
      <NavLink
        key={item.path}
        to={item.path}
        className={`${styles.navItem} ${styles.navLink} ${active ? styles.active : ''}`}
        onClick={() => onNavigate?.()}
      >
        {active && <span className={styles.activeIndicator} />}
        <span className={styles.icon}>{item.icon}</span>
        <span className={styles.label}>{item.label}</span>
      </NavLink>
    );
  };

  const openDefaultWorkspace = () => {
    const id = lastOpenedId ?? workspaces[0]?.id;
    if (id) navigate(`/workspaces/${id}`);
    else navigate('/workspaces');
    onNavigate?.();
  };

  return (
    <aside
      className={`${styles.sidebar}${collapsed ? ` ${styles.collapsed}` : ''}`}
      data-app-chrome="sidebar"
      aria-hidden={collapsed}
    >
      <div className={styles.logo}>
        <Logo size={36} />
        <span className={styles.logoText}>Meo投研</span>
      </div>

      <nav className={`${styles.nav}${dragPath ? ` ${styles.navDragging}` : ''}`}>
        <div className={styles.navGroup} ref={listRef}>
          {orderedNavItems.map(renderDraggableNavItem)}

          <div className={styles.wsSection}>
            <button
              type="button"
              className={`${styles.navItem} ${styles.navLink} ${styles.wsToggle} ${
                onWorkspaceRoute ? styles.active : ''
              }`}
              aria-expanded={wsOpen}
              onClick={() => {
                if (collapsed) {
                  openDefaultWorkspace();
                  return;
                }
                setWsOpen((v) => !v);
              }}
              onDoubleClick={openDefaultWorkspace}
              title="自定义版面"
            >
              {onWorkspaceRoute && <span className={styles.activeIndicator} />}
              <span className={styles.icon}>
                <PanelsTopLeft size={18} />
              </span>
              <span className={styles.label}>自定义版面</span>
              <ChevronDown
                size={14}
                className={`${styles.chevron} ${wsOpen ? styles.chevronOpen : ''}`}
                aria-hidden
              />
            </button>

            {wsOpen && !collapsed && (
              <div className={styles.wsList} role="group" aria-label="版面列表">
                {workspaces.map((ws) => {
                  const active = location.pathname === `/workspaces/${ws.id}`;
                  return (
                    <NavLink
                      key={ws.id}
                      to={`/workspaces/${ws.id}`}
                      className={`${styles.wsItem} ${active ? styles.wsItemActive : ''}`}
                      title={ws.name}
                      onClick={() => onNavigate?.()}
                    >
                      <span className={styles.wsItemLabel}>{ws.name}</span>
                    </NavLink>
                  );
                })}
                <button
                  type="button"
                  className={styles.wsAction}
                  onClick={() => {
                    const ws = createWorkspaceStandalone();
                    navigate(`/workspaces/${ws.id}`);
                    onNavigate?.();
                  }}
                >
                  <Plus size={13} aria-hidden />
                  新建版面
                </button>
                <button
                  type="button"
                  className={styles.wsAction}
                  onClick={() => {
                    navigate('/workspaces');
                    onNavigate?.();
                  }}
                >
                  <Wrench size={13} aria-hidden />
                  管理版面
                </button>
              </div>
            )}
          </div>
        </div>

        <div className={styles.navGroup}>{bottomItems.map(renderBottomItem)}</div>
      </nav>

      {draggingItem &&
        ghostMeta &&
        createPortal(
          <div
            ref={ghostRef}
            className={styles.dragGhost}
            style={{ width: ghostMeta.w }}
          >
            <span className={styles.dragHandle} aria-hidden>
              <GripVertical size={14} />
            </span>
            <span className={styles.navLink}>
              <span className={styles.icon}>{draggingItem.icon}</span>
              <span className={styles.label}>{draggingItem.label}</span>
              {draggingItem.external ? (
                <ExternalLink size={12} className={styles.externalIcon} aria-hidden />
              ) : null}
            </span>
          </div>,
          document.body
        )}
    </aside>
  );
}
