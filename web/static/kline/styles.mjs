/**
 * K 线样式 / 默认设置（对齐 index.html chartStyles）
 */

import { prefGetJson, prefSetJson } from "./user-prefs.mjs";

export const DEFAULT_SETTINGS = {
  candleType: "candle_solid",
  lastPrice: true,
  highPrice: true,
  lowPrice: true,
  indLast: false,
  axisType: "normal",
  axisReverse: false,
  grid: true,
  hideYAxis: false,
  /** 日 K 状态着色（与 index.html 对齐） */
  statusLimitUp: true,
  statusLimitDown: true,
  statusOneWordUp: true,
  statusOneWordDown: true,
  colorLimitUp: "#F5C518",
  colorLimitDown: "#7C3AED",
  colorOneWordUp: "#FF9800",
  colorOneWordDown: "#5B21B6",
};

/** 与 index.html #setCandleType 对齐 */
export const CANDLE_TYPES = [
  { value: "candle_solid", label: "全实心" },
  { value: "candle_stroke", label: "全空心" },
  { value: "candle_up_stroke", label: "涨空心" },
  { value: "candle_down_stroke", label: "跌空心" },
  { value: "ohlc", label: "OHLC" },
  { value: "area", label: "面积图" },
];

export const DEFAULT_MA = [5, 20, 120];
export const SETTING_KEY = "kline-chart-settings";
export const MA_KEY = "kline-ma-params";
export const THEME_KEY = "kline-theme";

export function loadChartSettings() {
  try {
    const raw = prefGetJson(SETTING_KEY, null);
    if (raw && typeof raw === "object") return { ...DEFAULT_SETTINGS, ...raw };
  } catch (_) {}
  return { ...DEFAULT_SETTINGS };
}

export function saveChartSettings(settings) {
  try {
    prefSetJson(SETTING_KEY, settings);
  } catch (_) {}
}

export function loadMaParams() {
  try {
    const raw = prefGetJson(MA_KEY, null);
    if (Array.isArray(raw) && raw.some((n) => Number(n) > 0)) {
      return raw.map((n) => (n === "" || n == null ? "" : Number(n)));
    }
  } catch (_) {}
  return [...DEFAULT_MA, "", ""];
}

export function activeMaParams(maParams) {
  const list = (maParams || loadMaParams())
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0);
  return list.length ? list : [...DEFAULT_MA];
}

/**
 * 多面板：名称/代码/行情叠在图左上角时，为 MA 行让出的高度。
 * KLineChart 在 candle+indicator 均为 standard 时，指标行起点用的是
 * candle.tooltip.offsetTop（candle 不显示时仍占这个 y），不是 indicator 的。
 */
const MULTIPANEL_CHROME_TOOLTIP_TOP = 42;

/** 竖屏两行顶栏：窄宽或竖屏平板 */
export const COMPACT_CHROME_MQ =
  "(max-width: 719px), ((orientation: portrait) and (max-width: 900px))";
/** 手机横竖屏均收窄 Y 轴 */
export const NARROW_Y_MQ = "(max-width: 900px)";

export function viewportWantsNarrowYAxis() {
  if (typeof document === "undefined") return false;
  return document.documentElement.classList.contains("kline-narrow-y");
}

/**
 * @param {object} opts
 * @param {object} opts.settings
 * @param {string} opts.period
 * @param {boolean} [opts.multipanelChrome]  图上浮层标题，下移 MA
 * @param {boolean} [opts.narrowYAxis]  竖屏/窄屏固定窄 Y 轴宽
 */
export function buildChartStyles({
  settings,
  period,
  multipanelChrome = false,
  narrowYAxis = false,
} = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const up = "#F92855";
  const down = "#2DC08E";
  const upA = "rgba(249, 40, 85, 0.7)";
  const downA = "rgba(45, 192, 142, 0.7)";
  const hideY = !!s.hideYAxis;
  const narrow = !!narrowYAxis || viewportWantsNarrowYAxis();
  const tipTop = multipanelChrome ? MULTIPANEL_CHROME_TOOLTIP_TOP : 6;
  return {
    grid: {
      show: !!s.grid,
      horizontal: { show: !!s.grid },
      vertical: { show: !!s.grid },
    },
    // size:0 才能把轴占位清掉，K 线水平铺满（仅 show:false 时 last/十字线价签仍占宽）
    yAxis: {
      show: !hideY,
      size: hideY ? 0 : narrow ? 40 : "auto",
      axisLine: { show: !hideY },
      tickLine: { show: !hideY },
      tickText: {
        show: !hideY,
        size: !hideY && narrow ? 10 : 12,
      },
    },
    // 隐藏 Y 轴时仍显示十字线价签，便于读价
    crosshair: {
      horizontal: {
        text: { show: true },
      },
    },
    candle: {
      type: period === "fs" ? "area" : s.candleType || "candle_solid",
      bar: {
        upColor: up,
        downColor: down,
        noChangeColor: "#888888",
        upBorderColor: up,
        downBorderColor: down,
        noChangeBorderColor: "#888888",
        upWickColor: up,
        downWickColor: down,
        noChangeWickColor: "#888888",
      },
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
        high: { show: period === "fs" ? false : !!s.highPrice },
        low: { show: period === "fs" ? false : !!s.lowPrice },
        last: {
          show: !!s.lastPrice,
          upColor: up,
          downColor: down,
          noChangeColor: "#888888",
          // 隐 Y 轴时关掉右侧最新价文字，避免仍占轴宽
          text: { show: !!s.lastPrice && !hideY },
        },
      },
      tooltip: {
        showRule: "none",
        showType: "standard",
        title: { show: false },
        offsetLeft: 4,
        // 决定主图 MA 行垂直起点（见上方注释）
        offsetTop: tipTop,
        offsetRight: 4,
        offsetBottom: 6,
      },
    },
    indicator: {
      tooltip: {
        showRule: "always",
        showType: "standard",
        offsetLeft: 4,
        offsetTop: tipTop,
        offsetRight: 4,
        offsetBottom: 6,
        text: { show: false },
      },
      lastValueMark: {
        show: !!s.indLast && !hideY,
        text: { show: !!s.indLast && !hideY },
      },
      ohlc: {
        upColor: upA,
        downColor: downA,
        noChangeColor: "#888888",
      },
      bars: [
        {
          upColor: upA,
          downColor: downA,
          noChangeColor: "#888888",
        },
      ],
    },
  };
}

export function applyYAxisOptions(chart, settings) {
  if (!chart || typeof chart.overrideYAxis !== "function") return;
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const show = !s.hideYAxis;
  const type = s.axisType || "normal";
  const reverse = !!s.axisReverse;
  try {
    // 主图 + 所有副图 Y 轴一并显隐
    let axes = [];
    try {
      axes = chart.getYAxes?.({}) || [];
    } catch (_) {
      axes = [];
    }
    if (!axes.length) {
      chart.overrideYAxis({
        paneId: "candle_pane",
        type,
        reverse,
        show,
      });
      return;
    }
    axes.forEach((ya) => {
      const opt = { paneId: ya.paneId, id: ya.id, show };
      if (ya.paneId === "candle_pane") {
        opt.type = type;
        opt.reverse = reverse;
      }
      try {
        chart.overrideYAxis(opt);
      } catch (_) {}
    });
  } catch (_) {}
}
