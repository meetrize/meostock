"""全景网投资者关系互动平台（ir.p5w.net）问答拉取。"""

from __future__ import annotations

import logging
import re
import time
from datetime import date
from typing import Any

import requests

_log = logging.getLogger("irm_qa.p5w")

BASE = "https://ir.p5w.net"
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
PAGE_SIZE = 10  # 服务端实际上限约 10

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


def fetch_company_meta(code: str, *, timeout: float = 20.0) -> dict[str, str] | None:
    """从 questionlist 页解析 companyBaseinfoId / 名称。

    页面不存在 / 无企业 ID 时返回 None（不抛错），便于上层跳过继续下一只。
    """
    c = code6(code)
    url = f"{BASE}/c/{c}/questionlist.shtml"
    try:
        r = _sess().get(url, timeout=timeout, headers={"Referer": f"{BASE}/"})
    except requests.RequestException as exc:
        _log.warning("p5w company page request fail code=%s: %s", c, exc)
        return None
    if r.status_code == 404:
        return None
    if r.status_code >= 400:
        _log.warning("p5w company page http=%s code=%s", r.status_code, c)
        return None
    html = r.text or ""
    m_pid = re.search(
        r'id=["\']companyBaseinfoId["\']\s+value=["\']([^"\']+)["\']',
        html,
        re.I,
    )
    m_code = re.search(
        r'id=["\']companyCode["\']\s+value=["\']([^"\']+)["\']',
        html,
        re.I,
    )
    if not m_pid:
        return None
    page_code = code6(m_code.group(1)) if m_code else ""
    if page_code and page_code != c:
        _log.warning("p5w code mismatch want=%s got=%s", c, page_code)
        return None
    # 标题像「互动平台（000508）」通常表示无真实公司页
    m_title = re.search(r"<title>([^<]+)</title>", html, re.I)
    name = ""
    if m_title:
        t = m_title.group(1).strip()
        if t.startswith("互动平台"):
            return None
        m_n = re.match(rf"^(.+?)[（(]\s*{c}\s*[）)]", t)
        if m_n:
            name = m_n.group(1).strip()
            if name in ("互动平台", "投资者关系互动平台"):
                return None
    return {"code": c, "company_pid": m_pid.group(1).strip(), "name": name}


def fetch_replies_page(
    company_pid: str,
    *,
    page: int,
    begin: date,
    end: date,
    code: str | None = None,
    timeout: float = 25.0,
) -> dict[str, Any]:
    """POST interaction/getNewR.shtml → {total, rows}。"""
    c = code6(code) if code else ""
    referer = f"{BASE}/c/{c}/questionlist.shtml" if c else f"{BASE}/"
    data = {
        "companyBaseinfoId": company_pid,
        "isPagination": "1",
        "page": str(max(1, int(page))),
        "rows": str(PAGE_SIZE),
        "questionerTimeBegin": begin.isoformat(),
        "questionerTimeEnd": end.isoformat(),
    }
    r = _sess().post(
        f"{BASE}/interaction/getNewR.shtml",
        data=data,
        timeout=timeout,
        headers={"Referer": referer, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"},
    )
    r.raise_for_status()
    payload = r.json()
    if not isinstance(payload, dict):
        raise RuntimeError("p5w getNewR: invalid json")
    if payload.get("success") is False:
        raise RuntimeError(f"p5w getNewR: {payload.get('msg') or 'failed'}")
    rows = payload.get("rows") or []
    if not isinstance(rows, list):
        rows = []
    total = int(payload.get("total") or 0)
    return {"total": total, "rows": rows, "page": page}


def _parse_ymd(s: str | None) -> str | None:
    if not s:
        return None
    digits = re.sub(r"\D", "", str(s))
    if len(digits) >= 8:
        return digits[:8]
    return None


def normalize_reply_row(
    rec: dict[str, Any],
    *,
    code: str,
    name: str | None = None,
) -> dict[str, Any] | None:
    q = str(rec.get("content") or "").strip()
    if not q:
        return None
    c = code6(code)
    page_code = code6(str(rec.get("companyCode") or c))
    if page_code and page_code != c:
        return None
    q_time = str(rec.get("questionerTimeStr") or "").strip() or None
    a_time = str(rec.get("replyerTimeStr") or "").strip() or None
    trade_date = _parse_ymd(q_time) or _parse_ymd(a_time)
    if not trade_date:
        return None
    pid = str(rec.get("pid") or "").strip()
    short = str(rec.get("companyShortname") or "").strip() or name or None
    answer = str(rec.get("replyContent") or "").strip() or None
    return {
        "id": f"p5w:{pid}" if pid else None,
        "market": market_of(c),
        "ts_code": ts_code_of(c),
        "name": short,
        "trade_date": trade_date,
        "pub_time": a_time or q_time,
        "ask_time": q_time,
        "answer_time": a_time if answer else None,
        "q": q,
        "a": answer,
        "industry": None,
        "source": "p5w",
        "p5w_pid": pid or None,
    }


def iter_replies_since(
    code: str,
    *,
    begin: date,
    end: date | None = None,
    company_pid: str | None = None,
    name: str | None = None,
    max_pages: int = 400,
    page_delay: float = 0.35,
    on_page: Any | None = None,
    cancel_check: Any | None = None,
) -> dict[str, Any]:
    """拉取一只股票 [begin, end] 内全部已回复问答。"""
    c = code6(code)
    end_d = end or date.today()
    meta_name = name
    pid = (company_pid or "").strip() or None
    if not pid:
        if cancel_check:
            cancel_check()
        meta = fetch_company_meta(c)
        if not meta:
            return {
                "ok": False,
                "error": "company_not_found",
                "code": c,
                "rows": [],
                "company_pid": None,
                "name": meta_name,
                "pages": 0,
                "total": 0,
            }
        pid = meta["company_pid"]
        meta_name = meta.get("name") or meta_name

    all_rows: list[dict[str, Any]] = []
    total = 0
    pages = 0
    for page in range(1, max(1, int(max_pages)) + 1):
        if cancel_check:
            cancel_check()
        batch = fetch_replies_page(
            pid,
            page=page,
            begin=begin,
            end=end_d,
            code=c,
        )
        pages += 1
        total = int(batch.get("total") or 0)
        raw_rows = batch.get("rows") or []
        if on_page:
            on_page(page=page, total=total, got=len(raw_rows))
        for rec in raw_rows:
            if not isinstance(rec, dict):
                continue
            norm = normalize_reply_row(rec, code=c, name=meta_name)
            if norm:
                if not meta_name and norm.get("name"):
                    meta_name = str(norm["name"])
                all_rows.append(norm)
        if not raw_rows:
            break
        if page * PAGE_SIZE >= total:
            break
        if page_delay > 0:
            left = float(page_delay)
            while left > 0:
                if cancel_check:
                    cancel_check()
                step = min(0.25, left)
                time.sleep(step)
                left -= step

    return {
        "ok": True,
        "code": c,
        "company_pid": pid,
        "name": meta_name,
        "rows": all_rows,
        "pages": pages,
        "total": total,
    }
