/**
 * 通用「算法」面板：默认折叠，入口按钮打开公式 + 可改参数
 */

import { useMemo, useState } from 'react';
import type { FundamentalProfileApi } from '../api';
import type { SpaceAssumptions } from '../store/calc';
import type { FundamentalProfile } from '../store/fundamentalStore';
import { getFormulaSpec, type FormulaField } from './formulas';
import styles from './AlgoPanel.module.css';

type Props = {
  formulaId: string;
  assumptions: SpaceAssumptions;
  profile: FundamentalProfile;
  evidence?: FundamentalProfileApi['evidence'] | null;
  onPatch: (partial: Partial<SpaceAssumptions>) => void;
  /** 紧凑：只显示小按钮，放在标题行 */
  compact?: boolean;
};

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: FormulaField;
  value: number | null | undefined;
  onChange: (n: number | null) => void;
}) {
  const raw = value == null || !Number.isFinite(Number(value)) ? 0 : Number(value);
  return (
    <label className={styles.field}>
      <span>{field.label}</span>
      <input
        type="number"
        step={field.step ?? 0.01}
        value={raw}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (field.key === 'volume_t' || field.key === 'attach_yuan') {
            onChange(n ? n : null);
          } else if (field.key === 'years') {
            onChange(Math.max(1, Math.round(n)));
          } else {
            onChange(n);
          }
        }}
      />
    </label>
  );
}

export function AlgoPanel({
  formulaId,
  assumptions,
  profile,
  evidence,
  onPatch,
  compact,
}: Props) {
  const [open, setOpen] = useState(false);
  const spec = getFormulaSpec(formulaId);
  const ctx = useMemo(
    () => ({ a: assumptions, profile, evidence }),
    [assumptions, profile, evidence]
  );

  if (!spec) return null;

  const extra = open ? spec.extra?.(ctx) : null;

  return (
    <div className={`${styles.wrap} ${compact ? styles.wrapCompact : ''}`}>
      <button
        type="button"
        className={`${styles.trigger} ${open ? styles.triggerOn : ''}`}
        onClick={() => setOpen((v) => !v)}
        title={spec.title}
      >
        {open ? '收起算法' : '算法'}
      </button>

      {open ? (
        <div className={styles.body}>
          <div className={styles.title}>{spec.title}</div>
          <p className={styles.result}>{spec.result(ctx)}</p>
          <ul className={styles.formulas}>
            {spec.formulas.map((line) => (
              <li key={line}>
                <code>{line}</code>
              </li>
            ))}
          </ul>
          <p className={styles.impl}>{spec.implNote}</p>

          {extra ? (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    {extra.headers.map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {extra.rows.map((row, i) => (
                    <tr key={i}>
                      {row.map((c, j) => (
                        <td key={j}>{c}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {spec.fields.length ? (
            <>
              <p className={styles.paramTitle}>可调参数（即时联动）</p>
              <div className={styles.editor}>
                {spec.fields.map((f) => (
                  <FieldInput
                    key={f.key}
                    field={f}
                    value={assumptions[f.key] as number | null}
                    onChange={(n) => onPatch({ [f.key]: n } as Partial<SpaceAssumptions>)}
                  />
                ))}
              </div>
            </>
          ) : (
            <p className={styles.paramTitle}>本块以只读证据 / 规则为主，无手改公式参数</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
