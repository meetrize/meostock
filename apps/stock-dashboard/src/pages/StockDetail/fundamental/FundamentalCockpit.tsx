/**
 * 基本面决策驾驶舱（P4：真公式 + 工作纸持久化）
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Card } from '@/components/common';
import { ResearchScorecard } from '../ResearchScorecard';
import { GuideDrawer } from './explain/GuideDrawer';
import { GuideDrawerContext } from './explain/GuideDrawerContext';
import { ModuleExplainer } from './explain/ModuleExplainer';
import {
  fetchFundamentalProfile,
  saveFundamentalProfile,
  type FundamentalProfileApi,
} from './api';
import { ChainStrip } from './ChainStrip';
import { FinanceGauges, FinanceWaterfall } from './charts/FinanceCharts';
import { FunnelSvg } from './charts/FunnelSvg';
import { LayerRadar } from './charts/LayerRadar';
import { PathLine } from './charts/PathLine';
import { PeerTreemap } from './charts/PeerTreemap';
import { SpaceFlow } from './charts/SpaceFlow';
import { AbsoluteValueWaterfall, ReversePanel, ScenarioBars } from './charts/ValueCharts';
import { AlgoPanel } from './explain/AlgoPanel';
import {
  applyAssumptionPatch,
  createMockProfile,
  type FundamentalProfile,
  type FunnelView,
} from './store/fundamentalStore';
import type { SpaceAssumptions } from './store/calc';
import { ASSUMPTION_TEMPLATES, getAssumptionTemplate } from './store/templates';
import styles from './FundamentalCockpit.module.css';

function PanelHead({
  title,
  formulaId,
  assumptions,
  profile,
  evidence,
  onPatch,
}: {
  title: string;
  formulaId: string;
  assumptions: SpaceAssumptions;
  profile: FundamentalProfile;
  evidence: FundamentalProfileApi['evidence'] | null;
  onPatch: (p: Partial<SpaceAssumptions>) => void;
}) {
  return (
    <div className={styles.panelHead}>
      <h3 className={styles.panelTitle}>{title}</h3>
      <AlgoPanel
        formulaId={formulaId}
        assumptions={assumptions}
        profile={profile}
        evidence={evidence}
        onPatch={onPatch}
        compact
      />
    </div>
  );
}

const TABS: Array<{ key: FunnelView; label: string }> = [
  { key: 'overview', label: '总览' },
  { key: 'space', label: '行业空间' },
  { key: 'funnel', label: '价值漏斗' },
  { key: 'position', label: '竞争地位' },
  { key: 'finance', label: '财务兑现' },
  { key: 'value', label: '估值与风险' },
];

const STATE_LABEL: Record<string, string> = {
  observe: '观察',
  accumulate: '可跟踪',
  hold_watch: '持有观察',
  avoid: '回避',
  too_expensive: '质地好但贵',
};

function parseView(raw: string | null): FunnelView {
  const ok = TABS.some((t) => t.key === raw);
  return ok ? (raw as FunnelView) : 'overview';
}

function Field({
  label,
  value,
  step,
  onChange,
}: {
  label: string;
  value: number;
  step?: number;
  onChange: (n: number) => void;
}) {
  return (
    <label className={styles.field}>
      {label}
      <input
        type="number"
        step={step ?? 0.01}
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function FundamentalCockpit({ code }: { code: string }) {
  const [params, setParams] = useSearchParams();
  const view = parseView(params.get('fund'));
  const [profile, setProfile] = useState(() => createMockProfile(code));
  const [savedSnap, setSavedSnap] = useState(() => JSON.stringify(createMockProfile(code).assumptions));
  const [persisted, setPersisted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [overrideCount, setOverrideCount] = useState(0);
  const [evidence, setEvidence] = useState<FundamentalProfileApi['evidence'] | null>(null);
  const [industryHint, setIndustryHint] = useState<FundamentalProfileApi['industry_hint'] | null>(
    null
  );
  const [guideOpen, setGuideOpen] = useState(() => params.get('guide') === '1');
  const [guideModule, setGuideModule] = useState<string | null>(() => params.get('module'));

  const load = useCallback(async () => {
    if (!code) return;
    setMsg(null);
    try {
      const data = await fetchFundamentalProfile(code);
      if (!data?.ok) {
        setProfile(createMockProfile(code));
        setSavedSnap(JSON.stringify(createMockProfile(code).assumptions));
        setPersisted(false);
        setEvidence(null);
        setIndustryHint(null);
        setMsg(data?.error || '工作纸未加载，使用默认演示假设');
        return;
      }
      let next = applyAssumptionPatch(
        createMockProfile(code),
        (data.assumptions || {}) as Partial<SpaceAssumptions>
      );
      if (data.narrative) next = { ...next, narrative: data.narrative };
      const ev = data.evidence;
      if (ev?.ok) {
        next = {
          ...next,
          layers: {
            ...next.layers,
            L2: typeof ev.layers?.L2 === 'number' ? ev.layers.L2 : next.layers.L2,
            L3: typeof ev.layers?.L3 === 'number' ? ev.layers.L3 : next.layers.L3,
            L5: typeof ev.layers?.L5 === 'number' ? ev.layers.L5 : next.layers.L5,
          },
          gate: (ev.gate_status as typeof next.gate) || next.gate,
          conflict_count: Math.max(next.conflict_count, ev.conflicts?.length ?? 0),
          data_gaps: Array.from(new Set([...(next.data_gaps || []), ...((ev.data_gaps as string[]) || [])])),
        };
        if (ev.gate_status === 'red') {
          next = { ...next, state: 'avoid' };
        }
      }
      setProfile(next);
      setSavedSnap(JSON.stringify(next.assumptions));
      setPersisted(Boolean(data.persisted));
      setOverrideCount(data.overrides?.length ?? 0);
      setEvidence(ev || null);
      setIndustryHint(data.industry_hint || null);
    } catch (e) {
      setProfile(createMockProfile(code));
      setSavedSnap(JSON.stringify(createMockProfile(code).assumptions));
      setEvidence(null);
      setIndustryHint(null);
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }, [code]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(
    () => JSON.stringify(profile.assumptions) !== savedSnap,
    [profile.assumptions, savedSnap]
  );

  const odds = useMemo(() => {
    const d = Math.max(profile.downside, 0.01);
    return (profile.upside / d).toFixed(2);
  }, [profile.upside, profile.downside]);

  const setView = (next: FunnelView) => {
    const p = new URLSearchParams(params);
    p.set('fund', next);
    setParams(p, { replace: true });
  };

  const syncGuideParams = useCallback(
    (open: boolean, moduleId?: string | null) => {
      const p = new URLSearchParams(params);
      if (open) {
        p.set('guide', '1');
        if (moduleId) p.set('module', moduleId);
        else p.delete('module');
      } else {
        p.delete('guide');
        p.delete('module');
      }
      setParams(p, { replace: true });
    },
    [params, setParams]
  );

  const openGuide = useCallback(
    (moduleId?: string) => {
      setGuideModule(moduleId || null);
      setGuideOpen(true);
      syncGuideParams(true, moduleId || null);
    },
    [syncGuideParams]
  );

  const closeGuide = useCallback(() => {
    setGuideOpen(false);
    setGuideModule(null);
    syncGuideParams(false);
  }, [syncGuideParams]);

  const guideApi = useMemo(() => ({ openGuide, closeGuide }), [openGuide, closeGuide]);

  const patch = (partial: Partial<SpaceAssumptions>) => {
    setProfile((prev) => applyAssumptionPatch(prev, partial));
  };

  const onSave = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const data = await saveFundamentalProfile(code, {
        assumptions: profile.assumptions,
        narrative: profile.narrative,
        change_note: '驾驶舱保存假设',
      });
      if (!data?.ok) throw new Error(data?.error || '保存失败');
      setSavedSnap(JSON.stringify(profile.assumptions));
      setPersisted(true);
      setOverrideCount(data.overrides?.length ?? overrideCount + 1);
      setMsg('已保存到工作纸');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onReset = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const data = await saveFundamentalProfile(code, { reset: true, change_note: '恢复默认假设' });
      if (!data?.ok) throw new Error(data?.error || '恢复失败');
      const next = applyAssumptionPatch(createMockProfile(code), (data.assumptions || {}) as Partial<SpaceAssumptions>);
      setProfile(next);
      setSavedSnap(JSON.stringify(next.assumptions));
      setPersisted(true);
      setOverrideCount(data.overrides?.length ?? 0);
      setMsg('已恢复默认假设');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const a = profile.assumptions;
  const base = profile.scenarios.base;

  return (
    <GuideDrawerContext.Provider value={guideApi}>
    <div className={styles.wrap}>
      <Card
        title={
          <span>
            基本面驾驶舱
            <span className={styles.mockTag}>P4 工作纸</span>
          </span>
        }
        extra={
          <div className={styles.topBar}>
            <div className={styles.tabs}>
              {TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`${styles.tab} ${view === t.key ? styles.tabActive : ''}`}
                  onClick={() => setView(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <button type="button" className={styles.guideLink} onClick={() => openGuide()}>
              模型纲领
            </button>
          </div>
        }
      >
        {dirty ? (
          <div className={styles.dirtyBar}>
            <span>已改假设 · 未保存{persisted ? '' : '（尚未落库）'}</span>
            <div className={styles.dirtyActions}>
              <button type="button" className={styles.dirtyBtn} disabled={busy} onClick={() => void load()}>
                放弃更改
              </button>
              <button
                type="button"
                className={`${styles.dirtyBtn} ${styles.dirtyBtnPrimary}`}
                disabled={busy}
                onClick={() => void onSave()}
              >
                保存到工作纸
              </button>
            </div>
          </div>
        ) : (
          <div className={styles.statusOk}>
            {persisted ? `工作纸已同步 · 变更日志 ${overrideCount} 条` : '使用默认演示假设（尚未保存）'}
            {' · '}
            <button type="button" className={styles.dirtyBtn} disabled={busy} onClick={() => void onReset()}>
              恢复默认
            </button>
          </div>
        )}
        {msg ? <p className={styles.gaps}>{msg}</p> : null}

        <div className={styles.strip} data-gate={profile.gate}>
          <span className={styles.stateBadge}>{STATE_LABEL[profile.state] || profile.state}</span>
          <p className={styles.narrative}>{profile.narrative}</p>
          <div className={styles.metaRight}>
            <AlgoPanel
              formulaId="decision"
              assumptions={a}
              profile={profile}
              evidence={evidence}
              onPatch={patch}
              compact
            />
            <span>闸门 {profile.gate}</span>
            <span>冲突 {profile.conflict_count}</span>
            <span>交叉置信 {profile.cross.confidence}</span>
          </div>
        </div>
        <ModuleExplainer moduleId="decision_strip" compact code={code} />

        <div className={styles.kpiRow}>
          <div className={styles.kpi}>
            <div className={styles.kpiLabel}>行业空间 industry_pv（基准）</div>
            <div className={styles.kpiValue}>{base.industry_pv}</div>
            <div className={styles.kpiUnit}>亿元现值 · 非公司市值</div>
            <ModuleExplainer moduleId="kpi_industry_pv" compact code={code} />
            <AlgoPanel
              formulaId="industry_pv"
              assumptions={a}
              profile={profile}
              evidence={evidence}
              onPatch={patch}
              compact
            />
          </div>
          <div className={styles.kpi}>
            <div className={styles.kpiLabel}>公司股权价值（基准情景）</div>
            <div className={styles.kpiValue}>{profile.equity_base}</div>
            <div className={styles.kpiUnit}>
              亿元 · op_pool_T×share×PE = {base.op_pool_T}×{a.share}×{a.pe_base}
            </div>
            <ModuleExplainer moduleId="kpi_equity" compact code={code} />
            <AlgoPanel
              formulaId="equity_base"
              assumptions={a}
              profile={profile}
              evidence={evidence}
              onPatch={patch}
              compact
            />
          </div>
          <div className={styles.kpi}>
            <div className={styles.kpiLabel}>上行 / 下行赔率</div>
            <div className={styles.kpiValue}>{odds}</div>
            <div className={styles.kpiUnit}>
              +{profile.upside} / −{profile.downside}
            </div>
            <ModuleExplainer moduleId="kpi_odds" compact code={code} />
            <AlgoPanel
              formulaId="odds"
              assumptions={a}
              profile={profile}
              evidence={evidence}
              onPatch={patch}
              compact
            />
          </div>
        </div>

        {profile.warnings.length ? (
          <ul className={styles.gaps}>
            {profile.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}

        {view === 'overview' ? (
          <>
            <div className={styles.dual}>
              <div className={styles.panel}>
                <PanelHead
                  title="五层质地"
                  formulaId="layers_radar"
                  assumptions={a}
                  profile={profile}
                  evidence={evidence}
                  onPatch={patch}
                />
                <ModuleExplainer moduleId="radar_l1" compact code={code} />
                <LayerRadar
                  layers={profile.layers}
                  onSelect={(k) =>
                    setView(
                      k === 'L1'
                        ? 'space'
                        : k === 'L2'
                          ? 'position'
                          : k === 'L3'
                            ? 'finance'
                            : k === 'L5'
                              ? 'value'
                              : 'overview'
                    )
                  }
                />
              </div>
              <div className={styles.panel}>
                <PanelHead
                  title="价值漏斗（缩略）"
                  formulaId="funnel"
                  assumptions={a}
                  profile={profile}
                  evidence={evidence}
                  onPatch={patch}
                />
                <ModuleExplainer moduleId="funnel_mini" compact code={code} />
                <FunnelSvg
                  stages={[
                    { id: 'V1', label: 'V1 愿付', value: profile.funnel.V1 },
                    { id: 'V2', label: 'V2 利润池', value: profile.funnel.V2 },
                    { id: 'V3', label: 'V3 公司收入', value: profile.funnel.V3 },
                    { id: 'V5', label: 'V5 股权', value: profile.funnel.V5 },
                  ]}
                  onOpen={() => setView('funnel')}
                />
              </div>
            </div>

            <div className={styles.panel}>
              <PanelHead
                title="关键假设（全页联动）"
                formulaId="industry_pv"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
              />
              <ModuleExplainer moduleId="assumption_field" compact code={code} />
              {industryHint?.preset ? (
                <div className={styles.industryHint}>
                  <div>
                    <strong>{industryHint.preset.label}</strong>
                    {industryHint.matched ? '' : '（未命中，默认）'}
                    <span className={styles.industryMeta}>
                      {industryHint.industry_names?.length
                        ? ` · 板块 ${industryHint.industry_names.slice(0, 3).join(' / ')}`
                        : ''}
                      {industryHint.preset.sw_l1
                        ? ` · 申万 ${industryHint.preset.sw_l1_name || ''} ${industryHint.preset.sw_l1}`
                        : ''}
                    </span>
                    <p className={styles.industryPeer}>
                      同业组：{industryHint.preset.peer_group}
                      {industryHint.preset.r != null
                        ? ` · 建议 r=${industryHint.preset.r} g=${industryHint.preset.g}`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    className={styles.tab}
                    title={industryHint.preset.blurb || '套用行业折现与模板'}
                    onClick={() => {
                      const basePatch = {
                        ...(industryHint.assumption_patch || {}),
                      } as Partial<SpaceAssumptions>;
                      const tid = industryHint.preset?.template_id;
                      const tmpl = tid ? getAssumptionTemplate(tid) : undefined;
                      patch(tmpl ? { ...tmpl.patch, ...basePatch } : basePatch);
                    }}
                  >
                    套用行业默认
                  </button>
                </div>
              ) : null}
              <div className={styles.tabs} style={{ marginBottom: 8 }}>
                {ASSUMPTION_TEMPLATES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={styles.tab}
                    title={t.blurb}
                    onClick={() => patch(t.patch)}
                  >
                    模板·{t.label}
                  </button>
                ))}
              </div>
              <div className={styles.editor}>
                <Field label="终点渗透 p_t" value={a.p_t} onChange={(n) => patch({ p_t: n })} />
                <Field label="公司份额 share" value={a.share} onChange={(n) => patch({ share: n })} />
                <Field label="终点 ARPU(万)" value={a.arpu_t} step={0.5} onChange={(n) => patch({ arpu_t: n })} />
                <Field label="折现率 r" value={a.r} onChange={(n) => patch({ r: n })} />
              </div>
              <ul className={styles.gaps}>
                {profile.data_gaps.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            </div>
          </>
        ) : null}

        {view === 'space' ? (
          <div className={styles.panel}>
            <PanelHead
              title="行业空间 · 路径与交叉验证"
              formulaId="industry_pv"
              assumptions={a}
              profile={profile}
              evidence={evidence}
              onPatch={patch}
            />
            <div className={styles.algoRow}>
              <AlgoPanel
                formulaId="space_cross"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
                compact
              />
              <AlgoPanel
                formulaId="space_path"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
                compact
              />
            </div>
            <ModuleExplainer moduleId="space_flow" code={code} />
            <SpaceFlow
              bottomUp={profile.cross.bottom_up}
              topDown={profile.cross.top_down}
              gapPct={profile.cross.gap_pct}
            />
            <ModuleExplainer moduleId="space_cross" compact code={code} />
            <p className={styles.narrative}>规则：{profile.cross.rule}</p>
            <div className={styles.editor}>
              <Field label="N0" value={a.n0} step={1000} onChange={(n) => patch({ n0: n })} />
              <Field label="N_T" value={a.n_t} step={1000} onChange={(n) => patch({ n_t: n })} />
              <Field label="p0" value={a.p0} onChange={(n) => patch({ p0: n })} />
              <Field label="p_t" value={a.p_t} onChange={(n) => patch({ p_t: n })} />
              <Field label="ARPU0" value={a.arpu0} step={0.5} onChange={(n) => patch({ arpu0: n })} />
              <Field label="ARPU_T" value={a.arpu_t} step={0.5} onChange={(n) => patch({ arpu_t: n })} />
              <Field label="OP_m0" value={a.op_m0} onChange={(n) => patch({ op_m0: n })} />
              <Field label="OP_m_T" value={a.op_m_t} onChange={(n) => patch({ op_m_t: n })} />
              <Field label="r" value={a.r} onChange={(n) => patch({ r: n })} />
              <Field label="g" value={a.g} onChange={(n) => patch({ g: n })} />
              <Field
                label="产量 Volume_T"
                value={a.volume_t ?? 0}
                step={1e6}
                onChange={(n) => patch({ volume_t: n || null })}
              />
              <Field
                label="Attach(元)"
                value={a.attach_yuan ?? 0}
                step={0.1}
                onChange={(n) => patch({ attach_yuan: n || null })}
              />
            </div>
            <ModuleExplainer moduleId="space_path" compact code={code} />
            <PathLine path={profile.path} />
            <PeerTreemap code={code} />
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>年</th>
                    <th>N</th>
                    <th>渗透</th>
                    <th>ARPU</th>
                    <th>rev_pool</th>
                    <th>op_pool</th>
                  </tr>
                </thead>
                <tbody>
                  {profile.path.map((row) => (
                    <tr key={row.year}>
                      <td>{row.year}</td>
                      <td>{row.N}</td>
                      <td>{row.p_pay}</td>
                      <td>{row.ARPU}</td>
                      <td>{row.rev_pool}</td>
                      <td>{row.op_pool}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className={styles.narrative}>
              三情景 industry_pv：退出 {profile.scenarios.exit.industry_pv} · 基准{' '}
              {profile.scenarios.base.industry_pv} · 领先 {profile.scenarios.lead.industry_pv}
            </p>
          </div>
        ) : null}

        {view === 'funnel' ? (
          <div className={styles.panel}>
            <PanelHead
              title="价值漏斗 V1→V5"
              formulaId="funnel"
              assumptions={a}
              profile={profile}
              evidence={evidence}
              onPatch={patch}
            />
            <ModuleExplainer moduleId="funnel_full" code={code} />
            <FunnelSvg
              stages={[
                { id: 'V1', label: 'V1 愿付', value: profile.funnel.V1 },
                { id: 'V2', label: 'V2 利润池', value: profile.funnel.V2 },
                { id: 'V3', label: 'V3 公司收入', value: profile.funnel.V3 },
                { id: 'V4', label: 'V4 公司利润', value: profile.funnel.V4 },
                { id: 'V5', label: 'V5 股权', value: profile.funnel.V5 },
              ]}
            />
            <ModuleExplainer moduleId="share_slider" compact code={code} />
            <div className={styles.editor}>
              <Field label="份额 share" value={a.share} onChange={(n) => patch({ share: n })} />
              <Field label="PE 基准" value={a.pe_base} step={1} onChange={(n) => patch({ pe_base: n })} />
              <Field label="PE 退出" value={a.pe_exit} step={1} onChange={(n) => patch({ pe_exit: n })} />
              <Field label="PE 领先" value={a.pe_lead} step={1} onChange={(n) => patch({ pe_lead: n })} />
            </div>
          </div>
        ) : null}

        {view === 'position' ? (
          <>
            <ChainStrip code={code} />
            <div className={styles.panel}>
              <PanelHead
                title="L2 同业份额证据"
                formulaId="share_l2"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
              />
              <ModuleExplainer moduleId="radar_l2" compact code={code} />
              {evidence?.position && !evidence.position.data_gap ? (
                <>
                  <p className={styles.narrative}>
                    L2={evidence.position.score ?? profile.layers.L2 ?? '—'}
                    {evidence.position.label ? ` · ${evidence.position.label}` : ''}
                    {evidence.position.board?.name
                      ? ` · 板块 ${evidence.position.board.name}`
                      : ''}
                    {evidence.position.rank != null
                      ? ` · 市值排名 ${evidence.position.rank}/${evidence.position.peer_count ?? '—'}`
                      : ''}
                    {evidence.position.share_mkt_cap != null
                      ? ` · 市值份额 ${(evidence.position.share_mkt_cap * 100).toFixed(1)}%`
                      : ''}
                  </p>
                  <p className={styles.narrative}>{evidence.position.note}</p>
                  {evidence.position.share_suggested != null ? (
                    <button
                      type="button"
                      className={styles.tab}
                      onClick={() =>
                        patch({
                          share: Number(evidence.position!.share_suggested!.toFixed(4)),
                        })
                      }
                    >
                      用市值份额写入 share（
                      {(evidence.position.share_suggested * 100).toFixed(1)}%）
                    </button>
                  ) : null}
                </>
              ) : (
                <p className={styles.narrative}>
                  {evidence?.position?.note || 'L2 同业份额 data_gap（无板块映射或市值）'}
                </p>
              )}
            </div>
            <div className={styles.panel}>
              <PanelHead
                title="份额假设"
                formulaId="share_l2"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
              />
              <ModuleExplainer moduleId="share_slider" compact code={code} />
              <div className={styles.editor}>
                <Field label="份额 share" value={a.share} onChange={(n) => patch({ share: n })} />
              </div>
              <p className={styles.narrative}>
                份额只切公司价值，不改写行业利润池。当前 L2={profile.layers.L2 ?? '—'}。
              </p>
            </div>
            <div className={styles.panel}>
              <PanelHead
                title="同业市值树图"
                formulaId="share_l2"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
              />
              <PeerTreemap code={code} />
            </div>
          </>
        ) : null}

        {view === 'finance' ? (
          <div className={styles.panel}>
            <PanelHead
              title="财务兑现 · L3 真证据"
              formulaId="finance"
              assumptions={a}
              profile={profile}
              evidence={evidence}
              onPatch={patch}
            />
            <ModuleExplainer moduleId="finance_waterfall" code={code} />
            {evidence?.fina && !evidence.fina.data_gap ? (
              <>
                <p className={styles.narrative}>
                  得分 {evidence.fina.score ?? '空'}
                  {evidence.fina.label ? ` · ${evidence.fina.label}` : ''}
                </p>
                <FinanceWaterfall metrics={evidence.fina.metrics || {}} />
                <ModuleExplainer moduleId="finance_gauges" compact code={code} />
                <FinanceGauges metrics={evidence.fina.metrics || {}} />
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th>指标</th>
                        <th>值</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(evidence.fina.metrics || {}).map(([k, v]) => (
                        <tr key={k}>
                          <td>{k}</td>
                          <td>{v == null ? '—' : String(v)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className={styles.narrative}>财务证据未加载或不可用（data_gap）。</p>
            )}
          </div>
        ) : null}

        {view === 'value' ? (
          <div className={styles.panel}>
            <PanelHead
              title="估值与风险 · L5 / 闸门"
              formulaId="odds"
              assumptions={a}
              profile={profile}
              evidence={evidence}
              onPatch={patch}
            />
            <div className={styles.algoRow}>
              <AlgoPanel
                formulaId="absolute_waterfall"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
                compact
              />
              <AlgoPanel
                formulaId="reverse"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
                compact
              />
              <AlgoPanel
                formulaId="decision"
                assumptions={a}
                profile={profile}
                evidence={evidence}
                onPatch={patch}
                compact
              />
            </div>
            <ModuleExplainer moduleId="gates_list" code={code} />
            <ModuleExplainer moduleId="kpi_odds" compact code={code} />
            <ScenarioBars
              exitV={Number((profile.scenarios.exit.op_pool_T * a.share * a.pe_exit).toFixed(2))}
              baseV={profile.equity_base}
              leadV={Number((profile.scenarios.lead.op_pool_T * a.share * a.pe_lead).toFixed(2))}
            />
            <ModuleExplainer moduleId="funnel_full" compact code={code} />
            <AbsoluteValueWaterfall
              revPoolT={base.rev_pool_T}
              companyRev={Number((base.rev_pool_T * a.share).toFixed(2))}
              companyOp={Number((base.op_pool_T * a.share).toFixed(2))}
              equityBase={profile.equity_base}
            />
            {evidence?.valuation ? (
              <p className={styles.narrative}>
                L5={evidence.valuation.score ?? '空'}
                {evidence.valuation.label ? ` · ${evidence.valuation.label}` : ''}
                {evidence.valuation.pe != null ? ` · PE ${evidence.valuation.pe}` : ''}
                {evidence.valuation.pe_percentile != null
                  ? `（分位 ${evidence.valuation.pe_percentile}）`
                  : ''}
                {evidence.valuation.data_gap ? ' · data_gap' : ''}
              </p>
            ) : null}
            <ModuleExplainer moduleId="conflicts" compact code={code} />
            <ul className={styles.gaps}>
              {(evidence?.conflicts || []).map((c) => (
                <li key={c.id || c.message}>
                  [{c.severity || 'info'}] {c.message}
                </li>
              ))}
              {!evidence?.conflicts?.length ? <li>暂无一致性冲突</li> : null}
            </ul>
            <ul className={styles.gaps}>
              {(evidence?.gates || []).map((g, i) => (
                <li key={`${g.title}-${i}`}>
                  [{g.type}/{g.level}] {g.title}
                </li>
              ))}
              {!evidence?.gates?.length ? <li>暂无公告红线命中（或公告库无该票）</li> : null}
            </ul>
            <ModuleExplainer moduleId="reverse_panel" compact code={code} />
            <ReversePanel
              opPoolT={base.op_pool_T}
              peBase={a.pe_base}
              onApplyShare={(share) => patch({ share })}
            />
          </div>
        ) : null}
      </Card>

      <details className={styles.satellite}>
        <summary>交易卫星 · 六维 Scorecard（旧）</summary>
        <ResearchScorecard code={code} />
      </details>

      <GuideDrawer open={guideOpen} moduleId={guideModule} onClose={closeGuide} />
    </div>
    </GuideDrawerContext.Provider>
  );
}
