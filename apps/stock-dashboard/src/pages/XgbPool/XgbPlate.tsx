/**
 * 选股宝概念成分股：嵌入静态页 /xgb-plate
 */

import { Link, useParams } from 'react-router-dom';
import { XgbPoolTabs } from '@/components/XgbPoolTabs';
import styles from './XgbPool.module.css';

export function XgbPlate() {
  const { plateId = '' } = useParams<{ plateId: string }>();
  const id = plateId.replace(/\D/g, '');
  const pageUrl = id
    ? `/xgb-plate?plate_id=${encodeURIComponent(id)}&embed=1`
    : '/xgb-plate?embed=1';

  return (
    <div className={styles.page}>
      <div className={styles.plateBar}>
        <XgbPoolTabs />
        <Link className={styles.backLink} to="/limit-up">
          ← 返回涨停池
        </Link>
      </div>
      <iframe
        className={styles.frame}
        title={id ? `概念 ${id}` : '概念成分股'}
        src={pageUrl}
      />
    </div>
  );
}
