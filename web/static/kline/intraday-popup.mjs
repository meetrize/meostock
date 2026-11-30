/**
 * 日 K 双击 → 浮动分时面板（A 股按日 fs）
 */
import { padCnFsPopupDayBars } from "./fs.mjs?v=fsau1";
/** 与 fs.mjs 中含竞价全日槽位数一致（09:15–09:25 + 242） */
const CN_FS_POPUP_DAY_SLOTS = 253;

const STYLE_ID = "meo-intraday-popup-css-v6";
const ROOT_ID = "meoIntradayPopup";

const MIN_W = 320;
const MIN_H = 180;
const SIZE_PREF_KEY = "meo.kline.intradayPopupSize";
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** @type {{ root: HTMLElement, chartHost: HTMLElement, chart: any, dispose: (() => void)|null, seq: number, barCount?: number, priceEl?: HTMLElement|null, prevClose?: number|null, seedName?: string }|null} */
let _state = null;

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = STYLE_ID;
  el.textContent = `
#${ROOT_ID} {
  position: fixed;
  z-index: 9200;
  width: min(420px, calc(100vw - 24px));
  height: 280px;
  display: flex;
  flex-direction: column;
  background: var(--modal-bg, var(--panel, #fff));
  border: 1px solid var(--line, #d8dee6);
  border-radius: 10px;
  box-shadow: 0 12px 40px rgba(15, 23, 42, 0.18);
  overflow: hidden;
  color: var(--text, #1a2332);
  font-family: var(--font, "IBM Plex Sans", "PingFang SC", sans-serif);
}
#${ROOT_ID} .meo-fs-hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line, #d8dee6);
  flex-shrink: 0;
  user-select: none;
  cursor: grab;
}
#${ROOT_ID} .meo-fs-hd:active { cursor: grabbing; }
#${ROOT_ID} .meo-fs-title {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 12px;
  line-height: 1.35;
  overflow: hidden;
}
#${ROOT_ID} .meo-fs-name {
  font-weight: 600;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 7em;
  flex-shrink: 1;
  min-width: 0;
}
#${ROOT_ID} .meo-fs-code,
#${ROOT_ID} .meo-fs-date,
#${ROOT_ID} .meo-fs-weekday {
  color: var(--muted, #6b7785);
  font-size: 12px;
  flex-shrink: 0;
}
#${ROOT_ID} .meo-fs-stat {
  font-variant-numeric: tabular-nums;
  font-family: var(--mono, "IBM Plex Mono", Menlo, monospace);
  font-size: 12px;
  flex-shrink: 0;
  color: var(--text, #1a2332);
}
#${ROOT_ID} .meo-fs-stat .meo-fs-k {
  color: var(--muted, #6b7785);
  margin-right: 2px;
  font-family: var(--font, "IBM Plex Sans", "PingFang SC", sans-serif);
}
#${ROOT_ID} .meo-fs-chg.is-up { color: var(--up, #e53935); }
#${ROOT_ID} .meo-fs-chg.is-down { color: var(--down, #00897b); }
#${ROOT_ID} .meo-fs-price {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  font-family: var(--mono, "IBM Plex Mono", Menlo, monospace);
  font-size: 13px;
  flex-shrink: 0;
}
#${ROOT_ID} .meo-fs-price .meo-fs-k {
  color: var(--muted, #6b7785);
  font-weight: 500;
  margin-right: 2px;
  font-family: var(--font, "IBM Plex Sans", "PingFang SC", sans-serif);
  font-size: 12px;
}
#${ROOT_ID} .meo-fs-price.is-empty {
  color: var(--muted, #6b7785);
  font-weight: 500;
}
#${ROOT_ID} .meo-fs-price.is-up { color: var(--up, #e53935); }
#${ROOT_ID} .meo-fs-price.is-down { color: var(--down, #00897b); }
#${ROOT_ID} .meo-fs-close {
  border: none;
  background: transparent;
  color: var(--muted, #6b7785);
  width: 28px;
  height: 28px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  flex-shrink: 0;
}
#${ROOT_ID} .meo-fs-close:hover {
  background: var(--btn-hover, rgba(0,0,0,0.06));
  color: var(--text, #1a2332);
}
#${ROOT_ID} .meo-fs-body {
  flex: 1;
  min-height: 0;
  position: relative;
}
#${ROOT_ID} .meo-fs-chart {
  position: absolute;
  inset: 0;
}
#${ROOT_ID} .meo-fs-status {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  text-align: center;
  font-size: 13px;
  color: var(--muted, #6b7785);
  background: var(--modal-bg, var(--panel, #fff));
  z-index: 2;
}
#${ROOT_ID} .meo-fs-status[hidden] { display: none !important; }
#${ROOT_ID} .meo-fs-resize {
  position: absolute;
  z-index: 5;
  background: transparent;
}
#${ROOT_ID} .meo-fs-resize[data-dir="n"] {
  top: 0; left: 10px; right: 10px; height: 6px; cursor: ns-resize;
}
#${ROOT_ID} .meo-fs-resize[data-dir="s"] {
  bottom: 0; left: 10px; right: 10px; height: 6px; cursor: ns-resize;
}
#${ROOT_ID} .meo-fs-resize[data-dir="e"] {
  right: 0; top: 10px; bottom: 10px; width: 6px; cursor: ew-resize;
}
#${ROOT_ID} .meo-fs-resize[data-dir="w"] {
  left: 0; top: 10px; bottom: 10px; width: 6px; cursor: ew-resize;
}
#${ROOT_ID} .meo-fs-resize[data-dir="ne"] {
  top: 0; right: 0; width: 12px; height: 12px; cursor: nesw-resize;
}
#${ROOT_ID} .meo-fs-resize[data-dir="nw"] {
  top: 0; left: 0; width: 12px; height: 12px; cursor: nwse-resize;
}
#${ROOT_ID} .meo-fs-resize[data-dir="se"] {
  bottom: 0; right: 0; width: 14px; height: 14px; cursor: nwse-resize;
}
#${ROOT_ID} .meo-fs-resize[data-dir="sw"] {
  bottom: 0; left: 0; width: 12px; height: 12px; cursor: nesw-resize;
}
#${ROOT_ID}.meo-fs-dragging,
#${ROOT_ID}.meo-fs-resizing {
  user-select: none;
}
#${ROOT_ID}.meo-fs-dragging .meo-fs-body,
#${ROOT_ID}.meo-fs-resizing .meo-fs-body {
  pointer-events: none;
}
#${ROOT_ID} .meo-fs-hd,
#${ROOT_ID} .meo-fs-resize {
  touch-action: none;
}
`;
  document.head.appendChild(el);
}

