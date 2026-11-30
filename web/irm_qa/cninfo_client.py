"""深证互动易（irm.cninfo.com.cn）问答拉取。

接口：
1. POST /newircs/index/queryKeyboardInfo  → secid
2. POST /newircs/index/search              → 分页问答
   - 带 stockCode=secid_code6：单票
   - 不带 stockCode：全站最新流（适合「当日增量」翻页）
"""

from __future__ import annotations

import logging
import re
import time
from datetime import date, datetime
from typing import Any, Callable
from zoneinfo import ZoneInfo

import requests

_log = logging.getLogger("irm_qa.cninfo")

BASE = "https://irm.cninfo.com.cn"
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
_SH = ZoneInfo("Asia/Shanghai")
PAGE_SIZE = 100
# 假代码 / 平台号
_SKIP_CODES = {"999999", "000000"}

_session: requests.Session | None = None


def _sess() -> requests.Session:
    global _session
    if _session is None:
        s = requests.Session()
        s.headers.update(
            {
                "User-Agent": UA,
                "Accept": "application/json, text/javascript, */*; q=0.01",
                "X-Requested-With": "XMLHttpRequest",
                "Origin": BASE,
                "Referer": f"{BASE}/",
            }
        )
        _session = s
    return _session


def code6(code: str) -> str:
    raw = str(code or "").strip().upper()
    if "." in raw:
        raw = raw.split(".", 1)[0]
    if raw.startswith(("SH", "SZ")) and len(raw) >= 8:
        raw = raw[-6:]
    digits = re.sub(r"\D", "", raw)
    return digits.zfill(6)[-6:]


def market_of(code: str) -> str:
    c = code6(code)
    return "sh" if c.startswith(("5", "6", "9")) else "sz"


def ts_code_of(code: str) -> str:
    c = code6(code)
    return f"{c}.{'SH' if market_of(c) == 'sh' else 'SZ'}"


def is_sz_a_share(code: str) -> bool:
    c = code6(code)
    if c in _SKIP_CODES:
        return False
    return c.startswith(("000", "001", "002", "003", "300", "301"))


def _ms_to_dt(raw: Any) -> datetime | None:
    try:
        ms = int(str(raw).strip())
    except (TypeError, ValueError):
        return None
    if ms <= 0:
        return None
    # 兼容秒 / 毫秒
    if ms < 10_000_000_000:
        ms *= 1000
    return datetime.fromtimestamp(ms / 1000.0, _SH)


def _strip_tags(text: str) -> str:
    return re.sub(r"<[^>]+>", "", text or "").strip()


def fetch_keyboard(
    keyword: str,
    *,
    timeout: float = 20.0,
) -> dict[str, str] | None:
    """查询 secid / 简称。"""
    key = code6(keyword) if str(keyword).strip().isdigit() or len(code6(keyword)) == 6 else str(keyword).strip()
    if not key:
        return None
    url = f"{BASE}/newircs/index/queryKeyboardInfo?_t={int(time.time() * 1000)}"
    try:
        r = _sess().post(
            url,
            data={"keyWord": key},
            timeout=timeout,
            headers={"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"},
        )
        r.raise_for_status()
        payload = r.json()
    except (requests.RequestException, ValueError) as exc:
        _log.warning("cninfo keyboard fail key=%s: %s", key, exc)
        return None
    if not isinstance(payload, dict) or int(payload.get("statusCode") or 0) != 200:
        return None
    rows = payload.get("data") or []
    if not isinstance(rows, list) or not rows:
        return None
    # 优先精确匹配 6 位代码
    want = code6(key) if re.fullmatch(r"\d{1,6}", key) else ""
    pick = None
    for row in rows:
        if not isinstance(row, dict):
            continue
        sc = code6(str(row.get("stockCode") or ""))
        if want and sc == want:
            pick = row
            break
        if pick is None:
            pick = row
    if not isinstance(pick, dict):
        return None
    secid = str(pick.get("secid") or "").strip()
    sc = code6(str(pick.get("stockCode") or key))
    if not secid or not sc:
        return None
    return {
        "stockCode": sc,
        "shortName": str(pick.get("shortName") or "").strip(),
        "secid": secid,
        "stockType": str(pick.get("stockType") or "").strip(),
    }


