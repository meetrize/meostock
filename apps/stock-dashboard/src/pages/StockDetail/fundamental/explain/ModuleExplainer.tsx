import { useState } from 'react';
import { Link } from 'react-router-dom';
import { getModuleCopy, guidePathForModule } from './copy';
import { useGuideDrawer } from './GuideDrawerContext';
import styles from './ModuleExplainer.module.css';

function SourceHref({ href, code }: { href: string; code?: string }) {
  const resolved = code ? href.replace('{code}', encodeURIComponent(code)) : href;
  const isApi = resolved.startsWith('/api/');
  const isExternal = /^https?:\/\//i.test(resolved);
  if (isApi || isExternal) {
    return (
      <a className={styles.sourceLink} href={resolved} target="_blank" rel="noreferrer">
        {isApi ? '打开 API' : '外链'}
      </a>
    );
  }
  return (
    <Link className={styles.sourceLink} to={resolved}>
      打开
    </Link>
  );
}

export function ModuleExplainer({
  moduleId,
  compact,
  code,
}: {
  moduleId: string;
  compact?: boolean;
  /** 用于替换来源链接中的 {code} */
  code?: string;
}) {
  const copy = getModuleCopy(moduleId);
  const [open, setOpen] = useState(false);
  const guide = useGuideDrawer();
  if (!copy) return null;

  return (
    <div className={styles.wrap} data-module={moduleId}>
      <div className={styles.row}>
        {!compact ? <p className={styles.blurb}>{copy.blurb}</p> : null}
        <div className={styles.actions}>
          <button type="button" className={styles.btn} onClick={() => setOpen((v) => !v)}>
            {open ? '收起释义' : '释义·来源'}
          </button>
          {guide ? (
            <button
              type="button"
              className={styles.linkBtn}
              onClick={() => guide.openGuide(moduleId)}
            >
              对照纲领
            </button>
          ) : (
            <Link className={styles.link} to={guidePathForModule(moduleId)}>
              对照纲领
            </Link>
          )}
        </div>
      </div>
      {compact ? <p className={styles.blurbCompact}>{copy.blurb}</p> : null}
      {open ? (
        <>
          <ul className={styles.details}>
            {copy.details.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          {copy.sources?.length ? (
            <div className={styles.sources}>
              <p className={styles.sourcesTitle}>数据 / 信息来源</p>
              <ul className={styles.sourceList}>
                {copy.sources.map((s) => (
                  <li key={`${s.label}-${s.href || ''}`}>
                    <span className={styles.sourceLabel}>{s.label}</span>
                    {s.note ? <span className={styles.sourceNote}> — {s.note}</span> : null}
                    {s.href ? (
                      <>
                        {' '}
                        <SourceHref href={s.href} code={code} />
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
