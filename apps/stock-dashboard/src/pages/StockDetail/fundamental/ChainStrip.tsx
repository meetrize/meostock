/**
 * 竞争地位页：产业链环节简图（本地种子反查）
 */

import { Link } from 'react-router-dom';
import { findChainsForSymbol } from '@/pages/IndustrialChain/store';
import { ModuleExplainer } from './explain/ModuleExplainer';
import styles from './FundamentalCockpit.module.css';

export function ChainStrip({ code }: { code: string }) {
  const hits = findChainsForSymbol(code);
  if (!hits.length) {
    return (
      <div className={styles.panel}>
        <h3 className={styles.panelTitle}>价值链 / 产业链</h3>
        <ModuleExplainer moduleId="position_chain" />
        <p className={styles.narrative}>
          本地产业链种子未命中该代码（data_gap）。可先在「产业链」页维护，或手工调份额假设。
        </p>
        <Link className={styles.guideLink} to="/industrial-chain">
          打开产业链情报台
        </Link>
      </div>
    );
  }

  return (
    <div className={styles.panel}>
      <h3 className={styles.panelTitle}>价值链 / 产业链简图</h3>
      <ModuleExplainer moduleId="position_chain" />
      {hits.map((h) => (
        <div key={`${h.chainId}-${h.entityId}`} className={styles.chainHit}>
          <div className={styles.chainHead}>
            <strong>{h.entityName}</strong>
            <span className={styles.mockTag}>{h.chainId}</span>
            {h.peerTag ? <span className={styles.mockTag}>{h.peerTag}</span> : null}
            <Link className={styles.guideLink} to={`/industrial-chain?chain=${h.chainId}`}>
              打开全图
            </Link>
          </div>
          <p className={styles.narrative}>{h.chainTitle}</p>
          {h.revenueMix ? <p className={styles.narrative}>收入结构：{h.revenueMix}</p> : null}
          <div className={styles.chainFlow}>
            {h.segments.length ? (
              h.segments.map((s, i) => (
                <span key={s.id} className={styles.chainNode}>
                  {i > 0 ? <span className={styles.chainArrow}>→</span> : null}
                  {s.name}
                </span>
              ))
            ) : (
              <span className={styles.narrative}>有实体命中，但未挂环节 membership</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
