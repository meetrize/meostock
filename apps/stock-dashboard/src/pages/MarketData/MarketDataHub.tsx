/**
 * 数据模块总览 — 可拖拽/缩放 Portal，布局即时保存
 */

import { useState } from 'react';
import { Database, LayoutGrid, RotateCcw } from 'lucide-react';
import { MarketDataCanvas } from './MarketDataCanvas';
import { useMarketDataLayout } from './useMarketDataLayout';
import styles from './MarketData.module.css';

export function MarketDataHub() {
  const [editing, setEditing] = useState(true);
  const { layout, widgets, onLayoutChange, resetToDefault } = useMarketDataLayout();

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <Database size={22} />
          <h1 className={styles.title}>数据</h1>
        </div>
        <p className={styles.subtitle}>
          各平台采集数据以 Portal 面板展示。开启「调整布局」后可拖动位置、拉拽宽高，松手即保存到本机。
        </p>
      </header>

      <div className={styles.toolbar}>
        <button
          type="button"
          className={`${styles.toolbarBtn} ${editing ? styles.toolbarBtnOn : ''}`}
          onClick={() => setEditing((v) => !v)}
        >
          <LayoutGrid size={14} />
          {editing ? '完成调整' : '调整布局'}
        </button>
        <button
          type="button"
          className={styles.toolbarBtn}
          onClick={() => {
            resetToDefault();
            setEditing(true);
          }}
        >
          <RotateCcw size={14} />
          恢复默认
        </button>
        {editing ? (
          <span className={styles.toolbarHint}>拖标题栏移动 · 拖右/下边缘缩放 · 自动保存</span>
        ) : null}
      </div>

      <MarketDataCanvas
        editing={editing}
        layout={layout}
        widgets={widgets}
        onLayoutChange={onLayoutChange}
      />
    </div>
  );
}
