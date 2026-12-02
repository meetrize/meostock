import { useMemo } from 'react';
import { LazyEChart } from '@/components/charts/LazyEChart';

/** 简化利润瀑布：收入 → 毛利代理 → 经营利润代理（用 metrics 尽力映射） */
export function FinanceWaterfall({
  metrics,
}: {
  metrics: Record<string, number | null | undefined>;
}) {
  const revenue = Number(metrics.revenue ?? metrics.total_revenue ?? metrics.or_ttm ?? 100);
  const gp = Number(metrics.grossprofit_margin ?? 30);
  const roe = Number(metrics.roe ?? 10);
  const gross = revenue * (gp / 100);
  // 无绝对经营利润时用毛利×(ROE归一)粗代理，仅示意
  const op = gross * Math.min(0.9, Math.max(0.2, roe / 25));
  const steps = [
    { name: '收入', value: revenue },
    { name: '毛利', value: gross },
    { name: '经营利润*', value: op },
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
      } else {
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
      }
    });
    return {
      tooltip: { trigger: 'axis' },
      grid: { left: 48, right: 16, top: 24, bottom: 28 },
      xAxis: { type: 'category', data: steps.map((s) => s.name) },
      yAxis: { type: 'value' },
      series: [
        {
          name: '辅助',
          type: 'bar',
          stack: 'b',
          itemStyle: { borderColor: 'transparent', color: 'transparent' },
          data: help,
          emphasis: { itemStyle: { color: 'transparent' } },
        },
        { name: '增加', type: 'bar', stack: 'b', data: pos, itemStyle: { color: '#22c55e' } },
        { name: '减少', type: 'bar', stack: 'b', data: neg, itemStyle: { color: '#ef4444' } },
      ],
    };
  }, [revenue, gp, roe]);

  return (
    <div>
      <LazyEChart option={option} style={{ height: 220, width: '100%' }} notMerge />
      <p style={{ fontSize: 11, color: 'var(--text-tertiary)', margin: '4px 0 0' }}>
        * 经营利润在缺绝对额时为示意代理，以表格硬指标为准。
      </p>
    </div>
  );
}

export function FinanceGauges({
  metrics,
}: {
  metrics: Record<string, number | null | undefined>;
}) {
  const roe = Number(metrics.roe ?? 0);
  const ocf = Number(metrics.ocf_to_profit ?? metrics.ocfps ?? 0);
  const debt = Number(metrics.debt_to_assets ?? 0);

  const gauge = (name: string, value: number, max: number) => ({
    type: 'gauge',
    min: 0,
    max,
    splitNumber: 4,
    radius: '88%',
    axisLine: { lineStyle: { width: 8 } },
    pointer: { width: 3 },
    detail: { fontSize: 12, formatter: '{value}' },
    data: [{ value: Number(value.toFixed(1)), name }],
    title: { fontSize: 11, offsetCenter: [0, '72%'] },
  });

  const option = useMemo(
    () => ({
      series: [
        { ...gauge('ROE%', Math.max(0, roe), 40), center: ['18%', '55%'] },
        { ...gauge('OCF/利润', Math.max(0, ocf), 3), center: ['50%', '55%'] },
        { ...gauge('资产负债%', Math.max(0, debt), 100), center: ['82%', '55%'] },
      ],
    }),
    [roe, ocf, debt]
  );

  return <LazyEChart option={option} style={{ height: 180, width: '100%' }} notMerge />;
}
