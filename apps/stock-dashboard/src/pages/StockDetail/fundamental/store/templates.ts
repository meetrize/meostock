/**
 * 行业环节默认假设模板（对齐纲领缺省截留比 / 利润率区间）
 */
import type { SpaceAssumptions } from './calc';
import { defaultAssumptions } from './fundamentalStore';

export type AssumptionTemplateId = 'app_software' | 'foundation_model' | 'compute_cloud';

export type AssumptionTemplate = {
  id: AssumptionTemplateId;
  label: string;
  blurb: string;
  patch: Partial<SpaceAssumptions>;
};

export const ASSUMPTION_TEMPLATES: AssumptionTemplate[] = [
  {
    id: 'app_software',
    label: '应用软件',
    blurb: '截留比偏高、利润率爬坡至约 15%；适合 SaaS/质检等应用环节。',
    patch: {
      ...defaultAssumptions(),
      r_link0: 0.55,
      r_link_t: 0.65,
      op_m0: -0.05,
      op_m_t: 0.15,
      p0: 0.08,
      p_t: 0.35,
      arpu0: 8,
      arpu_t: 12,
      share: 0.12,
      pe_base: 25,
      pe_exit: 12,
      pe_lead: 40,
      r: 0.12,
    },
  },
  {
    id: 'foundation_model',
    label: '基模 API',
    blurb: '收入截留偏低（算力外购重）、利润率承压；折现率略高。',
    patch: {
      ...defaultAssumptions(),
      r_link0: 0.25,
      r_link_t: 0.35,
      op_m0: -0.25,
      op_m_t: 0.08,
      p0: 0.03,
      p_t: 0.2,
      arpu0: 20,
      arpu_t: 35,
      n0: 8000,
      n_t: 20000,
      share: 0.08,
      pe_base: 40,
      pe_exit: 15,
      pe_lead: 60,
      r: 0.13,
    },
  },
  {
    id: 'compute_cloud',
    label: '算力 / 云',
    blurb: '重资产、利润率中等；永续与折现偏成熟环节。',
    patch: {
      ...defaultAssumptions(),
      r_link0: 0.7,
      r_link_t: 0.75,
      op_m0: 0.05,
      op_m_t: 0.18,
      p0: 0.15,
      p_t: 0.45,
      arpu0: 50,
      arpu_t: 80,
      n0: 2000,
      n_t: 5000,
      share: 0.1,
      pe_base: 18,
      pe_exit: 10,
      pe_lead: 28,
      r: 0.11,
      g: 0.025,
    },
  },
];

export function getAssumptionTemplate(id: string): AssumptionTemplate | undefined {
  return ASSUMPTION_TEMPLATES.find((t) => t.id === id);
}
