/**
 * K 线 / 行情数据层（从 index.html 抽出，供单图页与多面板复用）
 * 优先 GET /api/cache/kline，失败回退 stock-sdk / yfinance / 期货。
 */
import { StockSDK, normalizeSymbol } from "/static/stock-sdk.mjs";
import { FUTURES_CATALOG } from "./futures-catalog.mjs";
import { MINUTE_PERIOD, HISTORY_PERIOD } from "./period.mjs";

const FUTURES_NAME_ALIASES = {
  黄金: ["金", "au", "aum", "au0"],
  白银: ["银", "ag", "agm", "ag0"],
  原油: ["sc", "scm", "sc0", "油"],
  螺纹: ["rb", "rbm", "rb0", "螺"],
  股指: ["if", "ih", "ic", "im", "沪深", "上证", "中证"],
  国债: ["tf", "t", "债"],
  铜: ["cu", "cum", "cu0"],
  铝: ["al", "alm"],
  锌: ["zn", "znm"],
  镍: ["ni", "nim"],
  橡胶: ["ru", "rum"],
  铁矿: ["i", "矿"],
  焦煤: ["jm", "jmm"],
  焦炭: ["j", "jm"],
  豆粕: ["m", "mm", "粕"],
  甲醇: ["ma", "mam"],
  棉花: ["cf", "cfm", "棉"],
  白糖: ["sr", "srm", "糖"],
};

/**
 * @param {InstanceType<typeof StockSDK>} [sdk]
 */
