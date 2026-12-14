/**
 * 资讯 Portal — 可自定义多资讯面板（源 URL / 显隐 / 拖拽布局）
 */

import { useMemo, useState } from 'react';
import { LayoutGrid, Newspaper, Plus, RotateCcw } from 'lucide-react';
import { NewsPortalCanvas } from './NewsPortalCanvas';
import { useNewsPortalLayout } from './useNewsPortalLayout';
import styles from './NewsPortal.module.css';

export function NewsPortal() {
  const [editing, setEditing] = useState(true);
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [addOpen, setAddOpen] = useState(false);

  const {
    panels,
    visiblePanels,
    layout,
    onLayoutChange,
    hidePanel,
    showPanel,
    updatePanel,
    addPanel,
    removePanel,
    resetToDefault,
  } = useNewsPortalLayout();

  const settingsPanel = useMemo(
    () => panels.find((p) => p.id === settingsId) || null,
    [panels, settingsId]
  );

  const hiddenPanels = panels.filter((p) => !p.visible);

  const openSettings = (id: string) => {
    const p = panels.find((x) => x.id === id);
    if (!p) return;
    setEditTitle(p.title);
    setEditUrl(p.url);
    setSettingsId(id);
  };

  const saveSettings = () => {
    if (!settingsId) return;
    updatePanel(settingsId, {
      title: editTitle.trim() || '资讯面板',
      url: editUrl.trim(),
    });
    setSettingsId(null);
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <Newspaper size={22} />
          <h1 className={styles.title}>资讯</h1>
        </div>
        <p className={styles.subtitle}>
          自定义多资讯 Portal：拖动排序、调整宽高、设置源 URL；面板可关闭后再添加显示。默认「盘中宝」「风口研报」来自财联社专栏。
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
        <button type="button" className={styles.toolbarBtn} onClick={() => setAddOpen(true)}>
          <Plus size={14} />
          添加面板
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
          <span className={styles.toolbarHint}>拖标题栏移动 · 拖右/下边缘改栏宽与高度 · 自动保存</span>
        ) : null}
      </div>

      {visiblePanels.length === 0 ? (
        <div className={styles.emptyPage}>
          暂无显示中的面板。
          <button type="button" className={styles.toolbarBtn} onClick={() => setAddOpen(true)}>
            添加面板
          </button>
        </div>
      ) : (
        <NewsPortalCanvas
          editing={editing}
          layout={layout}
          panels={visiblePanels}
          onLayoutChange={onLayoutChange}
          onHide={hidePanel}
          onRemove={removePanel}
          onOpenSettings={openSettings}
          onColumnTitle={(id, title) => {
            const cur = panels.find((p) => p.id === id);
            if (!cur || cur.title === title) return;
            // 仅在默认名时用上游专栏标题覆盖
            if (
              cur.title === '新资讯面板' ||
              cur.title === '盘中宝' ||
              cur.title === '风口研报'
            ) {
              updatePanel(id, { title });
            }
          }}
        />
      )}

      {settingsPanel ? (
        <div
          className={styles.modalBg}
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSettingsId(null);
          }}
        >
          <div className={styles.modal}>
            <h3>面板设置 · {settingsPanel.title}</h3>
            <p className={styles.modalHint}>
              源 URL 失效时可粘贴新的财联社专栏接口地址（域名限 cls.cn）。保存后立即刷新该面板。
            </p>
            <label className={styles.field}>
              <span>显示名称</span>
              <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
            </label>
            <label className={styles.field}>
              <span>源 URL</span>
              <textarea
                value={editUrl}
                onChange={(e) => setEditUrl(e.target.value)}
                rows={5}
                spellCheck={false}
              />
            </label>
            <div className={styles.modalActions}>
              <button type="button" className={styles.toolbarBtn} onClick={() => setSettingsId(null)}>
                取消
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={!editUrl.trim()}
                onClick={saveSettings}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {addOpen ? (
        <div
          className={styles.modalBg}
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAddOpen(false);
          }}
        >
          <div className={styles.modal}>
            <h3>添加资讯面板</h3>
            {hiddenPanels.length > 0 ? (
              <div className={styles.hiddenList}>
                <div className={styles.modalHint}>已关闭的面板可重新显示：</div>
                {hiddenPanels.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={styles.hiddenItem}
                    onClick={() => {
                      showPanel(p.id);
                      setAddOpen(false);
                    }}
                  >
                    显示「{p.title}」
                  </button>
                ))}
              </div>
            ) : null}
            <div className={styles.modalActions}>
              <button type="button" className={styles.toolbarBtn} onClick={() => setAddOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={() => {
                  const id = addPanel({ title: '新资讯面板' });
                  setAddOpen(false);
                  openSettings(id);
                }}
              >
                新建空白面板
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
