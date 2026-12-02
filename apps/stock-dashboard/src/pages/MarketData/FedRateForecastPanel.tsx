/**
 * 美联储利率预测面板 — 最近会议日概率饼图
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { LazyEChart } from '@/components/charts/LazyEChart';
import { Loading } from '@/components/common';
import styles from './MarketData.module.css';

export type Bucket = {
  label: string;
  probability: number;
  probability_pct?: number;
};

export type Meeting = {
  date_label: string;
  date: string;
  buckets: Bucket[];
};

export type ForecastPayload = {
  ok?: boolean;
  error?: string;
  category?: string;
  as_of?: string;
  source?: string;
  pic?: string;
  disclaimer?: string;
  nearest?: Meeting | null;
  meetings?: Meeting[];
};

function fmtPct(v: number) {
  return `${v.toFixed(1)}%`;
}

type Props = {
  /** 紧凑饼图（Portal 内） */
  compact?: boolean;
  /** 仅内容区：外壳由 WidgetChrome 提供 */
  contentOnly?: boolean;
  showBackLink?: boolean;
};

export function FedRateForecastPanel({
  compact = false,
  contentOnly = false,
  showBackLink = false,
}: Props) {
  const [data, setData] = useState<ForecastPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [meetingIdx, setMeetingIdx] = useState(0);
  /** 饼图扇区选中 → 高亮右侧对应行 */
  const [activeLabel, setActiveLabel] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch(`/api/macro/fed-rate-forecast?force=${force ? 1 : 0}`);
      const json = (await res.json()) as ForecastPayload;
      if (!json?.ok) {
        setData(json);
        setErr(json?.error || '加载失败');
        return;
      }
      setData(json);
      setMeetingIdx(0);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const meetings = data?.meetings || [];
  const meeting = meetings[meetingIdx] || data?.nearest || null;

  const pieColors = useMemo(
    () => ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4', '#84cc16'],
    []
  );

  const visibleBuckets = useMemo(
    () => (meeting?.buckets || []).filter((b) => b.probability > 0),
    [meeting]
  );

  const pieOption = useMemo(() => {
    const compactPie = compact || contentOnly;
    return {
      color: pieColors,
      // Portal 内禁用浮动 tip，改由右侧列表高亮反馈
      tooltip: contentOnly
        ? { show: false }
        : {
            trigger: 'item',
            formatter: (p: { name?: string; value?: number; percent?: number }) =>
              `${p.name}<br/>概率 ${fmtPct(Number(p.value || 0))}（扇区 ${Number(p.percent || 0).toFixed(1)}%）`,
          },
      legend: compactPie
        ? { show: false }
        : {
            bottom: 0,
            left: 'center',
            type: 'scroll',
            textStyle: { color: 'var(--text-secondary)', fontSize: 11 },
          },
      series: [
        {
          type: 'pie',
          // 紧凑态：饼图靠左填满左侧区域
          radius: compactPie ? ['42%', '78%'] : ['36%', '64%'],
          center: compactPie ? ['50%', '50%'] : ['50%', '46%'],
          avoidLabelOverlap: true,
          selectedMode: contentOnly ? 'single' : false,
          selectedOffset: 4,
          itemStyle: {
            borderRadius: 3,
            borderColor: 'var(--bg-secondary, #0f172a)',
            borderWidth: 1,
          },
          emphasis: contentOnly
            ? {
                scale: true,
                scaleSize: 6,
                itemStyle: { shadowBlur: 0 },
              }
            : undefined,
          label: compactPie
            ? { show: false }
            : {
                formatter: '{b}\n{c}%',
                color: 'var(--text-primary)',
                fontSize: 11,
              },
          data: visibleBuckets.map((b) => {
            const name = b.label.replace(/\(当前利率\)/g, '').trim();
            return {
              name,
              value: Number(b.probability.toFixed(2)),
              selected: contentOnly && activeLabel === name,
            };
          }),
        },
      ],
    };
  }, [visibleBuckets, compact, contentOnly, pieColors, activeLabel]);

  const pieEvents = useMemo(
    () => ({
      mouseover: (params: { name?: string; componentType?: string }) => {
        if (params?.componentType && params.componentType !== 'series') return;
        if (params?.name) setActiveLabel(params.name);
      },
      mouseout: () => setActiveLabel(null),
      globalout: () => setActiveLabel(null),
      click: (params: { name?: string; componentType?: string }) => {
        if (params?.componentType && params.componentType !== 'series') return;
        if (params?.name) setActiveLabel(params.name);
      },
    }),
    []
  );

  if (contentOnly) {
    return (
      <div className={styles.portalInner}>
        <div className={styles.pieSplit}>
          <div className={styles.pieSplitChart}>
            {loading && !data ? <div className={styles.portalEmpty}>加载中…</div> : null}
            {err ? <div className={styles.err}>{err}</div> : null}
            {meeting ? (
              <LazyEChart
                option={pieOption}
                style={{ height: '100%', width: '100%', minHeight: 0 }}
                notMerge
                onEvents={pieEvents}
              />
            ) : null}
            {!loading && !err && !meeting ? (
              <div className={styles.portalEmpty}>暂无数据</div>
            ) : null}
          </div>
          <ul className={styles.pieSplitLegend}>
            {(meeting?.buckets || []).map((b) => {
              const name = b.label.replace(/\(当前利率\)/g, '').trim();
              const colorIdx = visibleBuckets.findIndex((x) => x.label === b.label);
              const on = activeLabel === name;
              return (
                <li
                  key={b.label}
                  className={`${styles.pieSplitItem} ${on ? styles.pieSplitItemOn : ''}`}
                  onMouseEnter={() => setActiveLabel(name)}
                  onMouseLeave={() => setActiveLabel(null)}
                >
                  <span
                    className={styles.pieSplitSwatch}
                    style={{
                      background:
                        colorIdx >= 0
                          ? pieColors[colorIdx % pieColors.length]
                          : 'var(--border-primary)',
                    }}
                  />
                  <span className={styles.pieSplitName} title={b.label}>
                    {name}
                  </span>
                  <span className={styles.pieSplitPct}>{fmtPct(b.probability)}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <div className={styles.portalFoot}>
          <span>{meeting?.date_label || ''}</span>
          <span className={styles.portalFootActions}>
            <button
              type="button"
              className={styles.chromeRefresh}
              onClick={() => void load(true)}
              disabled={loading}
              title="刷新"
            >
              <RefreshCw size={12} />
            </button>
            <Link to="/data/fed-rate-forecast">详情</Link>
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        {showBackLink ? (
          <Link className={styles.back} to="/data">
            ← 数据目录
          </Link>
        ) : null}
        <div className={styles.titleRow}>
          <h1 className={styles.title}>{data?.category || '美联储利率预测'}</h1>
          <button
            type="button"
            className={styles.refreshBtn}
            onClick={() => void load(true)}
            disabled={loading}
          >
            <RefreshCw size={14} />
            刷新
          </button>
        </div>
        <p className={styles.subtitle}>
          最近会议日目标利率区间概率
          {meeting?.date_label ? ` · ${meeting.date_label}` : ''}
          {data?.as_of ? ` · 更新 ${data.as_of}` : ''}
        </p>
      </header>

      {loading && !data ? <Loading text="加载利率预测…" /> : null}
      {err ? <p className={styles.err}>{err}</p> : null}

      {meeting ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div>
              <h2 className={styles.panelTitle}>会议日 {meeting.date_label}</h2>
              <p className={styles.panelSub}>标准化日期 {meeting.date}</p>
            </div>
            {meetings.length > 1 ? (
              <div className={styles.meetingTabs}>
                {meetings.map((m, i) => (
                  <button
                    key={m.date}
                    type="button"
                    className={`${styles.meetingTab} ${i === meetingIdx ? styles.meetingTabOn : ''}`}
                    onClick={() => setMeetingIdx(i)}
                  >
                    {m.date_label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className={styles.pieWrap}>
            <LazyEChart option={pieOption} style={{ height: 360, width: '100%' }} notMerge />
          </div>

          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>目标利率区间</th>
                  <th>概率</th>
                </tr>
              </thead>
              <tbody>
                {(meeting.buckets || []).map((b) => (
                  <tr key={b.label}>
                    <td>{b.label}</td>
                    <td>{fmtPct(b.probability)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <p className={styles.disclaimer}>
        {data?.disclaimer || '不构成投资建议。'}
        {data?.source ? (
          <>
            {' '}
            <a href={data.source} target="_blank" rel="noreferrer">
              原始接口
            </a>
          </>
        ) : null}
      </p>
    </div>
  );
}
