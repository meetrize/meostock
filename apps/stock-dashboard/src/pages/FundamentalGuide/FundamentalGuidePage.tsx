/**
 * 基本面模型纲领页 — 渲染 docs/fundamental-assessment-model.md
 */

import { Link, useSearchParams } from 'react-router-dom';
import { FundamentalGuideBody } from './FundamentalGuideBody';
import styles from './FundamentalGuide.module.css';

export function FundamentalGuidePage() {
  const [params] = useSearchParams();
  const moduleId = params.get('module');

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>基本面评估 · 模型纲领</h1>
          <p className={styles.subtitle}>
            对照理解五层质地、价值漏斗、行业空间估值与驾驶舱模块。正文单源来自仓库设计文档，与界面释义保持一致。
          </p>
        </div>
        <div className={styles.actions}>
          <Link className={styles.linkBtn} to="/research">
            研判总览
          </Link>
          <Link className={styles.linkBtn} to="/s/600036">
            打开示范个股驾驶舱
          </Link>
        </div>
      </header>

      <FundamentalGuideBody moduleId={moduleId} />
    </div>
  );
}