export function createKlineData(sdk = new StockSDK()) {
  function futuresHit(item) {
    return {
      symbol: `fut:${item.symbol}`,
      code: item.symbol,
      name: item.name,
      market: "futures",
      marketLabel: "期货",
      exchange: item.exchange,
      category: "futures",
      assetType: "futures",
    };
  }

  function resolveFutures(input) {
    let s = String(input || "").trim();
    if (!s) return null;
    if (/^fut:/i.test(s)) s = s.slice(4);
    const lower = s.toLowerCase();
    const upper = s.toUpperCase();
    const hit = FUTURES_CATALOG.find(
      (f) =>
        f.symbol.toUpperCase() === upper ||
        f.aliases.some((a) => a.toLowerCase() === lower)
    );
    if (hit) return hit;
    const cm = s.match(/^([a-zA-Z]{1,2})(\d{3,4})$/);
    if (cm) {
      const variety = cm[1];
      const month = cm[2];
      const isCffex = /^(IF|IC|IH|IM|TS|TF|T|TL)$/i.test(variety);
      const code = isCffex ? variety.toUpperCase() + month : variety.toLowerCase() + month;
      return { symbol: code, name: code, exchange: "CN", aliases: [] };
    }
    if (/^[a-zA-Z]{1,3}M$/i.test(s)) {
      return { symbol: upper, name: upper, exchange: "CN", aliases: [] };
    }
    return null;
  }

  function searchFuturesCatalog(keyword) {
    const raw = String(keyword || "").trim();
    if (!raw) return FUTURES_CATALOG.map(futuresHit);
    const q = raw.toLowerCase();
    const tokens = new Set([q, raw]);
    for (const [k, vals] of Object.entries(FUTURES_NAME_ALIASES)) {
      if (raw.includes(k) || q.includes(k)) vals.forEach((v) => tokens.add(v.toLowerCase()));
      if (vals.some((v) => v.toLowerCase() === q || raw.includes(v))) tokens.add(k);
    }
    const tokenList = [...tokens];
    return FUTURES_CATALOG.filter((f) => {
      const blob = `${f.symbol} ${f.name} ${f.aliases.join(" ")} ${f.exchange}`.toLowerCase();
      return tokenList.some(
        (t) =>
          t &&
          (blob.includes(t) ||
            f.name.includes(t) ||
            f.symbol.toLowerCase().includes(t) ||
            f.aliases.some((a) => a.toLowerCase().includes(t)))
      );
    }).map(futuresHit);
  }

  function resolveYf(input) {
    let s = String(input || "").trim();
    if (!s) return null;
    const hadPrefix = /^yf:/i.test(s);
    if (hadPrefix) s = s.slice(3);
    if (!s) return null;
    if (
      hadPrefix ||
      /[=^]/.test(s) ||
      /^[A-Z0-9]{2,12}-USD$/i.test(s) ||
      /^\^[A-Z0-9.]+$/i.test(s) ||
      /\.(SS|SZ|HK|L|T|TO|AX|DE|PA|MI|KS|KQ)$/i.test(s)
    ) {
      return { symbol: s, code: s };
    }
    return null;
  }

  function resolveXau(input) {
    const s = String(input || "").trim();
    if (!s) return null;
    if (/^xau:/i.test(s)) return { symbol: "XAU", code: "XAU" };
    if (/^(XAU|XAUUSD)$/i.test(s)) return { symbol: "XAU", code: "XAU" };
    return null;
  }

  function resolveXag(input) {
    const s = String(input || "").trim();
    if (!s) return null;
    if (/^xag:/i.test(s)) return { symbol: "XAG", code: "XAG" };
    if (/^(XAG|XAGUSD)$/i.test(s)) return { symbol: "XAG", code: "XAG" };
    return null;
  }

  function resolveSge(input) {
    let s = String(input || "").trim();
    if (!s) return null;
    if (/^sge:/i.test(s)) s = s.slice(4);
    const code = s.toUpperCase();
    if (/^(AU9999|AUTD|SHAU|AG9999|PT9995|PD9995)$/.test(code)) {
      return { symbol: code, code };
    }
    return null;
  }

  function resolveMarket(input) {
    if (/^yf:/i.test(String(input || "")) || resolveYf(input)) return "YF";
    if (/^fut:/i.test(String(input || "")) || resolveFutures(input)) return "FUT";
    if (resolveXau(input)) return "XAU";
    if (resolveXag(input)) return "XAG";
    if (resolveSge(input)) return "SGE";
    return normalizeSymbol(input).market;
  }

  function canLoadSymbol(input) {
    const s = String(input || "").trim();
    if (!s) return false;
    if (
      /^yf:/i.test(s) ||
      /^fut:/i.test(s) ||
      /^xau:/i.test(s) ||
      /^xag:/i.test(s) ||
      /^sge:/i.test(s)
    ) {
      return true;
    }
    if (
      resolveXau(s) ||
      resolveXag(s) ||
      resolveSge(s) ||
      resolveFutures(s) ||
      resolveYf(s)
    ) {
      return true;
    }
    try {
      normalizeSymbol(s);
      return true;
    } catch (_) {
      return false;
    }
  }

  function toCacheSymbol(input) {
    const xau = resolveXau(input);
    if (xau) return "xau:XAU";
    const xag = resolveXag(input);
    if (xag) return "xag:XAG";
    const sge = resolveSge(input);
    if (sge) return `sge:${sge.symbol}`;
    return String(input || "").trim();
  }

  function toSdkApiSymbol(input, market) {
    const raw = String(input || "").trim();
    let m = market;
    let code = raw;
    try {
      const n = normalizeSymbol(raw);
      m = m || n.market;
      code = n.code || raw;
    } catch (_) {}
    if (m === "HK") {
      const digits = String(code).replace(/^hk/i, "").replace(/\D/g, "") || code;
      return digits.length <= 5 ? digits.padStart(5, "0") : digits;
    }
    if (m === "US") {
      let t = String(code).replace(/^us/i, "").toUpperCase();
      t = t.replace(/\.(OQ|N|A|O|P|OB|PK|OTC)$/i, "");
      return t;
    }
    return raw;
  }

  function toYahooHkSymbol(hkCode) {
    const digits = String(hkCode || "").replace(/\D/g, "");
    const bare = digits.replace(/^0+/, "") || "0";
    return `${bare.padStart(4, "0")}.HK`;
  }

  function marketDayTz(market) {
    const m = String(market || "").toUpperCase();
    if (m === "US") return "America/New_York";
    if (m === "HK") return "Asia/Hong_Kong";
    if (m === "YF") return "America/New_York";
    if (m === "XAU" || m === "XAG") return "UTC";
    return "Asia/Shanghai";
  }

  function dayYmdInTz(ts, timeZone) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(ts));
    const get = (t) => parts.find((p) => p.type === t)?.value || "0";
    const y = get("year");
    const mo = get("month");
    const d = get("day");
    const h = Number(get("hour") === "24" ? "0" : get("hour"));
    const mi = Number(get("minute"));
    return { ymd: `${y}-${mo}-${d}`, h, mi };
  }

  /** 日/周/月：同一日历日只留一根，避免 00:00 与 09:30 双 K */
  function dedupeDayLikeBars(bars, market, period) {
    const p = String(period || "");
    if (p !== "1d" && p !== "1w" && p !== "1M") return bars || [];
    const tz = marketDayTz(market);
    const map = new Map();
    for (const b of bars || []) {
      if (!b || !Number.isFinite(b.timestamp)) continue;
      const { ymd, h, mi } = dayYmdInTz(b.timestamp, tz);
      const score = h === 9 && mi === 30 ? 2 : h === 0 && mi === 0 ? 0 : 1;
      const prev = map.get(ymd);
      if (!prev || score >= prev._score) map.set(ymd, { ...b, _score: score });
    }
    return [...map.values()]
      .map(({ _score, ...rest }) => rest)
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  function toBars(rows, market, period) {
    const parsed = (rows || [])
      .map((b) => {
        let ts = b.timestamp;
        if (ts == null) {
          const raw = b.time || b.date;
          if (!raw) return null;
          const parsedTs = Date.parse(String(raw).replace(/-/g, "/"));
          if (!Number.isFinite(parsedTs)) return null;
          ts = parsedTs;
        }
        const close = Number(b.close ?? b.price ?? b.avgPrice);
        if (!Number.isFinite(close)) return null;
        const open = Number(b.open ?? close);
        const high = Number(b.high ?? Math.max(open, close));
        const low = Number(b.low ?? Math.min(open, close));
        const bar = {
          timestamp: Number(ts),
          open,
          high,
          low,
          close,
          volume: Number(b.volume ?? 0),
          turnover: Number(b.amount ?? 0),
        };
        const avg = Number(b.avgPrice);
        if (Number.isFinite(avg)) bar.avgPrice = avg;
        return bar;
      })
      .filter((b) => b && Number.isFinite(b.timestamp) && Number.isFinite(b.close))
      .sort((a, b) => a.timestamp - b.timestamp);
    return dedupeDayLikeBars(parsed, market, period);
  }

  async function fetchYfChartBars(yfSymbol, period) {
    let sym = yfSymbol;
    if (/^(CNH|USDCNH)=X$/i.test(sym)) sym = "USDCNY=X";
    const res = await fetch(
      `/api/yf/kline?symbol=${encodeURIComponent(sym)}&period=${encodeURIComponent(period || "1d")}`
    );
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "yfinance K线失败");
    let bars = data.bars || [];
    if (bars.length < 5 && /CNY|CNH/i.test(String(yfSymbol))) {
      const fb = await fetch(
        `/api/yf/kline?symbol=${encodeURIComponent("USDCNY=X")}&period=${encodeURIComponent(period || "1d")}`
      );
      const fd = await fb.json();
      if (fd.ok && (fd.bars || []).length > bars.length) {
        bars = fd.bars;
        sym = "USDCNY=X";
        data.name = fd.name || "美元/人民币";
      }
    }
    if (!bars.length) throw new Error(`yfinance 无 K 线: ${yfSymbol}`);
    return { bars, name: data.name || sym, symbol: sym };
  }

  async function fetchQuote(symbol) {
    const fut = resolveFutures(symbol);
    if (fut) {
      const rows = await sdk.futures.kline(fut.symbol, { period: "daily" });
      const last = Array.isArray(rows) && rows.length ? rows[rows.length - 1] : null;
      if (!last) throw new Error("期货行情为空");
      return {
        market: "FUT",
        quote: {
          code: fut.symbol,
          name: last.name || fut.name,
          price: Number(last.close),
          change: Number(last.change ?? 0),
          changePercent: Number(last.changePercent ?? 0),
          prevClose: Number(last.close) - Number(last.change ?? 0),
        },
      };
    }
    const yf =
      resolveYf(symbol) ||
      (/^yf:/i.test(String(symbol || "")) ? { symbol: String(symbol).slice(3) } : null);
    if (yf && yf.symbol) {
      const code = yf.symbol;
      const res = await fetch(`/api/yf/quotes?symbols=${encodeURIComponent(code)}`);
      const data = await res.json();
      const q = (data.ok && Array.isArray(data.quotes) && data.quotes[0]) || null;
      if (!q) throw new Error("yfinance 行情为空");
      return {
        market: "YF",
        quote: {
          code: q.code || code,
          name: q.name || code,
          price: Number(q.price),
          change: Number(q.change ?? 0),
          changePercent: Number(q.changePercent ?? 0),
          prevClose: q.prevClose != null ? Number(q.prevClose) : undefined,
          open: q.open != null ? Number(q.open) : undefined,
          high: q.high != null ? Number(q.high) : undefined,
          low: q.low != null ? Number(q.low) : undefined,
          volume: q.volume != null ? Number(q.volume) : undefined,
        },
      };
    }
    const xau = resolveXau(symbol);
    if (xau) {
      return fetchLazyMarketQuote("xau", "XAU", "XAU");
    }
    const xag = resolveXag(symbol);
    if (xag) {
      return fetchLazyMarketQuote("xag", "XAG", "XAG");
    }
    const sge = resolveSge(symbol);
    if (sge) {
      return fetchLazyMarketQuote("sge", sge.symbol, "SGE");
    }
    const market = resolveMarket(symbol);
    const apiSym = toSdkApiSymbol(symbol, market);
    let list;
    if (market === "US") list = await sdk.quotes.us([apiSym]);
    else if (market === "HK") list = await sdk.quotes.hk([apiSym]);
    else if (market === "YF") throw new Error("yfinance 行情为空");
    else list = await sdk.quotes.cnSimple([apiSym]);
    if (!list?.length) throw new Error("行情为空");
    return { market, quote: list[0] };
  }

  /**
   * @param {string} symbol
   * @param {string} period
   * @param {{ force?: boolean, localFirst?: boolean }} [opts]
   */
  async function fetchLazyMarketQuote(marketId, code, marketLabel) {
    const qs = new URLSearchParams({ market: marketId });
    const res = await fetch(`/api/cache/snapshot?${qs}`);
    const data = await res.json().catch(() => ({}));
    const items = Array.isArray(data.items) ? data.items : [];
    const want = String(code || "").toUpperCase();
    const row =
      items.find((r) => String(r.code || "").toUpperCase() === want) || items[0] || null;
    if (!row || row.price == null) throw new Error(`${marketLabel} 行情为空`);
    return {
      market: marketLabel,
      quote: {
        code: String(row.code || code),
        name: String(row.name || code),
        price: Number(row.price),
        change: Number(row.change ?? 0),
        changePercent: Number(row.changePercent ?? 0),
        prevClose: row.prevClose != null ? Number(row.prevClose) : undefined,
        open: row.open != null ? Number(row.open) : undefined,
        high: row.high != null ? Number(row.high) : undefined,
        low: row.low != null ? Number(row.low) : undefined,
        volume: row.volume != null ? Number(row.volume) : undefined,
      },
    };
  }

  async function fetchKlineFromCache(symbol, period, opts = {}) {
    const force = !!opts.force;
    const localFirst = !!opts.localFirst;
    const qs = new URLSearchParams({
      symbol: toCacheSymbol(symbol),
      period: period === "fs" ? "1m" : period || "1d",
    });
    if (force) qs.set("force", "1");
    if (localFirst) qs.set("local_first", "1");
    if (opts.date) qs.set("date", String(opts.date).trim());
    const res = await fetch(`/api/cache/kline?${qs}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !Array.isArray(data.bars) || !data.bars.length) {
      throw new Error(data.error || "本地 K 线缓存未命中");
    }
    const mkt = String(data.market || "").toUpperCase();
    const market =
      mkt === "YF"
        ? "YF"
        : mkt === "FUTURES"
          ? "FUT"
          : mkt === "XAU"
            ? "XAU"
            : mkt === "XAG"
              ? "XAG"
              : mkt === "SGE"
                ? "SGE"
                : mkt || "CN";
    const out = {
      market,
      bars: dedupeDayLikeBars(data.bars, market, period),
      source: data.from_cache ? `cache:${data.source || "local"}` : data.source || "cache",
      fromCache: Boolean(data.from_cache),
      livePatched: Boolean(data.live_patched),
      stale: Boolean(data.stale),
      refreshing: Boolean(data.refreshing),
      name: data.name,
      hasMore: data.has_more !== false && !data.exhausted,
      exhausted: Boolean(data.exhausted),
    };
    if (out.market === "YF" || String(symbol).toLowerCase().startsWith("yf:")) {
      out.market = "YF";
      out.yf = { symbol: data.code || String(symbol).replace(/^yf:/i, ""), name: data.name };
    }
    if (out.market === "FUT" || String(symbol).toLowerCase().startsWith("fut:")) {
      const fut = resolveFutures(symbol);
      out.market = "FUT";
      if (fut) out.futures = fut;
    }
    if (out.market === "XAU" || resolveXau(symbol)) {
      out.market = "XAU";
    }
    if (out.market === "XAG" || resolveXag(symbol)) {
      out.market = "XAG";
    }
    if (out.market === "SGE" || resolveSge(symbol)) {
      out.market = "SGE";
    }
    return out;
  }

  /**
   * 向前续拉更早 K 线（缩放触左缘）
   * @param {string} symbol
   * @param {string} period
   * @param {number} beforeTs 毫秒时间戳
   * @param {{ limit?: number }} [opts]
   */
  async function fetchKlineBefore(symbol, period, beforeTs, opts = {}) {
    const qs = new URLSearchParams({
      symbol: toCacheSymbol(symbol),
      period: period === "fs" ? "1m" : period || "1d",
      before_ts: String(Math.floor(Number(beforeTs) || 0)),
      limit: String(Math.max(1, Math.min(Number(opts.limit) || 500, 1000))),
    });
    const res = await fetch(`/api/cache/kline?${qs}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || "向前加载 K 线失败");
    }
    return {
      bars: Array.isArray(data.bars) ? data.bars : [],
      hasMore: Boolean(data.has_more) && !data.exhausted,
      exhausted: Boolean(data.exhausted),
      source: data.source,
      name: data.name,
      fromCache: Boolean(data.from_cache),
    };
  }

  async function fetchKlineLegacy(symbol, period) {
    const rawSym = String(symbol || "").trim();
    if (resolveXau(rawSym) || resolveXag(rawSym) || resolveSge(rawSym)) {
      throw new Error("现货贵金属请走本地缓存（xau:/xag:/sge:）");
    }
    if (/^yf:/i.test(rawSym)) {
      const code = rawSym.slice(3);
      const yfPeriod = period === "fs" ? "1m" : period || "1d";
      const res = await fetch(
        `/api/yf/kline?symbol=${encodeURIComponent(code)}&period=${encodeURIComponent(yfPeriod)}`
      );
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "yfinance K线失败");
      return {
        market: "YF",
        bars: dedupeDayLikeBars(data.bars || [], "YF", yfPeriod),
        yf: { symbol: code, name: data.name },
      };
    }
    const fut = resolveFutures(symbol);
    if (fut) {
      const periodMap = { "1d": "daily", "1w": "weekly" };
      const fp = periodMap[period] || "daily";
      let rows = await sdk.futures.kline(fut.symbol, { period: fp });
      if (!Array.isArray(rows) || !rows.length) {
        throw new Error(`期货 ${fut.symbol} K线为空（主连如 AUM/au0，股指如 IFM）`);
      }
      if (rows.length > 500) rows = rows.slice(-500);
      return { market: "FUT", bars: toBars(rows, "FUT", period), futures: fut };
    }
    const market = resolveMarket(symbol);
    const apiSym = toSdkApiSymbol(symbol, market);
    const isMinute = period in MINUTE_PERIOD;

    if (market === "HK" || market === "US") {
      const yfSym = market === "HK" ? toYahooHkSymbol(apiSym) : apiSym;
      const yfPeriod = period === "fs" ? "1m" : period || "1d";
      try {
        const yf = await fetchYfChartBars(yfSym, yfPeriod);
        return {
          market,
          bars: dedupeDayLikeBars(yf.bars || [], market, yfPeriod),
          yf: { symbol: yf.symbol, name: yf.name },
          source: "yfinance",
        };
      } catch (yfErr) {
        try {
          let rows;
          if (isMinute) {
            const p = MINUTE_PERIOD[period];
            rows =
              market === "US"
                ? await sdk.kline.usMinute(apiSym, { period: p })
                : await sdk.kline.hkMinute(apiSym, { period: p });
          } else {
            const p = HISTORY_PERIOD[period] || "daily";
            rows =
              market === "US"
                ? await sdk.kline.us(apiSym, { period: p, adjust: "qfq" })
                : await sdk.kline.hk(apiSym, { period: p, adjust: "qfq" });
          }
          if (!Array.isArray(rows) || !rows.length) throw new Error("东财 K 线为空");
          if (!isMinute && rows.length > 500) rows = rows.slice(-500);
          return { market, bars: toBars(rows, market, period), source: "eastmoney" };
        } catch (_) {
          throw new Error(
            `${market === "HK" ? "港股" : "美股"} K 线不可用：东财 push2his 断连，Yahoo(${yfSym}) 亦失败（${
              yfErr.message || yfErr
            }）`
          );
        }
      }
    }

    // A 股：sdk/东财优先；断连时回退 Yahoo（300298.SZ / 600036.SS）
    const toYahooCn = (raw) => {
      const s = String(raw || "").toLowerCase();
      const code = (s.replace(/^(sh|sz|bj)/, "").match(/\d{6}/) || [])[0] || "";
      if (!code) return "";
      // 北交所优先（92/4/8），勿把 92xxxx 误判为沪市 9xx → .SS
      if (s.startsWith("bj") || code.startsWith("4") || code.startsWith("8") || code.startsWith("92")) {
        return `${code}.BJ`;
      }
      if (s.startsWith("sh") || code.startsWith("5") || code.startsWith("6") || code.startsWith("9")) {
        return `${code}.SS`;
      }
      return `${code}.SZ`;
    };

    try {
      let rows;
      if (isMinute) {
        const p = MINUTE_PERIOD[period];
        if (period === "fs") {
          rows = await sdk.kline.cnMinute(apiSym, { period: "1" });
        } else {
          rows = await sdk.kline.cnMinute(apiSym, { period: p });
        }
      } else {
        const p = HISTORY_PERIOD[period] || "daily";
        rows = await sdk.kline.cn(apiSym, { period: p, adjust: "qfq" });
      }
      if (!isMinute && Array.isArray(rows) && rows.length > 500) rows = rows.slice(-500);
      const bars = toBars(rows, market, period);
      if (!bars.length) throw new Error("A股 K 线为空");
      return { market, bars, source: "stock-sdk" };
    } catch (cnErr) {
      const yfSym = toYahooCn(apiSym || symbol);
      if (!yfSym) throw cnErr;
      try {
        const yfPeriod = period === "fs" ? "1m" : period || "1d";
        const yf = await fetchYfChartBars(yfSym, yfPeriod);
        return {
          market,
          bars: dedupeDayLikeBars(yf.bars || [], market, yfPeriod),
          yf: { symbol: yf.symbol, name: yf.name },
          source: "yfinance",
        };
      } catch (yfErr) {
        throw new Error(
          `A股 K 线不可用：${cnErr.message || cnErr}；Yahoo(${yfSym}) 亦失败（${yfErr.message || yfErr}）`
        );
      }
    }
  }

  async function fetchKline(symbol, period, { force = false, localFirst = false } = {}) {
    try {
      return await fetchKlineFromCache(symbol, period, { force, localFirst });
    } catch (cacheErr) {
      try {
        return await fetchKlineLegacy(symbol, period);
      } catch (legacyErr) {
        throw new Error(
          `${legacyErr.message || legacyErr}（本地缓存：${cacheErr.message || cacheErr}）`
        );
      }
    }
  }

  /**
   * 多面板首选：先读盘（local_first），未命中再走完整拉数。
   * 返回结果若 fromCache+stale，调用方应再 schedule force 刷新。
   */
  async function fetchKlineFast(symbol, period) {
    try {
      return await fetchKlineFromCache(symbol, period, { localFirst: true });
    } catch (_) {
      return await fetchKline(symbol, period, { force: false });
    }
  }

  /**
   * 按交易日取 A 股分时（不走本地缓存键）
   * @param {string} symbol
   * @param {string} date YYYY-MM-DD
   */
  async function fetchIntradayDay(symbol, date) {
    return fetchKlineFromCache(symbol, "fs", { date: String(date || "").trim() });
  }

  return {
    sdk,
    toBars,
    dedupeDayLikeBars,
    fetchKline,
    fetchKlineFast,
    fetchKlineFromCache,
    fetchKlineBefore,
    fetchKlineLegacy,
    fetchIntradayDay,
    fetchQuote,
    resolveMarket,
    resolveFutures,
    resolveYf,
    resolveXau,
    resolveXag,
    resolveSge,
    canLoadSymbol,
    toCacheSymbol,
    toSdkApiSymbol,
    toYahooHkSymbol,
    searchFuturesCatalog,
    FUTURES_CATALOG,
  };
}

/** 默认单例（多面板 / 页面可直接用） */
let _default = null;
export function getKlineData() {
  if (!_default) _default = createKlineData();
  return _default;
}
