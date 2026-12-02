/**
 * 行情页同源：概念标签列 + 涨跌停原因列
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { StockConceptItem } from '@/services/sdk';
import type { LimitReasonInfo } from '@/services/limitReasonCache';
import styles from './ConceptLimitCells.module.css';

export function pureAshareCode(raw: unknown): string {
  const s = String(raw ?? '').trim();
  const m = s.match(/(\d{6})/);
  return m ? m[1] : s.replace(/^(sh|sz|bj)/i, '').replace(/\.(SS|SZ|BJ)$/i, '');
}

function conceptSourceClass(sources: string[] | undefined): string {
  const set = new Set((sources || []).map((s) => String(s).toLowerCase()));
  const hasEm = set.has('eastmoney');
  const hasThs = set.has('ths');
  if (hasEm && hasThs) return styles.conceptTagBoth;
  if (hasThs) return styles.conceptTagThs;
  return styles.conceptTagEm;
}

function conceptSourceLabel(sources: string[] | undefined): string {
  const set = new Set((sources || []).map((s) => String(s).toLowerCase()));
  const parts: string[] = [];
  if (set.has('eastmoney')) parts.push('东财');
  if (set.has('ths')) parts.push('同花顺');
  return parts.length ? parts.join('+') : '未知来源';
}

/** 概念标签：单行展示，放不下时省略号弹出剩余；颜色区分来源 */
export function ConceptTagsCell({
  items,
  activeFilters,
  onTagClick,
}: {
  items: StockConceptItem[];
  activeFilters: string[];
  onTagClick: (name: string, e: ReactMouseEvent) => void;
}) {
  const cellRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState(items.length);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });

  const tagClass = useCallback(
    (item: StockConceptItem) =>
      `${styles.conceptTag} ${conceptSourceClass(item.sources)}${
        activeFilters.includes(item.name) ? ` ${styles.conceptTagActive}` : ''
      }`,
    [activeFilters]
  );

  const updateVisible = useCallback(() => {
    const cell = cellRef.current;
    const measure = measureRef.current;
    if (!cell || !measure || items.length === 0) {
      setVisibleCount(items.length);
      return;
    }
    const avail = cell.clientWidth;
    if (avail <= 0) {
      setVisibleCount(items.length);
      return;
    }
    const kids = Array.from(measure.children) as HTMLElement[];
    const gap = 4;
    const moreW = 28;
    let used = 0;
    let count = 0;
    for (let i = 0; i < kids.length; i++) {
      const w = kids[i].offsetWidth;
      const isLast = i === kids.length - 1;
      const budget = isLast ? avail : avail - moreW - gap;
      const next = used + (count > 0 ? gap : 0) + w;
      if (next <= budget) {
        used = next;
        count += 1;
      } else {
        break;
      }
    }
    if (count >= items.length) {
      setVisibleCount(items.length);
      return;
    }
    setVisibleCount(count);
  }, [items]);

  useLayoutEffect(() => {
    updateVisible();
  }, [updateVisible, items, activeFilters]);

  useEffect(() => {
    const cell = cellRef.current;
    if (!cell || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateVisible());
    ro.observe(cell);
    return () => ro.disconnect();
  }, [updateVisible]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t)) return;
      if (moreBtnRef.current?.contains(t)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const openMenu = (e: ReactMouseEvent) => {
    e.stopPropagation();
    const btn = moreBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = 260;
    const maxH = Math.min(280, window.innerHeight - 16);
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - width - 8)
    );
    let top = rect.bottom + 4;
    if (top + maxH > window.innerHeight - 8) {
      top = Math.max(8, rect.top - maxH - 4);
    }
    setMenuPos({ top, left });
    setMenuOpen((v) => !v);
  };

  if (!items.length) return <>--</>;

  const visible = items.slice(0, visibleCount);
  const restCount = Math.max(0, items.length - visibleCount);
  const showMore = restCount > 0;

  return (
    <>
      <span className={styles.conceptCell} ref={cellRef}>
        <span className={styles.conceptMeasure} ref={measureRef} aria-hidden>
          {items.map((item) => (
            <span
              key={item.name}
              className={`${styles.conceptTag} ${conceptSourceClass(item.sources)}`}
            >
              {item.name}
            </span>
          ))}
        </span>
        <span className={styles.conceptRow}>
          {visible.map((item) => (
            <button
              key={item.name}
              type="button"
              className={tagClass(item)}
              title={`${item.name} · ${conceptSourceLabel(item.sources)}`}
              onClick={(e) => onTagClick(item.name, e)}
            >
              {item.name}
            </button>
          ))}
          {showMore && (
            <button
              type="button"
              ref={moreBtnRef}
              className={styles.conceptMoreBtn}
              title={`还有 ${restCount} 个概念`}
              aria-label={`还有 ${restCount} 个概念`}
              aria-expanded={menuOpen}
              onClick={openMenu}
            >
              …
            </button>
          )}
        </span>
      </span>
      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            className={styles.conceptOverflowMenu}
            style={{ top: menuPos.top, left: menuPos.left }}
            role="menu"
            aria-label="更多概念"
          >
            <div className={styles.conceptOverflowTitle}>
              概念（{items.length}）
              {activeFilters.length > 0 ? ` · 已选 ${activeFilters.length}` : ''}
              <span className={styles.conceptLegend}>
                <i className={styles.conceptTagEm} />
                东财
                <i className={styles.conceptTagThs} />
                同花顺
                <i className={styles.conceptTagBoth} />
                双源
              </span>
            </div>
            <div className={styles.conceptOverflowList}>
              {items.map((item) => {
                const selected = activeFilters.includes(item.name);
                return (
                  <button
                    key={item.name}
                    type="button"
                    role="menuitem"
                    className={`${tagClass(item)}`}
                    title={`${item.name} · ${conceptSourceLabel(item.sources)}`}
                    aria-pressed={selected}
                    onClick={(e) => {
                      onTagClick(item.name, e);
                      setMenuOpen(false);
                    }}
                  >
                    {item.name}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

/** 涨跌停原因：主题标签 + 驱动理由 + 个股原因 */
export function LimitReasonCell({
  info,
  activeTheme,
  onThemeClick,
}: {
  info: LimitReasonInfo | null | undefined;
  activeTheme: string | null;
  onThemeClick: (theme: string, e: ReactMouseEvent) => void;
}) {
  if (!info || (!info.theme && !info.drive && !info.reason)) {
    return <span className={styles.limitReasonEmpty}>--</span>;
  }
  const themeActive = Boolean(info.theme && activeTheme === info.theme);
  return (
    <span className={styles.limitReasonCell}>
      {info.theme ? (
        <button
          type="button"
          className={`${styles.limitThemeTag} ${
            info.side === 'up' ? styles.limitThemeUp : styles.limitThemeDown
          }${themeActive ? ` ${styles.limitThemeActive}` : ''}`}
          title={`按涨跌停主题过滤：${info.theme}`}
          onClick={(e) => onThemeClick(info.theme, e)}
        >
          {info.theme}
        </button>
      ) : null}
      {info.drive ? (
        <span className={styles.limitDrive} title={info.drive}>
          {info.drive}
        </span>
      ) : null}
      {info.reason ? (
        <span className={styles.limitStockReason} title={info.reason}>
          {info.reason}
        </span>
      ) : null}
    </span>
  );
}

export { styles as conceptLimitStyles };
