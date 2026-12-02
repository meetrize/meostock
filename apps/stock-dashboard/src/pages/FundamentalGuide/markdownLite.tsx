/**
 * 轻量 Markdown 渲染（纲领页）：标题/段落/列表/表格/代码/ui 锚点；无额外依赖。
 */

import { Fragment, type ReactNode } from 'react';
import styles from './FundamentalGuide.module.css';

function inlineFormat(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      parts.push(
        <code key={key++} className={styles.inlineCode}>
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[')) {
      const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (mm) {
        parts.push(
          <a key={key++} href={mm[2]} className={styles.mdLink}>
            {mm[1]}
          </a>
        );
      }
    }
    last = m.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function slugify(title: string) {
  return title
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\w\u4e00-\u9fff-]+/g, '');
}

type Block =
  | { type: 'heading'; level: number; text: string; id: string }
  | { type: 'para'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'quote'; text: string }
  | { type: 'hr' }
  | { type: 'ui'; id: string };

function parseBlocks(md: string): Block[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const ui = /^<!--\s*ui:([a-z0-9_]+)\s*-->\s*$/i.exec(line.trim());
    if (ui) {
      blocks.push({ type: 'ui', id: ui[1] });
      i += 1;
      continue;
    }

    if (/^---+\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const hm = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hm) {
      const text = hm[2].trim();
      blocks.push({
        type: 'heading',
        level: hm[1].length,
        text,
        id: slugify(text.replace(/[*_`]/g, '')),
      });
      i += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const lang = line.slice(3).trim();
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith('```')) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push({ type: 'code', lang, text: buf.join('\n') });
      continue;
    }

    if (line.startsWith('>')) {
      const buf: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', text: buf.join(' ') });
      continue;
    }

    if (/^\|.+\|/.test(line) && i + 1 < lines.length && /^\|?\s*-+/.test(lines[i + 1])) {
      const splitRow = (r: string) =>
        r
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\|.+\|/.test(lines[i])) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (
        i < lines.length &&
        (ordered ? /^\s*\d+\.\s+/.test(lines[i]) : /^\s*[-*]\s+/.test(lines[i]))
      ) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, '').replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const buf: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|\||>|<!--|---)/.test(lines[i])) {
      if (/^\s*[-*]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i])) break;
      buf.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'para', text: buf.join(' ') });
  }
  return blocks;
}

export function MarkdownLite({
  markdown,
  highlightModule,
}: {
  markdown: string;
  highlightModule?: string | null;
}) {
  const blocks = parseBlocks(markdown);
  return (
    <div className={styles.mdBody}>
      {blocks.map((b, idx) => {
        if (b.type === 'ui') {
          const active = highlightModule && b.id === highlightModule;
          return (
            <div
              key={`ui-${b.id}-${idx}`}
              id={`ui-${b.id}`}
              className={`${styles.uiAnchor} ${active ? styles.uiAnchorActive : ''}`}
              data-module={b.id}
            />
          );
        }
        if (b.type === 'heading') {
          const Tag = (b.level === 1 ? 'h1' : b.level === 2 ? 'h2' : 'h3') as 'h1' | 'h2' | 'h3';
          return (
            <Tag key={`h-${idx}`} id={b.id} className={styles[`h${b.level}` as 'h1' | 'h2' | 'h3']}>
              {inlineFormat(b.text)}
            </Tag>
          );
        }
        if (b.type === 'para') {
          return (
            <p key={`p-${idx}`} className={styles.p}>
              {inlineFormat(b.text)}
            </p>
          );
        }
        if (b.type === 'list') {
          const ListTag = b.ordered ? 'ol' : 'ul';
          return (
            <ListTag key={`l-${idx}`} className={styles.list}>
              {b.items.map((it, j) => (
                <li key={j}>{inlineFormat(it)}</li>
              ))}
            </ListTag>
          );
        }
        if (b.type === 'code') {
          return (
            <pre key={`c-${idx}`} className={styles.code}>
              <code>{b.text}</code>
            </pre>
          );
        }
        if (b.type === 'table') {
          return (
            <div key={`t-${idx}`} className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    {b.headers.map((h, j) => (
                      <th key={j}>{inlineFormat(h)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((c, ci) => (
                        <td key={ci}>{inlineFormat(c)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (b.type === 'quote') {
          return (
            <blockquote key={`q-${idx}`} className={styles.quote}>
              {inlineFormat(b.text)}
            </blockquote>
          );
        }
        if (b.type === 'hr') {
          return <hr key={`hr-${idx}`} className={styles.hr} />;
        }
        return <Fragment key={idx} />;
      })}
    </div>
  );
}

export function extractTocFromMarkdown(md: string): Array<{ level: number; title: string; id: string }> {
  return parseBlocks(md)
    .filter((b): b is Extract<Block, { type: 'heading' }> => b.type === 'heading')
    .map((b) => ({ level: b.level, title: b.text.replace(/[*_`]/g, ''), id: b.id }));
}
