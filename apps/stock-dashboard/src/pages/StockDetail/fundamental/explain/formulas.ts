/**
 * 各模块算法说明注册表 — 驾驶舱「算法」面板唯一口径
 */

import type { FundamentalProfileApi } from '../api';
import type { PathRow, SpaceAssumptions } from '../store/calc';
import { industryPv } from '../store/calc';
import type { FundamentalProfile } from '../store/fundamentalStore';

export type FormulaFieldKey = keyof SpaceAssumptions;

export type FormulaField = {
  key: FormulaFieldKey;
  label: string;
  step?: number;
};

export type FormulaContext = {
  a: SpaceAssumptions;
  profile: FundamentalProfile;
  evidence?: FundamentalProfileApi['evidence'] | null;
};

export type FormulaSpec = {
  id: string;
  title: string;
  formulas: string[];
  implNote: string;
  fields: FormulaField[];
  result: (ctx: FormulaContext) => string;
  extra?: (ctx: FormulaContext) => { headers: string[]; rows: Array<Array<string | number>> } | null;
};

const PATH_FIELDS: FormulaField[] = [
  { key: 'n0', label: 'N0', step: 1000 },
  { key: 'n_t', label: 'N_T', step: 1000 },
  { key: 'p0', label: 'p0' },
  { key: 'p_t', label: 'p_T' },
  { key: 'arpu0', label: 'ARPU0', step: 0.5 },
  { key: 'arpu_t', label: 'ARPU_T', step: 0.5 },
  { key: 'r_link0', label: 'r_link0' },
  { key: 'r_link_t', label: 'r_link_T' },
  { key: 'op_m0', label: 'OP_m0' },
  { key: 'op_m_t', label: 'OP_m_T' },
  { key: 'years', label: 'T 年', step: 1 },
];

const DISCOUNT_FIELDS: FormulaField[] = [
  { key: 'r', label: '折现率 r' },
  { key: 'g', label: '永续 g' },
  { key: 'tax', label: '税率 tax' },
];

function pathOps(path: PathRow[]) {
  return path.slice(1).map((row) => row.op_pool);
}

