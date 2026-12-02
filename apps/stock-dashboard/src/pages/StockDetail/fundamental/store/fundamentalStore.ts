/**
 * P3：profile + 真公式重算（对齐 calc.ts / Python industry_space）。
 */

import {
  computeSpaceBundle,
  type PathRow,
  type ScenarioNums,
  type SpaceAssumptions,
} from './calc';

export type FunnelView = 'overview' | 'space' | 'funnel' | 'position' | 'finance' | 'value';

export type FundamentalProfile = {
  symbol: string;
  state: 'observe' | 'accumulate' | 'hold_watch' | 'avoid' | 'too_expensive';
  narrative: string;
  gate: 'green' | 'yellow' | 'red';
  conflict_count: number;
  layers: Record<'L1' | 'L2' | 'L3' | 'L4' | 'L5', number | null>;
  assumptions: SpaceAssumptions;
  scenarios: {
    exit: ScenarioNums;
    base: ScenarioNums;
    lead: ScenarioNums;
  };
  path: PathRow[];
  cross: {
    bottom_up: number;
    top_down: number | null;
    gap_pct: number | null;
    confidence: string;
    rule: string;
  };
  funnel: { V1: number; V2: number; V3: number; V4: number; V5: number };
  equity_base: number;
  upside: number;
  downside: number;
  warnings: string[];
  data_gaps: string[];
  mock: true;
};

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n));
}

function withLayers(
  a: SpaceAssumptions,
  bundle: ReturnType<typeof computeSpaceBundle>
): Pick<FundamentalProfile, 'layers' | 'conflict_count' | 'state' | 'gate'> {
  const spaceScore = clamp(35 + a.p_t * 90, 20, 92);
  const odds = bundle.upside / Math.max(bundle.downside, 0.1);
  const conflicts = bundle.warnings.length + (bundle.cross.top_down == null ? 1 : 0);
  return {
    layers: {
      L1: Number(spaceScore.toFixed(0)),
      L2: clamp(35 + a.share * 100, 20, 85),
      L3: 58,
      L4: 62,
      L5: clamp(55 + odds * 6, 25, 85),
    },
    conflict_count: conflicts,
    state: odds >= 1.2 ? 'observe' : 'too_expensive',
    gate: bundle.warnings.length ? 'yellow' : 'green',
  };
}

function recompute(a: SpaceAssumptions) {
  const bundle = computeSpaceBundle(a);
  const meta = withLayers(a, bundle);
  return {
    scenarios: bundle.scenarios,
    path: bundle.path,
    cross: {
      bottom_up: bundle.cross.bottom_up,
      top_down: bundle.cross.top_down,
      gap_pct: bundle.cross.gap_pct,
      confidence: bundle.cross.confidence,
      rule: bundle.cross.rule,
    },
    funnel: bundle.funnel,
    equity_base: bundle.equity_base,
    upside: bundle.upside,
    downside: bundle.downside,
    warnings: bundle.warnings,
    ...meta,
  };
}

export function defaultAssumptions(): SpaceAssumptions {
  return {
    n0: 40000,
    n_t: 50000,
    p0: 0.08,
    p_t: 0.4,
    arpu0: 8,
    arpu_t: 12,
    r_link0: 1,
    r_link_t: 1,
    op_m0: -0.1,
    op_m_t: 0.15,
    years: 5,
    r: 0.12,
    g: 0.03,
    tax: 0,
    share: 0.15,
    volume_t: null,
    attach_yuan: null,
    pe_base: 12,
    pe_exit: 8,
    pe_lead: 18,
  };
}

export function createMockProfile(symbol: string): FundamentalProfile {
  const assumptions = defaultAssumptions();
  const calc = recompute(assumptions);
  return {
    symbol,
    narrative:
      '演示票：按纲领 §9.0.6 质检样例路径；industry_pv 为行业利润池现值，非公司市值。',
    assumptions,
    data_gaps: ['演示假设：非真实财报', '路径 B 未填时仅客户法'],
    mock: true,
    ...calc,
  };
}

export function applyAssumptionPatch(
  profile: FundamentalProfile,
  patch: Partial<SpaceAssumptions>
): FundamentalProfile {
  const assumptions = { ...defaultAssumptions(), ...profile.assumptions, ...patch };
  const calc = recompute(assumptions);
  const data_gaps = [...profile.data_gaps];
  if (assumptions.volume_t != null && assumptions.attach_yuan != null) {
    const i = data_gaps.indexOf('路径 B 未填时仅客户法');
    if (i >= 0) data_gaps.splice(i, 1);
  }
  return { ...profile, assumptions, data_gaps, ...calc };
}