def fetch_search_page(
    *,
    page: int = 1,
    page_size: int = PAGE_SIZE,
    stock_code: str | None = None,
    secid: str | None = None,
    search_types: str = "1,11",
    high_light: bool = False,
    timeout: float = 25.0,
) -> dict[str, Any]:
    """分页搜索。stock_code+secid 同时给出时按单票；否则全站流。"""
    data: dict[str, str] = {
        "pageNo": str(max(1, int(page))),
        "pageSize": str(max(1, min(int(page_size), 200))),
        "searchTypes": search_types,
        "highLight": "true" if high_light else "false",
    }
    c = code6(stock_code) if stock_code else ""
    sid = (secid or "").strip()
    if c and sid:
        data["stockCode"] = f"{sid}_{c}"
    url = f"{BASE}/newircs/index/search?_t={int(time.time() * 1000)}"
    r = _sess().post(
        url,
        data=data,
        timeout=timeout,
        headers={"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"},
    )
    r.raise_for_status()
    payload = r.json()
    if not isinstance(payload, dict):
        raise RuntimeError("cninfo search: invalid json")
    rows = payload.get("results") or []
    if not isinstance(rows, list):
        rows = []
    return {
        "pageNo": int(payload.get("pageNo") or page),
        "pageSize": int(payload.get("pageSize") or page_size),
        "totalRecord": int(payload.get("totalRecord") or 0),
        "totalPage": int(payload.get("totalPage") or 0),
        "results": rows,
    }


def normalize_row(
    rec: dict[str, Any],
    *,
    default_name: str | None = None,
    sz_only: bool = True,
) -> dict[str, Any] | None:
    """映射为 irm_qa_item 行。"""
    if not isinstance(rec, dict):
        return None
    c = code6(str(rec.get("stockCode") or ""))
    if not c or c in _SKIP_CODES:
        return None
    if sz_only and not is_sz_a_share(c):
        return None
    q = _strip_tags(str(rec.get("mainContent") or ""))
    if not q:
        return None
    pub_dt = _ms_to_dt(rec.get("pubDate"))
    upd_dt = _ms_to_dt(rec.get("updateDate")) or _ms_to_dt(rec.get("attachedPubDate"))
    if not pub_dt and not upd_dt:
        return None
    trade_dt = pub_dt or upd_dt
    assert trade_dt is not None
    # 提问日优先
    trade_date = (pub_dt or trade_dt).strftime("%Y%m%d")
    a = _strip_tags(str(rec.get("attachedContent") or "")) or None
    ask_time = pub_dt.strftime("%Y-%m-%d %H:%M:%S") if pub_dt else None
    answer_time = upd_dt.strftime("%Y-%m-%d %H:%M:%S") if (a and upd_dt) else None
    pub_time = answer_time or ask_time or trade_dt.strftime("%Y-%m-%d %H:%M:%S")
    es_id = str(rec.get("esId") or "").strip()
    index_id = str(rec.get("indexId") or "").strip()
    name = (
        str(rec.get("companyShortName") or "").strip()
        or (default_name or "").strip()
        or None
    )
    industry = None
    trade = rec.get("trade")
    if isinstance(trade, list) and trade:
        industry = str(trade[0]).strip() or None
    elif isinstance(trade, str) and trade.strip():
        industry = trade.strip()
    return {
        "id": f"cninfo:{es_id}" if es_id else (f"cninfo:{index_id}" if index_id else None),
        "market": market_of(c),
        "ts_code": ts_code_of(c),
        "name": name,
        "trade_date": trade_date,
        "pub_time": pub_time,
        "ask_time": ask_time,
        "answer_time": answer_time,
        "q": q,
        "a": a,
        "industry": industry,
        "source": "cninfo",
        "cninfo_es_id": es_id or None,
        "cninfo_index_id": index_id or None,
        "pub_date": pub_dt.date().isoformat() if pub_dt else None,
        "update_date": upd_dt.date().isoformat() if upd_dt else None,
        "secid": str(rec.get("secid") or "").strip() or None,
    }


def _is_active_on(rec: dict[str, Any], day: date) -> bool:
    pub = _ms_to_dt(rec.get("pubDate"))
    upd = _ms_to_dt(rec.get("updateDate"))
    if pub and pub.date() == day:
        return True
    if upd and upd.date() == day:
        return True
    return False


