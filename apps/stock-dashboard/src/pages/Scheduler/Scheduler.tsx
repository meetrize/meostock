/**
 * 定时任务：同花顺概念 / 东财板块概念 / 财经日历同步等
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Clock, Play, RefreshCw, Square, ToggleLeft, ToggleRight } from 'lucide-react';
import { Card, Loading, Empty, useToast } from '@/components/common';
import styles from './Scheduler.module.css';

type Job = {
  id: string;
  name: string;
  job_type: string;
  enabled: boolean;
  interval_minutes: number;
  last_run_at?: number | null;
  next_run_at?: number | null;
  last_status?: string | null;
  last_error?: string | null;
  last_result?: Record<string, unknown> | null;
};

type JobRun = {
  id: number;
  job_id: string;
  started_at: number;
  finished_at?: number | null;
  status: string;
  message?: string | null;
};

type SyncProgress = {
  active?: boolean;
  phase?: string;
  mode?: string;
  market?: string;
  trade_date?: string;
  done?: number;
  total?: number;
  done_days?: number;
  total_days?: number;
  ok_count?: number;
  failed?: number;
  tagged?: number;
  removed?: number;
  skipped?: number;
  inserted?: number;
  updated?: number;
  unchanged?: number;
  judged?: number;
  title_only?: number;
  pdf_ok?: number;
  pdf_fail?: number;
  errors?: number;
  current_code?: string;
  current_name?: string;
  current_id?: string;
  current_title?: string;
  backfill_done?: number;
  backfill_pending?: number;
  universe?: number;
  pending?: number;
  db_ok?: number;
  written?: number;
  held?: number;
  last_status?: string | null;
  last_detail?: string | null;
  started_at?: number | null;
  message?: string;
  last_error?: string | null;
  source?: string;
  stats?: {
    total?: number;
    stocks?: number;
    source?: string;
    by_market?: Record<string, number>;
    backfill?: {
      tracked?: number;
      backfill_done?: number;
      pending?: number;
    };
  };
};

function fmtTime(ts?: number | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return '—';
  }
}

function jobProgressKey(jobType: string): string | null {
  if (jobType === 'ths_concept_sync') return 'ths';
  if (jobType === 'em_board_sync') return 'em';
  if (jobType === 'finance_calendar_sync') return 'cal';
  if (jobType === 'cninfo_announcement_sync') return 'cninfo';
  if (jobType === 'cninfo_announcement_impact') return 'cninfoImpact';
  if (jobType === 'irm_qa_sync') return 'irmQa';
  if (jobType === 'irm_cninfo_sz_track') return 'irmCninfoSz';
  if (jobType === 'irm_sseinfo_sh_track') return 'irmSseinfoSh';
  if (jobType === 'listed_company_controllers_sync') return 'listedCtrl';
  return null;
}

export function Scheduler() {
  const toast = useToast();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [runs, setRuns] = useState<JobRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [thsProgress, setThsProgress] = useState<SyncProgress | null>(null);
  const [emProgress, setEmProgress] = useState<SyncProgress | null>(null);
  const [calProgress, setCalProgress] = useState<SyncProgress | null>(null);
  const [cninfoProgress, setCninfoProgress] = useState<SyncProgress | null>(null);
  const [cninfoImpactProgress, setCninfoImpactProgress] = useState<SyncProgress | null>(null);
  const [irmQaProgress, setIrmQaProgress] = useState<SyncProgress | null>(null);
  const [irmCninfoSzProgress, setIrmCninfoSzProgress] = useState<SyncProgress | null>(null);
  const [irmSseinfoShProgress, setIrmSseinfoShProgress] = useState<SyncProgress | null>(null);
  const [listedCtrlProgress, setListedCtrlProgress] = useState<SyncProgress | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [stoppingIrm, setStoppingIrm] = useState(false);
  const [stoppingCninfoSz, setStoppingCninfoSz] = useState(false);
  const [stoppingSseinfoSh, setStoppingSseinfoSh] = useState(false);
  const [stoppingListedCtrl, setStoppingListedCtrl] = useState(false);

  // 顶部条：优先显示正在跑的任务；巨潮等详细进度仍在各自卡片内
  const activeProgress = useMemo(() => {
    if (listedCtrlProgress?.active) return listedCtrlProgress;
    if (calProgress?.active) return calProgress;
    if (emProgress?.active) return emProgress;
    if (thsProgress?.active) return thsProgress;
    return thsProgress?.message
      ? thsProgress
      : emProgress?.message
        ? emProgress
        : calProgress?.message
          ? calProgress
          : listedCtrlProgress?.message
            ? listedCtrlProgress
            : null;
  }, [calProgress, emProgress, thsProgress, listedCtrlProgress]);

  const load = useCallback(async () => {
    try {
      const [
        jRes,
        rRes,
        thsRes,
        emRes,
        calRes,
        cninfoRes,
        cninfoImpactRes,
        cninfoStatsRes,
        irmQaRes,
        irmCninfoSzRes,
        irmSseinfoShRes,
        listedCtrlRes,
      ] = await Promise.all([
          fetch('/api/scheduler/jobs'),
          fetch('/api/scheduler/runs?limit=30'),
          fetch('/api/scheduler/ths-concept/progress'),
          fetch('/api/scheduler/em-board/progress'),
          fetch('/api/scheduler/finance-calendar/progress'),
          fetch('/api/scheduler/cninfo-announcement/progress'),
          fetch('/api/scheduler/cninfo-announcement-impact/progress'),
          fetch('/api/cninfo/stats'),
          fetch('/api/scheduler/irm-qa/progress'),
          fetch('/api/scheduler/irm-cninfo-sz/progress'),
          fetch('/api/scheduler/irm-sseinfo-sh/progress'),
          fetch('/api/scheduler/listed-company-controllers/progress'),
        ]);
      const jData = await jRes.json().catch(() => ({}));
      const rData = await rRes.json().catch(() => ({}));
      const thsData = await thsRes.json().catch(() => ({}));
      const emData = await emRes.json().catch(() => ({}));
      const calData = await calRes.json().catch(() => ({}));
      const cninfoData = await cninfoRes.json().catch(() => ({}));
      const cninfoImpactData = await cninfoImpactRes.json().catch(() => ({}));
      const cninfoStats = await cninfoStatsRes.json().catch(() => ({}));
      const irmQaData = await irmQaRes.json().catch(() => ({}));
      const irmCninfoSzData = await irmCninfoSzRes.json().catch(() => ({}));
      const irmSseinfoShData = await irmSseinfoShRes.json().catch(() => ({}));
      const listedCtrlData = await listedCtrlRes.json().catch(() => ({}));
      if (jData?.ok && Array.isArray(jData.jobs)) setJobs(jData.jobs);
      if (rData?.ok && Array.isArray(rData.runs)) setRuns(rData.runs);
      if (thsData?.ok) setThsProgress(thsData);
      if (emData?.ok) setEmProgress(emData);
      if (calData?.ok) setCalProgress(calData);
      if (cninfoImpactData?.ok) setCninfoImpactProgress(cninfoImpactData);
      if (irmQaData?.ok) setIrmQaProgress(irmQaData);
      if (irmCninfoSzData?.ok) setIrmCninfoSzProgress(irmCninfoSzData);
      if (irmSseinfoShData?.ok) setIrmSseinfoShProgress(irmSseinfoShData);
      if (listedCtrlData?.ok) setListedCtrlProgress(listedCtrlData);
      if (cninfoData?.ok) {
        const merged: SyncProgress = { ...cninfoData };
        // 用 stats 补全卡片上的全市场回填数（即使任务空闲）
        if (cninfoStats?.ok) {
          merged.universe = Number(cninfoStats.stocks) || merged.universe;
          merged.backfill_done = Number(cninfoStats.backfill_done) || merged.backfill_done;
          merged.backfill_pending =
            Number(cninfoStats.backfill_pending) || merged.backfill_pending;
        }
        setCninfoProgress(merged);
      } else if (cninfoStats?.ok) {
        setCninfoProgress({
          active: false,
          universe: Number(cninfoStats.stocks) || 0,
          backfill_done: Number(cninfoStats.backfill_done) || 0,
          backfill_pending: Number(cninfoStats.backfill_pending) || 0,
          message: '',
        });
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(id);
  }, [load]);

  const patchJob = async (job: Job, patch: { enabled?: boolean; interval_minutes?: number }) => {
    setBusyId(job.id);
    try {
      const res = await fetch(`/api/scheduler/jobs/${encodeURIComponent(job.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `更新失败 ${res.status}`);
      toast.success('已更新任务配置');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const runJob = async (job: Job, mode?: 'full' | 'fill') => {
    setBusyId(job.id);
    try {
      const qs = mode ? `?mode=${encodeURIComponent(mode)}` : '';
      const res = await fetch(
        `/api/scheduler/jobs/${encodeURIComponent(job.id)}/run${qs}`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || data?.running || `启动失败 ${res.status}`);
      const startedLabel =
        mode === 'full' ? '全量同步' : mode === 'fill' ? '同步补充' : job.name;
      toast.success(`已启动：${startedLabel}`);
      // 启动后立刻放开按钮，避免长轮询期间「停止」一直 disabled
      setBusyId(null);
      await load();

      // 财经日历 / 巨潮公告 / 互动问答：轮询进度并给出成功/失败结果提示
      if (
        job.job_type === 'finance_calendar_sync' ||
        job.job_type === 'cninfo_announcement_sync' ||
        job.job_type === 'cninfo_announcement_impact' ||
        job.job_type === 'irm_qa_sync' ||
        job.job_type === 'irm_cninfo_sz_track' ||
        job.job_type === 'irm_sseinfo_sh_track' ||
        job.job_type === 'listed_company_controllers_sync'
      ) {
        const progressUrl =
          job.job_type === 'cninfo_announcement_sync'
            ? '/api/scheduler/cninfo-announcement/progress'
            : job.job_type === 'cninfo_announcement_impact'
              ? '/api/scheduler/cninfo-announcement-impact/progress'
              : job.job_type === 'irm_qa_sync'
                ? '/api/scheduler/irm-qa/progress'
                : job.job_type === 'irm_cninfo_sz_track'
                  ? '/api/scheduler/irm-cninfo-sz/progress'
                  : job.job_type === 'irm_sseinfo_sh_track'
                    ? '/api/scheduler/irm-sseinfo-sh/progress'
                    : job.job_type === 'listed_company_controllers_sync'
                      ? '/api/scheduler/listed-company-controllers/progress'
                      : '/api/scheduler/finance-calendar/progress';
        const maxPoll =
          job.job_type === 'cninfo_announcement_sync'
            ? 900
            : job.job_type === 'cninfo_announcement_impact'
              ? 400
              : job.job_type === 'irm_qa_sync'
                ? 1200
                : job.job_type === 'listed_company_controllers_sync'
                  ? 2400
                  : job.job_type === 'irm_cninfo_sz_track' ||
                      job.job_type === 'irm_sseinfo_sh_track'
                    ? 300
                    : 120;
        let sawActive = false;
        for (let i = 0; i < maxPoll; i += 1) {
          await new Promise((r) => setTimeout(r, 800));
          const pRes = await fetch(progressUrl);
          const pData = await pRes.json().catch(() => ({}));
          if (pData?.ok) {
            if (job.job_type === 'cninfo_announcement_sync') setCninfoProgress(pData);
            else if (job.job_type === 'cninfo_announcement_impact')
              setCninfoImpactProgress(pData);
            else if (job.job_type === 'irm_qa_sync') setIrmQaProgress(pData);
            else if (job.job_type === 'irm_cninfo_sz_track') setIrmCninfoSzProgress(pData);
            else if (job.job_type === 'irm_sseinfo_sh_track') setIrmSseinfoShProgress(pData);
            else if (job.job_type === 'listed_company_controllers_sync')
              setListedCtrlProgress(pData);
            else setCalProgress(pData);
            if (pData.active) sawActive = true;
            if (sawActive && !pData.active) {
              if (pData.phase === 'cancelled') {
                toast.success(pData.message || '已停止');
              } else if (pData.phase === 'error') {
                toast.error(pData.last_error || pData.message || '同步失败');
              } else {
                // 单票失败只记在 last_error，整轮 done 仍算完成
                toast.success(pData.message || '同步完成');
              }
              await load();
              break;
            }
          }
        }
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const stopIrmQa = async () => {
    if (stoppingIrm) return;
    setStoppingIrm(true);
    try {
      const res = await fetch('/api/scheduler/irm-qa/stop', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `停止失败 ${res.status}`);
      if (data.cancelled) toast.success(data.message || '已请求停止');
      else toast.info(data.message || '当前无进行中的任务');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setStoppingIrm(false);
    }
  };

  const stopCninfoSz = async () => {
    if (stoppingCninfoSz) return;
    setStoppingCninfoSz(true);
    try {
      const res = await fetch('/api/scheduler/irm-cninfo-sz/stop', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `停止失败 ${res.status}`);
      if (data.cancelled) toast.success(data.message || '已请求停止');
      else toast.info(data.message || '当前无进行中的任务');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setStoppingCninfoSz(false);
    }
  };

  const stopSseinfoSh = async () => {
    if (stoppingSseinfoSh) return;
    setStoppingSseinfoSh(true);
    try {
      const res = await fetch('/api/scheduler/irm-sseinfo-sh/stop', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `停止失败 ${res.status}`);
      if (data.cancelled) toast.success(data.message || '已请求停止');
      else toast.info(data.message || '当前无进行中的任务');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setStoppingSseinfoSh(false);
    }
  };

  const stopListedCtrl = async () => {
    if (stoppingListedCtrl) return;
    setStoppingListedCtrl(true);
    try {
      const res = await fetch('/api/scheduler/listed-company-controllers/stop', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `停止失败 ${res.status}`);
      if (data.cancelled) toast.success(data.message || '已请求停止');
      else toast.info(data.message || '当前无进行中的任务');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setStoppingListedCtrl(false);
    }
  };

  const progressFor = (jobType: string): SyncProgress | null => {
    const key = jobProgressKey(jobType);
    if (key === 'ths') return thsProgress;
    if (key === 'em') return emProgress;
    if (key === 'cal') return calProgress;
    if (key === 'cninfo') return cninfoProgress;
    if (key === 'cninfoImpact') return cninfoImpactProgress;
    if (key === 'irmQa') return irmQaProgress;
    if (key === 'irmCninfoSz') return irmCninfoSzProgress;
    if (key === 'irmSseinfoSh') return irmSseinfoShProgress;
    if (key === 'listedCtrl') return listedCtrlProgress;
    return null;
  };

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>
            <Clock size={18} />
            定时任务
          </h2>
          <p className={styles.desc}>
            东财/同花顺板块概念与财经日历定时入库后，页面优先读库；日历任务默认夜间 02:00 同步。
          </p>
        </div>
        <button type="button" className={styles.refreshBtn} onClick={() => void load()}>
          <RefreshCw size={14} className={activeProgress?.active ? styles.spin : undefined} />
          刷新
        </button>
      </div>

      {activeProgress?.active && (
        <div className={styles.progressBar}>
          <div className={styles.progressText}>
            {activeProgress.current_code
              ? `当前 ${activeProgress.current_code} ${activeProgress.current_name || ''} · `
              : ''}
            {activeProgress.message || '同步中…'}
            {activeProgress.total ? ` · 本轮 ${activeProgress.done ?? 0}/${activeProgress.total}` : ''}
            {typeof activeProgress.backfill_pending === 'number' &&
            typeof activeProgress.universe === 'number' &&
            activeProgress.universe > 0
              ? ` · 全市场已回填 ${activeProgress.backfill_done ?? 0}/${activeProgress.universe}`
              : ''}
            {typeof activeProgress.tagged === 'number' ? ` · 标注 ${activeProgress.tagged}` : ''}
          </div>
          <div className={styles.progressTrack}>
            <div
              className={styles.progressFill}
              style={{
                width: `${
                  activeProgress.total
                    ? Math.min(
                        100,
                        Math.round(((activeProgress.done || 0) / activeProgress.total) * 100)
                      )
                    : 8
                }%`,
              }}
            />
          </div>
        </div>
      )}

      <Card title="任务列表" padding="md">
        {loading ? (
          <Loading text="加载任务…" />
        ) : jobs.length === 0 ? (
          <Empty title="暂无任务" />
        ) : (
          <div className={styles.jobList}>
            {jobs.map((job, index) => {
              const p = progressFor(job.job_type);
              // 有进度接口的任务以 progress.active 为准，避免重启后库内残留 running 误显「停止」
              const hasLiveProgress = Boolean(jobProgressKey(job.job_type));
              const running = hasLiveProgress
                ? Boolean(p?.active)
                : job.last_status === 'running';
              const statusLabel = running
                ? 'running'
                : job.last_status === 'running'
                  ? 'idle'
                  : job.last_status || 'idle';
              return (
                <motion.div
                  key={job.id}
                  className={styles.jobCard}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(index, 8) * 0.03 }}
                >
                  <div className={styles.jobMain}>
                    <h3 className={styles.jobName}>{job.name}</h3>
                    <div className={styles.jobMeta}>
                      <span>类型 {job.job_type}</span>
                      <span>间隔 {job.interval_minutes} 分钟</span>
                      <span>状态 {statusLabel}</span>
                    </div>
                    <div className={styles.jobMeta}>
                      <span>上次 {fmtTime(job.last_run_at)}</span>
                      <span>下次 {fmtTime(job.next_run_at)}</span>
                    </div>
                    {job.last_error ? (
                      <div className={styles.jobError}>{job.last_error}</div>
                    ) : null}
                    {job.job_type === 'ths_concept_sync' ? (
                      <div className={styles.jobHint}>
                        按同花顺个股概念严格对齐成份；列表/详情读库。
                      </div>
                    ) : null}
                    {job.job_type === 'em_board_sync' ? (
                      <div className={styles.jobHint}>
                        定时只刷东财概念资金流/行业目录；个股 F10 对齐请在板块页点「同步东财概念个股」。
                      </div>
                    ) : null}
                    {job.job_type === 'finance_calendar_sync' ? (
                      <div className={styles.jobHint}>
                        拉取东财未来约 30 天财经日历（会议/经济数据/其他），增量 upsert 到本地库。
                      </div>
                    ) : null}
                    {job.job_type === 'cninfo_announcement_sync' ? (
                      <div className={styles.jobHint}>
                        每天 02:00 全市场同步巨潮近两年回填 + 近 14
                        日增量；「立即运行」不改下次深夜排期。侧栏打开未入库个股仍会按需即时拉取。
                      </div>
                    ) : null}
                    {job.job_type === 'cninfo_announcement_impact' ? (
                      <div className={styles.jobHint}>
                        每天 03:00（同步后）对近 14 日全部待评估公告做四级影响力评估（标题全量
                        + 候选 PDF/LLM）。「立即运行」不改下次深夜排期。需已配置 AI
                        模型才做正文判定。
                      </div>
                    ) : null}
                    {job.job_type === 'irm_qa_sync' ? (
                      <div className={styles.jobHint}>
                        每天 02:30 从全景网（ir.p5w.net）按股票回填近两年已回复问答，完成后改近 14
                        日增量；独立库 irm_qa.db。「立即运行」不改下次排期，可随时停止。
                      </div>
                    ) : null}
                    {job.job_type === 'irm_cninfo_sz_track' ? (
                      <div className={styles.jobHint}>
                        每 2 小时跟踪深证互动易（irm.cninfo.com.cn）全站当日新问答；标题+日期去重，已有则跳过，可补全答复。
                      </div>
                    ) : null}
                    {job.job_type === 'irm_sseinfo_sh_track' ? (
                      <div className={styles.jobHint}>
                        每 2 小时跟踪上证 e 互动（sns.sseinfo.com）feeds 当日新问答；翻页至非今日内容，标题+日期去重入库。
                      </div>
                    ) : null}
                    {(job.job_type === 'irm_qa_sync' ||
                      job.job_type === 'irm_cninfo_sz_track' ||
                      job.job_type === 'irm_sseinfo_sh_track') &&
                    p ? (
                      <div className={running ? styles.jobProgressLive : styles.jobProgressIdle}>
                        <div className={styles.jobProgressTitle}>
                          {running ? '同步中' : '上次同步'}
                          {p.market ? ` · ${p.market === 'sh' ? '上证' : p.market === 'sz' ? '深证' : p.market}` : ''}
                          {p.trade_date ? ` · ${p.trade_date}` : ''}
                          {typeof p.stats?.source === 'string' || p.source
                            ? ` · 源 ${String(
                                p.source ||
                                  p.stats?.source ||
                                  (job.job_type === 'irm_cninfo_sz_track'
                                    ? 'cninfo'
                                    : job.job_type === 'irm_sseinfo_sh_track'
                                      ? 'sseinfo'
                                      : 'p5w')
                              )}`
                            : ''}
                        </div>
                        {running && (p.current_code || p.current_name) ? (
                          <div className={styles.jobProgressStock}>
                            <span className={styles.jobProgressStockCode}>
                              {p.current_code || '—'}
                            </span>
                            <span className={styles.jobProgressStockName}>
                              {p.current_name || ''}
                            </span>
                          </div>
                        ) : null}
                        <div className={styles.jobProgressMeta}>
                          {job.job_type === 'irm_cninfo_sz_track' ||
                          job.job_type === 'irm_sseinfo_sh_track'
                            ? `本轮页 ${p.done ?? 0}/${p.total ?? '—'}`
                            : `本轮股 ${p.done ?? p.done_days ?? 0}/${p.total ?? p.total_days ?? '—'}`}
                          {typeof p.inserted === 'number' ? ` · 新增 ${p.inserted}` : ''}
                          {typeof p.updated === 'number' && p.updated > 0
                            ? ` · 补答复 ${p.updated}`
                            : ''}
                          {typeof p.unchanged === 'number' ? ` · 跳过 ${p.unchanged}` : ''}
                          {typeof p.stats?.total === 'number'
                            ? ` · 库内 ${p.stats.total}`
                            : ''}
                          {job.job_type === 'irm_qa_sync' &&
                          typeof p.stats?.backfill?.backfill_done === 'number'
                            ? ` · 已回填 ${p.stats.backfill.backfill_done} 只`
                            : ''}
                        </div>
                        {running && (p.total || p.total_days) ? (
                          <div className={styles.progressTrack}>
                            <div
                              className={styles.progressFill}
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.round(
                                    (((p.done ?? p.done_days ?? 0) as number) /
                                      ((p.total ?? p.total_days ?? 1) as number)) *
                                      100
                                  )
                                )}%`,
                              }}
                            />
                          </div>
                        ) : null}
                        {p.message ? (
                          <div className={styles.jobProgressMsg}>{p.message}</div>
                        ) : null}
                      </div>
                    ) : null}
                    {job.job_type === 'cninfo_announcement_impact' && p ? (
                      <div className={running ? styles.jobProgressLive : styles.jobProgressIdle}>
                        <div className={styles.jobProgressTitle}>
                          {running ? '评估中' : '上次评估'}
                        </div>
                        <div className={styles.jobProgressMeta}>
                          本轮 {p.done ?? 0}/{p.total ?? '—'}
                          {typeof p.judged === 'number' ? ` · LLM ${p.judged}` : ''}
                          {typeof p.title_only === 'number' ? ` · 标题 ${p.title_only}` : ''}
                          {typeof p.pdf_ok === 'number' ? ` · PDF ${p.pdf_ok}` : ''}
                        </div>
                        {running && p.total ? (
                          <div className={styles.progressTrack}>
                            <div
                              className={styles.progressFill}
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.round(((p.done || 0) / p.total) * 100)
                                )}%`,
                              }}
                            />
                          </div>
                        ) : null}
                        {p.message ? (
                          <div className={styles.jobProgressMsg}>{p.message}</div>
                        ) : null}
                      </div>
                    ) : null}
                    {job.job_type === 'cninfo_announcement_sync' ? (
                      <div className={running ? styles.jobProgressLive : styles.jobProgressIdle}>
                        {running ? (
                          <>
                            <div className={styles.jobProgressTitle}>
                              同步中
                              {p?.current_code
                                ? ` · ${p.current_code} ${p.current_name || ''}`.trim()
                                : ''}
                            </div>
                            <div className={styles.jobProgressMeta}>
                              本轮 {p?.done ?? 0}/{p?.total ?? '—'}
                              {typeof p?.inserted === 'number' ? ` · 新增 ${p.inserted}` : ''}
                            </div>
                            <div className={styles.progressTrack}>
                              <div
                                className={styles.progressFill}
                                style={{
                                  width: `${
                                    p?.total
                                      ? Math.min(
                                          100,
                                          Math.round(((p.done || 0) / p.total) * 100)
                                        )
                                      : 8
                                  }%`,
                                }}
                              />
                            </div>
                            <div className={styles.jobProgressMeta}>
                              {typeof p?.universe === 'number' && p.universe > 0
                                ? `全市场已回填 ${p.backfill_done ?? 0}/${p.universe}（待 ${p.backfill_pending ?? '—'}）`
                                : ''}
                            </div>
                            {typeof p?.universe === 'number' && p.universe > 0 ? (
                              <div className={styles.progressTrack}>
                                <div
                                  className={styles.progressFillMuted}
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.round(
                                        ((p.backfill_done || 0) / p.universe) * 100
                                      )
                                    )}%`,
                                  }}
                                />
                              </div>
                            ) : null}
                            <div className={styles.jobProgressMsg}>{p?.message || '…'}</div>
                          </>
                        ) : (
                          <>
                            <div className={styles.jobProgressTitle}>回填进度</div>
                            <div className={styles.jobProgressMeta}>
                              {typeof p?.universe === 'number' && p.universe > 0
                                ? `全市场已回填 ${p.backfill_done ?? 0}/${p.universe}（待 ${p.backfill_pending ?? 0}）`
                                : '尚未开始或进度未加载'}
                              {typeof p?.inserted === 'number' && p.message
                                ? ` · 上次新增 ${p.inserted}`
                                : ''}
                            </div>
                            {typeof p?.universe === 'number' && p.universe > 0 ? (
                              <div className={styles.progressTrack}>
                                <div
                                  className={styles.progressFillMuted}
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.round(
                                        ((p.backfill_done || 0) / p.universe) * 100
                                      )
                                    )}%`,
                                  }}
                                />
                              </div>
                            ) : null}
                            {p?.message ? (
                              <div className={styles.jobProgressMsg}>上次：{p.message}</div>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : null}
                    {job.job_type === 'listed_company_controllers_sync' ? (
                      <div className={styles.jobHint}>
                        每天 22:00 增量同步（20 小时内已成功的跳过）。「全量同步」重拉全部 A 股；「同步补充」只补还没有实际控制人的股票。请求按人工节奏随机间隔，可随时停止。
                      </div>
                    ) : job.job_type === 'cn_ytd_secondary_recalc' ? (
                      <div className={styles.jobHint}>
                        把 A 股「年初至今」改成纯二级市场口径：年内新股按上市首日收盘起算（不含打新）。快照同步与收盘日
                        K 补全后会自动跑；新股日 K 刚入库、或排名看起来含发行价时，可点「立即运行」手动重算。
                      </div>
                    ) : null}
                    {job.job_type === 'listed_company_controllers_sync' && p ? (
                      <div className={running ? styles.jobProgressLive : styles.jobProgressIdle}>
                        {running ? (
                          <>
                            <div className={styles.jobProgressTitle}>
                              {p.mode === 'full'
                                ? '全量 · '
                                : p.mode === 'fill'
                                  ? '补充 · '
                                  : p.mode === 'incremental'
                                    ? '增量 · '
                                    : ''}
                              {p.phase === 'prepare'
                                ? '准备中'
                                : p.phase === 'cancelling'
                                  ? '正在停止'
                                  : p.phase === 'request'
                                    ? '请求理杏仁中'
                                    : p.phase === 'idle'
                                      ? '随机停顿中'
                                    : p.phase === 'save'
                                      ? '写入数据库'
                                      : p.phase === 'skip'
                                        ? '跳过已同步'
                                        : '同步中'}
                              {p.current_code
                                ? ` · ${p.current_code} ${p.current_name || ''}`.trim()
                                : ''}
                            </div>
                            {p.current_code ? (
                              <div className={styles.jobProgressStock}>
                                <span className={styles.jobProgressStockCode}>
                                  {p.current_code}
                                </span>
                                <span className={styles.jobProgressStockName}>
                                  {p.current_name || ''}
                                </span>
                              </div>
                            ) : null}
                            <div className={styles.jobProgressMeta}>
                              本轮 {p.done ?? 0}/{p.total ?? '—'}
                              {typeof p.ok_count === 'number' ? ` · 成功 ${p.ok_count}` : ''}
                              {typeof p.failed === 'number' ? ` · 失败 ${p.failed}` : ''}
                              {typeof p.skipped === 'number' ? ` · 跳过 ${p.skipped}` : ''}
                              {typeof p.written === 'number' ? ` · 写入 ${p.written}` : ''}
                              {p.mode === 'fill' && typeof p.held === 'number'
                                ? ` · 已有实控人跳过 ${p.held}`
                                : ''}
                            </div>
                            <div className={styles.progressTrack}>
                              <div
                                className={styles.progressFill}
                                style={{
                                  width: `${
                                    p.total
                                      ? Math.min(
                                          100,
                                          Math.round(((p.done || 0) / p.total) * 100)
                                        )
                                      : 8
                                  }%`,
                                }}
                              />
                            </div>
                            {typeof p.universe === 'number' && p.universe > 0 ? (
                              <div className={styles.jobProgressMeta}>
                                库内成功 {p.db_ok ?? 0}/{p.universe}
                                {typeof p.pending === 'number' ? `（待 ${p.pending}）` : ''}
                              </div>
                            ) : null}
                            {p.last_status ? (
                              <div className={styles.jobProgressMeta}>
                                上一只{' '}
                                {p.last_status === 'ok'
                                  ? '成功'
                                  : p.last_status === 'fail'
                                    ? '失败'
                                    : '跳过'}
                                {p.last_detail ? ` · ${p.last_detail}` : ''}
                              </div>
                            ) : null}
                            <div className={styles.jobProgressMsg}>{p.message || '…'}</div>
                            {p.last_error ? (
                              <div className={styles.jobError}>{p.last_error}</div>
                            ) : null}
                          </>
                        ) : (
                          <>
                            <div className={styles.jobProgressTitle}>库内进度</div>
                            <div className={styles.jobProgressMeta}>
                              {typeof p.universe === 'number' && p.universe > 0
                                ? `已成功 ${p.db_ok ?? p.ok_count ?? 0}/${p.universe}（待 ${p.pending ?? 0}）`
                                : '尚未开始或进度未加载'}
                            </div>
                            {typeof p.universe === 'number' && p.universe > 0 ? (
                              <div className={styles.progressTrack}>
                                <div
                                  className={styles.progressFillMuted}
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.round(
                                        (((p.db_ok ?? p.ok_count) as number) || 0) /
                                          p.universe *
                                          100
                                      )
                                    )}%`,
                                  }}
                                />
                              </div>
                            ) : null}
                            {p.message ? (
                              <div className={styles.jobProgressMsg}>上次：{p.message}</div>
                            ) : null}
                            {p.last_error ? (
                              <div className={styles.jobError}>{p.last_error}</div>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : null}
                    {job.job_type === 'cn_daily_eod_patch' ? (
                      <div className={styles.jobHint}>
                        A 股收盘后用全市场快照补写当日日 K（含指数），供行情与 portal 曲线读盘。
                      </div>
                    ) : null}
                    {String(job.job_type || '').startsWith('portal_kline_eod_') ? (
                      <div className={styles.jobHint}>
                        Dashboard portal 面积图日 K：按该市场盘后拉取并写入本地库（历史读盘、当日/缺口才打网）。
                      </div>
                    ) : null}
                    {job.job_type === 'finance_calendar_sync' && p?.active ? (
                      <div className={styles.jobHint}>
                        进度 {p.message || '同步中…'}
                        {p.total ? ` · ${p.done ?? 0}/${p.total}` : ''}
                      </div>
                    ) : null}
                  </div>
                  <div className={styles.jobActions}>
                    <label className={styles.intervalBox}>
                      间隔
                      <input
                        type="number"
                        min={5}
                        step={5}
                        className={styles.intervalInput}
                        value={job.interval_minutes}
                        disabled={busyId === job.id}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (!Number.isFinite(v) || v < 5) return;
                          setJobs((prev) =>
                            prev.map((x) =>
                              x.id === job.id ? { ...x, interval_minutes: v } : x
                            )
                          );
                        }}
                        onBlur={() =>
                          void patchJob(job, { interval_minutes: job.interval_minutes })
                        }
                      />
                      分
                    </label>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      disabled={busyId === job.id}
                      onClick={() => void patchJob(job, { enabled: !job.enabled })}
                      title={job.enabled ? '关闭定时' : '开启定时'}
                    >
                      {job.enabled ? <ToggleRight size={16} /> : <ToggleLeft size={16} />}
                      {job.enabled ? '定时开' : '定时关'}
                    </button>
                    {job.job_type === 'irm_qa_sync' && running ? (
                      <button
                        type="button"
                        className={styles.dangerBtn}
                        disabled={stoppingIrm}
                        onClick={() => void stopIrmQa()}
                      >
                        <Square size={14} fill="currentColor" />
                        {stoppingIrm ? '停止中…' : '停止'}
                      </button>
                    ) : job.job_type === 'irm_cninfo_sz_track' && running ? (
                      <button
                        type="button"
                        className={styles.dangerBtn}
                        disabled={stoppingCninfoSz}
                        onClick={() => void stopCninfoSz()}
                      >
                        <Square size={14} fill="currentColor" />
                        {stoppingCninfoSz ? '停止中…' : '停止'}
                      </button>
                    ) : job.job_type === 'irm_sseinfo_sh_track' && running ? (
                      <button
                        type="button"
                        className={styles.dangerBtn}
                        disabled={stoppingSseinfoSh}
                        onClick={() => void stopSseinfoSh()}
                      >
                        <Square size={14} fill="currentColor" />
                        {stoppingSseinfoSh ? '停止中…' : '停止'}
                      </button>
                    ) : job.job_type === 'listed_company_controllers_sync' && running ? (
                      <button
                        type="button"
                        className={styles.dangerBtn}
                        disabled={stoppingListedCtrl}
                        onClick={() => void stopListedCtrl()}
                      >
                        <Square size={14} fill="currentColor" />
                        {stoppingListedCtrl ? '停止中…' : '停止'}
                      </button>
                    ) : job.job_type === 'listed_company_controllers_sync' ? (
                      <>
                        <button
                          type="button"
                          className={styles.primaryBtn}
                          disabled={busyId === job.id || Boolean(running)}
                          onClick={() => void runJob(job, 'full')}
                        >
                          <Play size={14} />
                          全量同步
                        </button>
                        <button
                          type="button"
                          className={styles.actionBtn}
                          disabled={busyId === job.id || Boolean(running)}
                          onClick={() => void runJob(job, 'fill')}
                          title="只同步还没有实际控制人的股票"
                        >
                          <Play size={14} />
                          同步补充
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className={styles.primaryBtn}
                        disabled={busyId === job.id || Boolean(running)}
                        onClick={() => void runJob(job)}
                      >
                        <Play size={14} />
                        {running ? '同步中' : '立即运行'}
                      </button>
                    )}
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </Card>

      <Card title="最近运行" padding="md">
        {runs.length === 0 ? (
          <Empty title="暂无运行记录" />
        ) : (
          <div className={styles.runTable}>
            <div className={styles.runHead}>
              <span>任务</span>
              <span>状态</span>
              <span>开始</span>
              <span>结束</span>
              <span>说明</span>
            </div>
            {runs.map((r) => (
              <div key={r.id} className={styles.runRow}>
                <span>{r.job_id}</span>
                <span>{r.status}</span>
                <span>{fmtTime(r.started_at)}</span>
                <span>{fmtTime(r.finished_at)}</span>
                <span className={styles.runMsg}>{r.message || '—'}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
