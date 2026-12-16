/**
 * 选股宝池看板：顶部标签 + 情绪条 + embed 表格页
 *
 * /limit-up 额外一层数据源标签：
 * - 默认：财联社涨停驱动（cls-up-down）
 * - 题材前瞻（55188 fry-themes）
 * - 选股宝原池页
 * 并标明来源；财联社/选股宝支持修改上游 URL 模板。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { XgbMoodBar } from '@/components/XgbMoodBar';
import { MORE_POOLS, XgbPoolTabs } from '@/components/XgbPoolTabs';
import styles from './XgbPool.module.css';

type LimitSourceId = 'cls' | 'fry' | 'xuangubao';

type LimitSource = {
  id: 'cls' | 'xuangubao';
  name: string;
  label: string;
  url_template: string;
  note?: string;
};

const POOL_BY_PATH: Record<string, { title: string; pageUrl: string }> = {
  '/limit-up': { title: '当前涨停', pageUrl: '/limit-up?embed=1' },
  '/limit-down': { title: '当前跌停', pageUrl: '/limit-down?embed=1' },
  '/yesterday-limit-up': { title: '昨天涨停', pageUrl: '/yesterday-limit-up?embed=1' },
  '/limit-up-broken': { title: '炸板', pageUrl: '/limit-up-broken?embed=1' },
};

for (const p of MORE_POOLS) {
  POOL_BY_PATH[p.to] = {
    title: p.label,
    pageUrl: `${p.to}?embed=1`,
  };
}

const LIMIT_UP_TABS: {
  id: LimitSourceId;
  label: string;
  pageUrl: string;
  fallbackName: string;
  configurable?: boolean;
  fixedUrl?: string;
}[] = [
  {
    id: 'cls',
    label: '涨停驱动',
    pageUrl: '/cls-up-down?embed=1',
    fallbackName: '财联社',
    configurable: true,
  },
  {
    id: 'fry',
    label: '题材前瞻',
    pageUrl: '/fry-themes?embed=1',
    fallbackName: '55188',
    fixedUrl: 'https://www.55188.com/sec.php?action=fry_themes&days=3',
  },
  {
    id: 'xuangubao',
    label: '选股宝池',
    pageUrl: '/limit-up?embed=1',
    fallbackName: '选股宝',
    configurable: true,
  },
];

const LS_LIMIT_SOURCE = 'mootdx.limit-up.source.v1';

function readInitialSource(): LimitSourceId {
  try {
    const v = localStorage.getItem(LS_LIMIT_SOURCE);
    if (v === 'cls' || v === 'fry' || v === 'xuangubao') return v;
  } catch {
    /* ignore */
  }
  return 'cls';
}

