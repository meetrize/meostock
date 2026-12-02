import type { SpaceAssumptions } from './store/calc';

export type FundamentalProfileApi = {
  ok?: boolean;
  error?: string;
  symbol?: string;
  persisted?: boolean;
  assumptions?: Partial<SpaceAssumptions> & Record<string, unknown>;
  defaults?: Partial<SpaceAssumptions>;
  overrides?: Array<{
    ts: number;
    action: string;
    note?: string;
    diffs?: Array<{ field: string; from: unknown; to: unknown }>;
  }>;
  narrative?: string;
  updated_at?: number | null;
  computed?: {
    industry_space?: {
      scenarios?: {
        base?: { rev_pool_T?: number; op_pool_T?: number; industry_pv?: number };
      };
      warnings?: string[];
      cross_check?: { gap_pct?: number | null; confidence?: string };
    };
    equity?: { base?: number; upside?: number; downside?: number };
  };
  sample?: { available?: boolean; label?: string; disclaimer?: string };
  evidence?: {
    ok?: boolean;
    name?: string;
    layers?: { L2?: number | null; L3?: number | null; L5?: number | null };
    position?: {
      board?: { name?: string } | null;
      peer_count?: number;
      rank?: number | null;
      self_mkt_cap?: number | null;
      peer_mkt_cap_sum?: number | null;
      share_mkt_cap?: number | null;
      share_suggested?: number | null;
      score?: number | null;
      label?: string;
      evidence_level?: string;
      note?: string;
      data_gap?: boolean;
    };
    fina?: {
      score?: number | null;
      label?: string;
      metrics?: Record<string, number | null | undefined>;
      data_gap?: boolean;
    };
    valuation?: {
      score?: number | null;
      label?: string;
      pe?: number | null;
      pb?: number | null;
      pe_percentile?: number | null;
      pb_percentile?: number | null;
      data_gap?: boolean;
    };
    conflicts?: Array<{ id?: string; severity?: string; message?: string }>;
    gates?: Array<{ type?: string; title?: string; level?: string; score?: number }>;
    gate_status?: 'green' | 'yellow' | 'red';
    data_gaps?: string[];
  };
  industry_hint?: {
    ok?: boolean;
    matched?: boolean;
    symbol?: string;
    industry_names?: string[];
    preset?: {
      id?: string;
      label?: string;
      sw_l1?: string | null;
      sw_l1_name?: string | null;
      peer_group?: string;
      template_id?: string | null;
      r?: number;
      g?: number;
      pe_base?: number;
      blurb?: string;
    };
    assumption_patch?: Partial<SpaceAssumptions>;
  };
};

export async function fetchFundamentalProfile(code: string): Promise<FundamentalProfileApi> {
  const res = await fetch(`/api/research/stock/${encodeURIComponent(code)}/fundamental-profile`);
  return res.json();
}

export async function saveFundamentalProfile(
  code: string,
  body: {
    assumptions?: Partial<SpaceAssumptions>;
    narrative?: string;
    reset?: boolean;
    change_note?: string;
  }
): Promise<FundamentalProfileApi> {
  const res = await fetch(`/api/research/stock/${encodeURIComponent(code)}/fundamental-profile`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}
