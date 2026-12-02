/**
 * 与 web/research/industry_space.py / value_funnel.py 对齐的前端纯函数（P3）。
 * 单位：ARPU 万元；rev/op/pv 亿元。
 */

export type PathRow = {
  year: number;
  N: number;
  p_pay: number;
  ARPU: number;
  r_link: number;
  OP_m: number;
  rev_pool: number;
  rev_pool_link: number;
  op_pool: number;
};

export type ScenarioNums = {
  rev_pool_T: number;
  op_pool_T: number;
  industry_pv: number;
  TV?: number;
};

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

export function revPoolBottomUp(n: number, pPay: number, arpuWan: number) {
  return (n * pPay * arpuWan) / 10000;
}

export function revPoolTopDown(volume: number, attachYuan: number, pen: number) {
  return (volume * attachYuan * pen) / 1e8;
}

export function crossCheck(revA: number, revB: number | null) {
  if (revB == null) {
    return {
      has_b: false,
      gap_pct: null as number | null,
      base_rev: revA,
      lead_rev: null as number | null,
      confidence: '中',
      rule: '仅路径 A',
    };
  }
  const mid = Math.max(Math.abs(revA), Math.abs(revB), 1e-9);
  const gap = Math.abs(revA - revB) / mid;
  if (gap > 0.5) {
    const low = Math.min(revA, revB);
    const high = Math.max(revA, revB);
    return {
      has_b: true,
      gap_pct: Number((gap * 100).toFixed(2)),
      base_rev: low,
      lead_rev: high,
      confidence: '低',
      rule: '相差>50%：偏低作基准，偏高仅乐观',
    };
  }
  return {
    has_b: true,
    gap_pct: Number((gap * 100).toFixed(2)),
    base_rev: revA,
    lead_rev: Math.max(revA, revB),
    confidence: gap > 0.25 ? '中' : '高',
    rule: '相差≤50%，主路径 A 作基准',
  };
}

export function buildPath(input: {
  n0: number;
  n_t: number;
  p0: number;
  p_t: number;
  arpu0: number;
  arpu_t: number;
  r_link0: number;
  r_link_t: number;
  op_m0: number;
  op_m_t: number;
  years: number;
}): PathRow[] {
  const T = Math.max(input.years, 1);
  const rows: PathRow[] = [];
  for (let y = 0; y <= T; y += 1) {
    const u = y / T;
    const N = lerp(input.n0, input.n_t, u);
    const p_pay = lerp(input.p0, input.p_t, u);
    const ARPU = lerp(input.arpu0, input.arpu_t, u);
    const r_link = lerp(input.r_link0, input.r_link_t, u);
    const OP_m = lerp(input.op_m0, input.op_m_t, u);
    const rev_pool = revPoolBottomUp(N, p_pay, ARPU);
    const rev_pool_link = rev_pool * r_link;
    const op_pool = rev_pool_link * OP_m;
    rows.push({
      year: y,
      N: Number(N.toFixed(2)),
      p_pay: Number(p_pay.toFixed(4)),
      ARPU: Number(ARPU.toFixed(4)),
      r_link: Number(r_link.toFixed(4)),
      OP_m: Number(OP_m.toFixed(4)),
      rev_pool: Number(rev_pool.toFixed(4)),
      rev_pool_link: Number(rev_pool_link.toFixed(4)),
      op_pool: Number(op_pool.toFixed(4)),
    });
  }
  return rows;
}

export function industryPv(
  opsYear1toT: number[],
  r = 0.12,
  g = 0.03,
  tax = 0
): { industry_pv: number; TV: number } {
  if (r <= g) throw new Error('折现率 r 必须大于永续增速 g');
  let pv = 0;
  let t = 0;
  for (const op of opsYear1toT) {
    t += 1;
    pv += (op * (1 - tax)) / (1 + r) ** t;
  }
  const opT = (opsYear1toT[opsYear1toT.length - 1] ?? 0) * (1 - tax);
  const TV = (opT * (1 + g)) / (r - g);
  pv += t ? TV / (1 + r) ** t : 0;
  return { industry_pv: Number(pv.toFixed(4)), TV: Number(TV.toFixed(4)) };
}

