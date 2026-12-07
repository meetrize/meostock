/**
 * 单格 K 线面板（可多实例；不依赖页面级全局 chart）
 */
import { PERIOD_MAP, isValidPeriod } from "./period.mjs";
import {
  DEFAULT_SETTINGS,
  buildChartStyles,
  applyYAxisOptions,
  activeMaParams,
  loadMaParams,
  loadChartSettings,
  THEME_KEY,
} from "./styles.mjs";
import {
  FS_DAY_SLOTS,
  getFsSessionSpec,
  padCnFsBarsLatestDay,
  prepareFsChartBars,
} from "./fs.mjs?v=fsau1";
import { isIntradayPeriod, resolveSessionOpenTs } from "./session.mjs";
import { mountChrome, updateChrome, unmountChrome } from "./chrome.mjs?v=zt5";
import { refreshCandleStatusOnChart } from "./candle-status.mjs";
import {
  ensurePatternSignalOverlay,
  placePatternSignalMark,
  clearPatternSignalMark,
} from "./pattern-signal-overlay.mjs?v=sig3";
import {
  resolveSignalTip,
  renderSignalTip,
  hideSignalTip,
  readSignalTip,
} from "./pattern-signal-tip.mjs?v=sig3";
import { prefGet } from "./user-prefs.mjs";
import {
  openIntradayPopup,
  closeIntradayPopup,
  resolveDailyBarDate,
} from "./intraday-popup.mjs?v=fsau1";

function readTheme() {
  try {
    const t = prefGet(THEME_KEY, null);
    return t === "dark" ? "dark" : "light";
  } catch (_) {
    return "light";
  }
}

function marketTimezone(market) {
  if (market === "US") return "America/New_York";
  if (market === "HK") return "Asia/Hong_Kong";
  return "Asia/Shanghai";
}

function featureColor() {
  return document.documentElement.getAttribute("data-theme") === "dark"
    ? "#8b98a8"
    : "#6b7785";
}

function buildFeatures(visible) {
  const base = {
    position: "middle",
    marginLeft: 6,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    paddingLeft: 0,
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    size: 14,
    color: featureColor(),
    activeColor: featureColor(),
    backgroundColor: "transparent",
    activeBackgroundColor: "rgba(47, 111, 237, 0.15)",
    borderRadius: 2,
    type: "icon_font",
  };
  return [
    {
      ...base,
      id: visible ? "invisible" : "visible",
      content: { family: "sans-serif", code: visible ? "⊘" : "◉" },
    },
    {
      ...base,
      id: "close",
      content: { family: "sans-serif", code: "✕" },
    },
  ];
}

function tooltipSource({ indicator }) {
  return { features: buildFeatures(!!indicator.visible) };
}

/**
 * @typedef {object} ChartPanelOptions
 * @property {HTMLElement} container  面板根节点（会清空并放入 chart-host）
 * @property {ReturnType<import('./data.mjs').createKlineData>} data
 * @property {(msg: string, panel?: ChartPanel) => void} [onStatus]
 * @property {(fn: () => Promise<any>) => Promise<any>} [schedule]  并发池
 * @property {string} [symbol]
 * @property {string} [period]
 * @property {object} [settings]
 * @property {boolean} [withVolume=true]  默认挂 VOL 副图
 */

