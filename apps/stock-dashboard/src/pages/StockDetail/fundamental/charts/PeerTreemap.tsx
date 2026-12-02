import { useEffect, useMemo, useState } from 'react';
import { LazyEChart } from '@/components/charts/LazyEChart';
import { ModuleExplainer } from '../explain/ModuleExplainer';

type PeerItem = {
  code: string;
  name: string;
  totalMarketCap?: number | null;
  changePercent?: number | null;
  pe?: number | null;
  self?: boolean;
};

type PeerPayload = {
  ok?: boolean;
  board?: { name?: string } | null;
  items?: PeerItem[];
  data_gap?: boolean;
  message?: string;
};

/** quote_snapshot.total_market_cap 现网多为「亿元」量级 */
function formatCap(v: number) {
  if (!Number.isFinite(v) || v <= 0) return '--';
  if (v >= 1e8) return `${(v / 1e8).toFixed(1)} 亿` /* 若偶发存「元」 */;
  if (v >= 100) return `${v.toFixed(0)} 亿`;
  if (v >= 1) return `${v.toFixed(1)} 亿`;
  return `${(v * 10000).toFixed(0)} 万`;
}

export function PeerTreemap({ code }: { code: string }) {
  const [data, setData] = useState<PeerPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    setErr(null);
    fetch(`/api/research/fundamental/peer-treemap/${encodeURIComponent(code)}?limit=36`)
      .then((r) => r.json())
      .then((j: PeerPayload) => {
        if (!cancelled) setData(j);
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  const option = useMemo(() => {
    const items = (data?.items || []).filter((x) => (x.totalMarketCap || 0) > 0);
    return {
      tooltip: {
        formatter: (p: { data?: PeerItem & { value?: number } }) => {
          const d = p?.data;
          if (!d) return '';
          const ch = d.changePercent;
          const chText =
            ch == null ? '--' : `${ch > 0 ? '+' : ''}${ch.toFixed(2)}%`;
          return `${d.name}（${d.code}）<br/>市值 ${formatCap(Number(d.value || 0))}<br/>涨跌 ${chText}${
            d.pe != null ? `<br/>PE ${d.pe}` : ''
          }${d.self ? '<br/>当前标的' : ''}`;
        },
      },
      series: [
        {
          type: 'treemap',
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          label: {
            show: true,
            formatter: '{b}',
            fontSize: 11,
          },
          upperLabel: { show: false },
          itemStyle: {
            borderColor: 'var(--bg-primary, #0f172a)',
            borderWidth: 2,
            gapWidth: 2,
          },
          data: items.map((it) => {
            const ch = it.changePercent ?? 0;
            const tone =
              ch > 0 ? 'rgba(34,197,94,0.55)' : ch < 0 ? 'rgba(239,68,68,0.55)' : 'rgba(148,163,184,0.45)';
            return {
              ...it,
              name: it.name,
              value: it.totalMarketCap || 0,
              itemStyle: {
                color: tone,
                borderColor: it.self ? '#3b82f6' : undefined,
                borderWidth: it.self ? 3 : undefined,
              },
            };
          }),
        },
      ],
    };
  }, [data]);

  return (
    <div>
      <ModuleExplainer moduleId="space_treemap" compact code={code} />
      <p style={{ margin: '4px 0 8px', fontSize: 12, color: 'var(--text-tertiary)' }}>
        {data?.board?.name
          ? `同业板块：${data.board.name}（按总市值）`
          : data?.message || '加载同业树图…'}
      </p>
      {err ? (
        <p style={{ color: 'var(--danger, #ef4444)', fontSize: 12 }}>{err}</p>
      ) : data?.data_gap || !(data?.items || []).length ? (
        <p style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>暂无同业市值数据（data_gap）</p>
      ) : (
        <LazyEChart option={option} style={{ height: 260, width: '100%' }} notMerge />
      )}
    </div>
  );
}