export type SpaceAssumptions = {
  n0: number;
  n_t: number;
  p0: number;
  p_t: number;
  arpu0: number;
  arpu_t: number;
  r_link0: number;
  r_link_t: number;
  op_m0: number;
  op_m_t: number;
  years: number;
  r: number;
  g: number;
  tax: number;
  share: number;
  volume_t: number | null;
  attach_yuan: number | null;
  pe_base: number;
  pe_exit: number;
  pe_lead: number;
};

export function computeSpaceBundle(a: SpaceAssumptions) {
  const path = buildPath(a);
  const revA = path[path.length - 1]?.rev_pool ?? 0;
  const revB =
    a.volume_t != null && a.attach_yuan != null
      ? revPoolTopDown(a.volume_t, a.attach_yuan, a.p_t)
      : null;
  const cross = crossCheck(revA, revB);

  const scenario = (p_t: number, arpu_t: number, op_m_t: number) => {
    const sp = buildPath({ ...a, p_t, arpu_t, op_m_t });
    const ops = sp.slice(1).map((row) => row.op_pool);
    const pv = industryPv(ops, a.r, a.g, a.tax ?? 0);
    return {
      rev_pool_T: sp[sp.length - 1].rev_pool,
      op_pool_T: sp[sp.length - 1].op_pool,
      industry_pv: pv.industry_pv,
      TV: pv.TV,
      path: sp,
    };
  };

  let base = scenario(a.p_t, a.arpu_t, a.op_m_t);
  const exit = scenario(Math.max(a.p0, a.p_t * 0.45), a.arpu0 * 0.95, Math.max(a.op_m0, a.op_m_t * 0.4));
  let lead = scenario(Math.min(0.95, a.p_t * 1.25), a.arpu_t * 1.15, Math.min(0.35, a.op_m_t * 1.2));

  const warnings: string[] = [];
  if (cross.gap_pct != null && cross.gap_pct > 50) {
    warnings.push(cross.rule);
    const scale = revA ? cross.base_rev / revA : 1;
    base = {
      ...base,
      rev_pool_T: Number((base.rev_pool_T * scale).toFixed(4)),
      op_pool_T: Number((base.op_pool_T * scale).toFixed(4)),
      industry_pv: Number((base.industry_pv * scale).toFixed(4)),
    };
    lead = {
      ...lead,
      rev_pool_T: Number(Math.max(lead.rev_pool_T, cross.lead_rev ?? lead.rev_pool_T).toFixed(4)),
    };
  }

  const companyOp = base.op_pool_T * a.share;
  const equity_base = Number((companyOp * a.pe_base).toFixed(2));
  const equity_exit = Number((exit.op_pool_T * a.share * a.pe_exit).toFixed(2));
  const equity_lead = Number((lead.op_pool_T * a.share * a.pe_lead).toFixed(2));

  return {
    path,
    cross: {
      bottom_up: Number(revA.toFixed(4)),
      top_down: revB == null ? null : Number(revB.toFixed(4)),
      ...cross,
    },
    scenarios: {
      exit: {
        rev_pool_T: exit.rev_pool_T,
        op_pool_T: exit.op_pool_T,
        industry_pv: exit.industry_pv,
        TV: exit.TV,
      },
      base: {
        rev_pool_T: base.rev_pool_T,
        op_pool_T: base.op_pool_T,
        industry_pv: base.industry_pv,
        TV: base.TV,
      },
      lead: {
        rev_pool_T: lead.rev_pool_T,
        op_pool_T: lead.op_pool_T,
        industry_pv: lead.industry_pv,
        TV: lead.TV,
      },
    },
    equity_base,
    upside: Number((equity_lead - equity_base).toFixed(2)),
    downside: Number(Math.max(0.1, equity_base - equity_exit).toFixed(2)),
    warnings,
    funnel: {
      V1: base.rev_pool_T,
      V2: base.op_pool_T,
      V3: Number((base.rev_pool_T * a.share).toFixed(4)),
      V4: Number(companyOp.toFixed(4)),
      V5: equity_base,
    },
  };
}
