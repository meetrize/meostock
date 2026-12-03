/**
 * 个股涨跌停历史（侧栏紧凑列表）
 */

import type { ZtStockHistoryItem } from '@/services/sdk';
import { formatPercent } from '@/utils/format';
import styles from './ZtHistoryPanel.module.css';

const DISPLAY_LIMIT = 12;

function formatTradeDate(ymd: string | null | undefined): string {
  const s = String(ymd || '').replace(/\D/g, '');
  if (s.length !== 8) return ymd || '--';
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

function poolLabel(pool: string | null | undefined): string {
  if (pool === 'limit_down') return '跌停';
  if (pool === 'limit_up') return '涨停';
  return pool || '--';
}

function boardLabel(item: ZtStockHistoryItem): string {
  if (item.pool === 'limit_down' && item.limit_down_days != null) {
    return `跌${item.limit_down_days}`;
  }
  if (item.limit_up_days != null) {
    return `${item.limit_up_days}板`;
  }
  if (item.limit_down_days != null) {
    return `跌${item.limit_down_days}`;
  }
  return '';
}

export function ZtHistoryPanel({
  items,
  total,
  liveToday = false,
  symbol,
  code,
  loading = false,
  error = null,
}: {
  items: ZtStockHistoryItem[];
  total: number;
  liveToday?: boolean;
  /** 打开独立 K 线用的带前缀代码 */
  symbol?: string;
  code: string;
  loading?: boolean;
  error?: string | null;
}) {
  const klineHref = `/?symbol=${encodeURIComponent(symbol || code)}&period=1d`;
  const visible = items.slice(0, DISPLAY_LIMIT);

  if (loading) {
    return <div className={styles.empty}>加载涨跌停历史…</div>;
  }

  if (error && total === 0) {
    return <div className={styles.empty}>{error}</div>;
  }

  if (total === 0) {
    return <div className={styles.empty}>暂无涨跌停历史</div>;
  }

  return (
    <div className={styles.panel}>
      <div className={styles.meta}>
        <span>
          共 {total} 次
          {liveToday ? ' · 含今日实时' : ''}
        </span>
        <a className={styles.klineLink} href={klineHref} target="_blank" rel="noopener noreferrer">
          K线侧栏
        </a>
      </div>
      <div className={styles.list}>
        {visible.map((item, index) => {
          const pool = String(item.pool || '');
          const board = boardLabel(item);
          const reason = String(item.stock_reason || item.plate_name || '').trim();
          return (
            <div key={`${item.trade_date}-${pool}-${index}`} className={styles.row}>
              <div className={styles.rowMain}>
                <span className={styles.date}>{formatTradeDate(item.trade_date)}</span>
                <span
                  className={`${styles.pool} ${
                    pool === 'limit_down' ? styles.poolDown : styles.poolUp
                  }`}
                >
                  {poolLabel(pool)}
                </span>
                {board ? <span className={styles.board}>{board}</span> : null}
                <span
                  className={`${styles.pct} ${
                    (item.change_percent ?? 0) >= 0 ? 'text-rise' : 'text-fall'
                  }`}
                >
                  {formatPercent(item.change_percent)}
                </span>
              </div>
              {reason ? <div className={styles.reason}>{reason}</div> : null}
            </div>
          );
        })}
      </div>
      {total > DISPLAY_LIMIT ? (
        <div className={styles.more}>仅展示最近 {DISPLAY_LIMIT} 条</div>
      ) : null}
    </div>
  );
}
