/** 行业空间双路径流程图（自下而上 / 自上而下 → 利润池 → PV） */

export function SpaceFlow({
  bottomUp,
  topDown,
  gapPct,
}: {
  bottomUp: number;
  topDown: number | null;
  gapPct: number | null;
}) {
  const warn = gapPct != null && gapPct > 50;
  return (
    <svg viewBox="0 0 640 220" width="100%" height={200} role="img" aria-label="双路径空间流程">
      <defs>
        <marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
          <path d="M0,0 L6,3 L0,6 Z" fill="currentColor" />
        </marker>
      </defs>
      {/* Lane A */}
      <rect x="8" y="16" width="200" height="88" rx="8" fill="var(--bg-secondary, #1e293b)" stroke="var(--border-primary, #334155)" />
      <text x="18" y="36" fontSize="12" fill="var(--text-tertiary, #94a3b8)">
        路径 A · 客户法
      </text>
      <text x="18" y="58" fontSize="11" fill="var(--text-secondary, #cbd5e1)">
        N × 渗透 × ARPU
      </text>
      <text x="18" y="84" fontSize="16" fontWeight="700" fill="var(--text-primary, #f8fafc)">
        {bottomUp} 亿
      </text>

      {/* Lane B */}
      <rect x="8" y="120" width="200" height="88" rx="8" fill="var(--bg-secondary, #1e293b)" stroke="var(--border-primary, #334155)" />
      <text x="18" y="140" fontSize="12" fill="var(--text-tertiary, #94a3b8)">
        路径 B · 产量法
      </text>
      <text x="18" y="162" fontSize="11" fill="var(--text-secondary, #cbd5e1)">
        Volume × Attach × Pen
      </text>
      <text x="18" y="188" fontSize="16" fontWeight="700" fill="var(--text-primary, #f8fafc)">
        {topDown == null ? '未填' : `${topDown} 亿`}
      </text>

      <line x1="208" y1="60" x2="280" y2="110" stroke="currentColor" strokeWidth="1.5" markerEnd="url(#arrow)" opacity="0.5" />
      <line x1="208" y1="164" x2="280" y2="110" stroke="currentColor" strokeWidth="1.5" markerEnd="url(#arrow)" opacity="0.5" />

      <rect
        x="280"
        y="70"
        width="150"
        height="80"
        rx="8"
        fill="var(--bg-secondary, #1e293b)"
        stroke={warn ? '#f59e0b' : 'var(--border-primary, #334155)'}
        strokeWidth={warn ? 2 : 1}
      />
      <text x="292" y="94" fontSize="12" fill="var(--text-tertiary, #94a3b8)">
        交叉汇合
      </text>
      <text x="292" y="118" fontSize="12" fill="var(--text-secondary, #cbd5e1)">
        差异 {gapPct == null ? '—' : `${gapPct}%`}
      </text>
      <text x="292" y="138" fontSize="11" fill={warn ? '#f59e0b' : 'var(--text-tertiary, #94a3b8)'}>
        {warn ? '>50% 取偏低' : '≤50% 主路径 A'}
      </text>

      <line x1="430" y1="110" x2="470" y2="110" stroke="currentColor" strokeWidth="1.5" markerEnd="url(#arrow)" opacity="0.5" />

      <rect x="470" y="50" width="158" height="120" rx="8" fill="var(--bg-secondary, #1e293b)" stroke="var(--accent, #3b82f6)" />
      <text x="482" y="78" fontSize="12" fill="var(--text-tertiary, #94a3b8)">
        利润池 → 折现
      </text>
      <text x="482" y="108" fontSize="11" fill="var(--text-secondary, #cbd5e1)">
        op_pool / industry_pv
      </text>
      <text x="482" y="140" fontSize="11" fill="var(--text-tertiary, #94a3b8)">
        非公司市值
      </text>
    </svg>
  );
}
