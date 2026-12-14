/**
 * 财联社专栏资讯列表面板（盘中宝等）
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './NewsPortal.module.css';

type ClsArticle = {
  id?: number | string;
  title?: string;
  brief?: string;
  ctime?: number;
  reading_num?: number;
  jump_url?: string;
  type_name?: string;
  unlock?: number;
  related_stock?: Array<{ market?: string; count?: number; name?: string; code?: string }>;
};

type ClsColumnPayload = {
  ok?: boolean;
  error?: string;
  warning?: string;
  stale?: boolean;
  upstream?: string;
  column?: { title?: string; brief?: string; share_url?: string };
  articles?: ClsArticle[];
  free_top?: ClsArticle[];
};

function fmtTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface Props {
  url: string;
  /** 上游标题变化时回写面板名（可选） */
  onColumnTitle?: (title: string) => void;
}

export function ClsColumnPanel({ url, onColumnTitle }: Props) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [payload, setPayload] = useState<ClsColumnPayload | null>(null);
  const titleCbRef = useRef(onColumnTitle);
  titleCbRef.current = onColumnTitle;
  const titledOnceRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/news/cls-column', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ url }),
      });
      const data = (await res.json()) as ClsColumnPayload;
      if (!res.ok || !data?.ok) {
        setError(data?.error || `加载失败 (${res.status})`);
        setPayload(data || null);
        return;
      }
      setPayload(data);
      const t = data.column?.title?.trim();
      if (t && !titledOnceRef.current) {
        titledOnceRef.current = true;
        titleCbRef.current?.(t);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    titledOnceRef.current = false;
    void load();
  }, [load]);

  const articles = [
    ...(Array.isArray(payload?.articles) ? payload!.articles! : []),
  ];
  // free_top 去重追加
  const seen = new Set(articles.map((a) => String(a.id ?? a.title)));
  for (const a of payload?.free_top || []) {
    const key = String(a.id ?? a.title);
    if (!seen.has(key)) {
      seen.add(key);
      articles.push(a);
    }
  }

  return (
    <div className={styles.panelBody}>
      <div className={styles.panelToolbar}>
        <span className={styles.panelMeta}>
          {payload?.column?.brief
            ? payload.column.brief.replace(/\s+/g, ' ').slice(0, 48)
            : '财联社专栏'}
          {payload?.stale ? ' · 缓存兜底' : ''}
        </span>
        <button type="button" className={styles.miniBtn} onClick={() => void load()} disabled={loading}>
          {loading ? '加载中…' : '刷新'}
        </button>
      </div>

      {error ? <div className={styles.panelError}>{error}</div> : null}

      {!error && loading && articles.length === 0 ? (
        <div className={styles.panelEmpty}>加载中…</div>
      ) : null}

      {!loading && !error && articles.length === 0 ? (
        <div className={styles.panelEmpty}>暂无资讯</div>
      ) : null}

      <ul className={styles.articleList}>
        {articles.map((a) => {
          const href = a.jump_url || (a.id ? `https://www.cls.cn/detail/${a.id}` : undefined);
          const title = a.title || '无标题';
          return (
            <li key={String(a.id ?? title)} className={styles.articleItem}>
              <div className={styles.articleHead}>
                {href ? (
                  <a
                    className={styles.articleTitle}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={title}
                  >
                    {title}
                  </a>
                ) : (
                  <span className={styles.articleTitle}>{title}</span>
                )}
                <span className={styles.articleTime}>{fmtTime(a.ctime)}</span>
              </div>
              {a.brief ? <p className={styles.articleBrief}>{a.brief}</p> : null}
              <div className={styles.articleFoot}>
                {a.reading_num != null ? (
                  <span className={styles.tagMuted}>阅读 {a.reading_num}</span>
                ) : null}
                {a.unlock === 0 ? <span className={styles.tagWarn}>未解锁</span> : null}
                {(a.related_stock || []).map((s, i) => (
                  <span key={i} className={styles.tag}>
                    {s.name || s.code || (s.market ? `${s.market}${s.count != null ? `×${s.count}` : ''}` : '相关')}
                  </span>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
