export function FunnelSvg({
  stages,
  onOpen,
}: {
  stages: Array<{ id: string; label: string; value: number }>;
  onOpen?: () => void;
}) {
  const max = Math.max(...stages.map((s) => s.value), 1);
  const W = 320;
  const rowH = 36;
  const gap = 8;
  const H = stages.length * (rowH + gap);

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="打开价值漏斗"
      style={{
        display: 'block',
        width: '100%',
        border: 'none',
        background: 'transparent',
        padding: 0,
        cursor: onOpen ? 'pointer' : 'default',
      }}
    >
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img">
        {stages.map((s, i) => {
          const w = Math.max(48, (s.value / max) * (W - 24));
          const x = (W - w) / 2;
          const y = i * (rowH + gap);
          const color = `hsl(${210 - i * 18} 55% 45%)`;
          return (
            <g key={s.id}>
              <rect x={x} y={y} width={w} height={rowH} rx={6} fill={color} opacity={0.85} />
              <text
                x={W / 2}
                y={y + rowH / 2 + 4}
                textAnchor="middle"
                fill="#fff"
                fontSize={11}
                fontFamily="system-ui, sans-serif"
              >
                {s.label} · {s.value}
              </text>
            </g>
          );
        })}
      </svg>
    </button>
  );
}
