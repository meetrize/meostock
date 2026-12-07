/**
 * 选股宝情绪条：涨跌家数 / 涨停跌停 / 炸板率 / 温度
 */

import { useCallback, useEffect, useState } from 'react';
import { getXgbMarketIndicator, type XgbMarketIndicatorPoint } from '@/services/sdk';
import styles from './XgbMoodBar.module.css';

function fmtRatio(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(Number(v))) return '--';
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function fmtTemp(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(Number(v))) return '--';
  return Number(v).toFixed(1);
}

export function XgbMoodBar() {
  const [point, setPoint] = useState<XgbMarketIndicatorPoint | null>(null);
  const [hidden, setHidden] = useState(false);

  const load = useCallback(async () => {
    try {
      const points = await getXgbMarketIndicator({ force: true });
      const last = points.length ? points[points.length - 1] : null;
      setPoint(last);
      setHidden(!last);
    } catch {
      setHidden(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 30000);
    return () => window.clearInterval(t);
  }, [load]);

  if (hidden || !point) return null;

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