export class ChartPanel {
  /**
   * @param {ChartPanelOptions} opts
   */
  constructor(opts) {
    if (!opts?.container) throw new Error("ChartPanel: container required");
    if (!opts?.data) throw new Error("ChartPanel: data required");

    this.container = opts.container;
    this.data = opts.data;
    this.onStatus = opts.onStatus || (() => {});
    this.schedule = opts.schedule || ((fn) => fn());
    /** 后台 force 刷新用（建议更小并发，如 2） */
    this.scheduleRefresh = opts.scheduleRefresh || this.schedule;
    /** @type {(data: object, panel: ChartPanel) => void} */
    this.onCrosshair = opts.onCrosshair || null;
    /**
     * 用户缩放 / 平移时间轴时回调（程序化 setBarSpace / scroll 由 _syncingTimeScale 抑制）
     * @type {(payload: { barSpace?: number, fromTs?: number, toTs?: number }, panel: ChartPanel) => void}
     */
    this.onTimeScaleSync = opts.onTimeScaleSync || opts.onZoomSync || null;

    this.symbol = String(opts.symbol || "").trim();
    this.period = isValidPeriod(opts.period) ? opts.period : "1d";
    this.settings = { ...DEFAULT_SETTINGS, ...loadChartSettings(), ...(opts.settings || {}) };
    this.maParams = loadMaParams();
    this.withVolume = opts.withVolume !== false;
    /** 主图 MA 均线，默认开 */
    this.withMa = opts.withMa !== false;
    /** 单格改过周期后，全体周期切换跳过本格 */
    this.periodLocked = !!opts.periodLocked;
    /** 单格改过图形类型后，全体图形切换跳过本格 */
    this.chartTypeLocked = !!opts.chartTypeLocked;
    /** 单格改过量能显隐后，全体「隐藏量能」跳过本格 */
    this.volumeLocked = !!opts.volumeLocked;
    /** 单格改过 Y 轴显隐后，全体「隐藏Y轴」跳过本格 */
    this.yAxisLocked = !!opts.yAxisLocked;
    /** 单格改过均线显隐后，全体「隐藏均线」跳过本格 */
    this.maLocked = !!opts.maLocked;
    if (typeof opts.hideYAxis === "boolean") {
      this.settings = { ...this.settings, hideYAxis: opts.hideYAxis };
    }
    /** @type {string} YYYY-MM-DD，加载后锚定 */
    this.focusDate = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.focusDate || ""))
      ? String(opts.focusDate)
      : "";
    /** @type {string} left = 命中日偏左看右侧 */
    this.focusBias = String(opts.focusBias || "").toLowerCase() === "left" ? "left" : "";
    /** @type {string} 形态窗口起点 YYYY-MM-DD */
    this.windowStart = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.windowStart || ""))
      ? String(opts.windowStart)
      : "";

    this.chart = null;
    this._host = null;
    this._ro = null;
    this._loadSeq = 0;
    this._disposed = false;
    this._quote = null;
    this._name = "";
    this.mainIndicators = [];
    this.subIndicators = {};
    this._syncingCrosshair = false;
    this._syncingTimeScale = false;
    /** @type {any[]|null} resetData 时直接喂给 getBars，避免二次请求 */
    this._pendingBars = null;
    /** 向前续拉 inflight，避免左缘抖动重复请求 */
    this._backwardInflight = false;
    this._historyExhausted = false;

    this._ensureDom();
  }

  _barDayKey(ts) {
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
   * 定位到交易日；bias=left 时命中日偏左，便于看右侧后续走势
   * @param {string} ymd
   * @param {{ bias?: string }} [opts]
   */
  focusOnDate(ymd, opts = {}) {
    if (!this.chart || this._disposed || this.period === "fs") return false;
    const day = String(ymd || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const bias = (opts.bias || this.focusBias || "").toLowerCase();
    try {
      const list = this.chart.getDataList?.() || [];
      let idx = -1;
      for (let i = 0; i < list.length; i++) {
        if (this._barDayKey(list[i]?.timestamp) === day) {
          idx = i;
          break;
        }
      }
      if (idx < 0) return false;
      if (bias === "left") {
        const range = this.chart.getVisibleRange?.();
        let visible = 60;
        if (range) {
          const a = Number(range.realFrom ?? range.from);
          const b = Number(range.realTo ?? range.to);
          if (Number.isFinite(a) && Number.isFinite(b) && b > a) {
            visible = Math.max(20, Math.min(200, Math.floor(b - a + 1)));
          }
        } else if (this._host) {
          const w = this._host.clientWidth || 400;
          const bs = this.chart.getBarSpace?.();
          const bar = typeof bs === "number" ? bs : Number(bs?.bar) || 6;
          visible = Math.max(20, Math.min(200, Math.floor(w / Math.max(2, bar))));
        }
        const rightIdx = Math.min(
          list.length - 1,
          Math.max(idx, idx + Math.floor(visible * 0.75))
        );
        try {
          this.chart.setOffsetRightDistance?.(6);
        } catch (_) {}
        if (typeof this.chart.scrollToDataIndex === "function") {
          this.chart.scrollToDataIndex(rightIdx);
        } else if (typeof this.chart.scrollToTimestamp === "function") {
          this.chart.scrollToTimestamp(Number(list[rightIdx]?.timestamp));
        }
      } else if (typeof this.chart.scrollToTimestamp === "function") {
        this.chart.scrollToTimestamp(Number(list[idx]?.timestamp));
      }
      this._placeSignalMark(day, opts.windowStart || this.windowStart);
      return true;
    } catch (_) {
      return false;
    }
  }

  _ensureSignalTipEl() {
    if (this._signalTipEl && this._signalTipEl.isConnected) return this._signalTipEl;
    const el = document.createElement("div");
    el.className = "zt-reason-tip signal-tip mp-signal-tip";
    el.setAttribute("aria-hidden", "true");
    el.addEventListener("mouseenter", () => {
      if (this._signalTipHideTimer) {
        clearTimeout(this._signalTipHideTimer);
        this._signalTipHideTimer = 0;
      }
    });
    el.addEventListener("mouseleave", () => this._scheduleHideSignalTip());
    this.container.appendChild(el);
    this._signalTipEl = el;
    return el;
  }

  _scheduleHideSignalTip() {
    if (this._signalTipHideTimer) clearTimeout(this._signalTipHideTimer);
    this._signalTipHideTimer = window.setTimeout(() => {
      hideSignalTip(this._signalTipEl);
      this._signalTipHideTimer = 0;
    }, 180);
  }

  async _showSignalTip(event, day) {
    const tipEl = this._ensureSignalTipEl();
    if (this._signalTipHideTimer) {
      clearTimeout(this._signalTipHideTimer);
      this._signalTipHideTimer = 0;
    }
    const cached = readSignalTip(this.symbol, day);
    if (cached) {
      renderSignalTip(tipEl, cached, { event, wrapEl: this.container });
    } else {
      renderSignalTip(
        tipEl,
        { symbol: this.symbol, date: day, title: "信号日", summary: "加载中…" },
        { event, wrapEl: this.container }
      );
    }
    const tip = await resolveSignalTip({
      symbol: this.symbol,
      date: day,
      tip: cached,
    });
    if (tip) renderSignalTip(tipEl, tip, { event, wrapEl: this.container });
  }

  _placeSignalMark(ymd, windowStart) {
    if (!this.chart || this._disposed || this.period === "fs") {
      clearPatternSignalMark(this.chart, `pattern_signal_${this.symbol || "x"}`);
      hideSignalTip(this._signalTipEl);
      return;
    }
    const day = String(ymd || this.focusDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      clearPatternSignalMark(this.chart, `pattern_signal_${this.symbol || "x"}`);
      hideSignalTip(this._signalTipEl);
      return;
    }
    try {
      const { registerOverlay } = this._kc();
      ensurePatternSignalOverlay(registerOverlay);
      const wstart = windowStart || this.windowStart;
      const tipSeed = readSignalTip(this.symbol, day);
      placePatternSignalMark(this.chart, {
        signalDate: day,
        windowStart: wstart,
        barDayKey: (ts) => this._barDayKey(ts),
        label: "信号",
        overlayId: `pattern_signal_${this.symbol || "x"}`,
        showBand: false,
        showWindow: Boolean(wstart),
        tip: tipSeed,
        onMouseEnter: (event) => {
          void this._showSignalTip(event, day);
        },
        onMouseLeave: () => {
          this._scheduleHideSignalTip();
        },
        onClick: (event) => {
          void this._showSignalTip(event, day);
          return true;
        },
      });
    } catch (_) {}
  }

  _ensureDom() {
    this.container.innerHTML = "";
    this.container.classList.add("mp-cell");
    this._host = document.createElement("div");
    this._host.className = "chart-host";
    this.container.appendChild(this._host);

    this._ro = new ResizeObserver(() => {
      this.resize();
    });
    this._ro.observe(this.container);

    mountChrome(this);
  }

  _refreshChrome() {
    try {
      updateChrome(this);
    } catch (_) {}
  }

  _status(msg) {
    this.onStatus(msg, this);
  }

  _kc() {
    const kc = typeof klinecharts !== "undefined" ? klinecharts : null;
    if (!kc?.init) throw new Error("klinecharts 未加载");
    return kc;
  }

  _applyStyles() {
    if (!this.chart) return;
    this.chart.setStyles(
      buildChartStyles({
        settings: this.settings,
        period: this.period,
        // 名称/代码浮在图上：MA 行从 candle.tooltip.offsetTop 起画，需让出浮层高度
        multipanelChrome: true,
        narrowYAxis:
          typeof document !== "undefined" &&
          document.documentElement.classList.contains("kline-narrow-y"),
      })
    );
    applyYAxisOptions(this.chart, this.settings);
  }

  _createInd(name, isStack, paneId) {
    const params = activeMaParams(this.maParams);
    const opts = {
      name,
      createTooltipDataSource: tooltipSource,
    };
    if (paneId) opts.paneId = paneId;
    if (name === "MA" || name === "VOL" || name === "EMA") {
      opts.calcParams = [...params];
    }
    // createIndicator 返回的是 indicator id（不是 paneId）
    return this.chart.createIndicator(opts, isStack);
  }

  /** 按指标名找副图 paneId */
  _paneIdOfSub(name) {
    if (!this.chart) return null;
    const list = this.chart.getIndicators?.() || [];
    const ind = list.find((x) => x.name === name);
    return ind?.paneId || null;
  }

  /** 图上是否已有该副图指标 */
  _hasSub(name) {
    if (!this.chart) return false;
    const list = this.chart.getIndicators?.() || [];
    return list.some((x) => x.name === name);
  }

  /**
   * 移除副图指标（按 name，避免误把 indicatorId 当 paneId）
   * klinecharts createIndicator 返回 id，remove 应用 { name } 或 { id }
   */
  _removeSub(name) {
    if (!this.chart) return;
    try {
      this.chart.removeIndicator({ name });
    } catch (_) {}
    delete this.subIndicators[name];
  }

  /** 创建副图；返回 paneId（写入 subIndicators） */
  _addSub(name) {
    if (!this.chart) return null;
    if (this._hasSub(name)) {
      const paneId = this._paneIdOfSub(name);
      if (paneId) this.subIndicators[name] = paneId;
      return paneId;
    }
    const id = this._createInd(name, false);
    if (!id) return null;
    const paneId = this._paneIdOfSub(name) || id;
    this.subIndicators[name] = paneId;
    // 新副图自带 Y 轴：若当前隐轴，立刻盖上
    if (this.settings?.hideYAxis) {
      applyYAxisOptions(this.chart, this.settings);
    }
    return paneId;
  }

  _ensureChart(market) {
    const tz = marketTimezone(market);
    if (this.chart) {
      try {
        this.chart.setTimezone(tz);
      } catch (_) {}
      return this.chart;
    }
    const { init } = this._kc();
    const theme = readTheme();
    this.chart = init(this._host, {
      locale: "zh-CN",
      timezone: tz,
      styles: theme,
      layout: {
        yAxis: {
          type: this.settings.axisType || "normal",
          reverse: !!this.settings.axisReverse,
        },
      },
    });
    this._applyStyles();
    this.mainIndicators = [];
    this.subIndicators = {};
    if (this.withMa) {
      this._createInd("MA", true, "candle_pane");
      this.mainIndicators = ["MA"];
    }
    if (this.withVolume) {
      this._addSub("VOL");
    }

    this.chart.subscribeAction("onIndicatorTooltipFeatureClick", (data) => {
      const featureId = data?.feature?.id;
      const ind = data?.indicator;
      const paneId = data?.paneId;
      if (!featureId || !ind || !this.chart) return;
      if (featureId === "visible") {
        this.chart.overrideIndicator({
          id: ind.id,
          visible: true,
          createTooltipDataSource: tooltipSource,
        });
      } else if (featureId === "invisible") {
        this.chart.overrideIndicator({
          id: ind.id,
          visible: false,
          createTooltipDataSource: tooltipSource,
        });
      } else if (featureId === "close") {
        if (paneId === "candle_pane") {
          this.chart.removeIndicator({ paneId: "candle_pane", name: ind.name });
          this.mainIndicators = this.mainIndicators.filter((n) => n !== ind.name);
          if (ind.name === "MA") this.withMa = false;
        } else if (paneId) {
          this.chart.removeIndicator({ paneId, name: ind.name });
          delete this.subIndicators[ind.name];
          if (ind.name === "VOL") this.withVolume = false;
        }
      }
    });

    this.chart.subscribeAction("onCrosshairChange", (data) => {
      if (this._syncingCrosshair || !this.onCrosshair) return;
      try {
        this.onCrosshair(data, this);
      } catch (_) {}
    });

    // 用户缩放 / 平移时间轴时通知外层（程序化改视口不走这两类 action，或由 _syncingTimeScale 挡住）
    const emitTimeScale = () => {
      if (this._syncingTimeScale || !this.onTimeScaleSync) return;
      try {
        const payload = ChartPanel.extractTimeScalePayload(this.chart);
        if (payload) this.onTimeScaleSync(payload, this);
      } catch (_) {}
    };
    this.chart.subscribeAction("onZoom", emitTimeScale);
    this.chart.subscribeAction("onScroll", emitTimeScale);

    if (!this._fsDblBound && this._host) {
      this._fsDblBound = true;
      this._host.addEventListener("dblclick", (e) => {
        this._onDailyDblClick(e);
      });
    }

    requestAnimationFrame(() => this.resize());
    return this.chart;
  }

  /**
   * 日 K 双击 → 浮动分时（A 股）
   * @param {MouseEvent} e
   */
  _onDailyDblClick(e) {
    if (this._disposed || this.period !== "1d" || !this.chart || !this.symbol) return;
    let market = "CN";
    try {
      market = this.data.resolveMarket(this.symbol);
    } catch (_) {}
    const rect = this._host?.getBoundingClientRect?.();
    const x = rect ? e.clientX - rect.left : e.offsetX;
    const resolved = resolveDailyBarDate(this.chart, {
      x,
      paneId: "candle_pane",
    });
    if (!resolved?.date) return;
    e.preventDefault?.();
    e.stopPropagation?.();
    const list = this.chart.getDataList?.() || [];
    const bar = resolved.bar || null;
    const prev =
      Number.isFinite(Number(resolved.dataIndex)) && Number(resolved.dataIndex) > 0
        ? list[Number(resolved.dataIndex) - 1]
        : null;
    void openIntradayPopup({
      symbol: this.symbol,
      name: this._name || "",
      date: resolved.date,
      market,
      clientX: e.clientX,
      clientY: e.clientY,
      dayBar: bar
        ? {
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
          }
        : null,
      prevClose: prev?.close != null ? Number(prev.close) : null,
    });
  }

  toggleMain(name, added) {
    if (!this.chart) return;
    if (added) {
      if (!this.mainIndicators.includes(name)) {
        this._createInd(name, true, "candle_pane");
        this.mainIndicators.push(name);
      }
    } else {
      this.chart.removeIndicator({ paneId: "candle_pane", name });
      this.mainIndicators = this.mainIndicators.filter((n) => n !== name);
    }
    if (name === "MA") this.withMa = !!added;
  }

  /**
   * 显示 / 隐藏主图 MA
   * @param {boolean} on
   * @param {{ lock?: boolean }} [opts]
   */
  setWithMa(on, opts = {}) {
    this.withMa = !!on;
    if (opts.lock) this.maLocked = true;
    if (!this.chart) return this;
    if (this.withMa) {
      if (!this.mainIndicators.includes("MA")) {
        this._createInd("MA", true, "candle_pane");
        this.mainIndicators.push("MA");
      }
    } else if (this.mainIndicators.includes("MA")) {
      try {
        this.chart.removeIndicator({ paneId: "candle_pane", name: "MA" });
      } catch (_) {}
      this.mainIndicators = this.mainIndicators.filter((n) => n !== "MA");
    }
    return this;
  }

  applyGlobalMa(on) {
    if (this.maLocked) return this;
    return this.setWithMa(on, { lock: false });
  }

  clearMaLock() {
    this.maLocked = false;
    this._refreshChrome();
    return this;
  }

  toggleSub(name, added) {
    if (!this.chart) return;
    if (added) this._addSub(name);
    else this._removeSub(name);
    if (name === "VOL") this.withVolume = !!added;
  }

  /**
   * 显示 / 隐藏 VOL 量能副图
   * @param {boolean} on
   * @param {{ lock?: boolean }} [opts] lock=true 表示单格手动设置，全体「隐藏量能」不再覆盖
   */
  setWithVolume(on, opts = {}) {
    this.withVolume = !!on;
    if (opts.lock) this.volumeLocked = true;
    if (!this.chart) return this;
    if (this.withVolume) this._addSub("VOL");
    else this._removeSub("VOL");
    return this;
  }

  /** 全体量能显隐（已 volumeLocked 的面板跳过） */
  applyGlobalVolume(on) {
    if (this.volumeLocked) return this;
    return this.setWithVolume(on, { lock: false });
  }

  clearVolumeLock() {
    this.volumeLocked = false;
    this._refreshChrome();
    return this;
  }

  setMaParams(params) {
    this.maParams = Array.isArray(params) ? params : loadMaParams();
    this.syncMaToChart();
    return this;
  }

  syncMaToChart() {
    if (!this.chart) return;
    const params = activeMaParams(this.maParams);
    const list = this.chart.getIndicators?.() || [];
    list.forEach((ind) => {
      if (ind.name === "MA" || ind.name === "VOL" || ind.name === "EMA") {
        try {
          this.chart.overrideIndicator({
            id: ind.id,
            calcParams: [...params],
          });
        } catch (_) {}
      }
    });
  }

  /**
   * 十字线同步：按时间戳对齐（其它面板调用）
   * @param {{ timestamp?: number, paneId?: string, y?: number } | null} payload
   */
  syncCrosshairFrom(payload) {
    if (!this.chart || this._disposed) return;
    this._syncingCrosshair = true;
    try {
      const ts = Number(payload?.timestamp);
      if (!Number.isFinite(ts) || typeof this.chart.timestampToDataIndex !== "function") {
        return;
      }
      const idx = this.chart.timestampToDataIndex(ts);
      if (!Number.isFinite(idx) || idx < 0) return;
      const x = this.chart.dataIndexToCoordinate?.(idx);
      if (!Number.isFinite(x)) return;
      const point = {
        x,
        paneId: payload.paneId || "candle_pane",
      };
      if (Number.isFinite(Number(payload.y))) point.y = Number(payload.y);
      this.chart.setCrosshair?.(point, { notExecuteAction: true });
    } catch (_) {
    } finally {
      queueMicrotask(() => {
        this._syncingCrosshair = false;
      });
    }
  }

  /**
   * 从本图十字线事件提取可同步字段
   */
  static extractCrosshairPayload(data, chart) {
    if (!data || !data.paneId) return null;
    let timestamp = data.timestamp ?? data?.kLineData?.timestamp;
    let dataIndex = data.dataIndex ?? data.realDataIndex;
    if (!Number.isFinite(Number(timestamp)) && chart) {
      try {
        if (Number.isFinite(Number(dataIndex)) && typeof chart.dataIndexToTimestamp === "function") {
          timestamp = chart.dataIndexToTimestamp(Number(dataIndex));
        } else if (Number.isFinite(Number(data.x)) && typeof chart.coordinateToDataIndex === "function") {
          dataIndex = chart.coordinateToDataIndex(Number(data.x));
          timestamp = chart.dataIndexToTimestamp?.(dataIndex);
        }
      } catch (_) {}
    }
    if (!Number.isFinite(Number(timestamp))) return null;
    return {
      timestamp: Number(timestamp),
      paneId: data.paneId || "candle_pane",
      y: Number.isFinite(Number(data.y)) ? Number(data.y) : undefined,
    };
  }

  /**
   * 从本图提取可同步的时间轴（柱宽 + 可见区间时间戳）
   * @param {any} chart
   * @returns {{ barSpace: number, fromTs?: number, toTs?: number } | null}
   */
  static extractTimeScalePayload(chart) {
    if (!chart || typeof chart.getBarSpace !== "function") return null;
    try {
      const bs = chart.getBarSpace();
      const barSpace = typeof bs === "number" ? bs : Number(bs?.bar);
      if (!Number.isFinite(barSpace) || barSpace <= 0) return null;
      /** @type {{ barSpace: number, fromTs?: number, toTs?: number }} */
      const payload = { barSpace };
      const range = chart.getVisibleRange?.();
      const list = chart.getDataList?.() || [];
      if (range && list.length) {
        const clamp = (i) =>
          Math.max(0, Math.min(list.length - 1, Math.floor(Number(i))));
        const fromIdx = clamp(range.realFrom ?? range.from);
        const toIdx = clamp(range.realTo ?? range.to);
        const fromTs = Number(list[fromIdx]?.timestamp);
        const toTs = Number(list[toIdx]?.timestamp);
        if (Number.isFinite(fromTs)) payload.fromTs = fromTs;
        if (Number.isFinite(toTs)) payload.toTs = toTs;
      }
      return payload;
    } catch (_) {
      return null;
    }
  }

  /** @deprecated 使用 extractTimeScalePayload */
  static extractZoomPayload(chart) {
    return ChartPanel.extractTimeScalePayload(chart);
  }

  /**
   * 时间轴同步：按需对齐柱宽 / 右缘时间戳（其它面板调用）
   * @param {{ barSpace?: number, toTs?: number } | null} payload
   * @param {{ zoom?: boolean, pan?: boolean }} [opts]
   */
  syncTimeScaleFrom(payload, opts = {}) {
    if (!this.chart || this._disposed || !payload) return;
    const doZoom = !!opts.zoom;
    const doPan = !!opts.pan;
    if (!doZoom && !doPan) return;

    let nextBar = null;
    if (doZoom) {
      const barSpace = Number(payload.barSpace);
      if (Number.isFinite(barSpace) && barSpace > 0) {
        try {
          const cur = this.chart.getBarSpace?.();
          const curBar = typeof cur === "number" ? cur : Number(cur?.bar);
          if (!Number.isFinite(curBar) || Math.abs(curBar - barSpace) >= 0.01) {
            nextBar = barSpace;
          }
        } catch (_) {
          nextBar = barSpace;
        }
      }
    }

    const toTs = doPan ? Number(payload.toTs) : NaN;
    const needPan = doPan && Number.isFinite(toTs);

    if (nextBar == null && !needPan) return;

    this._syncingTimeScale = true;
    try {
      if (nextBar != null) this.chart.setBarSpace(nextBar);
      if (needPan && typeof this.chart.scrollToTimestamp === "function") {
        this.chart.scrollToTimestamp(toTs, 0);
      }
    } catch (_) {
    } finally {
      queueMicrotask(() => {
        this._syncingTimeScale = false;
      });
    }
  }

  /** @deprecated 使用 syncTimeScaleFrom(payload, { zoom: true }) */
  syncZoomFrom(payload) {
    this.syncTimeScaleFrom(payload, { zoom: true });
  }

  _fsDaySlots() {
    let market = "CN";
    try {
      market = this.data.resolveMarket(this.symbol);
    } catch (_) {}
    return getFsSessionSpec(market).daySlots || FS_DAY_SLOTS;
  }

  _fitFsViewport() {
    if (!this.chart || !this._host) return;
    // 隐 Y 轴时改走「当日开盘→最新」铺满
    if (this.settings?.hideYAxis) {
      this._fitFillViewport();
      return;
    }
    try {
      const w = this._host.clientWidth || 400;
      const space = Math.max(1.5, Math.min(6, (w - 48) / this._fsDaySlots()));
      this.chart.setBarSpace(space);
      if (typeof this.chart.scrollToRealTime === "function") {
        this.chart.scrollToRealTime();
      } else if (typeof this.chart.setOffsetRightDistance === "function") {
        this.chart.setOffsetRightDistance(0);
      }
    } catch (_) {}
  }

  /**
   * 隐 Y 轴后：右缘贴最新有效 K，左缘尽量对齐「当日开盘」；柱宽撑满面板。
   */
  _fitFillViewport() {
    if (!this.chart || !this._host || this._disposed) return;
    if (!this.settings?.hideYAxis) {
      if (this.period === "fs") this._fitFsViewport();
      return;
    }
    try {
      const list = this.chart.getDataList?.() || [];
      if (!list.length) return;
      const w = Math.max(80, this._host.clientWidth || 400);

      let startIdx = 0;
      let endIdx = list.length - 1;
      // 去掉分时补齐的未来空槽（close 非有限）
      while (endIdx > 0 && !Number.isFinite(Number(list[endIdx]?.close))) {
        endIdx -= 1;
      }

      if (isIntradayPeriod(this.period)) {
        let market = "CN";
        try {
          market = this.data.resolveMarket(this.symbol);
        } catch (_) {}
        const openTs = resolveSessionOpenTs(market, this.symbol, list.slice(0, endIdx + 1));
        if (openTs != null) {
          const i = list.findIndex(
            (b, idx) => idx <= endIdx && Number(b.timestamp) >= openTs
          );
          if (i >= 0) startIdx = i;
        }
      } else {
        // 日/周：右贴最新，按面板宽度估可见根数（约 4～8px/根）
        const prefer = Math.max(20, Math.min(list.length, Math.floor(w / 5)));
        startIdx = Math.max(0, endIdx - prefer + 1);
      }

      const count = Math.max(1, endIdx - startIdx + 1);
      const space = Math.max(1, Math.min(48, w / count));
      this.chart.setBarSpace(space);
      try {
        this.chart.setOffsetRightDistance?.(0);
      } catch (_) {}
      if (typeof this.chart.scrollToDataIndex === "function") {
        this.chart.scrollToDataIndex(endIdx);
      } else if (typeof this.chart.scrollToRealTime === "function") {
        this.chart.scrollToRealTime();
      }
    } catch (_) {}
  }

  _scheduleFitFill() {
    if (!this.settings?.hideYAxis) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => this._fitFillViewport());
    });
  }

  _prepareBars(rawBars) {
    let bars = rawBars || [];
    if (this.period === "fs") {
      let market = "CN";
      try {
        market = this.data.resolveMarket(this.symbol);
      } catch (_) {}
      // 多面板：最近一日；按时区补齐，避免美股被 A 股时段滤空
      const prepared = prepareFsChartBars(bars, market);
      const latest = prepared.latest;
      if (latest) {
        const dayBars = padCnFsBarsLatestDay(bars, market);
        bars = dayBars.length ? dayBars : prepared.bars;
      } else {
        bars = [];
      }
      try {
        const w = this._host?.clientWidth || 400;
        const slots = prepared.daySlots || this._fsDaySlots();
        this.chart?.setBarSpace(Math.max(1.5, Math.min(6, (w - 48) / slots)));
      } catch (_) {}
    }
    return bars;
  }

  _applyLoadedMeta(data, bars, { soft = false } = {}) {
    if (data.name) this._name = data.name;
    else if (data.yf?.name) this._name = data.yf.name;
    else if (data.futures?.name) this._name = data.futures.name;
    this._refreshChrome();

    const src =
      data.source === "yfinance"
        ? `yfinance${data.yf?.symbol ? `(${data.yf.symbol})` : ""}`
        : data.source || "stock-sdk";
    const tag = data.fromCache
      ? data.livePatched
        ? data.stale || data.refreshing
          ? "缓存·已补当日·刷新中"
          : "缓存·已补当日"
        : data.stale || data.refreshing
          ? "缓存·刷新中"
          : "缓存"
      : src;
    this._status(
      `${this.symbol} · ${this.period} · ${bars.length} 根 · ${tag}` +
        (this._name ? ` · ${this._name}` : "") +
        (soft ? "" : "")
    );
  }

  /**
   * 后台 force 刷新后用 resetData 换图（不阻塞首屏）
   */
  _scheduleBackgroundRefresh(symbol, seq) {
    const fetchFresh =
      typeof this.data.fetchKline === "function"
        ? () => this.data.fetchKline(symbol, this.period, { force: true })
        : null;
    if (!fetchFresh) return;

    this.scheduleRefresh(() =>
      fetchFresh()
        .then((data) => {
          if (this._disposed || seq !== this._loadSeq || !this.chart) return;
          const bars = this._prepareBars(data.bars || []);
          if (!bars.length) return;
          this._pendingBars = bars;
          this._applyLoadedMeta(data, bars);
          try {
            this.chart.resetData();
          } catch (_) {
            this._pendingBars = null;
          }
          this.refreshCandleStatus();
          queueMicrotask(() => {
            if (this._disposed || seq !== this._loadSeq) return;
            this.refreshCandleStatus();
            try {
              this.chart.resize();
            } catch (_) {}
            if (this.settings?.hideYAxis) this._fitFillViewport();
            else if (this.period === "fs") this._fitFsViewport();
          });
        })
        .catch(() => {
          /* 后台失败保留首屏缓存图 */
        })
    );
  }

  _bindDataLoader() {
    const symbol = this.symbol;
    let market = "CN";
    try {
      market = this.data.resolveMarket(symbol);
    } catch (_) {}
    const c = this._ensureChart(market);
    c.setSymbol({ ticker: symbol, pricePrecision: 2, volumePrecision: 0 });
    c.setPeriod(PERIOD_MAP[this.period] || PERIOD_MAP["1d"]);

    const seq = ++this._loadSeq;
    const self = this;
    this._pendingBars = null;

    this._backwardInflight = false;
    this._historyExhausted = false;
    const canBackwardPeriod = (p) => p === "1d" || p === "1w" || p === "1M";

    c.setDataLoader({
      async getBars({ type, callback }) {
        if (self._disposed || seq !== self._loadSeq) {
          callback([], false);
          return;
        }

        // —— 更早历史 ——
        // klinecharts：左缘 type=forward（prepend），右缘 type=backward（append）。
        // 更早数据必须走 forward，否则旧 K 会被拼到「今天」右侧。
        if (type === "forward") {
          if (
            self.period === "fs" ||
            !canBackwardPeriod(self.period) ||
            self._historyExhausted ||
            self._backwardInflight
          ) {
            callback([], { forward: false, backward: false });
            return;
          }
          const list = self.chart?.getDataList?.() || [];
          const firstTs = Number(list[0]?.timestamp);
          if (!Number.isFinite(firstTs) || firstTs <= 0) {
            callback([], { forward: false, backward: false });
            return;
          }
          if (typeof self.data.fetchKlineBefore !== "function") {
            callback([], { forward: false, backward: false });
            return;
          }
          self._backwardInflight = true;
          try {
            self._status(`加载更早 ${symbol} ${self.period} …`);
            const data = await self.schedule(() =>
              self.data.fetchKlineBefore(symbol, self.period, firstTs, { limit: 500 })
            );
            if (self._disposed || seq !== self._loadSeq) {
              callback([], { forward: false, backward: false });
              return;
            }
            const older = (data.bars || []).filter(
              (b) => Number(b.timestamp) < firstTs
            );
            const hasMore = !!data.hasMore && !data.exhausted && older.length > 0;
            if (data.exhausted || !hasMore) self._historyExhausted = true;
            callback(older, { forward: hasMore, backward: false });
            if (older.length) {
              self._status(
                `${symbol} · ${self.period} · 已续拉 ${older.length} 根更早K线`
              );
            } else {
              // 已耗尽：清掉「加载更早 …」，避免过程态常驻
              self._status("");
            }
          } catch (_) {
            callback([], {
              forward: !self._historyExhausted,
              backward: false,
            });
          } finally {
            self._backwardInflight = false;
          }
          return;
        }

        if (type === "backward") {
          callback([], {
            forward:
              self.period !== "fs" &&
              canBackwardPeriod(self.period) &&
              !self._historyExhausted,
            backward: false,
          });
          return;
        }

        if (type !== "init") {
          callback([], false);
          return;
        }

        // resetData 注入的新数据：直接出图，不再打网
        if (self._pendingBars) {
          const bars = self._pendingBars;
          self._pendingBars = null;
          const more =
            self.period === "fs"
              ? { forward: false, backward: false }
              : {
                  forward: canBackwardPeriod(self.period) && !self._historyExhausted,
                  backward: false,
                };
          callback(bars, more);
          return;
        }

        try {
          self._status(`加载 ${symbol} ${self.period} …`);
          self._historyExhausted = false;
          const fetchFast =
            typeof self.data.fetchKlineFast === "function"
              ? () => self.data.fetchKlineFast(symbol, self.period)
              : () => self.data.fetchKline(symbol, self.period, { localFirst: true });
          const data = await self.schedule(fetchFast);
          if (self._disposed || seq !== self._loadSeq) {
            callback([], false);
            return;
          }
          self._ensureChart(data.market);
          self._applyStyles();

          const bars = self._prepareBars(data.bars || []);
          if (data.exhausted) self._historyExhausted = true;
          const canForward =
            self.period === "fs"
              ? false
              : canBackwardPeriod(self.period) &&
                data.hasMore !== false &&
                !self._historyExhausted;
          callback(
            bars,
            self.period === "fs"
              ? { forward: false, backward: false }
              : { forward: canForward, backward: false }
          );
          self._applyLoadedMeta(data, bars);
          self.refreshCandleStatus();

          // 缓存脏数据 / 服务端已在刷：客户端再 force 一次，保证图更新
          const needRefresh = !!(data.fromCache && (data.stale || data.refreshing));
          if (needRefresh) {
            self._scheduleBackgroundRefresh(symbol, seq);
          }

          queueMicrotask(() => {
            if (self._disposed || seq !== self._loadSeq) return;
            self.refreshCandleStatus();
            try {
              self.chart.resize();
            } catch (_) {}
            if (self.settings?.hideYAxis) self._fitFillViewport();
            else if (self.period === "fs") self._fitFsViewport();
            if (self.focusDate && self.period !== "fs") {
              requestAnimationFrame(() => {
                if (self._disposed || seq !== self._loadSeq) return;
                self.focusOnDate(self.focusDate, {
                  bias: self.focusBias,
                  windowStart: self.windowStart,
                });
              });
            }
          });
        } catch (e) {
          self._status(`加载失败 ${symbol}: ${e.message || e}`);
          callback([], false);
        }
      },
    });
  }

  setSymbol(symbol) {
    this.symbol = String(symbol || "").trim();
    this._quote = null;
    this._name = "";
    this._refreshChrome();
    return this;
  }

  /**
   * @param {string} period
   * @param {{ lock?: boolean }} [opts] lock=true 表示单格手动切换，全体周期不再覆盖
   */
  setPeriod(period, opts = {}) {
    if (!isValidPeriod(period)) return this;
    this.period = period;
    if (opts.lock) this.periodLocked = true;
    if (this.chart) this._applyStyles();
    this._refreshChrome();
    this.refreshCandleStatus();
    return this;
  }

  /** 全体周期：已锁定的面板跳过 */
  applyGlobalPeriod(period) {
    if (this.periodLocked) return this;
    return this.setPeriod(period, { lock: false });
  }

  clearPeriodLock() {
    this.periodLocked = false;
    this._refreshChrome();
    return this;
  }

  /**
   * @param {string} type
   * @param {{ lock?: boolean }} [opts]
   */
  setCandleType(type, opts = {}) {
    this.settings = { ...this.settings, candleType: type };
    if (opts.lock) this.chartTypeLocked = true;
    this._applyStyles();
    this._refreshChrome();
    this.refreshCandleStatus();
    return this;
  }

  applyGlobalCandleType(type) {
    if (this.chartTypeLocked) return this;
    return this.setCandleType(type, { lock: false });
  }

  clearChartTypeLock() {
    this.chartTypeLocked = false;
    this._refreshChrome();
    return this;
  }

  setSettings(partial) {
    this.settings = { ...this.settings, ...(partial || {}) };
    this._applyStyles();
    this._refreshChrome();
    this.refreshCandleStatus();
    return this;
  }

  /** 日 K 涨跌停 / 一字板着色（与单图设置、配色一致） */
  refreshCandleStatus() {
    if (!this.chart || this._disposed) return this;
    let market = "CN";
    try {
      market = this.data.resolveMarket(this.symbol);
    } catch (_) {}
    const kc = typeof klinecharts !== "undefined" ? klinecharts : null;
    refreshCandleStatusOnChart(
      this.chart,
      {
        symbol: this.symbol,
        name: this._name,
        period: this.period,
        market,
        settings: this.settings,
        candleType: this.settings?.candleType,
      },
      kc?.registerIndicator
    );
    return this;
  }

  /**
   * @param {boolean} hide
   * @param {{ lock?: boolean }} [opts]
   */
  setHideYAxis(hide, opts = {}) {
    if (opts.lock) this.yAxisLocked = true;
    this.setSettings({ hideYAxis: !!hide });
    // 样式变更后强制重测宽度，确保铺满 / 恢复轴宽
    try {
      this.chart?.resize?.();
    } catch (_) {}
    if (hide) this._scheduleFitFill();
    else if (this.period === "fs") {
      queueMicrotask(() => this._fitFsViewport());
    }
    return this;
  }

  /** 全体隐藏/显示 Y 轴（已 yAxisLocked 的面板跳过） */
  applyGlobalHideYAxis(hide) {
    if (this.yAxisLocked) return this;
    return this.setHideYAxis(hide, { lock: false });
  }

  clearYAxisLock() {
    this.yAxisLocked = false;
    this._refreshChrome();
    return this;
  }

  /**
   * 主题变更后重刷样式（不重建实例）
   */
  refreshTheme() {
    if (!this.chart) return;
    try {
      const theme = readTheme();
      // setStyles 命名主题 + 自定义覆盖
      this.chart.setStyles(theme);
    } catch (_) {}
    this._applyStyles();
    this.resize();
  }

  async load() {
    if (this._disposed) return;
    const symbol = this.symbol;
    if (!symbol) {
      this._status("空面板");
      return;
    }
    if (!this.data.canLoadSymbol(symbol)) {
      this._status(`无效代码: ${symbol}`);
      return;
    }
    this._refreshChrome();
    this._bindDataLoader();
    try {
      const { quote } = await this.schedule(() => this.data.fetchQuote(symbol));
      if (!this._disposed) {
        this._quote = quote;
        if (quote?.name) this._name = quote.name;
        this._refreshChrome();
      }
    } catch (_) {
      /* 报价失败不影响 K 线 */
    }
  }

  resize() {
    if (!this.chart || this._disposed) return;
    try {
      this.chart.resize();
    } catch (_) {}
    if (this.settings?.hideYAxis) this._scheduleFitFill();
  }

  getState() {
    return {
      symbol: this.symbol,
      period: this.period,
      name: this._name,
      quote: this._quote,
      settings: { ...this.settings },
      periodLocked: this.periodLocked,
      chartTypeLocked: this.chartTypeLocked,
      withVolume: !!this.withVolume,
      volumeLocked: !!this.volumeLocked,
      withMa: !!this.withMa,
      maLocked: !!this.maLocked,
      yAxisLocked: !!this.yAxisLocked,
      hideYAxis: !!this.settings?.hideYAxis,
    };
  }

  dispose() {
    this._disposed = true;
    this._loadSeq += 1;
    try {
      closeIntradayPopup();
    } catch (_) {}
    try {
      unmountChrome(this);
    } catch (_) {}
    if (this._ro) {
      try {
        this._ro.disconnect();
      } catch (_) {}
      this._ro = null;
    }
    if (this.chart) {
      const chartRef = this.chart;
      const hostRef = this._host;
      this.chart = null;
      try {
        const { dispose } = this._kc();
        try {
          dispose(chartRef);
        } catch (_) {
          if (hostRef) dispose(hostRef);
        }
      } catch (_) {}
    }
    if (this.container) {
      this.container.innerHTML = "";
    }
    this._host = null;
  }
}