def iter_today_global(
    *,
    day: date | None = None,
    page_size: int = PAGE_SIZE,
    max_pages: int = 80,
    page_delay: float = 0.25,
    sz_only: bool = True,
    on_page: Callable[..., None] | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """全站最新流：翻页采集指定日（默认今天）有活动的问答。"""
    target = day or datetime.now(_SH).date()
    all_rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    pages = 0
    total_record = 0
    raw_kept = 0

    for page in range(1, max(1, int(max_pages)) + 1):
        if cancel_check:
            cancel_check()
        batch = fetch_search_page(page=page, page_size=page_size)
        pages += 1
        total_record = int(batch.get("totalRecord") or total_record)
        raw_rows = batch.get("results") or []
        page_active = 0
        page_norm = 0
        for rec in raw_rows:
            if not isinstance(rec, dict):
                continue
            if not _is_active_on(rec, target):
                continue
            page_active += 1
            norm = normalize_row(rec, sz_only=sz_only)
            if not norm:
                continue
            key = str(norm.get("id") or "") or f"{norm['ts_code']}|{norm['trade_date']}|{norm['q'][:80]}"
            if key in seen:
                continue
            seen.add(key)
            all_rows.append(norm)
            page_norm += 1
            raw_kept += 1
        if on_page:
            on_page(
                page=page,
                total=total_record,
                got=len(raw_rows),
                active=page_active,
                kept=page_norm,
            )
        # 整页已无当日活动 → 后续更旧，停止
        if not raw_rows or page_active == 0:
            break
        if page_delay > 0:
            left = float(page_delay)
            while left > 0:
                if cancel_check:
                    cancel_check()
                step = min(0.2, left)
                time.sleep(step)
                left -= step

    return {
        "ok": True,
        "day": target.isoformat(),
        "rows": all_rows,
        "pages": pages,
        "total_record": total_record,
        "fetched": len(all_rows),
        "raw_kept": raw_kept,
    }


def iter_stock_today(
    code: str,
    *,
    day: date | None = None,
    secid: str | None = None,
    name: str | None = None,
    page_size: int = 10,
    max_pages: int = 50,
    page_delay: float = 0.3,
    on_page: Callable[..., None] | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """单票当日问答（用户描述的 secid + stockCode 路径）。"""
    c = code6(code)
    target = day or datetime.now(_SH).date()
    meta_name = name
    sid = (secid or "").strip() or None
    if not sid:
        if cancel_check:
            cancel_check()
        meta = fetch_keyboard(c)
        if not meta:
            return {
                "ok": False,
                "error": "secid_not_found",
                "code": c,
                "rows": [],
                "secid": None,
                "name": meta_name,
                "pages": 0,
            }
        sid = meta["secid"]
        meta_name = meta.get("shortName") or meta_name

    all_rows: list[dict[str, Any]] = []
    pages = 0
    total = 0
    for page in range(1, max(1, int(max_pages)) + 1):
        if cancel_check:
            cancel_check()
        batch = fetch_search_page(
            page=page,
            page_size=page_size,
            stock_code=c,
            secid=sid,
        )
        pages += 1
        total = int(batch.get("totalRecord") or total)
        raw_rows = batch.get("results") or []
        page_active = 0
        for rec in raw_rows:
            if not isinstance(rec, dict):
                continue
            if not _is_active_on(rec, target):
                continue
            page_active += 1
            norm = normalize_row(rec, default_name=meta_name, sz_only=False)
            if norm and code6(norm["ts_code"].split(".", 1)[0]) == c:
                if not meta_name and norm.get("name"):
                    meta_name = str(norm["name"])
                all_rows.append(norm)
        if on_page:
            on_page(page=page, total=total, got=len(raw_rows), active=page_active)
        if not raw_rows or page_active == 0:
            break
        if page * max(1, int(page_size)) >= total > 0:
            break
        if page_delay > 0:
            left = float(page_delay)
            while left > 0:
                if cancel_check:
                    cancel_check()
                step = min(0.2, left)
                time.sleep(step)
                left -= step

    return {
        "ok": True,
        "code": c,
        "secid": sid,
        "name": meta_name,
        "day": target.isoformat(),
        "rows": all_rows,
        "pages": pages,
        "total": total,
    }