export const FORMULA_SPECS: Record<string, FormulaSpec> = {
  industry_pv: {
    id: 'industry_pv',
    title: '行业空间 industry_pv',
    formulas: [
      'rev_pool(y) = N(y) × p_pay(y) × ARPU(y) / 10000   （亿元，ARPU 为万元）',
      'op_pool(y) = rev_pool(y) × r_link(y) × OP_m(y)',
      'TV = op_T × (1+g) / (r−g)',
      'industry_pv = Σ_t op_t(1−tax)/(1+r)^t + TV/(1+r)^T',
    ],
    implNote: 'calc.ts industryPv / industry_space.py · 纲领 §9.0.5',
    fields: [...PATH_FIELDS, ...DISCOUNT_FIELDS, { key: 'volume_t', label: 'Volume_T', step: 1e6 }, { key: 'attach_yuan', label: 'Attach 元', step: 0.1 }],
    result: ({ profile }) => `基准 industry_pv = ${profile.scenarios.base.industry_pv} 亿元`,
    extra: ({ a, profile }) => {
      const ops = pathOps(profile.path);
      const pv = industryPv(ops, a.r, a.g, a.tax ?? 0);
      const rows = ops.map((op, i) => {
        const t = i + 1;
        const disc = (op * (1 - (a.tax ?? 0))) / (1 + a.r) ** t;
        return [t, op.toFixed(4), disc.toFixed(4)];
      });
      const tvDisc = pv.TV / (1 + a.r) ** ops.length;
      rows.push(['TV', ops[ops.length - 1]?.toFixed(4) ?? '—', tvDisc.toFixed(4)]);
      return { headers: ['年 t', 'op_pool', '折现贡献'], rows };
    },
  },

  equity_base: {
    id: 'equity_base',
    title: '公司股权价值（基准）',
    formulas: [
      'company_op = op_pool_T × share',
      'equity_base = company_op × pe_base',
      'equity_exit = op_pool_T_exit × share × pe_exit',
      'equity_lead = op_pool_T_lead × share × pe_lead',
    ],
    implNote: 'computeSpaceBundle · 纲领 V5',
    fields: [
      { key: 'share', label: '份额 share' },
      { key: 'pe_base', label: 'PE_base', step: 1 },
      { key: 'pe_exit', label: 'PE_exit', step: 1 },
      { key: 'pe_lead', label: 'PE_lead', step: 1 },
      { key: 'op_m_t', label: 'OP_m_T（影响 op_pool）' },
      { key: 'p_t', label: 'p_T' },
    ],
    result: ({ a, profile }) => {
      const op = profile.scenarios.base.op_pool_T;
      return `equity_base = ${op} × ${a.share} × ${a.pe_base} = ${profile.equity_base} 亿元`;
    },
  },

  odds: {
    id: 'odds',
    title: '上行 / 下行赔率',
    formulas: [
      'upside = equity_lead − equity_base',
      'downside = max(0.1, equity_base − equity_exit)',
      'odds = upside / downside',
    ],
    implNote: 'fundamentalStore recompute · 纲领 L5 赔率',
    fields: [
      { key: 'share', label: 'share' },
      { key: 'pe_base', label: 'PE_base', step: 1 },
      { key: 'pe_exit', label: 'PE_exit', step: 1 },
      { key: 'pe_lead', label: 'PE_lead', step: 1 },
      { key: 'p_t', label: 'p_T（情景路径）' },
    ],
    result: ({ profile }) => {
      const odds = profile.upside / Math.max(profile.downside, 0.01);
      return `赔率 = ${profile.upside} / ${profile.downside} = ${odds.toFixed(2)}`;
    },
  },

  layers_radar: {
    id: 'layers_radar',
    title: '五层质地雷达',
    formulas: [
      'L1 现版代理：clamp(35 + p_T×90, 20, 92)（空间渗透占位，非完整景气模型）',
      'L2：有同业市值证据则用 evidence.position.score；否则 clamp(35+share×100)',
      'L3/L5：优先 scorecard 真证据；缺省用演示占位',
      'L4：公告闸门影响 gate；分值现版偏占位',
    ],
    implNote: 'evidence.layers + fundamentalStore.withLayers',
    fields: [
      { key: 'p_t', label: 'p_T → L1 代理' },
      { key: 'share', label: 'share → L2 代理' },
    ],
    result: ({ profile, evidence }) => {
      const L = profile.layers;
      const eL = evidence?.layers;
      return `L1=${L.L1} L2=${eL?.L2 ?? L.L2} L3=${eL?.L3 ?? L.L3} L4=${L.L4} L5=${eL?.L5 ?? L.L5}`;
    },
  },

  funnel: {
    id: 'funnel',
    title: '价值漏斗 V1–V5',
    formulas: [
      'V1 ≈ rev_pool_T（愿付/环节收入池）',
      'V2 ≈ op_pool_T（环节利润池）',
      'V3 = rev_pool_T × share（公司收入）',
      'V4 = op_pool_T × share（公司经营利润）',
      'V5 = V4 × pe_base（股权价值代理）',
    ],
    implNote: 'calc funnel 镜像 · 纲领 §9.2',
    fields: [
      { key: 'share', label: 'share' },
      { key: 'pe_base', label: 'PE_base', step: 1 },
      { key: 'p_t', label: 'p_T' },
      { key: 'arpu_t', label: 'ARPU_T', step: 0.5 },
      { key: 'op_m_t', label: 'OP_m_T' },
      { key: 'r_link_t', label: 'r_link_T' },
    ],
    result: ({ profile }) => {
      const f = profile.funnel;
      return `V1=${f.V1} V2=${f.V2} V3=${f.V3} V4=${f.V4} V5=${f.V5}`;
    },
  },

  space_cross: {
    id: 'space_cross',
    title: '双路径交叉验证',
    formulas: [
      '路径 A：rev_A = N_T × p_T × ARPU_T / 10000',
      '路径 B：rev_B = Volume_T × Attach × Pen / 1e8（可选）',
      'gap = |A−B| / max(|A|,|B|)；若 gap>50% → 偏低作基准、偏高仅乐观',
    ],
    implNote: 'crossCheck · 纲领 §9.0.2',
    fields: [
      ...PATH_FIELDS.filter((f) => ['n_t', 'p_t', 'arpu_t'].includes(f.key)),
      { key: 'volume_t', label: 'Volume_T', step: 1e6 },
      { key: 'attach_yuan', label: 'Attach 元', step: 0.1 },
    ],
    result: ({ profile }) => {
      const c = profile.cross;
      return `A=${c.bottom_up} B=${c.top_down ?? '—'} gap=${c.gap_pct ?? '—'}% · ${c.rule}`;
    },
  },

  space_path: {
    id: 'space_path',
    title: '空间路径表',
    formulas: [
      '第 y 年参数 = lerp(起点, 终点, y/T)',
      '每年输出 rev_pool / op_pool；industry_pv 用第 1…T 年 op_pool 折现',
    ],
    implNote: 'buildPath · 纲领 §9.0.4',
    fields: PATH_FIELDS,
    result: ({ profile }) => {
      const last = profile.path[profile.path.length - 1];
      return `终点年 rev=${last?.rev_pool ?? '—'} op=${last?.op_pool ?? '—'}（共 ${profile.path.length} 行）`;
    },
    extra: ({ profile }) => ({
      headers: ['年', 'N', 'p', 'ARPU', 'rev', 'op'],
      rows: profile.path.map((r) => [
        r.year,
        r.N,
        r.p_pay,
        r.ARPU,
        r.rev_pool,
        r.op_pool,
      ]),
    }),
  },

  share_l2: {
    id: 'share_l2',
    title: 'L2 份额 / 同业市值',
    formulas: [
      'share_mkt = self_mkt_cap / Σ peer_mkt_cap（同业行业成分）',
      'L2_score ≈ min(88, 40 + share_mkt×70 + (12−rank)×2.5)',
      '工作纸 share 可手改；建议初值 = share_mkt（口径为市值非收入）',
    ],
    implNote: 'peer_pool / evidence.position · 纲领 §4.2',
    fields: [{ key: 'share', label: '工作纸 share' }],
    result: ({ a, evidence }) => {
      const p = evidence?.position;
      if (p && !p.data_gap && p.share_mkt_cap != null) {
        return `市值份额 ${(p.share_mkt_cap * 100).toFixed(1)}% · 排名 ${p.rank}/${p.peer_count} · 工作纸 share=${a.share}`;
      }
      return `工作纸 share=${a.share}（同业市值 evidence data_gap）`;
    },
  },

  finance: {
    id: 'finance',
    title: '财务瀑布 / 仪表',
    formulas: [
      '瀑布示意：收入 → 毛利≈收入×毛利率 → 经营利润*（缺绝对额时用毛利×ROE 代理）',
      '仪表：ROE / 周转等硬指标只读，来自 scorecard.fina.metrics',
      'L3 得分 = fina.score（有权限票）；禁止手改硬指标',
    ],
    implNote: 'evidence.fina · FinanceCharts · 纲领 L3',
    fields: [],
    result: ({ evidence }) => {
      const f = evidence?.fina;
      if (!f || f.data_gap) return 'L3 data_gap 或未加载';
      return `L3=${f.score ?? '—'} ${f.label || ''} · 指标 ${Object.keys(f.metrics || {}).length} 项`;
    },
  },

  reverse: {
    id: 'reverse',
    title: '情景反推份额',
    formulas: [
      '给定 op_pool_T 与 pe_base：implied_share = target_equity / (op_pool_T × pe_base)',
      '确认后写入工作纸 share（草稿→保存留痕）',
    ],
    implNote: 'ReversePanel · 纲领反推',
    fields: [
      { key: 'share', label: '当前 share' },
      { key: 'pe_base', label: 'PE_base', step: 1 },
      { key: 'op_m_t', label: 'OP_m_T' },
    ],
    result: ({ a, profile }) =>
      `当前暗示：市值目标若=${profile.equity_base} 亿，则 share≈${a.share}（与 equity 互逆）`,
  },

  decision: {
    id: 'decision',
    title: '决策条 / 闸门',
    formulas: [
      '硬闸门（立案/非标等）→ state=avoid，忽略总分',
      '软闸门 / 冲突 → gate=yellow，总分软封顶',
      '否则综合赔率与质地：observe / accumulate / too_expensive …',
    ],
    implNote: 'evidence.gates + profile.state · 纲领 §5 / §4.1',
    fields: [],
    result: ({ profile, evidence }) =>
      `state=${profile.state} gate=${evidence?.gate_status || profile.gate} 冲突=${profile.conflict_count} 闸门数=${evidence?.gates?.length ?? 0}`,
  },

  absolute_waterfall: {
    id: 'absolute_waterfall',
    title: '绝对估值瀑布',
    formulas: [
      '环节收入池 → 公司收入(=×share) → 公司经营利润(=op×share) → 基准股权(=×PE) → 现市值(若有)',
      '瀑布柱为相邻差值堆叠，便于看「切掉了多少」',
    ],
    implNote: 'AbsoluteValueWaterfall · 纲领漏斗绝对额',
    fields: [
      { key: 'share', label: 'share' },
      { key: 'pe_base', label: 'PE_base', step: 1 },
    ],
    result: ({ a, profile }) => {
      const b = profile.scenarios.base;
      return `rev ${b.rev_pool_T} → 公司收入 ${(b.rev_pool_T * a.share).toFixed(2)} → 利润 ${(b.op_pool_T * a.share).toFixed(2)} → 股权 ${profile.equity_base}`;
    },
  },
};

export function getFormulaSpec(id: string): FormulaSpec | undefined {
  return FORMULA_SPECS[id];
}
