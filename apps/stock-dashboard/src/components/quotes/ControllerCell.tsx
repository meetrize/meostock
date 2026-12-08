/**
 * 行情页：最终实控人列（分号拆分可点过滤 + hover 详情 + Google 搜索）
 */

import {
  useCallback,
  useEffect,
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
};

function openGoogleSearch(person: string, companyName: string) {
  const q = [person, companyName].map((s) => s.trim()).filter(Boolean).join(' ');
  if (!q) return;
  window.open(
    `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    '_blank',
    'noopener,noreferrer'
  );
}

function DetailRows({
  person,
  info,
  groupPersons,
}: {
  person: string;
  info: UltimateControllerInfo;
  groupPersons: string[];
}) {
  const typeLabel = (info.type_labels || []).filter(Boolean).join(' / ');
  // 上游/库只有整组一条控股比例，多人同属一致行动/家族控制时无法拆到个人
  const multi = groupPersons.length > 1;
  const ratioLabel = multi ? '控股比例（合计）' : '控股比例';
  const rows: Array<{ label: string; value: string }> = [
    { label: '实控人', value: person },
    ...(multi
      ? [{ label: '共同实控人', value: groupPersons.join('、') }]
      : []),
    { label: ratioLabel, value: String(info.benefit_ratio || '').trim() },
    { label: '类型', value: typeLabel },
    { label: '控制方式', value: String(info.control_type_label || '').trim() },
    {
      label: '直接控制人',
      value: String(info.direct_controller_name || '').trim(),
    },
    { label: '报告期', value: String(info.report_date || '').trim() },
  ].filter((r) => r.value);

  if (!rows.length) {
    return <div className={styles.empty}>暂无详情</div>;
  }

  return (
    <dl className={styles.dl}>
      {rows.map((r) => (
        <div key={r.label} className={styles.row}>
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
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

  const showPanel = (person: string, el: HTMLElement) => {
    clearHideTimer();
    const rect = el.getBoundingClientRect();
    const width = 280;
    const approxH = 220;
    let left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - width - 8)
    );
    let top = rect.bottom + 6;
    if (top + approxH > window.innerHeight - 8) {
      top = Math.max(8, rect.top - approxH - 6);
    }
    setHover({ person, top, left });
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
            <DetailRows person={hover.person} info={info} groupPersons={persons} />
          </div>,
          document.body
        )}
    </>
  );
}
