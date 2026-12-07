/**
 * K 线区间统计：从 bars 切片计算浮动面板所需字段，并生成 AI 提问文案。
 */

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function barTurnover(k) {
  let n = num(k?.turnover ?? k?.amount);
  if (Number.isFinite(n) && n > 0) return n;
  const c = num(k?.close);
  const v = num(k?.volume);
  if (Number.isFinite(c) && Number.isFinite(v) && c > 0 && v > 0) return c * v;
  return 0;
}

/** 元 / 股数 → 万 / 亿 / 万亿 */
export function formatCompactNumber(n, { digits = 2 } = {}) {
  const x = num(n);
  if (!Number.isFinite(x) || x <= 0) return "--";
  const abs = Math.abs(x);
  if (abs >= 1e12) return `${(x / 1e12).toFixed(digits)}万亿`;
  if (abs >= 1e8) return `${(x / 1e8).toFixed(digits)}亿`;
  if (abs >= 1e4) return `${(x / 1e4).toFixed(digits)}万`;
  return x.toFixed(0);
}

export function formatPrice(n, digits = 3) {
  const x = num(n);
  if (!Number.isFinite(x)) return "--";
  const d = Math.abs(x) >= 1000 ? 2 : digits;
  return x.toFixed(d);
}

export function formatPct(n, { signed = true, digits = 2 } = {}) {
  const x = num(n);
  if (!Number.isFinite(x)) return "--";
  const sign = signed && x > 0 ? "+" : "";
  return `${sign}${x.toFixed(digits)}%`;
}

export function changeClass(delta) {
  const x = num(delta);
  if (!Number.isFinite(x) || x === 0) return "tip-flat";
  return x > 0 ? "tip-up" : "tip-down";
}

/**
 * @param {Array<{open,high,low,close,volume,turnover?,amount?,timestamp}>} bars
 */
export function computeRangeStats(bars) {
  const list = Array.isArray(bars) ? bars.filter((b) => Number.isFinite(num(b?.close))) : [];
  if (!list.length) return null;

  const first = list[0];
  const last = list[list.length - 1];
  const startPrice = num(first.open);
  const endPrice = num(last.close);
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  let turnover = 0;
  let upCount = 0;
  let downCount = 0;

  for (const b of list) {
    const h = num(b.high);
    const l = num(b.low);
    const o = num(b.open);
    const c = num(b.close);
    if (Number.isFinite(h) && h > high) high = h;
    if (Number.isFinite(l) && l < low) low = l;
    const v = num(b.volume);
    if (Number.isFinite(v) && v > 0) volume += v;
    turnover += barTurnover(b);
    if (Number.isFinite(o) && Number.isFinite(c)) {
      if (c > o) upCount += 1;
      else if (c < o) downCount += 1;
    }
  }

  if (!Number.isFinite(high)) high = NaN;
  if (!Number.isFinite(low)) low = NaN;

  const changePct =
    Number.isFinite(startPrice) && startPrice !== 0 && Number.isFinite(endPrice)
      ? ((endPrice - startPrice) / startPrice) * 100
      : NaN;
  const amplitudePct =
    Number.isFinite(startPrice) &&
    startPrice !== 0 &&
    Number.isFinite(high) &&
    Number.isFinite(low)
      ? ((high - low) / startPrice) * 100
      : NaN;
  const avgPrice =
    volume > 0 && turnover > 0 ? turnover / volume : Number.isFinite(endPrice) ? endPrice : NaN;

  return {
    startTs: Number(first.timestamp),
    endTs: Number(last.timestamp),
    startPrice,
    endPrice,
    high,
    low,
    changePct,
    amplitudePct,
    volume,
    turnover,
    avgPrice,
    barCount: list.length,
    upCount,
    downCount,
    flatCount: Math.max(0, list.length - upCount - downCount),
  };
}

