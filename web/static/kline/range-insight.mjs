/**
 * 区间洞察：右键菜单 → 框选日期轴 → 统计面板 + AI 入口
 * 选区左右边界可拖动调整。
 */

import {
  buildRangeAiContext,
  buildRangeAiPrompt,
  buildRangeAiSuggestions,
  changeClass,
  computeRangeStats,
  formatCompactNumber,
  formatPct,
  formatPrice,
  formatRangeYmd,
} from "/static/kline/range-stats.mjs?v=ri4";
import {
  clearRangeSelectBand,
  ensureRangeSelectOverlay,
  placeRangeSelectBand,
  rangeEdgeHalf,
  resolveChartBarSpace,
  RANGE_SELECT_OVERLAY_ID,
} from "/static/kline/range-select-overlay.mjs?v=ri4";

const SPARKLE_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2.5l1.4 5.2L18.5 9l-5.1 1.3L12 15.5l-1.4-5.2L5.5 9l5.1-1.3L12 2.5z" fill="currentColor"/><path d="M18.5 14.5l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7.7-2.3z" fill="currentColor" opacity=".85"/></svg>`;

/**
 * @param {{
 *   registerOverlay: Function,
 *   getChart: () => any,
 *   getSymbol: () => string,
 *   getName: () => string,
 *   getPeriod: () => string,
 *   getTimeZone?: () => string,
 *   resolveBarFromPixel: (raw: {x:number,y?:number,paneId?:string}) => {k:any,dataIndex:number}|null,
 *   setStatus?: (text: string) => void,
 *   askAi: (payload: { text: string, context?: object|null }) => void,
 * }} opts
 */
