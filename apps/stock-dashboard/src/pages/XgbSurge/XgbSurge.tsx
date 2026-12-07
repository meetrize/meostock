/**
 * 选股宝盘中异动：题材催化 + 异动个股
 */

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { XgbMoodBar } from '@/components/XgbMoodBar';
import { XgbPoolTabs } from '@/components/XgbPoolTabs';
import {
  getXgbSurgePlates,
  getXgbSurgeStocks,
  type XgbSurgePlate,
  type XgbSurgeStock,
} from '@/services/sdk';
import { formatPercent, getChangeColorClass } from '@/utils/format';
import styles from './XgbSurge.module.css';

function klineCode(stock: XgbSurgeStock): string {
  const c = (stock.code || '').replace(/\D/g, '');
  if (c) return c;
  return (stock.symbol || '').split('.')[0] || '';
}

export function XgbSurge() {
  const navigate = useNavigate();
  const [plates, setPlates] = useState<XgbSurgePlate[]>([]);
  const [stocks, setStocks] = useState<XgbSurgeStock[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activePlate, setActivePlate] = useState('');

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError('');
    try {
      const [p, s] = await Promise.all([
        getXgbSurgePlates({ force }),
        getXgbSurgeStocks({ force }),
      ]);
      setPlates(p);
      setStocks(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shownStocks = activePlate
    ? stocks.filter((st) => st.plates.some((p) => p.id === activePlate))
    : stocks;

  return (
    <div className={styles.page}>
      <XgbPoolTabs />
      <XgbMoodBar />
      <div className={styles.toolbar}>
        <span className={styles.meta}>
          题材 {plates.length} · 个股 {stocks.length}
          {activePlate ? ' · 已筛选' : ''}
        </span>
        <button type="button" className={styles.refresh} onClick={() => void load(true)}>
          刷新
        </button>
      </div>
      {error ? <div className={styles.err}>{error}</div> : null}
      {loading && !plates.length && !stocks.length ? (
        <div className={styles.empty}>加载中…</div>
      ) : (
        <div className={styles.grid}>
          <section className={styles.col}>
            <h3>题材催化</h3>
            <ul className={styles.plateList}>
              {plates.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className={`${styles.plateBtn} ${activePlate === p.id ? styles.plateBtnOn : ''}`}
                    onClick={() => setActivePlate((cur) => (cur === p.id ? '' : p.id))}
                  >
                    <span className={styles.plateName}>{p.name || p.id}</span>
                    <span className={styles.plateDesc}>{p.description || '—'}</span>
                  </button>
                  <button
                    type="button"
                    className={styles.openPlate}
                    onClick={() => navigate(`/plate/${p.id}`)}
                  >
                    详情
                  </button>
                </li>
              ))}
              {!plates.length ? <li className={styles.empty}>暂无题材催化</li> : null}
            </ul>
          </section>
          <section className={styles.col}>
            <h3>异动个股</h3>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>代码</th>
                  <th className={styles.num}>涨幅</th>
                  <th>题材</th>
                  <th>简述</th>
                </tr>
              </thead>
              <tbody>
                {shownStocks.map((st) => (
                  <tr
                    key={st.symbol || st.code}
                    onClick={() => {
                      const code = klineCode(st);
                      if (code) navigate(`/s/${code}`);
                    }}
                  >
                    <td>
                      {st.name || st.code}
                      {st.upLimit ? <span className={styles.tag}>涨停</span> : null}
                    </td>
                    <td className={styles.code}>{st.code}</td>
                    <td className={`${styles.num} ${getChangeColorClass(st.changePercent)}`}>
                      {formatPercent(st.changePercent)}
                    </td>
                    <td>
                      {(st.plates || []).map((p) => p.name).filter(Boolean).join('、') || '—'}
                    </td>
                    <td className={styles.desc} title={st.description || ''}>
                      {st.description || '—'}
                    </td>
                  </tr>
                ))}
                {!shownStocks.length ? (
                  <tr>
                    <td colSpan={5} className={styles.empty}>
                      {loading ? '加载中…' : '暂无异动个股'}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </div>
  );
}