export function formatRangeYmd(timestamp, timeZone = "Asia/Shanghai") {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return "--";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ts));
    const get = (t) => parts.find((p) => p.type === t)?.value || "";
    return `${get("year")}/${get("month")}/${get("day")}`;
  } catch (_) {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}/${m}/${day}`;
  }
}

/**
 * @param {ReturnType<typeof computeRangeStats>} stats
 */
export function buildRangeAiSuggestions(stats) {
  if (!stats) {
    return [
      { id: "explain", label: "解释这段行情走势" },
      { id: "events", label: "查找区间内相关事件" },
      { id: "tech", label: "分析该区间技术面" },
    ];
  }
  const pct = num(stats.changePct);
  let explain = "解释这段行情走势";
  if (Number.isFinite(pct)) {
    if (pct >= 20) explain = "解释这段大幅上涨";
    else if (pct <= -20) explain = "解释这段大幅下跌";
    else if (Math.abs(pct) < 5) explain = "解释这段横盘震荡";
    else if (pct > 0) explain = "解释这段上涨行情";
    else explain = "解释这段下跌行情";
  }
  return [
    { id: "explain", label: explain },
    { id: "events", label: "查找区间内相关事件" },
    { id: "tech", label: "分析该区间技术面" },
  ];
}

/**
 * @param {"explain"|"events"|"tech"|string} kind
 * @param {ReturnType<typeof computeRangeStats>} stats
 * @param {{ symbol?: string, name?: string, period?: string, startLabel?: string, endLabel?: string }} meta
 */
export function buildRangeAiPrompt(kind, stats, meta = {}) {
  const symbol = meta.symbol || "";
  const name = meta.name || "";
  const title = [symbol, name].filter(Boolean).join(" ");
  const start = meta.startLabel || formatRangeYmd(stats?.startTs);
  const end = meta.endLabel || formatRangeYmd(stats?.endTs);
  const range = `${start}–${end}`;
  const facts = stats
    ? [
        `涨跌幅 ${formatPct(stats.changePct)}`,
        `起始价 ${formatPrice(stats.startPrice)} → 最终价 ${formatPrice(stats.endPrice)}`,
        `最高 ${formatPrice(stats.high)} / 最低 ${formatPrice(stats.low)}`,
        `振幅 ${formatPct(stats.amplitudePct, { signed: false })}`,
        `成交量 ${formatCompactNumber(stats.volume)}，成交额 ${formatCompactNumber(stats.turnover)}`,
        `K线 ${stats.barCount} 根（涨 ${stats.upCount} / 跌 ${stats.downCount}）`,
      ].join("；")
    : "";

  if (kind === "events") {
    return `请检索并总结 ${title} 在 ${range} 期间可能影响股价的重要事件、公告或消息面（优先权威财经来源）。区间事实：${facts}`;
  }
  if (kind === "tech") {
    return `请从技术面分析 ${title} 在 ${range} 区间的走势结构（趋势、支撑阻力、量价、是否有明显形态）。区间事实：${facts}`;
  }
  // explain / custom fallback
  if (kind && kind !== "explain" && !["events", "tech"].includes(kind)) {
    return `关于 ${title} 在 ${range} 区间：${kind}\n\n区间事实：${facts}`;
  }
  return `请解释 ${title} 在 ${range} 这段行情为何如此表现，结合涨跌、量价与可能驱动因素。区间事实：${facts}`;
}

/**
 * 传给 /api/ai/chat 的 structured range，由服务端并入 prompt。
 */
export function buildRangeAiContext(stats, meta = {}) {
  if (!stats) return null;
  return {
    selected_range: {
      symbol: meta.symbol || "",
      name: meta.name || "",
      period: meta.period || "1d",
      start: meta.startLabel || formatRangeYmd(stats.startTs),
      end: meta.endLabel || formatRangeYmd(stats.endTs),
      start_ts: stats.startTs,
      end_ts: stats.endTs,
      start_price: stats.startPrice,
      end_price: stats.endPrice,
      high: stats.high,
      low: stats.low,
      change_pct: stats.changePct,
      amplitude_pct: stats.amplitudePct,
      volume: stats.volume,
      turnover: stats.turnover,
      avg_price: stats.avgPrice,
      bar_count: stats.barCount,
      up_count: stats.upCount,
      down_count: stats.downCount,
    },
  };
}
