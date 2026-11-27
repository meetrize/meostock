import type { LeadingIndicator } from '../types';

/** C11 关键变量：光通信景气指标（2026-11-27） */
export const C11_INDICATORS: LeadingIndicator[] = [
  { id: 'ind-c11-1p6t', segmentId: 'c11-module', name: '1.6T/800G 模块订单', layer: 'leading', percentile: 75, direction: 'up', asOf: '2026-11-27', note: '北美云厂商长协与排产能见度', source: 'seed/optical-comm-report' },
  { id: 'ind-c11-eml', segmentId: 'c11-ochip', name: 'EML/CW 光芯片供给', layer: 'leading', percentile: 68, direction: 'up', asOf: '2026-11-27', note: '高速光芯片缺货与国产替代窗口', source: 'seed/optical-comm-report' },
  { id: 'ind-c11-cpo', segmentId: 'c11-device', name: 'CPO/光引擎渗透', layer: 'leading', percentile: 58, direction: 'up', asOf: '2026-11-27', note: '价值量向上游器件/引擎迁移', source: 'seed/optical-comm-report' },
  { id: 'ind-c11-preform', segmentId: 'c11-preform', name: '光棒供给与价格', layer: 'coincident', percentile: 62, direction: 'up', asOf: '2026-11-27', note: '预制棒硬约束与涨价传导', source: 'seed/optical-comm-report' },
  { id: 'ind-c11-capex', segmentId: 'c11-cloud', name: '云/运营商光资本开支', layer: 'coincident', percentile: 70, direction: 'up', asOf: '2026-11-27', note: 'DCI/万兆光网/骨干 400G 投资', source: 'seed/optical-comm-report' },
  { id: 'ind-c11-policy', segmentId: 'c11-sys', name: '光网络政策落地', layer: 'lagging', percentile: 65, direction: 'up', asOf: '2026-11-27', note: 'F5G/全光网写入施工图的招标节奏', source: 'seed/optical-comm-report' },
];