export function XgbPool() {
  const { pathname } = useLocation();
  const meta = POOL_BY_PATH[pathname] || POOL_BY_PATH['/limit-up'];
  const isLimitUp = pathname === '/limit-up';

  const [sourceId, setSourceId] = useState<LimitSourceId>(readInitialSource);
  const [sources, setSources] = useState<LimitSource[]>([]);
  const [frameKey, setFrameKey] = useState(0);
  const [configOpen, setConfigOpen] = useState(false);
  const [editUrl, setEditUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [configMsg, setConfigMsg] = useState('');

  const activeTab = LIMIT_UP_TABS.find((t) => t.id === sourceId) || LIMIT_UP_TABS[0];
  const activeSource = useMemo(
    () => sources.find((s) => s.id === sourceId),
    [sources, sourceId],
  );
  // 仅选股宝池标签（及跌停等纯选股宝页）展示暂停条；涨停驱动/题材前瞻不展示
  const needsXgb = !isLimitUp || sourceId === 'xuangubao';

  const loadSources = useCallback(async () => {
    try {
      const res = await fetch('/api/zt/limit-up-sources', { cache: 'no-store' });
      const data = await res.json();
      if (data?.ok && Array.isArray(data.sources)) {
        setSources(data.sources as LimitSource[]);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!isLimitUp) return;
    void loadSources();
  }, [isLimitUp, loadSources]);

  useEffect(() => {
    if (!isLimitUp) return;
    try {
      localStorage.setItem(LS_LIMIT_SOURCE, sourceId);
    } catch {
      /* ignore */
    }
  }, [isLimitUp, sourceId]);

  const openConfig = () => {
    if (!activeTab.configurable) return;
    setConfigMsg('');
    setEditUrl(activeSource?.url_template || '');
    setConfigOpen(true);
    void loadSources().then(() => {
      /* url filled from state after reload via effect below if needed */
    });
  };

  useEffect(() => {
    if (configOpen && activeSource?.url_template) {
      setEditUrl(activeSource.url_template);
    }
  }, [configOpen, activeSource?.url_template]);

  const saveConfig = async () => {
    if (sourceId !== 'cls' && sourceId !== 'xuangubao') return;
    setSaving(true);
    setConfigMsg('');
    try {
      const res = await fetch(`/api/zt/limit-up-sources/${sourceId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url_template: editUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setConfigMsg(data?.error || `保存失败 (${res.status})`);
        return;
      }
      setConfigMsg('已保存');
      await loadSources();
      setFrameKey((k) => k + 1);
      setTimeout(() => setConfigOpen(false), 500);
    } catch (e) {
      setConfigMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const frameSrc = isLimitUp ? activeTab.pageUrl : meta.pageUrl;
  const frameTitle = isLimitUp ? activeTab.label : meta.title;
  const sourceName =
    activeSource?.name || activeTab.fallbackName;
  const sourceUrl = activeSource?.url_template || activeTab.fixedUrl || '';
  const canConfig = Boolean(activeTab.configurable);

  return (
    <div className={styles.page}>
      <XgbPoolTabs />
      {/* 暂停提示仅在选股宝池相关页展示，涨停驱动/题材前瞻不显示 */}
      <XgbMoodBar showPaused={needsXgb} />

      {isLimitUp ? (
        <div className={styles.sourceBar}>
          <div className={styles.sourceTabs} role="tablist" aria-label="涨停数据源">
            {LIMIT_UP_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={sourceId === tab.id}
                className={`${styles.sourceTab}${
                  sourceId === tab.id ? ` ${styles.sourceTabActive}` : ''
                }`}
                onClick={() => setSourceId(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className={styles.sourceMeta}>
            <span className={styles.sourceLabel}>
              数据来源：<strong>{sourceName}</strong>
              {sourceUrl ? (
                <code className={styles.sourceUrl} title={sourceUrl}>
                  {sourceUrl}
                </code>
              ) : null}
            </span>
            {canConfig ? (
              <button type="button" className={styles.sourceBtn} onClick={openConfig}>
                修改接口
              </button>
            ) : null}
            <button
              type="button"
              className={styles.sourceBtn}
              onClick={() => setFrameKey((k) => k + 1)}
              title="重新加载当前页"
            >
              刷新
            </button>
          </div>
        </div>
      ) : null}

      <iframe
        key={`${frameSrc}-${frameKey}`}
        className={styles.frame}
        title={frameTitle}
        src={frameSrc}
      />

      {configOpen ? (
        <div
          className={styles.modalBg}
          role="dialog"
          aria-modal="true"
          aria-label="修改上游接口"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfigOpen(false);
          }}
        >
          <div className={styles.modal}>
            <h3>修改上游接口 · {sourceName}</h3>
            <p className={styles.modalHint}>
              {activeSource?.note ||
                (sourceId === 'cls'
                  ? '模板须含 {date}=YYYYMMDD'
                  : '模板须含 {pool_name}，可选 {date}')}
              。写入 <code>data/limit_up_sources.json</code>，立即生效。
            </p>
            <label className={styles.modalField}>
              <span>URL 模板</span>
              <textarea
                value={editUrl}
                onChange={(e) => setEditUrl(e.target.value)}
                rows={4}
                spellCheck={false}
              />
            </label>
            {configMsg ? <p className={styles.modalMsg}>{configMsg}</p> : null}
            <div className={styles.modalActions}>
              <button type="button" className={styles.sourceBtn} onClick={() => setConfigOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className={styles.sourceBtnPrimary}
                disabled={saving || !editUrl.trim()}
                onClick={() => void saveConfig()}
              >
                {saving ? '保存中…' : '保存并刷新'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
