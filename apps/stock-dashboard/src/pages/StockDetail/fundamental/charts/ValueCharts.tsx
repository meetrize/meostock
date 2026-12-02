import { useMemo, useState } from 'react';
import { LazyEChart } from '@/components/charts/LazyEChart';

export function ScenarioBars({
  exitV,
  baseV,
  leadV,
  marketCap,
}: {
  exitV: number;
  baseV: number;
  leadV: number;
  marketCap?: number | null;
}) {
  const option = useMemo(
    () => ({
      tooltip: { trigger: 'axis' },
      grid: { left: 48, right: 16, top: 24, bottom: 28 },
      xAxis: { type: 'category', data: ['退出', '基准', '领先', ...(marketCap != null ? ['现市值'] : [])] },
      yAxis: { type: 'value', name: '亿元' },
      series: [
        {
          type: 'bar',
          data: [
            { value: exitV, itemStyle: { color: '#94a3b8' } },
            { value: baseV, itemStyle: { color: '#3b82f6' } },
            { value: leadV, itemStyle: { color: '#22c55e' } },
            ...(marketCap != null ? [{ value: marketCap, itemStyle: { color: '#f59e0b' } }] : []),
          ],
        },
      ],
    }),
    [exitV, baseV, leadV, marketCap]
  );
  return <LazyEChart option={option} style={{ height: 220, width: '100%' }} notMerge />;
}

/** 绝对估值瀑布：环节收入池 → 公司收入 → 经营利润 → 股权价值 → 现市值 */
export function AbsoluteValueWaterfall({
  revPoolT,
  companyRev,
  companyOp,
  equityBase,
  marketCapYi,
}: {
  revPoolT: number;
  companyRev: number;
  companyOp: number;
  equityBase: number;
  marketCapYi?: number | null;
}) {
  const steps = [
    { name: '环节收入池', value: revPoolT },
    { name: '公司收入', value: companyRev },
    { name: '公司经营利润', value: companyOp },
    { name: '基准股权价值', value: equityBase },
    ...(marketCapYi != null && Number.isFinite(marketCapYi)
      ? [{ name: '现市值', value: marketCapYi }]
      : []),
  ];

  const option = useMemo(() => {
    const help: number[] = [];
    const pos: (number | null)[] = [];
    const neg: (number | null)[] = [];
    steps.forEach((s, i) => {
      if (i === 0) {
        help.push(0);
        pos.push(s.value);
        neg.push(null);
        return;
      }
      const prev = steps[i - 1].value;
      const delta = s.value - prev;
      if (delta >= 0) {
        help.push(prev);
        pos.push(delta);
        neg.push(null);
      } else {
        help.push(s.value);
        pos.push(null);
        neg.push(-delta);
      }
    });
    return {
      tooltip: { trigger: 'axis' },
      grid: { left: 48, right: 16, top: 28, bottom: 36 },
      xAxis: {
        type: 'category',
        data: steps.map((s) => s.name),
        axisLabel: { interval: 0, rotate: steps.length > 4 ? 18 : 0, fontSize: 11 },
      },
      yAxis: { type: 'value', name: '亿元' },
      series: [
        {
          name: '辅助',
          type: 'bar',
          stack: 'abs',
          itemStyle: { borderColor: 'transparent', color: 'transparent' },
          data: help,
          emphasis: { itemStyle: { color: 'transparent' } },
        },
        { name: '增加', type: 'bar', stack: 'abs', data: pos, itemStyle: { color: '#22c55e' } },
        { name: '减少', type: 'bar', stack: 'abs', data: neg, itemStyle: { color: '#ef4444' } },
      ],
    };
  }, [revPoolT, companyRev, companyOp, equityBase, marketCapYi]);

  return (
    <div>
      <LazyEChart option={option} style={{ height: 240, width: '100%' }} notMerge />
      <p style={{ fontSize: 11, color: 'var(--text-tertiary)', margin: '4px 0 0' }}>
        漏斗绝对额示意：公司收入≈环节收入池×份额；经营利润≈op_pool×份额；股权=经营利润×PE_base。
      </p>
    </div>
  );
}

/** 反推：目标市值 → 所需份额（给定 op_pool 与 PE） */
export function ReversePanel({
  opPoolT,
  peBase,
  onApplyShare,
}: {
  opPoolT: number;
  peBase: number;
  onApplyShare: (share: number) => void;
}) {
  const [target, setTarget] = useState(50);
  const denom = opPoolT * peBase;
  const implied = denom > 0 ? target / denom : 0;
  const ok = implied > 0 && implied < 1;

  return (
    <div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-tertiary)' }}>
        目标市值 / 股权价值（亿元）
        <input
          type="number"
          step={1}
          value={target}
          onChange={(e) => setTarget(Number(e.target.value) || 0)}
          style={{
            width: 140,
            padding: '4px 6px',
            borderRadius: 4,
            border: '1px solid var(--border-primary)',
            background: 'var(--bg-secondary)',
            color: 'var(--text-primary)',
          }}
        />
      </label>
      <p style={{ fontSize: 13, margin: '8px 0', color: 'var(--text-secondary)' }}>
        在 op_pool_T={opPoolT}、PE={peBase} 下，隐含份额 ≈ <strong>{(implied * 100).toFixed(1)}%</strong>
        {!ok ? '（超出合理区间，仅作草稿）' : ''}
      </p>
      <button
        type="button"
        disabled={!ok}
        onClick={() => onApplyShare(Number(implied.toFixed(4)))}
        style={{
          border: '1px solid var(--accent, #3b82f6)',
          color: 'var(--accent, #3b82f6)',
          background: 'var(--bg-primary)',
          borderRadius: 4,
          padding: '4px 10px',
          fontSize: 12,
          cursor: ok ? 'pointer' : 'not-allowed',
        }}
      >
        写入份额草稿
      </button>
    </div>
  );
}
