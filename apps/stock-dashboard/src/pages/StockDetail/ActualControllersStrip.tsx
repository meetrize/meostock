/**
 * 个股 Hero：上市公司全称 + 实际控制人（紧凑）
 */

import { useEffect, useMemo, useState } from 'react';
import {
  getActualControllersByCode,
  type ActualControllerItem,
  type ActualControllersResult,
} from '@/services/sdk';
import styles from './ActualControllersStrip.module.css';

function dedupeControllers(items: ActualControllerItem[]): ActualControllerItem[] {
  const seen = new Set<string>();
  const out: ActualControllerItem[] = [];
  for (const item of items) {
    const key = `${item.controller_id || ''}|${item.controller_name || ''}|${item.benefit_ratio || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function riskLevelClass(level: string | null | undefined): string {
  const v = String(level || '').toLowerCase();
  if (v === 'red') return styles.riskRed;
  if (v === 'yellow' || v === 'orange') return styles.riskYellow;
  if (v === 'green') return styles.riskGreen;
  return '';
}

export function ActualControllersStrip({ code }: { code: string }) {
  const [data, setData] = useState<ActualControllersResult | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!code) {
      setData(null);
      return;
    }
    setLoading(true);
    void getActualControllersByCode(code)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setData({
            ok: false,
            items: [],
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  const companyName =
    data?.profile?.company_name || data?.company_name || '';
  const controllers = useMemo(
    () => dedupeControllers(data?.items || []).slice(0, 4),
    [data?.items]
  );

  if (loading && !data) {
    return (
      <div className={styles.strip}>
        <div className={styles.muted}>加载上市公司与实控人…</div>
      </div>
    );
  }

  if (!companyName && !controllers.length) {
    if (data && !data.ok) {
      return (
        <div className={styles.strip}>
          <div className={styles.muted}>实控人暂不可用</div>
        </div>
      );
    }
    return null;
  }

  return (
    <div className={styles.strip}>
      {companyName ? (
        <div className={styles.companyRow} title={companyName}>
          <span className={styles.label}>上市公司</span>
          <span className={styles.companyName}>{companyName}</span>
        </div>
      ) : null}

      {controllers.length > 0 ? (
        <div className={styles.ctrlBlock}>
          <div className={styles.ctrlHeader}>
            <span className={styles.label}>实际控制人</span>
            {data?.total && data.total > controllers.length ? (
              <span className={styles.muted}>等 {data.total} 方</span>
            ) : null}
          </div>
          <ul className={styles.ctrlList}>
            {controllers.map((item, index) => {
              const name = String(item.controller_name || '—');
              const ratio = String(item.benefit_ratio || '').trim();
              const tags = Array.isArray(item.risk_tags) ? item.risk_tags.slice(0, 2) : [];
              return (
                <li
                  key={`${item.controller_id || name}-${index}`}
                  className={styles.ctrlItem}
                >
                  <div className={styles.ctrlMain}>
                    <span className={styles.ctrlName} title={name}>
                      {name}
                    </span>
                    {ratio ? <span className={styles.ratio}>{ratio}</span> : null}
                  </div>
                  <div className={styles.ctrlMeta}>
                    {item.benefit_type ? (
                      <span className={styles.metaChip}>{item.benefit_type}</span>
                    ) : null}
                    {item.ent_status ? (
                      <span
                        className={`${styles.metaChip} ${riskLevelClass(
                          item.ent_status_risk_level
                        )}`}
                      >
                        {item.ent_status}
                      </span>
                    ) : null}
                    {tags.map((tag) => (
                      <span key={tag} className={`${styles.metaChip} ${styles.riskTag}`}>
                        {tag}
                      </span>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : data?.ok ? (
        <div className={styles.muted}>暂无实际控制人数据</div>
      ) : null}
    </div>
  );
}
