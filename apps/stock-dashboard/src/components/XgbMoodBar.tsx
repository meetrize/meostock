/**
 * 选股宝情绪条：涨跌家数 / 涨停跌停 / 炸板率 / 温度
 * 模块暂停时展示停用状态，可一键开启。
 */

import { useCallback, useEffect, useState } from 'react';
import {
  getXgbMarketIndicator,
  getXuangubaoStatus,
  setXuangubaoStatus,
  type XgbMarketIndicatorPoint,
} from '@/services/sdk';
import styles from './XgbMoodBar.module.css';

function fmtRatio(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(Number(v))) return '--';
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function fmtTemp(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(Number(v))) return '--';
  return Number(v).toFixed(1);
}

type Props = {
  /** 为 false 时（如涨停驱动/题材前瞻页）不展示「选股宝已暂停」条 */
  showPaused?: boolean;
};

export function XgbMoodBar({ showPaused = true }: Props) {
  const [point, setPoint] = useState<XgbMarketIndicatorPoint | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const refreshStatus = useCallback(async () => {
    try {
      const st = await getXuangubaoStatus();
      setEnabled(st.enabled);
      setNote(st.note || st.message || '');
      return st.enabled;
    } catch {
      setEnabled(null);
      return null;
    }
  }, []);

  const loadIndicator = useCallback(async () => {
    try {
      const points = await getXgbMarketIndicator({ force: true });
      const last = points.length ? points[points.length - 1] : null;
      setPoint(last);
    } catch {
      setPoint(null);
    }
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;

    const tick = async () => {
      const on = await refreshStatus();
      if (cancelled) return;
      if (on) {
        await loadIndicator();
        if (!cancelled) {
          timer = window.setTimeout(() => void tick(), 30000);
        }
      } else {
        setPoint(null);
      }
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [refreshStatus, loadIndicator]);

  const enableModule = async () => {
    setBusy(true);
    try {
      const st = await setXuangubaoStatus({ enabled: true });
      setEnabled(true);
      setNote(st.note || st.message || '');
      await loadIndicator();
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  };

  if (enabled === false) {
    if (!showPaused) return null;
    return (
      <div className={`${styles.bar} ${styles.paused}`} aria-label="选股宝已暂停">
        <span className={styles.label}>选股宝已暂停</span>
        <span className={styles.pausedNote}>
          {note || '已停止对外请求与相关定时任务'}
        </span>
        <button
          type="button"
          className={styles.enableBtn}
          disabled={busy}
          onClick={() => void enableModule()}
        >
          {busy ? '开启中…' : '手动开启'}
        </button>
      </div>
    );
  }

  if (!point) return null;

  return (
    <div className={styles.bar} aria-label="选股宝盘中情绪">
      <span className={styles.label}>情绪</span>
      <span>
        涨<span className="text-rise">{point.rise_count ?? '--'}</span>/跌
        <span className="text-fall">{point.fall_count ?? '--'}</span>
      </span>
      <span>
        板<span className="text-rise">{point.limit_up_count ?? '--'}</span>/跌停
        <span className="text-fall">{point.limit_down_count ?? '--'}</span>
      </span>
      <span>炸板 {point.limit_up_broken_count ?? '--'}</span>
      <span>炸板率 {fmtRatio(point.limit_up_broken_ratio)}</span>
      <span>温度 {fmtTemp(point.market_temperature)}</span>
    </div>
  );
}