export function createRangeInsight(opts) {
  ensureRangeSelectOverlay(opts.registerOverlay);

  const state = {
    mode: "idle", // idle | selecting | done | resizing
    menuOpen: false,
    dragStartIndex: null,
    startIndex: null,
    endIndex: null,
    /** 拖边时：固定另一侧 index，移动侧跟着指针 */
    resizeFixedIndex: null,
    resizeMovingIndex: null,
    stats: null,
    panelX: 24,
    panelY: 24,
    panelDragging: false,
    panelDragOffsetX: 0,
    panelDragOffsetY: 0,
  };

  let menuEl = null;
  let panelEl = null;
  let maskEl = null;
  let edgeLayerEl = null;
  let leftHandleEl = null;
  let rightHandleEl = null;
  let bound = false;
  let chartSubscribed = false;
  let handleSyncTimer = 0;

  function tz() {
    try {
      return opts.getTimeZone?.() || "Asia/Shanghai";
    } catch (_) {
      return "Asia/Shanghai";
    }
  }

  function chart() {
    return opts.getChart?.() || null;
  }

  function dataList() {
    return chart()?.getDataList?.() || [];
  }

  function status(text) {
    try {
      opts.setStatus?.(text || "");
    } catch (_) {}
  }

  function rangeBounds() {
    if (state.startIndex == null || state.endIndex == null) return null;
    const i0 = Math.min(state.startIndex, state.endIndex);
    const i1 = Math.max(state.startIndex, state.endIndex);
    return { i0, i1 };
  }

  function ensureDom() {
    const wrap = document.getElementById("chartWrap");
    if (!wrap) return;

    if (!menuEl) {
      menuEl = document.createElement("div");
      menuEl.id = "rangeCtxMenu";
      menuEl.className = "range-ctx-menu";
      menuEl.setAttribute("aria-hidden", "true");
      menuEl.innerHTML = `<button type="button" class="range-ctx-item" data-action="range-stats">区间统计</button>`;
      wrap.appendChild(menuEl);
      menuEl.addEventListener("click", (e) => {
        const btn = e.target?.closest?.("[data-action]");
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        hideMenu();
        if (btn.dataset.action === "range-stats") enterSelecting();
      });
    }

    if (!maskEl) {
      maskEl = document.createElement("div");
      maskEl.id = "rangeSelectMask";
      maskEl.className = "range-select-mask";
      maskEl.hidden = true;
      wrap.appendChild(maskEl);
      maskEl.addEventListener("pointerdown", onMaskPointerDown);
      maskEl.addEventListener("pointermove", onMaskPointerMove);
      maskEl.addEventListener("pointerup", onMaskPointerUp);
      maskEl.addEventListener("pointercancel", onMaskPointerUp);
    }

    if (!edgeLayerEl) {
      edgeLayerEl = document.createElement("div");
      edgeLayerEl.id = "rangeEdgeLayer";
      edgeLayerEl.className = "range-edge-layer";
      edgeLayerEl.innerHTML = `
        <div class="range-edge-handle" data-visual-edge="left" title="拖动调整开始日期"></div>
        <div class="range-edge-handle" data-visual-edge="right" title="拖动调整结束日期"></div>
      `;
      wrap.appendChild(edgeLayerEl);
      leftHandleEl = edgeLayerEl.querySelector('[data-visual-edge="left"]');
      rightHandleEl = edgeLayerEl.querySelector('[data-visual-edge="right"]');
      leftHandleEl?.addEventListener("pointerdown", (e) => onEdgePointerDown("left", e));
      rightHandleEl?.addEventListener("pointerdown", (e) => onEdgePointerDown("right", e));
      // 拖动时在 layer 上继续跟踪，避免指针离开细手柄丢事件
      edgeLayerEl.addEventListener("pointermove", onEdgePointerMove);
      edgeLayerEl.addEventListener("pointerup", onEdgePointerUp);
      edgeLayerEl.addEventListener("pointercancel", onEdgePointerUp);
    }

    if (!panelEl) {
      panelEl = document.createElement("div");
      panelEl.id = "rangeInsightPanel";
      panelEl.className = "range-insight-panel";
      panelEl.setAttribute("aria-hidden", "true");
      panelEl.innerHTML = `
        <div class="ri-hd">
          <button type="button" class="ri-close" title="关闭" aria-label="关闭"></button>
          <div class="ri-title" id="riTitle">区间统计</div>
        </div>
        <div class="ri-dates">
          <div class="ri-date-block">
            <span class="ri-date-label">开始</span>
            <button type="button" class="ri-nav" data-edge="start" data-dir="-1" aria-label="开始日期前移">‹</button>
            <span class="ri-date-val" id="riStartDate">--</span>
            <button type="button" class="ri-nav" data-edge="start" data-dir="1" aria-label="开始日期后移">›</button>
          </div>
          <div class="ri-date-block">
            <span class="ri-date-label">结束</span>
            <button type="button" class="ri-nav" data-edge="end" data-dir="-1" aria-label="结束日期前移">‹</button>
            <span class="ri-date-val" id="riEndDate">--</span>
            <button type="button" class="ri-nav" data-edge="end" data-dir="1" aria-label="结束日期后移">›</button>
          </div>
        </div>
        <div class="ri-grid" id="riGrid"></div>
        <div class="ri-ai">
          <div class="ri-ai-list" id="riAiList"></div>
          <div class="ri-ai-input-row">
            <input type="text" id="riAiInput" class="ri-ai-input" placeholder="针对该区间提问…" autocomplete="off" />
            <button type="button" class="ri-ai-send" id="riAiSend" title="发送" aria-label="发送">→</button>
          </div>
        </div>
      `;
      wrap.appendChild(panelEl);

      panelEl.querySelector(".ri-close")?.addEventListener("click", (e) => {
        e.stopPropagation();
        closeAll();
      });
      const hd = panelEl.querySelector(".ri-hd");
      hd?.addEventListener("pointerdown", onPanelDragStart);
      panelEl.addEventListener("pointermove", onPanelDragMove);
      panelEl.addEventListener("pointerup", onPanelDragEnd);
      panelEl.addEventListener("pointercancel", onPanelDragEnd);
      panelEl.addEventListener("click", (e) => {
        const nav = e.target?.closest?.(".ri-nav");
        if (nav) {
          e.preventDefault();
          nudgeEdge(nav.dataset.edge, Number(nav.dataset.dir));
          return;
        }
        const sug = e.target?.closest?.("[data-ai-kind]");
        if (sug) {
          e.preventDefault();
          askSuggestion(sug.dataset.aiKind);
        }
      });
      panelEl.querySelector("#riAiSend")?.addEventListener("click", () => askCustom());
      panelEl.querySelector("#riAiInput")?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          askCustom();
        }
      });
    }
  }

  function clampPanelPosition(x, y) {
    const wrap = document.getElementById("chartWrap");
    if (!wrap || !panelEl) return { x, y };
    const rect = wrap.getBoundingClientRect();
    const pw = panelEl.offsetWidth || 360;
    const ph = panelEl.offsetHeight || 420;
    return {
      x: Math.max(8, Math.min(x, rect.width - pw - 8)),
      y: Math.max(8, Math.min(y, rect.height - ph - 8)),
    };
  }

  function onPanelDragStart(e) {
    if (!panelEl || e.button != null && e.button !== 0) return;
    if (e.target?.closest?.(".ri-close")) return;
    e.preventDefault();
    e.stopPropagation();
    const wrap = document.getElementById("chartWrap");
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    state.panelDragging = true;
    state.panelDragOffsetX = e.clientX - rect.left - state.panelX;
    state.panelDragOffsetY = e.clientY - rect.top - state.panelY;
    panelEl.classList.add("is-panel-dragging");
    try {
      panelEl.setPointerCapture?.(e.pointerId);
      panelEl._riPanelPointerId = e.pointerId;
    } catch (_) {}
  }

  function onPanelDragMove(e) {
    if (!state.panelDragging || !panelEl) return;
    e.preventDefault();
    const wrap = document.getElementById("chartWrap");
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const next = clampPanelPosition(
      e.clientX - rect.left - state.panelDragOffsetX,
      e.clientY - rect.top - state.panelDragOffsetY
    );
    state.panelX = next.x;
    state.panelY = next.y;
    panelEl.style.left = `${next.x}px`;
    panelEl.style.top = `${next.y}px`;
  }

  function onPanelDragEnd(e) {
    if (!state.panelDragging) return;
    state.panelDragging = false;
    panelEl?.classList.remove("is-panel-dragging");
    try {
      panelEl?.releasePointerCapture?.(panelEl._riPanelPointerId ?? e.pointerId);
    } catch (_) {}
  }

  function ensureChartSubs() {
    const c = chart();
    if (!c || chartSubscribed) return;
    const sync = () => scheduleHandleSync();
    try {
      c.subscribeAction("onZoom", sync);
      c.subscribeAction("onScroll", sync);
      chartSubscribed = true;
    } catch (_) {}
  }

  function scheduleHandleSync() {
    if (handleSyncTimer) cancelAnimationFrame(handleSyncTimer);
    handleSyncTimer = requestAnimationFrame(() => {
      handleSyncTimer = 0;
      syncEdgeHandles();
    });
  }

  function hideMenu() {
    state.menuOpen = false;
    if (!menuEl) return;
    menuEl.classList.remove("show");
    menuEl.setAttribute("aria-hidden", "true");
  }

  function showMenu(clientX, clientY) {
    ensureDom();
    const wrap = document.getElementById("chartWrap");
    if (!wrap || !menuEl) return;
    const rect = wrap.getBoundingClientRect();
    let x = clientX - rect.left;
    let y = clientY - rect.top;
    menuEl.classList.add("show");
    menuEl.setAttribute("aria-hidden", "false");
    state.menuOpen = true;
    const mw = menuEl.offsetWidth || 120;
    const mh = menuEl.offsetHeight || 40;
    x = Math.max(8, Math.min(x, rect.width - mw - 8));
    y = Math.max(8, Math.min(y, rect.height - mh - 8));
    menuEl.style.left = `${x}px`;
    menuEl.style.top = `${y}px`;
  }

  function hidePanel() {
    if (!panelEl) return;
    panelEl.classList.remove("show");
    panelEl.setAttribute("aria-hidden", "true");
  }

  function showPanel() {
    ensureDom();
    if (!panelEl) return;
    panelEl.classList.add("show");
    panelEl.setAttribute("aria-hidden", "false");
    positionPanel();
  }

  function positionPanel() {
    if (!panelEl) return;
    const next = clampPanelPosition(state.panelX, state.panelY);
    state.panelX = next.x;
    state.panelY = next.y;
    panelEl.style.left = `${next.x}px`;
    panelEl.style.top = `${next.y}px`;
  }

  function clearBand() {
    clearRangeSelectBand(chart(), RANGE_SELECT_OVERLAY_ID);
  }

  function refreshBand() {
    const list = dataList();
    const b = rangeBounds();
    if (!b || !list[b.i0] || !list[b.i1]) {
      clearBand();
      return;
    }
    placeRangeSelectBand(chart(), {
      fromTs: Number(list[b.i0].timestamp),
      toTs: Number(list[b.i1].timestamp),
      overlayId: RANGE_SELECT_OVERLAY_ID,
    });
    scheduleHandleSync();
  }

  function hideEdgeHandles() {
    if (!edgeLayerEl) return;
    edgeLayerEl.classList.remove("show", "is-dragging");
    leftHandleEl?.classList.remove("is-dragging");
    rightHandleEl?.classList.remove("is-dragging");
  }

  function showEdgeHandles() {
    ensureDom();
    ensureChartSubs();
    if (!edgeLayerEl) return;
    edgeLayerEl.classList.add("show");
    syncEdgeHandles();
  }

  function pixelXForIndex(idx) {
    const c = chart();
    const list = dataList();
    const bar = list[idx];
    if (!c || !bar) return null;
    const val = Number.isFinite(Number(bar.high)) ? Number(bar.high) : Number(bar.close);
    if (!Number.isFinite(val)) return null;
    try {
      const pts = c.convertToPixel([{ timestamp: Number(bar.timestamp), value: val }], {
        paneId: "candle_pane",
      });
      const p0 = Array.isArray(pts) ? pts[0] : pts;
      const x = Number(p0?.x);
      return Number.isFinite(x) ? x : null;
    } catch (_) {
      return null;
    }
  }

  /** 与 overlay 填充外沿对齐：柱心 ± half */
  function edgeXsFromCenters(x0, x1) {
    const half = rangeEdgeHalf(resolveChartBarSpace(chart()));
    const lo = Math.min(x0, x1);
    const hi = Math.max(x0, x1);
    return { left: lo - half, right: hi + half };
  }

  /**
   * 把选区左右边界映射到像素，定位拖动手柄（唯一可见边线）。
   * 拖动中：移动侧手柄跟指针 index，固定侧不动（可越过对侧）。
   */
  function syncEdgeHandles() {
    if (!edgeLayerEl || !leftHandleEl || !rightHandleEl) return;
    if (state.mode !== "done" && state.mode !== "resizing") {
      hideEdgeHandles();
      return;
    }

    let xA = null;
    let xB = null;
    let movingIsLeft = false;

    if (
      state.mode === "resizing" &&
      state.resizeFixedIndex != null &&
      state.resizeMovingIndex != null
    ) {
      const xFixed = pixelXForIndex(state.resizeFixedIndex);
      const xMoving = pixelXForIndex(state.resizeMovingIndex);
      if (!Number.isFinite(xFixed) || !Number.isFinite(xMoving)) {
        hideEdgeHandles();
        return;
      }
      const edges = edgeXsFromCenters(xFixed, xMoving);
      xA = edges.left;
      xB = edges.right;
      movingIsLeft = xMoving <= xFixed;
      leftHandleEl.classList.toggle("is-dragging", movingIsLeft);
      rightHandleEl.classList.toggle("is-dragging", !movingIsLeft);
    } else {
      const b = rangeBounds();
      if (!b) {
        hideEdgeHandles();
        return;
      }
      const x0 = pixelXForIndex(b.i0);
      const x1 = pixelXForIndex(b.i1);
      if (!Number.isFinite(x0) || !Number.isFinite(x1)) {
        hideEdgeHandles();
        return;
      }
      const edges = edgeXsFromCenters(x0, x1);
      xA = edges.left;
      xB = edges.right;
      leftHandleEl.classList.remove("is-dragging");
      rightHandleEl.classList.remove("is-dragging");
    }

    edgeLayerEl.classList.add("show");
    leftHandleEl.style.left = `${xA}px`;
    rightHandleEl.style.left = `${xB}px`;
  }

  function enterSelecting() {
    ensureDom();
    state.mode = "selecting";
    state.dragStartIndex = null;
    state.startIndex = null;
    state.endIndex = null;
    state.resizeFixedIndex = null;
    state.resizeMovingIndex = null;
    state.stats = null;
    hidePanel();
    hideEdgeHandles();
    clearBand();
    if (maskEl) {
      maskEl.hidden = false;
      maskEl.classList.add("active");
    }
    status("拖选日期区间，松开完成统计（Esc 取消）");
  }

  function exitSelectingMask() {
    if (maskEl) {
      maskEl.hidden = true;
      maskEl.classList.remove("active");
      try {
        maskEl.releasePointerCapture?.(maskEl._riPointerId);
      } catch (_) {}
    }
  }

  function closeAll() {
    state.mode = "idle";
    state.dragStartIndex = null;
    state.startIndex = null;
    state.endIndex = null;
    state.resizeFixedIndex = null;
    state.resizeMovingIndex = null;
    state.stats = null;
    state.panelDragging = false;
    panelEl?.classList.remove("is-panel-dragging");
    hideMenu();
    hidePanel();
    hideEdgeHandles();
    exitSelectingMask();
    clearBand();
    status("");
  }

  function indexFromEvent(e) {
    const wrap = document.getElementById("chartWrap");
    if (!wrap) return null;
    const rect = wrap.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const resolved = opts.resolveBarFromPixel({ x, y, paneId: "candle_pane" });
    if (!resolved || !Number.isFinite(Number(resolved.dataIndex))) return null;
    const list = dataList();
    const idx = Math.max(0, Math.min(list.length - 1, Number(resolved.dataIndex)));
    return idx;
  }

  function onMaskPointerDown(e) {
    if (state.mode !== "selecting") return;
    e.preventDefault();
    e.stopPropagation();
    const idx = indexFromEvent(e);
    if (idx == null) return;
    state.dragStartIndex = idx;
    state.startIndex = idx;
    state.endIndex = idx;
    try {
      maskEl.setPointerCapture?.(e.pointerId);
      maskEl._riPointerId = e.pointerId;
    } catch (_) {}
    refreshBand();
  }

  function onMaskPointerMove(e) {
    if (state.mode !== "selecting" || state.dragStartIndex == null) return;
    e.preventDefault();
    const idx = indexFromEvent(e);
    if (idx == null) return;
    state.startIndex = state.dragStartIndex;
    state.endIndex = idx;
    refreshBand();
  }

  function onMaskPointerUp(e) {
    if (state.mode !== "selecting") return;
    e.preventDefault();
    e.stopPropagation();
    if (state.dragStartIndex != null) {
      const idx = indexFromEvent(e);
      if (idx != null) state.endIndex = idx;
    }
    exitSelectingMask();
    finalizeSelection(e);
  }

  function finalizeSelection(e) {
    const list = dataList();
    if (state.startIndex == null || state.endIndex == null || !list.length) {
      closeAll();
      status("未选中有效区间");
      return;
    }
    let i0 = Math.min(state.startIndex, state.endIndex);
    let i1 = Math.max(state.startIndex, state.endIndex);
    i0 = Math.max(0, Math.min(list.length - 1, i0));
    i1 = Math.max(0, Math.min(list.length - 1, i1));
    state.startIndex = i0;
    state.endIndex = i1;
    state.dragStartIndex = null;

    const wrap = document.getElementById("chartWrap");
    if (wrap && e?.clientX != null) {
      const rect = wrap.getBoundingClientRect();
      state.panelX = e.clientX - rect.left + 12;
      state.panelY = Math.max(12, e.clientY - rect.top - 40);
    }

    applyRange(i0, i1);
    state.mode = "done";
    showEdgeHandles();
    status("可拖动选区左右边界调整日期");
    window.setTimeout(() => {
      if (state.mode === "done") status("");
    }, 2200);
  }

  function applyRange(i0, i1, { keepMode = false } = {}) {
    const list = dataList();
    const lo = Math.max(0, Math.min(list.length - 1, Math.min(i0, i1)));
    const hi = Math.max(0, Math.min(list.length - 1, Math.max(i0, i1)));
    const slice = list.slice(lo, hi + 1);
    state.stats = computeRangeStats(slice);
    state.startIndex = lo;
    state.endIndex = hi;
    refreshBand();
    renderPanel();
    showPanel();
    if (!keepMode) {
      state.mode = "done";
      showEdgeHandles();
    } else {
      syncEdgeHandles();
    }
  }

  function liveUpdateFromIndices() {
    const b = rangeBounds();
    if (!b) return;
    const list = dataList();
    const slice = list.slice(b.i0, b.i1 + 1);
    state.stats = computeRangeStats(slice);
    refreshBand();
    renderPanel();
  }

  function onEdgePointerDown(visualEdge, e) {
    if (state.mode !== "done" && state.mode !== "resizing") return;
    if (state.startIndex == null || state.endIndex == null) return;
    e.preventDefault();
    e.stopPropagation();

    const b = rangeBounds();
    if (!b) return;
    // 左边手柄：固定右端，拖动左端；右边相反。允许越过对侧。
    if (visualEdge === "left") {
      state.resizeFixedIndex = b.i1;
      state.resizeMovingIndex = b.i0;
    } else {
      state.resizeFixedIndex = b.i0;
      state.resizeMovingIndex = b.i1;
    }

    state.mode = "resizing";
    edgeLayerEl?.classList.add("is-dragging");

    try {
      edgeLayerEl.setPointerCapture?.(e.pointerId);
      edgeLayerEl._riPointerId = e.pointerId;
    } catch (_) {}

    syncEdgeHandles();
    status("拖动调整区间边界…");
  }

  function onEdgePointerMove(e) {
    if (
      state.mode !== "resizing" ||
      state.resizeFixedIndex == null ||
      state.resizeMovingIndex == null
    ) {
      return;
    }
    e.preventDefault();
    const idx = indexFromEvent(e);
    if (idx == null) return;

    state.resizeMovingIndex = idx;
    state.startIndex = Math.min(state.resizeFixedIndex, state.resizeMovingIndex);
    state.endIndex = Math.max(state.resizeFixedIndex, state.resizeMovingIndex);
    liveUpdateFromIndices();
  }

  function onEdgePointerUp(e) {
    if (state.mode !== "resizing") return;
    e.preventDefault();
    e.stopPropagation();

    const idx = indexFromEvent(e);
    if (idx != null && state.resizeFixedIndex != null) {
      state.resizeMovingIndex = idx;
      state.startIndex = Math.min(state.resizeFixedIndex, idx);
      state.endIndex = Math.max(state.resizeFixedIndex, idx);
    }

    try {
      edgeLayerEl?.releasePointerCapture?.(edgeLayerEl._riPointerId);
    } catch (_) {}

    edgeLayerEl?.classList.remove("is-dragging");
    leftHandleEl?.classList.remove("is-dragging");
    rightHandleEl?.classList.remove("is-dragging");
    state.resizeFixedIndex = null;
    state.resizeMovingIndex = null;

    const b = rangeBounds();
    if (!b) {
      closeAll();
      return;
    }
    applyRange(b.i0, b.i1);
    state.mode = "done";
    showEdgeHandles();
    status("");
  }

  function nudgeEdge(edge, dir) {
    const list = dataList();
    if (!list.length || state.startIndex == null || state.endIndex == null) return;
    let i0 = Math.min(state.startIndex, state.endIndex);
    let i1 = Math.max(state.startIndex, state.endIndex);
    if (edge === "start") {
      i0 = Math.max(0, Math.min(i1, i0 + dir));
    } else {
      i1 = Math.max(i0, Math.min(list.length - 1, i1 + dir));
    }
    applyRange(i0, i1);
  }

  function meta() {
    return {
      symbol: opts.getSymbol?.() || "",
      name: opts.getName?.() || "",
      period: opts.getPeriod?.() || "1d",
      startLabel: formatRangeYmd(state.stats?.startTs, tz()),
      endLabel: formatRangeYmd(state.stats?.endTs, tz()),
    };
  }

  function cell(label, valueHtml, cls = "") {
    return `<div class="ri-cell"><div class="ri-cell-label">${label}</div><div class="ri-cell-val ${cls}">${valueHtml}</div></div>`;
  }

  function renderPanel() {
    ensureDom();
    if (!panelEl || !state.stats) return;
    const s = state.stats;
    const m = meta();
    const title = document.getElementById("riTitle");
    if (title) {
      const namePart = [m.symbol, m.name].filter(Boolean).join(" ");
      title.textContent = namePart ? `区间统计 · ${namePart}` : "区间统计";
    }
    const startEl = document.getElementById("riStartDate");
    const endEl = document.getElementById("riEndDate");
    if (startEl) startEl.textContent = m.startLabel;
    if (endEl) endEl.textContent = m.endLabel;

    const grid = document.getElementById("riGrid");
    if (grid) {
      const chCls = changeClass(s.changePct);
      const startCls = changeClass(s.endPrice - s.startPrice);
      grid.innerHTML = [
        cell("起始价", formatPrice(s.startPrice), startCls),
        cell("最低价", formatPrice(s.low), "tip-down"),
        cell("涨跌幅", formatPct(s.changePct), chCls),
        cell("最终价", formatPrice(s.endPrice), startCls),
        cell("最高价", formatPrice(s.high), "tip-up"),
        cell("振幅", formatPct(s.amplitudePct, { signed: false })),
        cell("总成交量", formatCompactNumber(s.volume)),
        cell("总成交额", formatCompactNumber(s.turnover)),
        cell("均价", formatPrice(s.avgPrice)),
        cell("K线总数", String(s.barCount)),
        cell("上涨K线数量", String(s.upCount), "tip-up"),
        cell("下跌K线数量", String(s.downCount), "tip-down"),
      ].join("");
    }

    const list = document.getElementById("riAiList");
    if (list) {
      const suggestions = buildRangeAiSuggestions(s);
      list.innerHTML = suggestions
        .map(
          (item) =>
            `<button type="button" class="ri-ai-chip" data-ai-kind="${item.id}">${SPARKLE_SVG}<span>${item.label}</span></button>`
        )
        .join("");
    }
  }

  function askSuggestion(kind) {
    if (!state.stats) return;
    const m = meta();
    const text = buildRangeAiPrompt(kind, state.stats, m);
    const context = buildRangeAiContext(state.stats, m);
    try {
      opts.askAi({ text, context });
    } catch (_) {}
  }

  function askCustom() {
    const input = document.getElementById("riAiInput");
    const q = String(input?.value || "").trim();
    if (!q || !state.stats) return;
    if (input) input.value = "";
    const m = meta();
    const text = buildRangeAiPrompt(q, state.stats, m);
    const context = buildRangeAiContext(state.stats, m);
    try {
      opts.askAi({ text, context });
    } catch (_) {}
  }

  function onContextMenu(e) {
    const wrap = document.getElementById("chartWrap");
    if (!wrap || !wrap.contains(e.target)) return;
    if (
      e.target.closest?.(
        ".range-insight-panel, .range-ctx-menu, .range-edge-handle, .side-panel, textarea, input, button, a"
      )
    ) {
      return;
    }
    if (!chart() || !dataList().length) return;
    e.preventDefault();
    e.stopPropagation();
    showMenu(e.clientX, e.clientY);
  }

  function onDocPointerDown(e) {
    if (state.menuOpen && menuEl && !menuEl.contains(e.target)) {
      hideMenu();
    }
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      if (
        state.mode === "selecting" ||
        state.mode === "done" ||
        state.mode === "resizing" ||
        state.menuOpen
      ) {
        e.preventDefault();
        closeAll();
      }
    }
  }

  function onWinResize() {
    scheduleHandleSync();
  }

  function bind() {
    if (bound) return;
    bound = true;
    ensureDom();
    const wrap = document.getElementById("chartWrap");
    wrap?.addEventListener("contextmenu", onContextMenu);
    document.addEventListener("pointerdown", onDocPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onWinResize);
  }

  function destroy() {
    closeAll();
    const wrap = document.getElementById("chartWrap");
    wrap?.removeEventListener("contextmenu", onContextMenu);
    document.removeEventListener("pointerdown", onDocPointerDown, true);
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", onWinResize);
    menuEl?.remove();
    panelEl?.remove();
    maskEl?.remove();
    edgeLayerEl?.remove();
    menuEl = panelEl = maskEl = edgeLayerEl = null;
    leftHandleEl = rightHandleEl = null;
    bound = false;
    chartSubscribed = false;
  }

  return {
    bind,
    destroy,
    close: closeAll,
    isActive: () => state.mode !== "idle",
  };
}
