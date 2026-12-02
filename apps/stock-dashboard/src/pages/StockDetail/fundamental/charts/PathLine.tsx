import { useMemo } from 'react';
import { LazyEChart } from '@/components/charts/LazyEChart';
import type { PathRow } from '../store/calc';

export function PathLine({ path }: { path: PathRow[] }) {
  const option = useMemo(
    () => ({
      tooltip: { trigger: 'axis' },
      legend: { data: ['rev_pool', 'op_pool'], textStyle: { fontSize: 11 } },
      grid: { left: 40, right: 16, top: 36, bottom: 28 },
      xAxis: {
        type: 'category',
        data: path.map((r) => `Y${r.year}`),
      },
      yAxis: { type: 'value', name: '亿元', nameTextStyle: { fontSize: 10 } },
      series: [
        {
          name: 'rev_pool',
          type: 'line',
          smooth: true,
          data: path.map((r) => r.rev_pool),
        },
        {
          name: 'op_pool',
          type: 'line',
          smooth: true,
          data: path.map((r) => r.op_pool),
        },
      ],
    }),
    [path]
  );
  return <LazyEChart option={option} style={{ height: 220, width: '100%' }} notMerge />;
}
