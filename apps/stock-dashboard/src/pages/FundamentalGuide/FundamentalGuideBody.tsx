/**
 * 纲领正文渲染器（页面与 GuideDrawer 共用）
 */

import { useEffect, useMemo, useState } from 'react';
import { Loading } from '@/components/common';
import { MODULE_COPY } from '@/pages/StockDetail/fundamental/explain/copy';
import { extractTocFromMarkdown, MarkdownLite } from './markdownLite';
import styles from './FundamentalGuide.module.css';

export type DocPayload = {
  ok?: boolean;
  path?: string;
  markdown?: string;
  error?: string;
  ui_anchors?: string[];
};

type Props = {
  moduleId?: string | null;
  /** 抽屉内更紧凑：目录折叠为顶部条 */
  compact?: boolean;
};

let cachedDoc: DocPayload | null = null;

export function FundamentalGuideBody({ moduleId, compact }: Props) {
  const [doc, setDoc] = useState<DocPayload | null>(cachedDoc);
  const [loading, setLoading] = useState(!cachedDoc);
  const [err, setErr] = useState<string | null>(null);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);

  useEffect(() => {
    if (cachedDoc?.ok && cachedDoc.markdown) {
      setDoc(cachedDoc);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetch('/api/research/docs/fundamental-assessment-model')
      .then((r) => r.json())
      .then((data: DocPayload) => {
        if (cancelled) return;
        cachedDoc = data;
        setDoc(data);
        if (!data?.ok) setErr(data?.error || '加载失败');
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toc = useMemo(
    () => (doc?.markdown ? extractTocFromMarkdown(doc.markdown) : []),
    [doc?.markdown]
  );

  useEffect(() => {
    if (!doc?.markdown) return;
    const anchor =
      (moduleId && MODULE_COPY[moduleId]?.guideAnchor) ||
      (typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : '');
    if (!anchor) return;
    const id = anchor.startsWith('ui-') ? anchor : `ui-${anchor.replace(/^ui-/, '')}`;
    const t = window.setTimeout(() => {
      const el = document.getElementById(id);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(t);
  }, [doc?.markdown, moduleId]);

  const moduleHint = moduleId ? MODULE_COPY[moduleId] : undefined;

  if (loading) return <Loading text="加载纲领…" />;
  if (err) return <p className={styles.err}>{err}</p>;
  if (!doc?.ok || !doc.markdown) return null;

  const scrollTo = (id: string) => {
    setActiveSlug(id);
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className={compact ? styles.bodyCompact : styles.bodyGrid}>
      <nav className={compact ? styles.tocCompact : styles.toc} aria-label="纲领目录">
        <p className={styles.tocTitle}>目录</p>
        {toc
          .filter((t) => t.level <= 2)
          .map((t) => (
            <button
              key={`${t.level}-${t.id}`}
              type="button"
              className={`${styles.tocItem} ${styles[`tocL${t.level}` as 'tocL1' | 'tocL2']} ${
                activeSlug === t.id ? styles.tocItemActive : ''
              }`}
              onClick={() => scrollTo(t.id)}
            >
              {t.title}
            </button>
          ))}
        {moduleHint ? (
          <>
            <p className={styles.tocTitle}>当前模块</p>
            <p className={styles.meta}>
              {moduleHint.title} · {moduleHint.blurb}
            </p>
          </>
        ) : null}
      </nav>
      <article className={styles.main}>
        {!compact ? (
          <p className={styles.meta}>
            源文件 {doc.path}
            {doc.ui_anchors?.length ? ` · ${doc.ui_anchors.length} 个 UI 锚点` : ''}
          </p>
        ) : null}
        <MarkdownLite markdown={doc.markdown} highlightModule={moduleId || undefined} />
      </article>
    </div>
  );
}
