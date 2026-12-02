/**
 * 驾驶舱右侧纲领抽屉 — 与 FundamentalGuidePage 共用渲染器
 */

import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { FundamentalGuideBody } from '@/pages/FundamentalGuide/FundamentalGuideBody';
import { guidePathForModule } from './copy';
import styles from './GuideDrawer.module.css';

type Props = {
  open: boolean;
  moduleId?: string | null;
  onClose: () => void;
};

export function GuideDrawer({ open, moduleId, onClose }: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const fullPath = moduleId ? guidePathForModule(moduleId) : '/research/fundamental-guide';

  return (
    <div className={styles.root} role="dialog" aria-modal="true" aria-label="模型纲领">
      <button type="button" className={styles.backdrop} aria-label="关闭纲领" onClick={onClose} />
      <aside className={styles.panel}>
        <header className={styles.header}>
          <div>
            <h2 className={styles.title}>模型纲领</h2>
            <p className={styles.sub}>对照当前模块 · 不离开个股上下文</p>
          </div>
          <div className={styles.actions}>
            <Link className={styles.fullLink} to={fullPath} onClick={onClose}>
              全屏纲领
            </Link>
            <button type="button" className={styles.closeBtn} onClick={onClose} title="关闭">
              <X size={16} />
            </button>
          </div>
        </header>
        <div className={styles.body}>
          <FundamentalGuideBody moduleId={moduleId} compact />
        </div>
      </aside>
    </div>
  );
}
