/**
 * 驾驶舱模块释义 — 唯一文案源对齐 docs/fundamental-assessment-model.md §12.9
 * 改模型章节时同步改本文件；禁止另写冲突产品文案。
 */

export type ModuleSource = {
  label: string;
  /** 站内路径或外链；无链接时仅作文字参考 */
  href?: string;
  note?: string;
};

export type ModuleCopy = {
  moduleId: string;
  title: string;
  /** 纲领章节锚点（页面 hash / API section） */
  guideAnchor: string;
  /** 约 40–80 字导语 */
  blurb: string;
  /** 展开要点 */
  details: string[];
  /** 数据 / 信息来源 */
  sources: ModuleSource[];
};

const GUIDE = '/research/fundamental-guide';

export const MODULE_COPY: Record<string, ModuleCopy> = {
  decision_strip: {
    moduleId: 'decision_strip',
    title: '决策条',
    guideAnchor: 'ui-decision_strip',
    blurb: '综合状态机优先于加权总分：闸门可一票否决；总分只用于排序，不替代下钻证据。',
    details: [
      '状态示例：observe / accumulate / hold_watch / avoid / too_expensive',
      '硬否决（审计非标、立案等）→ 强制 avoid',
      '详见纲领 §5 综合输出与 §4.1 红线闸门',
    ],
    sources: [
      { label: '纲领 §5 / §4.1', href: `${GUIDE}?module=decision_strip#ui-decision_strip` },
      { label: '证据：公告闸门 cninfo + scorecard', note: 'profile.evidence.gates' },
    ],
  },
  kpi_industry_pv: {
    moduleId: 'kpi_industry_pv',
    title: '行业空间估值',
    guideAnchor: 'ui-kpi_industry_pv',
    blurb: '行业空间估值 = 环节收入池、利润池与利润池现值三输出；industry_pv 不是公司市值。',
    details: [
      'rev_pool_T：第 T 年环节合计年收入',
      'op_pool_T：第 T 年环节合计经营利润',
      'industry_pv：未来利润池折现到今天',
      '详见纲领 §9.0.1 / §9.0.5',
    ],
    sources: [
      { label: '纲领 §9.0', href: `${GUIDE}?module=kpi_industry_pv#ui-kpi_industry_pv` },
      { label: '公式实现 calc.ts / industry_space.py', note: '工作纸 assumptions → 前端重算' },
      { label: '参数：N/渗透/ARPU/截留/利润率/r/g', note: '点 KPI/面板上的「算法」展开手改' },
    ],
  },
  kpi_equity: {
    moduleId: 'kpi_equity',
    title: '公司股权价值',
    guideAnchor: 'ui-kpi_equity',
    blurb: '在行业利润池上按份额与利润率路径切割后的情景股权价值，必须给退出/基准/领先，禁止单点伪精确。',
    details: ['由漏斗 V3–V5 得出', '详见纲领价值漏斗 V5 与利润份额'],
    sources: [
      { label: '纲领 V5 / §3.3', href: `${GUIDE}?module=kpi_equity#ui-kpi_equity` },
      { label: '公式：op_pool_T × share × PE_base', note: '参数 share / pe_* 在假设区' },
    ],
  },
  kpi_odds: {
    moduleId: 'kpi_odds',
    title: '赔率',
    guideAnchor: 'ui-kpi_odds',
    blurb: '上行空间（乐观情景）对照下行空间（衰退/杀估值），用赔率而非叙事决定是否透支。',
    details: ['属于 L5 估值与期望收益', '详见纲领 L5 赔率'],
    sources: [
      { label: '纲领 L5 赔率', href: `${GUIDE}?module=kpi_odds#ui-kpi_odds` },
      { label: '由三情景股权差额推导', note: 'upside / downside' },
    ],
  },
  radar_l1: {
    moduleId: 'radar_l1',
    title: 'L1 赛道空间',
    guideAnchor: 'ui-radar_l1',
    blurb: '赛道先于个股：产业不成立则个股再强也降权；空间要有可复核数字而非「千亿」口号。',
    details: ['生命周期、创新属性、空间天花板、景气方向', '详见纲领 §2 L1'],
    sources: [
      { label: '纲领 §4.1 L1', href: `${GUIDE}?module=radar_l1#ui-radar_l1` },
      { label: '现版：空间假设/渗透代理分', note: 'L1 景气真证据仍待补' },
    ],
  },
  radar_l2: {
    moduleId: 'radar_l2',
    title: 'L2 竞争地位',
    guideAnchor: 'ui-radar_l2',
    blurb: '份额、护城河与龙头概率；人物与股东口碑须落到可验证事实。',
    details: ['详见纲领 §2 L2'],
    sources: [
      { label: '纲领 §4.2 L2', href: `${GUIDE}?module=radar_l2#ui-radar_l2` },
      {
        label: '同业市值份额 peer-treemap',
        href: '/api/research/fundamental/peer-treemap/{code}',
        note: 'evidence.position（B 级，非收入份额）',
      },
      { label: '本地板块映射 stock_board_map', note: '东财/同花顺行业成分' },
    ],
  },
  radar_l3: {
    moduleId: 'radar_l3',
    title: 'L3 财务兑现',
    guideAnchor: 'ui-radar_l3',
    blurb: '增长是否来自对的产业环节；利润须对照经营现金流，否则质量分打折。',
    details: ['详见纲领 §2 L3'],
    sources: [
      { label: '纲领 §4.3 L3', href: `${GUIDE}?module=radar_l3#ui-radar_l3` },
      { label: 'Tushare/本地 fina → scorecard.dimensions.fina', note: 'evidence.fina' },
    ],
  },
  radar_l4: {
    moduleId: 'radar_l4',
    title: 'L4 治理风险',
    guideAnchor: 'ui-radar_l4',
    blurb: '财务诚信与监管风险高于一切成长叙事；红线优先于加权总分。',
    details: ['详见纲领 §2 L4 与 §4.1'],
    sources: [
      { label: '纲领 §4.4 / §4.1', href: `${GUIDE}?module=radar_l4#ui-radar_l4` },
      { label: '巨潮公告影响 cninfo impact', note: 'evidence.gates' },
    ],
  },
  radar_l5: {
    moduleId: 'radar_l5',
    title: 'L5 估值定价',
    guideAnchor: 'ui-radar_l5',
    blurb: '只谈空间不谈定价会系统性买贵；相对估值与情景绝对框架并用。',
    details: ['详见纲领 §2 L5'],
    sources: [
      { label: '纲领 §4.5 L5', href: `${GUIDE}?module=radar_l5#ui-radar_l5` },
      { label: '相对估值 valuation.py / scorecard', note: 'evidence.valuation' },
      { label: '绝对框架：情景 PE × 利润份额', note: '工作纸 pe_* / share' },
    ],
  },
  funnel_mini: {
    moduleId: 'funnel_mini',
    title: '价值漏斗（缩略）',
    guideAnchor: 'ui-funnel_mini',
    blurb: '创新公司先走价值漏斗再假设利润：技术价值→愿付→环节截留→份额→股权。',
    details: ['V0–V5', '详见纲领 §3 / §9.2'],
    sources: [
      { label: '纲领 §3 / §9.2', href: `${GUIDE}?module=funnel_mini#ui-funnel_mini` },
      { label: 'value_funnel.py + 前端 calc', note: '由空间情景与 share/PE 推导' },
    ],
  },
  funnel_full: {
    moduleId: 'funnel_full',
    title: '价值漏斗',
    guideAnchor: 'ui-funnel_full',
    blurb: '完整 V0–V5 工作纸；V1 不得大于 V0；情景概率改变期望股权价值。',
    details: ['详见纲领 §9.2'],
    sources: [
      { label: '纲领 §9.2', href: `${GUIDE}?module=funnel_full#ui-funnel_full` },
      { label: '绝对估值瀑布 AbsoluteValueWaterfall', note: '估值页' },
    ],
  },
  space_flow: {
    moduleId: 'space_flow',
    title: '双路径流程',
    guideAnchor: 'ui-space_flow',
    blurb: '自下而上（客户法）与自上而下（产量法）互证；相差超过 50% 取偏低作基准。',
    details: ['详见纲领 §9.0.2'],
    sources: [
      { label: '纲领 §9.0.2', href: `${GUIDE}?module=space_flow#ui-space_flow` },
      { label: '路径 A：N×渗透×ARPU', note: 'assumptions' },
      { label: '路径 B：Volume×Attach×Pen', note: '可选字段 volume_t / attach_yuan' },
    ],
  },
  space_treemap: {
    moduleId: 'space_treemap',
    title: '同业树图',
    guideAnchor: 'ui-space_treemap',
    blurb: '年 0 收入池应用同业分产品收入加总或协会口径钉死，必须可复算。',
    details: ['详见纲领 §9.0.4'],
    sources: [
      { label: '纲领 §9.0.4', href: `${GUIDE}?module=space_treemap#ui-space_treemap` },
      {
        label: 'API peer-treemap',
        href: '/api/research/fundamental/peer-treemap/{code}',
        note: 'quote_snapshot 总市值 × 行业成分',
      },
    ],
  },
  space_path: {
    moduleId: 'space_path',
    title: '空间路径表',
    guideAnchor: 'ui-space_path',
    blurb: '只给五年后终点不够；必须有第 0…T 年 rev_pool / op_pool 时间表。',
    details: ['详见纲领 §9.0.4'],
    sources: [
      { label: '纲领 §9.0.4 路径表', href: `${GUIDE}?module=space_path#ui-space_path` },
      { label: 'buildPath() 线性插值', note: 'calc.ts' },
    ],
  },
  space_cross: {
    moduleId: 'space_cross',
    title: '交叉验证',
    guideAnchor: 'ui-space_cross',
    blurb: '两路径差 >50% 不得平均糊弄；偏低作基准，偏高仅乐观，并降置信。',
    details: ['详见纲领 §9.0.2 交叉规则'],
    sources: [
      { label: '纲领交叉规则', href: `${GUIDE}?module=space_cross#ui-space_cross` },
      { label: 'crossCheck()', note: 'calc.ts' },
    ],
  },
  position_chain: {
    moduleId: 'position_chain',
    title: '价值链组织图',
    guideAnchor: 'ui-position_chain',
    blurb: '公司站在哪一环节、截留比多少，直接约束利润池与话语权。',
    details: ['详见纲领 §3.1 V2 / L2'],
    sources: [
      { label: '纲领 V2 / L2', href: `${GUIDE}?module=position_chain#ui-position_chain` },
      { label: '产业链图 findChainsForSymbol', note: 'IndustrialChain 本地图数据' },
    ],
  },
  share_slider: {
    moduleId: 'share_slider',
    title: '份额假设',
    guideAnchor: 'ui-share_slider',
    blurb: '份额只切割公司收入/利润，不改写整个行业利润池。',
    details: ['详见纲领 L2 / V3'],
    sources: [
      { label: '纲领 L2 / V3', href: `${GUIDE}?module=share_slider#ui-share_slider` },
      { label: '建议初值：市值份额 evidence.position', note: '可一键写入 share' },
    ],
  },
  finance_waterfall: {
    moduleId: 'finance_waterfall',
    title: '利润结构瀑布',
    guideAnchor: 'ui-finance_waterfall',
    blurb: '拆清主业是否兑现产业增量；非经常性损益过高则质量降权。',
    details: ['详见纲领 L3'],
    sources: [
      { label: '纲领 L3', href: `${GUIDE}?module=finance_waterfall#ui-finance_waterfall` },
      { label: 'fina metrics（收入/毛利率等）', note: 'evidence.fina.metrics' },
    ],
  },
  finance_gauges: {
    moduleId: 'finance_gauges',
    title: '财务质量仪表',
    guideAnchor: 'ui-finance_gauges',
    blurb: 'ROE、经营现金流/净利润、周转等硬指标默认不可手改，防伪造。',
    details: ['详见纲领 L3 盈利质量'],
    sources: [
      { label: '纲领 L3 盈利质量', href: `${GUIDE}?module=finance_gauges#ui-finance_gauges` },
      { label: 'scorecard fina 硬指标', note: '只读展示' },
    ],
  },
  gates_list: {
    moduleId: 'gates_list',
    title: '红线清单',
    guideAnchor: 'ui-gates_list',
    blurb: '硬否决优先于一切成长叙事；触发后状态锁定 avoid。',
    details: ['详见纲领 §4.1'],
    sources: [
      { label: '纲领 §4.1', href: `${GUIDE}?module=gates_list#ui-gates_list` },
      { label: '巨潮公告影响库', note: 'cninfo list_impacts' },
    ],
  },
  conflicts: {
    moduleId: 'conflicts',
    title: '冲突雷达',
    guideAnchor: 'ui-conflicts',
    blurb: '赛道向上却收入下滑、利润大增却现金流恶化等冲突必须显式列出。',
    details: ['详见纲领 §4.2'],
    sources: [
      { label: '纲领 §4.2', href: `${GUIDE}?module=conflicts#ui-conflicts` },
      { label: 'consistency.check_consistency', note: 'evidence.conflicts' },
    ],
  },
  reverse_panel: {
    moduleId: 'reverse_panel',
    title: '情景反推',
    guideAnchor: 'ui-reverse_panel',
    blurb: '由目标市值反推所需份额或利润率；确认前只进草稿，证据改变假设须留痕。',
    details: ['详见纲领情景反推与原则 8'],
    sources: [
      { label: '纲领反推 / 原则 8', href: `${GUIDE}?module=reverse_panel#ui-reverse_panel` },
      { label: '公式：target / (op_pool_T × PE)', note: '写入 share 草稿' },
    ],
  },
  assumption_field: {
    moduleId: 'assumption_field',
    title: '假设手改',
    guideAnchor: 'ui-assumption_field',
    blurb: '手改标记 override；保存写入工作纸与证据→假设日志；可恢复自动值。',
    details: ['详见纲领 §12.4 与原则 8'],
    sources: [
      { label: '纲领 §12.4', href: `${GUIDE}?module=assumption_field#ui-assumption_field` },
      {
        label: '持久化 API fundamental-profile',
        href: '/api/research/stock/{code}/fundamental-profile',
        note: 'PUT 保存 assumptions',
      },
      { label: '行业默认 industry_tables', note: '套用 r/g/模板' },
    ],
  },
};

export const MODULE_IDS = Object.keys(MODULE_COPY);

export function getModuleCopy(moduleId: string): ModuleCopy | undefined {
  return MODULE_COPY[moduleId];
}

/** 纲领页路径（basename 由路由器处理） */
export function guidePathForModule(moduleId: string): string {
  const c = MODULE_COPY[moduleId];
  const anchor = c?.guideAnchor || moduleId;
  return `/research/fundamental-guide?module=${encodeURIComponent(moduleId)}#${anchor}`;
}
