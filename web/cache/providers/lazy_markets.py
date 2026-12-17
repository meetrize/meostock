"""基金 / 指数 / 期货 / yfinance：目录入库，并尽量补齐报价。"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

from cache.providers.em_snapshot import (
    EM_CLIST,
    _http_get_json,
    _normalize_diff,
    row_from_em,
)

_DASHBOARD_DATA = (
    Path(__file__).resolve().parents[3]
    / "apps"
    / "stock-dashboard"
    / "src"
    / "data"
)

# 东财期货市场 id（主连）
_EXCHANGE_MID = {
    "SHFE": 113,
    "DCE": 114,
    "CZCE": 115,
    "CFFEX": 8,
    "INE": 142,
    "GFEX": 225,
}

# 上海黄金交易所现货（东财 secid 市场号 118）
_SGE_SECID_MID = 118
_SGE_CATALOG: tuple[tuple[str, str], ...] = (
    ("AU9999", "黄金9999"),
    ("AUTD", "黄金T+D"),
    ("SHAU", "上海金"),
)

# 国际现货贵金属（东财 122.* / 新浪 hf_*）
_XAU_EM_SECID = "122.XAU"
_XAU_CATALOG: tuple[tuple[str, str], ...] = (
    ("XAU", "现货黄金"),
)
_XAG_EM_SECID = "122.XAG"
_XAG_CATALOG: tuple[tuple[str, str], ...] = (
    ("XAG", "现货白银"),
)

_BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)


def _load_json(name: str) -> list[dict[str, Any]]:
    path = _DASHBOARD_DATA / name
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    return data if isinstance(data, list) else []


def _empty_row(*, code: str, name: str, kline_symbol: str) -> dict[str, Any]:
    return {
        "code": code,
        "name": name,
        "klineSymbol": kline_symbol,
        "quoteReady": False,
        "price": None,
        "change": None,
        "changePercent": None,
        "volume": None,
        "amount": None,
        "pb": None,
        "pe": None,
        "totalMarketCap": None,
        "circulatingMarketCap": None,
        "open": None,
        "prevClose": None,
        "high": None,
        "low": None,
        "turnoverRate": None,
        "volumeRatio": None,
        "amplitude": None,
    }


def catalog_index() -> list[dict[str, Any]]:
    rows = []
    for item in _load_json("indexCatalog.json"):
        code = str(item.get("code") or "")
        symbol = str(item.get("symbol") or code)
        name = str(item.get("name") or code)
        rows.append(_empty_row(code=code, name=name, kline_symbol=symbol))
    return rows


def _index_quote_from_spot(kline_symbol: str) -> dict[str, Any] | None:
    """新浪/东财现价 → 快照字段。"""
    from cache.providers.kline_fetch import fetch_cn_spot

    spot = fetch_cn_spot(kline_symbol)
    if not spot:
        return None
    price = float(spot.get("close") or 0)
    if price <= 0:
        return None
    prev = float(spot.get("prev_close") or 0) or None
    change = (price - prev) if prev else None
    change_pct = (change / prev * 100.0) if prev and change is not None else None
    return {
        "price": price,
        "open": spot.get("open"),
        "high": spot.get("high"),
        "low": spot.get("low"),
        "prevClose": prev,
        "change": change,
        "changePercent": change_pct,
        "volume": spot.get("volume"),
        "quoteReady": True,
    }


def _index_quote_from_kline(kline_symbol: str) -> dict[str, Any] | None:
    """本地日 K 末两根 → 现价/涨跌（闭市或离线时用）。"""
    from cache.kline_models import read_last_kline_bars
    from cache.providers.kline_fetch import normalize_symbol

    try:
        norm = normalize_symbol(kline_symbol)
    except Exception:
        return None
    bars = read_last_kline_bars(norm["market"], norm["symbol"], "1d", limit=2)
    if not bars:
        return None
    last = bars[-1]
    price = last.get("close")
    if price is None:
        return None
    try:
        price_f = float(price)
    except (TypeError, ValueError):
        return None
    if price_f <= 0:
        return None
    prev = None
    if len(bars) >= 2 and bars[-2].get("close") is not None:
        try:
            prev = float(bars[-2]["close"])
        except (TypeError, ValueError):
            prev = None
    change = (price_f - prev) if prev else None
    change_pct = (change / prev * 100.0) if prev and change is not None else None
    return {
        "price": price_f,
        "open": last.get("open"),
        "high": last.get("high"),
        "low": last.get("low"),
        "prevClose": prev,
        "change": change,
        "changePercent": change_pct,
        "volume": last.get("volume"),
        "quoteReady": True,
    }


def enrich_index_quotes(
    rows: list[dict[str, Any]],
    *,
    max_workers: int = 6,
    allow_network: bool = True,
) -> list[dict[str, Any]]:
    """为指数目录补齐报价：优先现货，失败则回退本地日 K 收盘价。"""
    out = [dict(r) for r in rows]

    def _one(idx: int, row: dict[str, Any]) -> tuple[int, dict[str, Any] | None]:
        sym = str(row.get("klineSymbol") or row.get("code") or "")
        if not sym:
            return idx, None
        patch = _index_quote_from_spot(sym) if allow_network else None
        if not patch:
            patch = _index_quote_from_kline(sym)
        return idx, patch

    workers = max_workers if allow_network else min(max_workers, 4)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(_one, i, row) for i, row in enumerate(out)]
        for fut in as_completed(futs):
            idx, patch = fut.result()
            if not patch:
                continue
            out[idx].update(patch)
            out[idx]["quoteReady"] = True
    return out


def catalog_futures() -> list[dict[str, Any]]:
    rows = []
    for item in _load_json("futuresCatalog.json"):
        sym = str(item.get("symbol") or "")
        name = str(item.get("name") or sym)
        row = _empty_row(code=sym, name=name, kline_symbol=f"fut:{sym}")
        row["_exchange"] = str(item.get("exchange") or "SHFE")
        rows.append(row)
    return rows


def catalog_sge() -> list[dict[str, Any]]:
    """上海黄金交易所现货目录（东财 118.*）。"""
    rows: list[dict[str, Any]] = []
    for code, name in _SGE_CATALOG:
        rows.append(
            _empty_row(code=code, name=name, kline_symbol=f"sge:{code}")
        )
    return rows


def enrich_sge_quotes(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """东财 ulist 批量补上金所现货报价。"""
    out = [dict(r) for r in rows]
    codes = [str(r.get("code") or "").upper() for r in out if r.get("code")]
    if not codes:
        return out
    secids = ",".join(f"{_SGE_SECID_MID}.{c}" for c in codes)
    params = {
        "fltt": "2",
        "secids": secids,
        "fields": "f2,f3,f4,f5,f12,f14,f15,f16,f17,f18,f47,f48",
    }
    url = (
        "https://push2.eastmoney.com/api/qt/ulist.np/get?"
        + urllib.parse.urlencode(params)
    )
    try:
        data = _http_json(url, timeout=10.0)
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
        return out
    body = data.get("data") if isinstance(data.get("data"), dict) else None
    diff = body.get("diff") if isinstance(body, dict) else None
    if not isinstance(diff, list):
        return out
    by_code: dict[str, dict[str, Any]] = {}
    for item in diff:
        if not isinstance(item, dict):
            continue
        code = str(item.get("f12") or "").upper()
        if not code:
            continue
        price = item.get("f2")
        try:
            price_f = float(price) if price is not None else None
        except (TypeError, ValueError):
            price_f = None
        if price_f is None or price_f <= 0:
            continue
        try:
            chg = float(item["f4"]) if item.get("f4") is not None else None
        except (TypeError, ValueError):
            chg = None
        try:
            pct = float(item["f3"]) if item.get("f3") is not None else None
        except (TypeError, ValueError):
            pct = None
        by_code[code] = {
            "name": str(item.get("f14") or code),
            "price": price_f,
            "change": chg,
            "changePercent": pct,
            "high": item.get("f15"),
            "low": item.get("f16"),
            "open": item.get("f17"),
            "prevClose": item.get("f18"),
            "volume": item.get("f47"),
            "amount": (
                (float(item["f48"]) / 10000.0)
                if item.get("f48") not in (None, "", "-")
                else None
            ),
            "quoteReady": True,
        }
    for row in out:
        code = str(row.get("code") or "").upper()
        patch = by_code.get(code)
        if patch:
            row.update(patch)
    return out


def catalog_xau() -> list[dict[str, Any]]:
    """国际现货黄金 XAU（伦敦金 / 黄金美元）。"""
    rows: list[dict[str, Any]] = []
    for code, name in _XAU_CATALOG:
        rows.append(_empty_row(code=code, name=name, kline_symbol=f"xau:{code}"))
    return rows


def _num_or_none(v: Any) -> float | None:
    if v is None or v == "" or v == "-":
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if x != x:
        return None
    return x


def _quote_spot_metal_eastmoney(secid: str, *, fallback_name: str) -> dict[str, Any] | None:
    """东财 stock/get secid=122.*（价格字段常为 ×100 整数）。"""
    params = {
        "secid": secid,
        "fields": "f43,f44,f45,f46,f57,f58,f60,f169,f170",
    }
    url = "https://push2.eastmoney.com/api/qt/stock/get?" + urllib.parse.urlencode(params)
    try:
        data = _http_json(url, timeout=8.0)
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
        return None
    body = data.get("data") if isinstance(data.get("data"), dict) else None
    if not isinstance(body, dict):
        return None
    price = _num_or_none(body.get("f43"))
    if price is None or price <= 0:
        return None
    # 122.* 外汇/贵金属现货多为 ×100；白银现价约数十美元，也可能已是真实价
    scale = 100.0 if price >= 500 else 1.0
    price_f = price / scale
    prev = _num_or_none(body.get("f60"))
    prev_f = (prev / scale) if prev is not None else None
    open_v = _num_or_none(body.get("f46"))
    high_v = _num_or_none(body.get("f44"))
    low_v = _num_or_none(body.get("f45"))
    chg = _num_or_none(body.get("f169"))
    pct = _num_or_none(body.get("f170"))
    return {
        "name": str(body.get("f58") or fallback_name),
        "price": price_f,
        "change": (chg / scale) if chg is not None else None,
        "changePercent": (pct / 100.0) if pct is not None and abs(pct) > 20 else pct,
        "high": (high_v / scale) if high_v is not None else None,
        "low": (low_v / scale) if low_v is not None else None,
        "open": (open_v / scale) if open_v is not None else None,
        "prevClose": prev_f,
        "quoteReady": True,
    }


def _quote_spot_metal_sina(hf_code: str, *, fallback_name: str) -> dict[str, Any] | None:
    """新浪 hf_XAU / hf_XAG 实时报价兜底。"""
    url = f"https://hq.sinajs.cn/list=hf_{hf_code}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _BROWSER_UA,
            "Referer": "https://finance.sina.com.cn/",
            "Accept": "*/*",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=8.0) as resp:
            raw = resp.read().decode("gbk", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError):
        return None
    m = None
    if '"' in raw:
        try:
            m = raw.split('"', 2)[1]
        except IndexError:
            m = None
    if not m:
        return None
    parts = m.split(",")
    if len(parts) < 9:
        return None
    price = _num_or_none(parts[0])
    if price is None or price <= 0:
        return None
    prev = _num_or_none(parts[7])
    open_v = _num_or_none(parts[8])
    high_v = _num_or_none(parts[4]) if len(parts) > 4 else None
    low_v = _num_or_none(parts[5]) if len(parts) > 5 else None
    chg = (price - prev) if prev is not None else None
    pct = ((chg / prev) * 100.0) if chg is not None and prev else None
    name = parts[13].strip() if len(parts) > 13 and parts[13].strip() else fallback_name
    return {
        "name": name,
        "price": price,
        "change": chg,
        "changePercent": pct,
        "high": high_v,
        "low": low_v,
        "open": open_v,
        "prevClose": prev,
        "quoteReady": True,
    }


def _quote_xau_eastmoney() -> dict[str, Any] | None:
    return _quote_spot_metal_eastmoney(_XAU_EM_SECID, fallback_name="现货黄金")


def _quote_xau_sina() -> dict[str, Any] | None:
    return _quote_spot_metal_sina("XAU", fallback_name="现货黄金")


def enrich_xau_quotes(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """国际现货黄金：东财 122.XAU 主，新浪 hf_XAU 兜底。"""
    out = [dict(r) for r in rows]
    if not out:
        return out
    patch = _quote_xau_eastmoney() or _quote_xau_sina()
    if not patch:
        return out
    for row in out:
        if str(row.get("code") or "").upper() != "XAU":
            continue
        keep_name = str(row.get("name") or "").strip()
        row.update(patch)
        if keep_name:
            row["name"] = keep_name
    return out


def catalog_xag() -> list[dict[str, Any]]:
    """国际现货白银 XAG（伦敦银 / 白银美元）。"""
    rows: list[dict[str, Any]] = []
    for code, name in _XAG_CATALOG:
        rows.append(_empty_row(code=code, name=name, kline_symbol=f"xag:{code}"))
    return rows


def enrich_xag_quotes(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """国际现货白银：东财 122.XAG 主，新浪 hf_XAG 兜底。"""
    out = [dict(r) for r in rows]
    if not out:
        return out
    patch = _quote_spot_metal_eastmoney(_XAG_EM_SECID, fallback_name="现货白银") or _quote_spot_metal_sina(
        "XAG", fallback_name="现货白银"
    )
    if not patch:
        return out
    for row in out:
        if str(row.get("code") or "").upper() != "XAG":
            continue
        keep_name = str(row.get("name") or "").strip()
        row.update(patch)
        if keep_name:
            row["name"] = keep_name
    return out


def _http_json(url: str, *, timeout: float = 12.0) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _BROWSER_UA,
            "Referer": "https://quote.eastmoney.com/",
            "Accept": "application/json,text/plain,*/*",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("expected object")
    return data


def _futures_last_bar(symbol: str, exchange: str) -> dict[str, Any] | None:
    """东财日 K 末根 → 列表行情字段。"""
    mid = _EXCHANGE_MID.get((exchange or "SHFE").upper(), 113)
    secid = f"{mid}.{symbol}"
    params = {
        "secid": secid,
        "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
        "klt": "101",
        "fqt": "1",
        "end": "20500101",
        "lmt": "3",
    }
    url = "https://push2his.eastmoney.com/api/qt/stock/kline/get?" + urllib.parse.urlencode(
        params
    )
    last_err: Exception | None = None
    for attempt in range(3):
        try:
            data = _http_json(url)
            body = data.get("data") if isinstance(data.get("data"), dict) else {}
            klines = body.get("klines") if isinstance(body, dict) else None
            if not isinstance(klines, list) or not klines:
                return None
            # date,open,close,high,low,volume,amount,amplitude,changePercent,change,turnover
            parts = str(klines[-1]).split(",")
            if len(parts) < 10:
                return None
            open_p = float(parts[1])
            close_p = float(parts[2])
            high_p = float(parts[3])
            low_p = float(parts[4])
            volume = float(parts[5])
            amount_yuan = float(parts[6]) if parts[6] not in ("", "-") else None
            amplitude = float(parts[7]) if parts[7] not in ("", "-") else None
            change_pct = float(parts[8]) if parts[8] not in ("", "-") else None
            change_amt = float(parts[9]) if parts[9] not in ("", "-") else None
            name = str(body.get("name") or symbol)
            prev = (
                (close_p - change_amt)
                if change_amt is not None
                else None
            )
            return {
                "name": name,
                "price": close_p,
                "open": open_p,
                "high": high_p,
                "low": low_p,
                "volume": volume,
                "amount": (amount_yuan / 10000.0) if amount_yuan is not None else None,
                "amplitude": amplitude,
                "changePercent": change_pct,
                "change": change_amt,
                "prevClose": prev,
                "quoteReady": True,
            }
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as e:
            last_err = e
            time.sleep(0.25 * (attempt + 1))
    if last_err:
        return None
    return None


def enrich_futures_quotes(
    rows: list[dict[str, Any]],
    *,
    max_workers: int = 4,
) -> list[dict[str, Any]]:
    """为期货目录批量补最近日 K 报价。"""
    out = [dict(r) for r in rows]

    def _one(idx: int, row: dict[str, Any]) -> tuple[int, dict[str, Any] | None]:
        sym = str(row.get("code") or "")
        ex = str(row.get("_exchange") or "SHFE")
        patch = _futures_last_bar(sym, ex)
        return idx, patch

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futs = [pool.submit(_one, i, row) for i, row in enumerate(out)]
        for fut in as_completed(futs):
            idx, patch = fut.result()
            if not patch:
                continue
            row = out[idx]
            row.update(patch)
            row.pop("_exchange", None)
            row["quoteReady"] = True
    for row in out:
        row.pop("_exchange", None)
    return out


def merge_keep_quotes(
    fresh: list[dict[str, Any]],
    previous: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """新目录优先；若新行无价则保留旧快照报价，避免 sync 把已填行情冲掉。"""
    prev_by = {str(r.get("code")): r for r in previous}
    merged: list[dict[str, Any]] = []
    for row in fresh:
        code = str(row.get("code") or "")
        old = prev_by.get(code)
        item = dict(row)
        item.pop("_exchange", None)
        if item.get("price") is None and old and old.get("price") is not None:
            for k in (
                "price",
                "change",
                "changePercent",
                "open",
                "prevClose",
                "high",
                "low",
                "volume",
                "amount",
                "amplitude",
                "turnoverRate",
                "volumeRatio",
                "pe",
                "pb",
                "totalMarketCap",
                "circulatingMarketCap",
                "quoteReady",
            ):
                if old.get(k) is not None:
                    item[k] = old.get(k)
            if item.get("quoteReady") is None:
                item["quoteReady"] = True
        merged.append(item)
    return merged


def catalog_yf(market: str) -> list[dict[str, Any]]:
    """优先走现有 yf 列表；失败则静态目录。"""
    m = (market or "").upper().strip()
    if m.startswith("YF:"):
        m = m[3:]

    try:
        import server as srv

        items, _live = srv._yf_items_cached(m, force=False)
    except Exception:
        from yf_catalog import catalog_items

        items = catalog_items(m)

    rows: list[dict[str, Any]] = []
    for it in items:
        code = str(it.get("code") or "").strip()
        if not code:
            sym = str(it.get("symbol") or "").replace("yf:", "").strip()
            code = sym
        if not code:
            continue
        price = it.get("price")
        row = _empty_row(
            code=code,
            name=str(it.get("name") or code),
            kline_symbol=f"yf:{code}",
        )
        if price is not None:
            row["price"] = price
            row["change"] = it.get("change")
            row["changePercent"] = it.get("changePercent")
            row["quoteReady"] = True
        rows.append(row)
    return rows


def enrich_yf_quotes(
    rows: list[dict[str, Any]],
    *,
    force: bool = False,
    max_workers: int = 6,
) -> list[dict[str, Any]]:
    """用现有 yfinance 日 K 推导补齐缺失报价。"""
    try:
        import server as srv
    except Exception:
        return rows

    out = [dict(r) for r in rows]
    need_idx = [
        i
        for i, r in enumerate(out)
        if force or not r.get("quoteReady") or r.get("price") is None
    ]
    if not need_idx:
        return out

    def _one(i: int) -> tuple[int, dict[str, Any] | None]:
        code = str(out[i].get("code") or "")
        try:
            q = srv._yf_quote_from_bars(code, force=force)
        except Exception:
            return i, None
        return i, q

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futs = [pool.submit(_one, i) for i in need_idx]
        for fut in as_completed(futs):
            i, q = fut.result()
            if not q:
                continue
            row = out[i]
            # 保留目录自定义名（如贵金属/能源表的 GOLD/XAUUSD 说明）
            existing = str(row.get("name") or "").strip()
            if not existing or existing == str(row.get("code") or ""):
                row["name"] = str(q.get("name") or existing or row.get("code"))
            row["price"] = q.get("price")
            row["change"] = q.get("change")
            row["changePercent"] = q.get("changePercent")
            row["open"] = q.get("open")
            row["prevClose"] = q.get("prevClose")
            row["high"] = q.get("high")
            row["low"] = q.get("low")
            row["volume"] = q.get("volume")
            row["amount"] = q.get("amount")
            row["amplitude"] = q.get("amplitude")
            # 占位码（无 Yahoo 源）也标 ready，避免页面空转重试
            row["quoteReady"] = True
    return out


def fetch_fund_snapshot(*, max_pages: int = 30, page_size: int = 100) -> list[dict[str, Any]]:
    """东财场内基金列表（带部分行情字段）。"""
    fs = "m:0+t:1"
    fields = (
        "f12,f13,f14,f2,f3,f4,f5,f6,f7,f8,f9,f10,"
        "f15,f16,f17,f18,f20,f21,f23,f24,f25,f109,f110"
    )

    def _page(pn: int) -> tuple[list[dict[str, Any]], int]:
        params = {
            "pn": str(pn),
            "pz": str(page_size),
            "po": "1",
            "np": "1",
            "fltt": "2",
            "invt": "2",
            "fid": "f3",
            "fs": fs,
            "fields": fields,
        }
        data = _http_get_json(f"{EM_CLIST}?{urllib.parse.urlencode(params)}")
        body = (data.get("data") or {}) if isinstance(data.get("data"), dict) else {}
        total = int(body.get("total") or 0)
        diff = _normalize_diff(body.get("diff"))
        out: list[dict[str, Any]] = []
        for raw in diff:
            item = row_from_em(raw, "cn")
            if not item:
                continue
            code = str(raw.get("f12") or item["code"])
            item["code"] = code
            item["klineSymbol"] = code
            item["quoteReady"] = item.get("price") is not None
            out.append(item)
        return out, total

    first, total = _page(1)
    pages = max(1, (total + page_size - 1) // page_size) if total else 1
    pages = min(pages, max_pages)
    merged = list(first)
    seen = {r["code"] for r in first}
    for pn in range(2, pages + 1):
        try:
            rows, _ = _page(pn)
        except Exception:
            break
        for r in rows:
            if r["code"] in seen:
                continue
            seen.add(r["code"])
            merged.append(r)
    return merged