function loadSizePref() {
  try {
    const raw = localStorage.getItem(SIZE_PREF_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    const w = Number(o?.w);
    const h = Number(o?.h);
    if (Number.isFinite(w) && Number.isFinite(h) && w >= MIN_W && h >= MIN_H) {
      return { w, h };
    }
  } catch (_) {}
  return null;
}

function saveSizePref(w, h) {
  try {
    localStorage.setItem(SIZE_PREF_KEY, JSON.stringify({ w: Math.round(w), h: Math.round(h) }));
  } catch (_) {}
}

function afterPopupLayout() {
  if (!_state?.chart || !_state?.chartHost) return;
  try {
    _state.chart.resize?.();
  } catch (_) {}
  fitPopupViewport(_state.chart, _state.chartHost, _state.barCount || 1);
}

/** 合并到下一帧再改 DOM，避免 pointermove 风暴 */
function createRafWriter(apply) {
  let raf = 0;
  let pending = null;
  return {
    push(payload) {
      pending = payload;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const p = pending;
        pending = null;
        if (p != null) apply(p);
      });
    },
    flush() {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (pending != null) {
        const p = pending;
        pending = null;
        apply(p);
      }
    },
    cancel() {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      pending = null;
    },
  };
}

function barDayKeyShanghai(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "";
  const ms = n > 1e12 ? n : n * 1000;
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms));
  } catch (_) {
    const d = new Date(ms);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
}

/**
 * @param {number} clientX
 * @param {number} clientY
 * @param {number} w
 * @param {number} h
 */
function clampPos(clientX, clientY, w, h) {
  const pad = 12;
  let left = clientX + 16;
  let top = clientY - h / 2;
  if (left + w > window.innerWidth - pad) left = clientX - w - 16;
  if (left < pad) left = pad;
  if (top < pad) top = pad;
  if (top + h > window.innerHeight - pad) top = window.innerHeight - h - pad;
  return { left, top };
}

