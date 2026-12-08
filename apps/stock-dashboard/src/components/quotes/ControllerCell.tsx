/**
 * 行情页：最终实控人列（分号拆分可点过滤 + hover 详情 + Google 搜索）
 * 列内只展示最终实控人；浮层内直接控制人也可点过滤（命中实控人或直接控制人）。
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
import { Search } from 'lucide-react';
import {
  splitUltimateControllerPersons,
  type UltimateControllerInfo,
} from '@/services/sdk';
import styles from './ControllerCell.module.css';

type HoverState = {
  person: string;
  top: number;
  left: number;
  anchorTop: number;
  anchorBottom: number;
  anchorLeft: number;
};

function clampPanelPos(
  left: number,
  top: number,
  width: number,
  height: number,
  anchorTop: number,
  anchorBottom: number
) {
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  const nextLeft = Math.min(Math.max(8, left), maxLeft);
  let nextTop = top;
  if (nextTop + height > window.innerHeight - 8) {
    nextTop = Math.max(8, anchorTop - height - 6);
  }
  if (nextTop < 8) {
    nextTop = Math.min(anchorBottom + 6, Math.max(8, window.innerHeight - height - 8));
  }
  return { left: nextLeft, top: nextTop };
}

function openGoogleSearch(person: string, companyName: string) {
  const q = [person, companyName].map((s) => s.trim()).filter(Boolean).join(' ');
  if (!q) return;
  window.open(
    `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    '_blank',
    'noopener,noreferrer'
  );
}

function PersonTagList({
  persons,
  companyName,
  activeFilter,
  hoverPerson,
  onPersonClick,
}: {
  persons: string[];
  companyName: string;
  activeFilter: string | null;
  hoverPerson?: string | null;
  onPersonClick: (person: string, e: ReactMouseEvent) => void;
}) {
  if (!persons.length) return <span className={styles.emptyDash}>--</span>;
  return (
    <span className={styles.tagList}>
      {persons.map((person, idx) => {
        const active = Boolean(activeFilter && activeFilter === person);
        const hovered = Boolean(hoverPerson && hoverPerson === person);
        return (
          <span key={`${person}-${idx}`} className={styles.panelTagWrap}>
            <button
              type="button"
              className={`${styles.panelTag}${active ? ` ${styles.personActive}` : ''}${
                hovered && !active ? ` ${styles.panelTagHover}` : ''
              }`}
              title={`按控制人过滤：${person}`}
              aria-pressed={active}
              onClick={(e) => {
                e.stopPropagation();
                onPersonClick(person, e);
              }}
            >
              {person}
            </button>
            <button
              type="button"
              className={styles.tagSearchBtn}
              title={`Google 搜索：${person} ${companyName}`.trim()}
              aria-label={`搜索 ${person}`}
              onClick={(e) => {
                e.stopPropagation();
                openGoogleSearch(person, companyName);
              }}
            >
              <Search size={11} strokeWidth={2.25} />
            </button>
          </span>
        );
      })}
    </span>
  );
}

function DetailRows({
  person,
  info,
  groupPersons,
  companyName,
  activeFilter,
  onPersonClick,
}: {
  person: string;
  info: UltimateControllerInfo;
  groupPersons: string[];
  companyName: string;
  activeFilter: string | null;
  onPersonClick: (person: string, e: ReactMouseEvent) => void;
}) {
  const typeLabel = (info.type_labels || []).filter(Boolean).join(' / ');
  const directPersons = splitUltimateControllerPersons(info.direct_controller_name);
  const multi = groupPersons.length > 1;
  const ratioLabel = multi ? '控股比例（合计）' : '控股比例';
  const ratio = String(info.benefit_ratio || '').trim();
  const controlType = String(info.control_type_label || '').trim();
  const reportDate = String(info.report_date || '').trim();

  return (
    <dl className={styles.dl}>
      <div className={styles.row}>
        <dt>实控人</dt>
        <dd>
          <PersonTagList
            persons={groupPersons}
            companyName={companyName}
            activeFilter={activeFilter}
            hoverPerson={person}
            onPersonClick={onPersonClick}
          />
        </dd>
      </div>
      {ratio ? (
        <div className={styles.row}>
          <dt>{ratioLabel}</dt>
          <dd>{ratio}</dd>
        </div>
      ) : null}
      {typeLabel ? (
        <div className={styles.row}>
          <dt>类型</dt>
          <dd>{typeLabel}</dd>
        </div>
      ) : null}
      {controlType ? (
        <div className={styles.row}>
          <dt>控制方式</dt>
          <dd>{controlType}</dd>
        </div>
      ) : null}
      {directPersons.length > 0 ? (
        <div className={styles.row}>
          <dt>直接控制人</dt>
          <dd>
            <PersonTagList
              persons={directPersons}
              companyName={companyName}
              activeFilter={activeFilter}
              onPersonClick={onPersonClick}
            />
          </dd>
        </div>
      ) : null}
      {reportDate ? (
        <div className={styles.row}>
          <dt>报告期</dt>
          <dd>{reportDate}</dd>
        </div>
      ) : null}
      {multi ? (
        <p className={styles.note}>
          数据源按整组披露一条控股比例，未提供各实控人分拆持股。
        </p>
      ) : null}
    </dl>
  );
}

export function ControllerCell({
  info,
  companyName,
  activeFilter,
  onPersonClick,
}: {
  info: UltimateControllerInfo | null | undefined;
  companyName: string;
  activeFilter: string | null;
  onPersonClick: (person: string, e: ReactMouseEvent) => void;
}) {
  const persons = splitUltimateControllerPersons(info?.name);
  const [hover, setHover] = useState<HoverState | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current != null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      setHover(null);
      hideTimerRef.current = null;
    }, 120);
  }, [clearHideTimer]);

  useEffect(() => () => clearHideTimer(), [clearHideTimer]);

  // 面板按内容加宽后，用实测尺寸再夹到视口内
  useLayoutEffect(() => {
    if (!hover) return;
    const panel = panelRef.current;
    if (!panel) return;
    const width = panel.offsetWidth || 300;
    const height = panel.offsetHeight || 260;
    const next = clampPanelPos(
      hover.anchorLeft,
      hover.anchorBottom + 6,
      width,
      height,
      hover.anchorTop,
      hover.anchorBottom
    );
    if (next.left !== hover.left || next.top !== hover.top) {
      setHover((prev) => (prev ? { ...prev, ...next } : prev));
    }
  }, [hover]);

  const showPanel = (person: string, el: HTMLElement) => {
    clearHideTimer();
    const rect = el.getBoundingClientRect();
    const pos = clampPanelPos(
      rect.left,
      rect.bottom + 6,
      360,
      280,
      rect.top,
      rect.bottom
    );
    setHover({
      person,
      top: pos.top,
      left: pos.left,
      anchorTop: rect.top,
      anchorBottom: rect.bottom,
      anchorLeft: rect.left,
    });
  };

  if (!persons.length) {
    return <span className={styles.emptyDash}>--</span>;
  }

  return (
    <>
      <span className={styles.cell}>
        {persons.map((person, idx) => {
          const active = Boolean(activeFilter && activeFilter === person);
          return (
            <span key={`${person}-${idx}`} className={styles.chipWrap}>
              <button
                type="button"
                className={`${styles.personBtn}${active ? ` ${styles.personActive}` : ''}`}
                title={`按实控人过滤：${person}`}
                aria-pressed={active}
                onClick={(e) => onPersonClick(person, e)}
                onMouseEnter={(e) => showPanel(person, e.currentTarget)}
                onMouseLeave={scheduleHide}
              >
                {person}
              </button>
            </span>
          );
        })}
      </span>
      {hover &&
        info &&
        createPortal(
          <div
            ref={panelRef}
            className={styles.panel}
            style={{ top: hover.top, left: hover.left }}
            onMouseEnter={clearHideTimer}
            onMouseLeave={scheduleHide}
            role="tooltip"
          >
            <div className={styles.panelHead}>
              <span className={styles.panelTitle}>实控人详情</span>
              <button
                type="button"
                className={styles.panelSearch}
                title={`Google 搜索：${hover.person} ${companyName}`.trim()}
                onClick={(e) => {
                  e.stopPropagation();
                  openGoogleSearch(hover.person, companyName);
                }}
              >
                <Search size={12} strokeWidth={2.25} />
                搜索
              </button>
            </div>
            <DetailRows
              person={hover.person}
              info={info}
              groupPersons={persons}
              companyName={companyName}
              activeFilter={activeFilter}
              onPersonClick={onPersonClick}
            />
          </div>,
          document.body
        )}
    </>
  );
}
