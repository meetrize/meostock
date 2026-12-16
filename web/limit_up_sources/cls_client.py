"""财联社涨停驱动分析 up_down_analysis 拉取。"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from .config import get_source

_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_TTL_OK = 45.0
_TTL_ERR = 15.0
_TIMEOUT = 12.0

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Linux; Android 12; OnePlus PJA110) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
    ),
    "Accept": "application/json",
    "Referer": "https://www.cls.cn/",
}


def today_yyyymmdd() -> str:
    return datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y%m%d")


def _normalize_date(date: str | None) -> str:
    raw = (date or "").strip()
    digits = "".join(c for c in raw if c.isdigit())
    if len(digits) == 8:
        return digits
    return today_yyyymmdd()


def build_cls_url(date: str | None = None, *, url_template: str | None = None) -> str:
    day = _normalize_date(date)
    tpl = (url_template or get_source("cls")["url_template"]).strip()
    # 允许模板里用 {date}；也兼容用户写成固定 date= 后仍替换
    if "{date}" in tpl:
        url = tpl.replace("{date}", day)
    else:
        # 无占位时强制改写/追加 date=
        parsed = urllib.parse.urlparse(tpl)
        qs = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
        qs["date"] = day
        url = urllib.parse.urlunparse(
            parsed._replace(query=urllib.parse.urlencode(qs, doseq=True))
        )
    return url


def fetch_cls_up_down(date: str | None = None) -> dict[str, Any]:
    """返回规范化载荷：ok / source / date / upstream / data / continuous_limit_up / plate_stock。"""
    day = _normalize_date(date)
    src = get_source("cls")
    url = build_cls_url(day, url_template=str(src.get("url_template") or ""))
    cache_key = f"cls|{day}|{url}"
    now = time.time()
    cached = _CACHE.get(cache_key)
    if cached and cached[0] > now:
        return dict(cached[1])

    req = urllib.request.Request(url, headers=dict(_HEADERS), method="GET")
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            status = getattr(resp, "status", 200) or 200
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        if cached:
            out = dict(cached[1])
            out["stale"] = True
            out["warning"] = str(e)
            return out
        payload = {
            "ok": False,
            "source": "cls",
            "source_name": src.get("name") or "财联社",
            "date": day,
            "upstream": url,
            "error": str(e),
            "continuous_limit_up": [],
            "plate_stock": [],
        }
        _CACHE[cache_key] = (now + _TTL_ERR, payload)
        return payload

    try:
        body = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError as e:
        payload = {
            "ok": False,
            "source": "cls",
            "source_name": src.get("name") or "财联社",
            "date": day,
            "upstream": url,
            "error": f"invalid json: {e}",
            "http_status": status,
            "continuous_limit_up": [],
            "plate_stock": [],
        }
        _CACHE[cache_key] = (now + _TTL_ERR, payload)
        return payload

    data = body.get("data") if isinstance(body, dict) else None
    if not isinstance(data, dict):
        payload = {
            "ok": False,
            "source": "cls",
            "source_name": src.get("name") or "财联社",
            "date": day,
            "upstream": url,
            "error": "unexpected payload",
            "code": body.get("code") if isinstance(body, dict) else None,
            "msg": body.get("msg") if isinstance(body, dict) else None,
            "continuous_limit_up": [],
            "plate_stock": [],
        }
        _CACHE[cache_key] = (now + _TTL_ERR, payload)
        return payload

    plates = data.get("plate_stock") or []
    if not isinstance(plates, list):
        plates = []
    # 上游 continuous_limit_up 板高常与表格 up_num 不一致（如「6天4板」被标成 3 板），
    # 一律按 plate_stock.up_num 重算连板梯队。
    try:
        from zt_history.cls_map import build_continuous_ladder_from_plates

        continuous = build_continuous_ladder_from_plates(plates)
    except Exception:  # noqa: BLE001
        continuous = []

    payload = {
        "ok": True,
        "source": "cls",
        "source_name": src.get("name") or "财联社",
        "date": day,
        "upstream": url,
        "code": body.get("code"),
        "msg": body.get("msg") or "",
        "continuous_limit_up": continuous,
        "plate_stock": plates,
        "share": data.get("share"),
        "plate_count": len(plates),
        "stock_count": sum(
            len(p.get("stock_list") or [])
            for p in plates
            if isinstance(p, dict)
        ),
    }
    _CACHE[cache_key] = (now + _TTL_OK, payload)
    return payload