function destroyChart() {
  if (!_state?.chart) return;
  try {
    const kc = typeof klinecharts !== "undefined" ? klinecharts : null;
    if (kc?.dispose) {
      try {
        kc.dispose(_state.chart);
      } catch (_) {
        if (_state.chartHost) kc.dispose(_state.chartHost);
      }
    }
  } catch (_) {}
  _state.chart = null;
}

function displayCode(symbol, apiCode) {
  const raw = String(apiCode || symbol || "").trim();
  const m = raw.match(/(?:sh|sz|bj)?(\d{6})/i);
  if (m) return m[1];
  return raw.replace(/^(yf:|fut:|us|hk)/i, "");
}

/** 名称若像代码（纯数字 / sh600036），不当作股票名 */
function looksLikeCode(name, code) {
  const s = String(name || "").trim();
  if (!s) return true;
  const c = String(code || "").trim();
  if (c && (s === c || s.toLowerCase() === c.toLowerCase())) return true;
  if (/^(sh|sz|bj)?\d{6}$/i.test(s)) return true;
  if (/^\d{6}$/.test(s)) return true;
  return false;
}

/**
 * @param {string} seedName 主图带来的中文名
 * @param {string} apiName 接口 name（常被写成代码）
 * @param {string} code 六位代码
 */
function resolveDisplayName(seedName, apiName, code) {
  const seed = String(seedName || "").trim();
  const api = String(apiName || "").trim();
  const c = displayCode(code);
  if (seed && !looksLikeCode(seed, c)) return seed;
  if (api && !looksLikeCode(api, c)) return api;
  return seed || api || c;
}

function weekdayLabel(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "";
  try {
    const d = new Date(`${ymd}T12:00:00+08:00`);
    if (!Number.isFinite(d.getTime())) return "";
    return WEEKDAYS[d.getDay()] || "";
  } catch (_) {
    return "";
  }
}

function formatPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "";
  return n.toFixed(2);
}

