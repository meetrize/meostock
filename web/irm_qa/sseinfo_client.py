"""上证 e 互动（sns.sseinfo.com）问答拉取。

接口返回 HTML 片段：
GET /ajax/feeds.do?type=11&pageSize=30&lastid=-1&show=1&page=N
按答复时间倒序；翻页直到整页无「当日」活动。
"""

from __future__ import annotations

import logging
import re
import time
from datetime import date, datetime, timedelta
from typing import Any, Callable
from zoneinfo import ZoneInfo

import requests
from bs4 import BeautifulSoup

_log = logging.getLogger("irm_qa.sseinfo")

BASE = "http://sns.sseinfo.com"
FEEDS_URL = f"{BASE}/ajax/feeds.do"
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
_SH = ZoneInfo("Asia/Shanghai")
PAGE_SIZE = 30

_session: requests.Session | None = None

_CODE_RE = re.compile(
    r"[:：]?\s*(?P<name>[^(:：（]+?)\s*[(（](?P<code>\d{6})[)）]"
)


def _sess() -> requests.Session:
    global _session
    if _session is None:
        s = requests.Session()
        s.headers.update(
            {
                "User-Agent": UA,
                "Accept": "text/html, */*; q=0.01",
                "X-Requested-With": "XMLHttpRequest",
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


def is_sh_a_share(code: str) -> bool:
    c = code6(code)
    return c.startswith(("600", "601", "603", "605", "688", "689"))


def ts_code_of(code: str) -> str:
    return f"{code6(code)}.SH"


def parse_feed_time(text: str, *, now: datetime | None = None) -> datetime | None:
    """解析「2026年11月09日 12:20 / 今天 12:20 / N分钟前 / 昨天 …」。"""
    raw = (text or "").strip()
    if not raw:
        return None
    ref = now or datetime.now(_SH)

    m = re.match(
        r"(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})",
        raw,
    )
    if m:
        y, mo, d, h, mi = map(int, m.groups())
        return datetime(y, mo, d, h, mi, tzinfo=_SH)

    m = re.match(r"今天\s*(\d{1,2}):(\d{2})", raw)
    if m:
        h, mi = map(int, m.groups())
        return ref.replace(hour=h, minute=mi, second=0, microsecond=0)

    m = re.match(r"昨天\s*(\d{1,2}):(\d{2})", raw)
    if m:
        h, mi = map(int, m.groups())
        yday = ref - timedelta(days=1)
        return yday.replace(hour=h, minute=mi, second=0, microsecond=0)

    m = re.match(r"(\d+)\s*秒前", raw)
    if m:
        return ref - timedelta(seconds=int(m.group(1)))
    m = re.match(r"(\d+)\s*分钟前", raw)
    if m:
        return ref - timedelta(minutes=int(m.group(1)))
    m = re.match(r"(\d+)\s*小时前", raw)
    if m:
        return ref - timedelta(hours=int(m.group(1)))
    if raw in ("刚刚", "刚才"):
        return ref
    return None


def fetch_feeds_page(
    *,
    page: int = 1,
    page_size: int = PAGE_SIZE,
    feed_type: int = 11,
    lastid: int = -1,
    show: int = 1,
    timeout: float = 25.0,
) -> dict[str, Any]:
    params = {
        "type": str(int(feed_type)),
        "pageSize": str(max(1, min(int(page_size), 50))),
        "lastid": str(int(lastid)),
        "show": str(int(show)),
        "page": str(max(1, int(page))),
    }
    r = _sess().get(FEEDS_URL, params=params, timeout=timeout)
    r.raise_for_status()
    r.encoding = r.apparent_encoding or "utf-8"
    html = r.text or ""
    return {"page": int(params["page"]), "pageSize": int(params["pageSize"]), "html": html}


def parse_feed_html(
    html: str,
    *,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """把 feeds HTML 解析为原始条目（含问/答/时间）。"""
    if not (html or "").strip():
        return []
    ref = now or datetime.now(_SH)
    soup = BeautifulSoup(html, "html.parser")
    out: list[dict[str, Any]] = []
    for it in soup.select(".m_feed_item"):
        iid = str(it.get("id") or "").replace("item-", "").strip()
        q_box = it.select_one(".m_qa_detail")
        a_box = it.select_one(".m_feed_detail.m_qa")
        code = ""
        name = ""
        q = ""
        q_time = None
        if q_box:
            link = q_box.select_one(".m_feed_txt a")
            link_txt = link.get_text(" ", strip=True) if link else ""
            m = _CODE_RE.search(link_txt)
            if m:
                name = m.group("name").strip()
                code = m.group("code")
            txt_el = q_box.select_one(".m_feed_txt")
            q = txt_el.get_text(" ", strip=True) if txt_el else ""
            if link_txt:
                q = q.replace(link_txt, "", 1).strip()
            q = re.sub(r"^[:：]\s*", "", q).strip()
            span = q_box.select_one(".m_feed_from span")
            if span:
                q_time = parse_feed_time(span.get_text(strip=True), now=ref)

        a = ""
        a_time = None
        if a_box:
            at = a_box.select_one(".m_feed_txt")
            if at:
                a = at.get_text(" ", strip=True)
            if not name:
                face = a_box.select_one(".m_feed_face p")
                if face:
                    name = face.get_text(strip=True)
            span = a_box.select_one(".m_feed_from span")
            if span:
                a_time = parse_feed_time(span.get_text(strip=True), now=ref)

        if not code or not q:
            continue
        out.append(
            {
                "feed_id": iid,
                "code": code6(code),
                "name": name or None,
                "q": q,
                "a": a or None,
                "q_time": q_time,
                "a_time": a_time,
            }
        )
    return out


def normalize_row(
    rec: dict[str, Any],
    *,
    sh_only: bool = True,
) -> dict[str, Any] | None:
    c = code6(str(rec.get("code") or ""))
    if not c:
        return None
    if sh_only and not is_sh_a_share(c):
        return None
    q = str(rec.get("q") or "").strip()
    if not q:
        return None
    q_time = rec.get("q_time")
    a_time = rec.get("a_time")
    if not isinstance(q_time, datetime):
        q_time = None
    if not isinstance(a_time, datetime):
        a_time = None
    if not q_time and not a_time:
        return None
    # 业务日：提问日优先；无提问日则用答复日
    trade_dt = q_time or a_time
    assert trade_dt is not None
    trade_date = trade_dt.strftime("%Y%m%d")
    a = str(rec.get("a") or "").strip() or None
    ask_time = q_time.strftime("%Y-%m-%d %H:%M:%S") if q_time else None
    answer_time = a_time.strftime("%Y-%m-%d %H:%M:%S") if (a and a_time) else None
    pub_time = answer_time or ask_time or trade_dt.strftime("%Y-%m-%d %H:%M:%S")
    fid = str(rec.get("feed_id") or "").strip()
    return {
        "id": f"sseinfo:{fid}" if fid else None,
        "market": "sh",
        "ts_code": ts_code_of(c),
        "name": str(rec.get("name") or "").strip() or None,
        "trade_date": trade_date,
        "pub_time": pub_time,
        "ask_time": ask_time,
        "answer_time": answer_time,
        "q": q,
        "a": a,
        "industry": None,
        "source": "sseinfo",
        "sseinfo_feed_id": fid or None,
        "q_date": q_time.date().isoformat() if q_time else None,
        "a_date": a_time.date().isoformat() if a_time else None,
    }


def _is_active_on(rec: dict[str, Any], day: date) -> bool:
    q_time = rec.get("q_time")
    a_time = rec.get("a_time")
    if isinstance(a_time, datetime) and a_time.date() == day:
        return True
    if isinstance(q_time, datetime) and q_time.date() == day:
        return True
    return False


def iter_today_feeds(
    *,
    day: date | None = None,
    page_size: int = PAGE_SIZE,
    max_pages: int = 80,
    page_delay: float = 0.2,
    sh_only: bool = True,
    on_page: Callable[..., None] | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """翻页采集指定日（默认今天）有活动的上证问答。"""
    target = day or datetime.now(_SH).date()
    now = datetime.now(_SH)
    all_rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    pages = 0

    for page in range(1, max(1, int(max_pages)) + 1):
        if cancel_check:
            cancel_check()
        batch = fetch_feeds_page(page=page, page_size=page_size)
        pages += 1
        raw_rows = parse_feed_html(batch.get("html") or "", now=now)
        page_active = 0
        page_kept = 0
        for rec in raw_rows:
            if not _is_active_on(rec, target):
                continue
            page_active += 1
            norm = normalize_row(rec, sh_only=sh_only)
            if not norm:
                continue
            key = str(norm.get("id") or "") or (
                f"{norm['ts_code']}|{norm['trade_date']}|{norm['q'][:80]}"
            )
            if key in seen:
                continue
            seen.add(key)
            all_rows.append(norm)
            page_kept += 1
        if on_page:
            on_page(
                page=page,
                got=len(raw_rows),
                active=page_active,
                kept=page_kept,
            )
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
        "fetched": len(all_rows),
    }
