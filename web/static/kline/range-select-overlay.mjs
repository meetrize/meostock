/**
 * 区间框选高亮带（klinecharts custom overlay）
 * 只画半透明填充，左右边界线交给可拖动手柄绘制，避免双线叠影。
 */

export const RANGE_SELECT_OVERLAY = "rangeSelectBand";
export const RANGE_SELECT_OVERLAY_ID = "range_select_band";

let registered = false;

/** 与 overlay 填充外沿一致的半柱宽 */
export function rangeEdgeHalf(barSpace) {
  const gap =
    typeof barSpace === "number"
      ? barSpace
      : Number(barSpace?.halfGapBar) > 0
        ? Number(barSpace.halfGapBar) * 2
        : Number(barSpace?.gapBar ?? barSpace?.bar) || 6;
  if (typeof barSpace === "object" && Number(barSpace?.halfGapBar) > 0) {
    return Math.max(2, Number(barSpace.halfGapBar));
  }
  return Math.max(2, gap * 0.45);
}

export function resolveChartBarSpace(chart) {
  try {
    return chart?.getBarSpace?.() || 6;
  } catch (_) {
    return 6;
  }
}

/**
 * @param {(def: object) => void} registerOverlay
 */
export function ensureRangeSelectOverlay(registerOverlay) {
  if (registered || typeof registerOverlay !== "function") return;
  registerOverlay({
    name: RANGE_SELECT_OVERLAY,
    totalStep: 2,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    createPointFigures: ({ overlay, coordinates, bounding, barSpace }) => {
      if (!coordinates?.length || !bounding) return [];
      const x1 = coordinates[0]?.x;
      const x2 = (coordinates[1] || coordinates[0])?.x;
      if (!Number.isFinite(x1) || !Number.isFinite(x2)) return [];

      const half = rangeEdgeHalf(barSpace);
      const left = Math.min(x1, x2) - half;
      const right = Math.max(x1, x2) + half;
      const width = Math.max(half * 2, right - left);
      const color = String(overlay.extendData?.color || "rgba(22, 119, 255, 0.14)");

      // 仅填充，不画边线（边线由 HTML 拖动手柄唯一绘制）
      return [
        {
          type: "rect",
          attrs: {
            x: left,
            y: bounding.top,
            width,
            height: bounding.height,
          },
          styles: {
            style: "fill",
            color,
          },
          ignoreEvent: true,
        },
      ];
    },
  });
  registered = true;
}

/**
 * @param {object} chart
 * @param {{ fromTs: number, toTs: number, overlayId?: string }} opts
 * @returns {string|null}
 */
export function placeRangeSelectBand(chart, opts) {
  if (!chart || typeof chart.createOverlay !== "function") return null;
  const fromTs = Number(opts?.fromTs);
  const toTs = Number(opts?.toTs);
  if (!Number.isFinite(fromTs) || !Number.isFinite(toTs)) return null;

  const list = chart.getDataList?.() || [];
  const lo = Math.min(fromTs, toTs);
  const hi = Math.max(fromTs, toTs);
  const findByTs = (ts) => {
    let best = null;
    let bestDist = Infinity;
    for (const bar of list) {
      const t = Number(bar?.timestamp);
      if (!Number.isFinite(t)) continue;
      if (t === ts) return bar;
      const d = Math.abs(t - ts);
      if (d < bestDist) {
        bestDist = d;
        best = bar;
      }
    }
    return best;
  };
  const start = findByTs(lo);
  const end = findByTs(hi);
  if (!start || !end) return null;

  const startVal = Number.isFinite(Number(start.high)) ? Number(start.high) : Number(start.close);
  const endVal = Number.isFinite(Number(end.high)) ? Number(end.high) : Number(end.close);
  if (!Number.isFinite(startVal) || !Number.isFinite(endVal)) return null;

  const oid = String(opts?.overlayId || RANGE_SELECT_OVERLAY_ID);
  try {
    chart.removeOverlay?.({ id: oid });
  } catch (_) {}

  try {
    const id = chart.createOverlay({
      name: RANGE_SELECT_OVERLAY,
      id: oid,
      points: [
        { timestamp: Number(start.timestamp), value: startVal },
        { timestamp: Number(end.timestamp), value: endVal },
      ],
      extendData: {
        color: "rgba(22, 119, 255, 0.14)",
      },
      styles: { point: { visible: false } },
    });
    return id || oid;
  } catch (_) {
    return null;
  }
}

/**
 * @param {object} chart
 * @param {string} [overlayId]
 */
export function clearRangeSelectBand(chart, overlayId = RANGE_SELECT_OVERLAY_ID) {
  if (!chart || typeof chart.removeOverlay !== "function") return;
  try {
    chart.removeOverlay({ id: overlayId });
  } catch (_) {}
}