function formatChgPct(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return "";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

/**
 * @param {any[]} bars
 * @param {{ open?: number, high?: number, low?: number, close?: number }|null} [dayBar]
 * @param {number|null} [prevClose]
 */
function computeDayStats(bars, dayBar, prevClose) {
  let open = null;
  let high = null;
  let low = null;
  let close = null;
  for (const b of bars || []) {
    const c = Number(b?.close);
    if (!Number.isFinite(c)) continue;
    const o = Number(b?.open);
    const h = Number(b?.high);
    const l = Number(b?.low);
    if (open == null) open = Number.isFinite(o) ? o : c;
    high = high == null ? (Number.isFinite(h) ? h : c) : Math.max(high, Number.isFinite(h) ? h : c);
    low = low == null ? (Number.isFinite(l) ? l : c) : Math.min(low, Number.isFinite(l) ? l : c);
    close = c;
  }
  if (dayBar) {
    if (Number.isFinite(Number(dayBar.open))) open = Number(dayBar.open);
    if (Number.isFinite(Number(dayBar.high))) high = Number(dayBar.high);
    if (Number.isFinite(Number(dayBar.low))) low = Number(dayBar.low);
    if (Number.isFinite(Number(dayBar.close))) close = Number(dayBar.close);
  }
  const prev = Number(prevClose);
  let chgPct = null;
  if (Number.isFinite(prev) && prev > 0 && close != null) {
    chgPct = ((close - prev) / prev) * 100;
  } else if (open != null && open > 0 && close != null) {
    chgPct = ((close - open) / open) * 100;
  }
  return { open, high, low, close, chgPct, prevClose: Number.isFinite(prev) ? prev : null };
}

/**
 * @param {{
 *   name: string,
 *   code: string,
 *   date: string,
 *   open?: number|null,
 *   high?: number|null,
 *   low?: number|null,
 *   close?: number|null,
 *   chgPct?: number|null,
 *   priceText?: string,
 *   prevClose?: number|null,
 * }} info
 */
function setHeaderTitle(info) {
  if (!_state?.root) return;
  const root = _state.root;
  const nameEl = root.querySelector(".meo-fs-name");
  const codeEl = root.querySelector(".meo-fs-code");
  const dateEl = root.querySelector(".meo-fs-date");
  const wdEl = root.querySelector(".meo-fs-weekday");
  const openEl = root.querySelector(".meo-fs-open");
  const highEl = root.querySelector(".meo-fs-high");
  const lowEl = root.querySelector(".meo-fs-low");
  const closeEl = root.querySelector(".meo-fs-close-px");
  const chgEl = root.querySelector(".meo-fs-chg");
  const priceEl = root.querySelector(".meo-fs-price");

  const code = info.code || "";
  if (nameEl) nameEl.textContent = info.name || code;
  if (codeEl) codeEl.textContent = code;
  if (dateEl) dateEl.textContent = info.date || "";
  if (wdEl) wdEl.textContent = weekdayLabel(info.date || "");

  const setStat = (el, label, val) => {
    if (!el) return;
    const px = formatPrice(val);
    el.innerHTML = px
      ? `<span class="meo-fs-k">${label}</span>${px}`
      : `<span class="meo-fs-k">${label}</span>—`;
  };
  setStat(openEl, "开", info.open);
  setStat(highEl, "高", info.high);
  setStat(lowEl, "低", info.low);
  setStat(closeEl, "收", info.close);

  if (chgEl) {
    chgEl.classList.remove("is-up", "is-down");
    const t = formatChgPct(info.chgPct);
    if (t) {
      chgEl.textContent = t;
      if (Number(info.chgPct) > 0) chgEl.classList.add("is-up");
      else if (Number(info.chgPct) < 0) chgEl.classList.add("is-down");
    } else {
      chgEl.textContent = "—";
    }
  }

  if (priceEl) {
    _state.priceEl = priceEl;
    _state.prevClose =
      info.prevClose != null && Number.isFinite(Number(info.prevClose))
        ? Number(info.prevClose)
        : null;
    setHeaderPrice(info.priceText || formatPrice(info.close) || "", _state.prevClose);
  }
}

/**
 * @param {string} text
 * @param {number|null} [prevClose]
 */
function setHeaderPrice(text, prevClose) {
  const priceEl = _state?.priceEl || _state?.root?.querySelector?.(".meo-fs-price");
  if (!priceEl) return;
  const t = String(text || "").trim();
  const prev =
    prevClose != null && Number.isFinite(Number(prevClose))
      ? Number(prevClose)
      : _state?.prevClose ?? null;
  priceEl.classList.remove("is-empty", "is-up", "is-down");
  if (!t) {
    priceEl.innerHTML = `<span class="meo-fs-k">价</span>—`;
    priceEl.classList.add("is-empty");
    return;
  }
  priceEl.innerHTML = `<span class="meo-fs-k">价</span>${t}`;
  const px = Number(t);
  if (Number.isFinite(px) && Number.isFinite(prev) && prev > 0) {
    if (px > prev) priceEl.classList.add("is-up");
    else if (px < prev) priceEl.classList.add("is-down");
  }
}

/**
 * 分时补齐：轴左起开盘集合竞价 09:15，右至尾盘竞价结束 15:00。
 * @param {any[]} bars
 */
function preparePopupFsBars(bars) {
  const list = (bars || [])
    .map((b) => ({
      timestamp: Number(b.timestamp),
      open: Number(b.open ?? b.close),
      high: Number(b.high ?? b.close),
      low: Number(b.low ?? b.close),
      close: Number(b.close),
      volume: Number(b.volume || 0),
      amount: b.amount != null ? Number(b.amount) : undefined,
    }))
    .filter((b) => Number.isFinite(b.timestamp) && Number.isFinite(b.close))
    .sort((a, b) => a.timestamp - b.timestamp);
  if (!list.length) return [];
  try {
    const padded = padCnFsPopupDayBars(list);
    return padded.length ? padded : list;
  } catch (_) {
    return list;
  }
}

/**
 * 按数据根数铺满面板（避免右侧留白）
 * @param {any} chart
 * @param {HTMLElement} host
 * @param {number} n
 */
function fitPopupViewport(chart, host, n) {
  if (!chart || !host) return;
  try {
    const w = Math.max(80, host.clientWidth || 400);
    // 固定按「竞价全日」槽位数铺满，保证左右起止对齐 09:15–15:00
    const count = Math.max(n || 0, CN_FS_POPUP_DAY_SLOTS);
    const space = Math.max(1, Math.min(6, (w - 8) / count));
    chart.setBarSpace?.(space);
    chart.setOffsetRightDistance?.(0);
    if (typeof chart.scrollToDataIndex === "function") {
      chart.scrollToDataIndex(Math.max(0, (n || count) - 1));
    } else if (typeof chart.scrollToRealTime === "function") {
      chart.scrollToRealTime();
    }
  } catch (_) {}
}

/**
 * @param {HTMLElement} host
 * @param {any[]} bars
 * @param {{ prevClose?: number|null }} [opts]
 */
function renderFsChart(host, bars, opts = {}) {
  const kc = typeof klinecharts !== "undefined" ? klinecharts : null;
  if (!kc?.init) throw new Error("klinecharts 未加载");
  destroyChart();
  host.innerHTML = "";
  const theme =
    document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  const chart = kc.init(host, {
    locale: "zh-CN",
    timezone: "Asia/Shanghai",
    styles: theme,
  });
  chart.setStyles({
    grid: { show: true },
    candle: {
      type: "area",
      area: {
        lineSize: 1.5,
        lineColor: "#2F6FED",
        smooth: false,
        value: "close",
        backgroundColor: [
          { offset: 0, color: "rgba(47, 111, 237, 0.28)" },
          { offset: 1, color: "rgba(47, 111, 237, 0.02)" },
        ],
        point: { show: false },
      },
      priceMark: {
        high: { show: false },
        low: { show: false },
        last: { show: true, text: { show: false } },
      },
      tooltip: { showRule: "none" },
    },
    indicator: { tooltip: { showRule: "none" } },
    yAxis: {
      show: true,
      size: "auto",
    },
  });
  try {
    chart.createIndicator("VOL", false, { id: "fs_vol" });
  } catch (_) {}
  const list = bars.map((b) => ({
    timestamp: Number(b.timestamp),
    open: Number(b.open ?? b.close),
    high: Number(b.high ?? b.close),
    low: Number(b.low ?? b.close),
    close: Number(b.close),
    volume: Number(b.volume || 0),
  }));
  const prevClose =
    opts.prevClose != null && Number.isFinite(Number(opts.prevClose))
      ? Number(opts.prevClose)
      : _state?.prevClose ?? null;
  // 默认显示最后有效价
  let lastValid = null;
  for (let i = list.length - 1; i >= 0; i--) {
    if (Number.isFinite(list[i].close)) {
      lastValid = list[i].close;
      break;
    }
  }
  if (lastValid != null) setHeaderPrice(formatPrice(lastValid), prevClose);

  // 本仓库 klinecharts 走 setDataLoader + resetData，无 applyNewData
  try {
    chart.setSymbol?.({ ticker: "fs", pricePrecision: 2, volumePrecision: 0 });
    chart.setPeriod?.({ type: "minute", span: 1 });
  } catch (_) {}
  chart.setDataLoader({
    getBars({ type, callback }) {
      if (type === "init") {
        callback(list, { forward: false, backward: false });
        return;
      }
      callback([], { forward: false, backward: false });
    },
  });
  try {
    chart.resetData?.();
  } catch (_) {}

  try {
    chart.subscribeAction("onCrosshairChange", (raw) => {
      if (!_state || _state.chart !== chart) return;
      if (!raw?.paneId) {
        if (lastValid != null) setHeaderPrice(formatPrice(lastValid), prevClose);
        else setHeaderPrice("", null);
        return;
      }
      let dataIndex = Number.isFinite(Number(raw.dataIndex))
        ? Number(raw.dataIndex)
        : null;
      if (dataIndex == null && Number.isFinite(Number(raw.x))) {
        try {
          const pt = chart.convertFromPixel?.([{ x: Number(raw.x) }], {
            paneId: raw.paneId || "candle_pane",
          });
          const info = Array.isArray(pt) ? pt[0] : pt;
          if (info && Number.isFinite(Number(info.dataIndex))) {
            dataIndex = Number(info.dataIndex);
          }
        } catch (_) {}
        if (dataIndex == null && typeof chart.coordinateToDataIndex === "function") {
          try {
            const idx = chart.coordinateToDataIndex(Number(raw.x));
            if (Number.isFinite(Number(idx))) dataIndex = Number(idx);
          } catch (_) {}
        }
      }
      const dataList = chart.getDataList?.() || list;
      if (dataIndex == null || dataIndex < 0 || dataIndex >= dataList.length) {
        if (lastValid != null) setHeaderPrice(formatPrice(lastValid), prevClose);
        return;
      }
      const bar = dataList[dataIndex];
      const px = Number(bar?.close);
      if (!Number.isFinite(px)) {
        if (lastValid != null) setHeaderPrice(formatPrice(lastValid), prevClose);
        return;
      }
      setHeaderPrice(formatPrice(px), prevClose);
    });
  } catch (_) {}

  const fit = () => fitPopupViewport(chart, host, list.length);
  fit();
  requestAnimationFrame(() => {
    requestAnimationFrame(fit);
  });
  setTimeout(fit, 80);
  if (_state) {
    _state.chart = chart;
    _state.barCount = list.length;
  }
  return chart;
}

function setStatus(msg) {
  if (!_state?.root) return;
  const st = _state.root.querySelector(".meo-fs-status");
  if (!st) return;
  if (!msg) {
    st.hidden = true;
    st.textContent = "";
    return;
  }
  st.hidden = false;
  st.textContent = msg;
}

function onDocKey(e) {
  if (e.key === "Escape") closeIntradayPopup();
}

function onDocPointerDown(e) {
  if (!_state?.root) return;
  if (_state.root.contains(e.target)) return;
  closeIntradayPopup();
}

function bindDrag(hd, root) {
  hd.addEventListener("pointerdown", (e) => {
    if (e.button != null && e.button !== 0) return;
    if (e.target?.closest?.(".meo-fs-close")) return;
    if (e.target?.closest?.(".meo-fs-resize")) return;
    e.preventDefault();

    const rect = root.getBoundingClientRect();
    const ox = e.clientX - rect.left;
    const oy = e.clientY - rect.top;
    const boxW = rect.width;
    const boxH = rect.height;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const startL = rect.left;
    const startT = rect.top;

    // 拖动用 transform，避免每帧改 left/top 触发布局
    root.style.willChange = "transform";
    root.classList.add("meo-fs-dragging");

    const writer = createRafWriter(({ left, top }) => {
      root.style.transform = `translate(${left - startL}px, ${top - startT}px)`;
    });

    let lastL = startL;
    let lastT = startT;

    const onMove = (ev) => {
      const left = Math.min(vw - boxW, Math.max(0, ev.clientX - ox));
      const top = Math.min(vh - boxH, Math.max(0, ev.clientY - oy));
      lastL = left;
      lastT = top;
      writer.push({ left, top });
    };

    const onUp = () => {
      writer.flush();
      root.style.transform = "";
      root.style.willChange = "";
      root.classList.remove("meo-fs-dragging");
      root.style.left = `${lastL}px`;
      root.style.top = `${lastT}px`;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      try {
        hd.releasePointerCapture?.(e.pointerId);
      } catch (_) {}
    };

    try {
      hd.setPointerCapture?.(e.pointerId);
    } catch (_) {}
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });
}

/**
 * 边/角拖拽改大小：拖动中只改 CSS，松手再 chart.resize（避免每帧重绘卡顿）。
 * @param {HTMLElement} root
 */
function bindResize(root) {
  const dirs = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
  for (const dir of dirs) {
    const handle = document.createElement("div");
    handle.className = "meo-fs-resize";
    handle.dataset.dir = dir;
    handle.title = "拖拽调整大小";
    root.appendChild(handle);

    handle.addEventListener("pointerdown", (e) => {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const rect = root.getBoundingClientRect();
      const startL = rect.left;
      const startT = rect.top;
      const startW = rect.width;
      const startH = rect.height;
      const pad = 8;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const maxW = Math.max(MIN_W, vw - pad * 2);
      const maxH = Math.max(MIN_H, vh - pad * 2);
      let moved = false;
      let last = { left: startL, top: startT, width: startW, height: startH };

      root.style.willChange = "left, top, width, height";
      root.classList.add("meo-fs-resizing");

      const writer = createRafWriter(({ left, top, width, height }) => {
        root.style.left = `${left}px`;
        root.style.top = `${top}px`;
        root.style.width = `${width}px`;
        root.style.height = `${height}px`;
      });

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        let width = startW;
        let height = startH;

        if (dir.includes("e")) width = startW + dx;
        if (dir.includes("s")) height = startH + dy;
        if (dir.includes("w")) width = startW - dx;
        if (dir.includes("n")) height = startH - dy;

        width = Math.min(maxW, Math.max(MIN_W, width));
        height = Math.min(maxH, Math.max(MIN_H, height));

        let left = startL;
        let top = startT;
        if (dir.includes("w")) left = startL + (startW - width);
        if (dir.includes("n")) top = startT + (startH - height);

        left = Math.min(vw - width - pad, Math.max(pad, left));
        top = Math.min(vh - height - pad, Math.max(pad, top));

        last = { left, top, width, height };
        moved = true;
        writer.push(last);
      };

      const onUp = () => {
        writer.flush();
        root.style.willChange = "";
        root.classList.remove("meo-fs-resizing");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        try {
          handle.releasePointerCapture?.(e.pointerId);
        } catch (_) {}
        if (moved) {
          saveSizePref(last.width, last.height);
          // 松手后再重绘图表，拖动过程不碰 klinecharts
          requestAnimationFrame(() => afterPopupLayout());
        }
      };

      try {
        handle.setPointerCapture?.(e.pointerId);
      } catch (_) {}
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  }
}

/**
 * @param {{
 *   symbol: string,
 *   name?: string,
 *   date: string,
 *   market?: string,
 *   clientX?: number,
 *   clientY?: number,
 *   dayBar?: { open?: number, high?: number, low?: number, close?: number }|null,
 *   prevClose?: number|null,
 * }} opts
 */
export async function openIntradayPopup(opts) {
  ensureStyles();
  const symbol = String(opts?.symbol || "").trim();
  const date = String(opts?.date || "").trim();
  const seedName = String(opts?.name || "").trim();
  const market = String(opts?.market || "CN").toUpperCase();
  const dayBar = opts?.dayBar || null;
  const prevCloseOpt =
    opts?.prevClose != null && Number.isFinite(Number(opts.prevClose))
      ? Number(opts.prevClose)
      : null;

  if (!symbol || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;

  closeIntradayPopup();

  const root = document.createElement("div");
  root.id = ROOT_ID;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "分时图");
  const pref = loadSizePref();
  const w = Math.min(
    Math.max(MIN_W, pref?.w || 480),
    window.innerWidth - 24
  );
  const h = Math.min(
    Math.max(MIN_H, pref?.h || 280),
    window.innerHeight - 24
  );
  const pos = clampPos(
    Number(opts.clientX) || window.innerWidth / 2,
    Number(opts.clientY) || window.innerHeight / 2,
    w,
    h
  );
  root.style.left = `${pos.left}px`;
  root.style.top = `${pos.top}px`;
  root.style.width = `${w}px`;
  root.style.height = `${h}px`;

  const code0 = displayCode(symbol);
  root.innerHTML = `
    <div class="meo-fs-hd">
      <div class="meo-fs-title">
        <span class="meo-fs-name"></span>
        <span class="meo-fs-code"></span>
        <span class="meo-fs-date"></span>
        <span class="meo-fs-weekday"></span>
        <span class="meo-fs-stat meo-fs-open"></span>
        <span class="meo-fs-stat meo-fs-high"></span>
        <span class="meo-fs-stat meo-fs-low"></span>
        <span class="meo-fs-stat meo-fs-close-px"></span>
        <span class="meo-fs-stat meo-fs-chg"></span>
        <span class="meo-fs-price is-empty"><span class="meo-fs-k">价</span>—</span>
      </div>
      <button type="button" class="meo-fs-close" aria-label="关闭">×</button>
    </div>
    <div class="meo-fs-body">
      <div class="meo-fs-chart"></div>
      <div class="meo-fs-status">加载中…</div>
    </div>
  `;
  const chartHost = root.querySelector(".meo-fs-chart");

  document.body.appendChild(root);
  const seq = Date.now();
  _state = {
    root,
    chartHost,
    chart: null,
    dispose: null,
    seq,
    barCount: 0,
    priceEl: root.querySelector(".meo-fs-price"),
    prevClose: prevCloseOpt,
    seedName,
  };

  const seedStats = computeDayStats([], dayBar, prevCloseOpt);
  setHeaderTitle({
    name: resolveDisplayName(seedName, "", code0),
    code: code0,
    date,
    open: seedStats.open,
    high: seedStats.high,
    low: seedStats.low,
    close: seedStats.close,
    chgPct: seedStats.chgPct,
    prevClose: prevCloseOpt,
    priceText: formatPrice(seedStats.close),
  });

  root.querySelector(".meo-fs-close")?.addEventListener("click", () => closeIntradayPopup());
  bindDrag(root.querySelector(".meo-fs-hd"), root);
  bindResize(root);
  window.addEventListener("keydown", onDocKey);
  // 下一拍再绑外部点击，避免本次双击立刻关掉
  queueMicrotask(() => {
    if (_state && _state.seq === seq) {
      document.addEventListener("pointerdown", onDocPointerDown, true);
    }
  });

  if (market && market !== "CN") {
    setStatus("按日分时暂仅支持 A 股");
    return;
  }

  try {
    const qs = new URLSearchParams({
      symbol,
      period: "fs",
      date,
    });
    const res = await fetch(`/api/cache/kline?${qs}`);
    const data = await res.json().catch(() => ({}));
    if (!_state || _state.seq !== seq) return;
    if (!res.ok || !data.ok || !Array.isArray(data.bars) || !data.bars.length) {
      setStatus(data.error || "暂无分时数据");
      return;
    }
    const dispCode = displayCode(symbol, data.code || data.symbol);
    const dispName = resolveDisplayName(
      seedName || _state.seedName,
      data.name,
      dispCode
    );
    const bars = preparePopupFsBars(data.bars);
    const stats = computeDayStats(bars, dayBar, prevCloseOpt);
    setHeaderTitle({
      name: dispName,
      code: dispCode,
      date,
      open: stats.open,
      high: stats.high,
      low: stats.low,
      close: stats.close,
      chgPct: stats.chgPct,
      prevClose: stats.prevClose,
      priceText: formatPrice(stats.close),
    });
    setStatus("");
    renderFsChart(chartHost, bars, { prevClose: stats.prevClose });
  } catch (e) {
    if (!_state || _state.seq !== seq) return;
    setStatus(e?.message || "分时加载失败");
  }
}

export function closeIntradayPopup() {
  window.removeEventListener("keydown", onDocKey);
  document.removeEventListener("pointerdown", onDocPointerDown, true);
  destroyChart();
  if (_state?.root?.parentNode) {
    try {
      _state.root.parentNode.removeChild(_state.root);
    } catch (_) {}
  }
  _state = null;
}

/**
 * 从主图坐标/十字光标解析日 K 交易日（上海）
 * @param {any} chart
 * @param {{ x?: number, y?: number, paneId?: string, clientX?: number, clientY?: number }} ev
 * @param {(ts: number) => string} [dayKeyFn]
 */
export function resolveDailyBarDate(chart, ev, dayKeyFn = barDayKeyShanghai) {
  if (!chart) return null;
  const list = chart.getDataList?.() || [];
  if (!list.length) return null;
  let dataIndex = null;
  if (Number.isFinite(Number(ev?.dataIndex))) {
    dataIndex = Number(ev.dataIndex);
  } else if (Number.isFinite(Number(ev?.x))) {
    try {
      const pt = chart.convertFromPixel?.([{ x: Number(ev.x) }], {
        paneId: ev.paneId || "candle_pane",
      });
      const info = Array.isArray(pt) ? pt[0] : pt;
      if (info && Number.isFinite(Number(info.dataIndex))) {
        dataIndex = Number(info.dataIndex);
      }
    } catch (_) {}
    if (dataIndex == null && typeof chart.coordinateToDataIndex === "function") {
      try {
        const idx = chart.coordinateToDataIndex(Number(ev.x));
        if (Number.isFinite(Number(idx))) dataIndex = Number(idx);
      } catch (_) {}
    }
  }
  if (dataIndex == null || dataIndex < 0 || dataIndex >= list.length) return null;
  const k = list[dataIndex];
  if (!k || !Number.isFinite(Number(k.close))) return null;
  const date = dayKeyFn(k.timestamp);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { date, bar: k, dataIndex };
}

export { barDayKeyShanghai };
