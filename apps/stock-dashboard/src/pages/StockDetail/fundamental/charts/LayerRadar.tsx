import { useMemo } from 'react';
import { LazyEChart } from '@/components/charts/LazyEChart';

const LABELS = [
  { key: 'L1' as const, name: 'L1 空间' },
  { key: 'L2' as const, name: 'L2 地位' },
  { key: 'L3' as const, name: 'L3 财务' },
  { key: 'L4' as const, name: 'L4 风险' },
  { key: 'L5' as const, name: 'L5 估值' },
];

export function LayerRadar({
  layers,
  onSelect,
}: {
  layers: Record<'L1' | 'L2' | 'L3' | 'L4' | 'L5', number | null>;
  onSelect?: (layer: 'L1' | 'L2' | 'L3' | 'L4' | 'L5') => void;
}) {
  const values = LABELS.map((l) => (typeof layers[l.key] === 'number' ? Number(layers[l.key]) : 0));

  const option = useMemo(
    () => ({
      tooltip: { trigger: 'item' },
      radar: {
        indicator: LABELS.map((l) => ({ name: l.name, max: 100 })),
        radius: '62%',
        axisName: { color: 'var(--text-tertiary, #94a3b8)', fontSize: 11 },
        splitArea: { areaStyle: { color: ['transparent', 'rgba(127,127,127,0.06)'] } },
      },
      series: [
        {
          type: 'radar',
          data: [
            {
              value: values,
              name: '质地',
              areaStyle: { opacity: 0.25 },
              lineStyle: { width: 2 },
            },
          ],
        },
      ],
    }),
    [values.join(',')]
  );

  return (
    <div
      role="img"
      aria-label="五层质地雷达"
      onClick={(e) => {
        // 简易：按点击相对位置粗分象限不够稳，改为下方快捷钮
        void e;
      }}
    >
      <LazyEChart option={option} style={{ height: 220, width: '100%' }} notMerge />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {LABELS.map((l) => (
          <button
            key={l.key}
            type="button"
            onClick={() => onSelect?.(l.key)}
            style={{
              border: '1px solid var(--border-primary)',
              background: 'var(--bg-secondary)',
              borderRadius: 4,
              padding: '2px 8px',
              fontSize: 12,
              cursor: 'pointer',
              color: 'var(--text-secondary)',
            }}
          >
            {l.key} {layers[l.key] ?? '—'}
          </button>
        ))}
      </div>
    </div>
  );
}
