/**
 * 涨停相关页顶部标签 + 更多池
 */

import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import styles from './XgbPoolTabs.module.css';

const TABS = [
  { to: '/limit-up', label: '当前涨停' },
  { to: '/limit-down', label: '当前跌停' },
  { to: '/yesterday-limit-up', label: '昨天涨停' },
  { to: '/limit-up-broken', label: '炸板' },
  { to: '/xgb-surge', label: '盘中异动' },
  { to: '/zt-history', label: '涨跌停历史' },
  { to: '/fupan', label: '复盘' },
] as const;

export const MORE_POOLS = [
  { to: '/continuous-limit-up', label: '连板', pool: 'continuous_limit_up' },
  { to: '/almost-limit-up', label: '接近涨停', pool: 'almost_limit_up' },
  { to: '/almost-limit-down', label: '接近跌停', pool: 'almost_limit_down' },
  { to: '/near-inflow', label: '资金流入', pool: 'near_amount_inflow' },
  { to: '/near-outflow', label: '资金流出', pool: 'near_amount_outflow' },
  { to: '/new-stock', label: '新股', pool: 'new_stock' },
] as const;

const MORE_PATHS = new Set(MORE_POOLS.map((p) => p.to));

export function XgbPoolTabs() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const moreActive = MORE_PATHS.has(pathname as (typeof MORE_POOLS)[number]['to']);
  const moreCurrent =
    MORE_POOLS.find((p) => p.to === pathname)?.label || '更多池';

  return (
    <div className={styles.tabs}>
      {TABS.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end
          className={({ isActive }) =>
            `${styles.tab}${isActive ? ` ${styles.tabActive}` : ''}`
          }
        >
          {tab.label}
        </NavLink>
      ))}
      <label className={`${styles.moreWrap}${moreActive ? ` ${styles.tabActive}` : ''}`}>
        <span className={styles.moreLabel}>{moreCurrent}</span>
        <select
          className={styles.moreSelect}
          value={moreActive ? pathname : ''}
          onChange={(e) => {
            const v = e.target.value;
            if (v) navigate(v);
          }}
          aria-label="更多选股宝股池"
        >
          <option value="" disabled>
            更多池…
          </option>
          {MORE_POOLS.map((p) => (
            <option key={p.to} value={p.to}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
