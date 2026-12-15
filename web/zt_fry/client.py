"""代理 55188 题材前瞻 JSON：sec.php?action=fry_themes|fry_stocks。"""

from __future__ import annotations

import concurrent.futures
import json
import logging
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

_log = logging.getLogger("zt-fry")

_BASE = "https://www.55188.com/sec.php"
_TIMEOUT = 15.0
_TTL_OK = 45.0
_TTL_ERR = 12.0
_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
    ),
    "Accept": "application/json,text/javascript,*/*;q=0.01",
    "Accept-Language": "zh-CN,zh-Hans;q=0.9,en;q=0.8",
    "Referer": "https://www.55188.com/sec.php",
    "X-Requested-With": "XMLHttpRequest",
}


def _cache_get(key: str) -> dict[str, Any] | None:
    row = _CACHE.get(key)
    if not row:
        return None
    exp, payload = row
    if exp > time.time():
        return dict(payload)
    return None


def _cache_set(key: str, payload: dict[str, Any], *, ok: bool) -> None:
    ttl = _TTL_OK if ok else _TTL_ERR
    _CACHE[key] = (time.time() + ttl, dict(payload))


def _http_get_json(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers=dict(_HEADERS), method="GET")
    with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("upstream not object")
    return data


def fetch_fry_themes(*, days: int = 3) -> dict[str, Any]:
    """拉取题材列表（按交易日分组）。"""
    days_n = max(1, min(int(days or 3), 10))
    cache_key = f"themes|{days_n}"
    hit = _cache_get(cache_key)
    if hit is not None:
        return hit

    qs = urllib.parse.urlencode({"action": "fry_themes", "days": str(days_n)})
    url = f"{_BASE}?{qs}"
    try:
        upstream = _http_get_json(url)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError) as e:
        stale = _CACHE.get(cache_key)
        if stale:
            out = dict(stale[1])
            out["stale"] = True
            out["warning"] = str(e)
            return out
        out = {
            "ok": False,
            "source": "55188",
            "upstream": url,
            "error": str(e),
            "days": [],
        }
        _cache_set(cache_key, out, ok=False)
        return out

    status = str(upstream.get("status") or "")
    payload = upstream.get("payload") if isinstance(upstream.get("payload"), dict) else {}
    day_rows = payload.get("days") if isinstance(payload.get("days"), list) else []
    out = {
        "ok": status == "ok",
        "source": "55188",
        "upstream": url,
        "schema_version": upstream.get("schema_version"),
        "checked_at": upstream.get("checked_at"),
        "stale": bool(upstream.get("stale")),
        "reason": upstream.get("reason") or "",
        "days": day_rows,
        "error": "" if status == "ok" else (upstream.get("reason") or status or "unavailable"),
    }
    _cache_set(cache_key, out, ok=bool(out["ok"]))
    return out


def fetch_fry_stocks(*, code: str) -> dict[str, Any]:
    """拉取单题材完整成分股。"""
    theme_code = (code or "").strip()
    if not theme_code:
        return {"ok": False, "source": "55188", "error": "缺少 code", "stocks": []}

    cache_key = f"stocks|{theme_code}"
    hit = _cache_get(cache_key)
    if hit is not None:
        return hit

    qs = urllib.parse.urlencode({"action": "fry_stocks", "code": theme_code})
    url = f"{_BASE}?{qs}"
    try:
        upstream = _http_get_json(url)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError) as e:
        stale = _CACHE.get(cache_key)
        if stale:
            out = dict(stale[1])
            out["stale"] = True
            out["warning"] = str(e)
            return out
        out = {
            "ok": False,
            "source": "55188",
            "code": theme_code,
            "upstream": url,
            "error": str(e),
            "stocks": [],
        }
        _cache_set(cache_key, out, ok=False)
        return out

    status = str(upstream.get("status") or "")
    payload = upstream.get("payload") if isinstance(upstream.get("payload"), dict) else {}
    stocks = payload.get("stocks") if isinstance(payload.get("stocks"), list) else []
    out = {
        "ok": status == "ok",
        "source": "55188",
        "code": theme_code,
        "upstream": url,
        "schema_version": upstream.get("schema_version"),
        "checked_at": upstream.get("checked_at"),
        "stale": bool(upstream.get("stale")),
        "reason": upstream.get("reason") or "",
        "stats": {
            "up_count": payload.get("up_count"),
            "down_count": payload.get("down_count"),
            "flat_count": payload.get("flat_count"),
            "change_pct": payload.get("change_pct"),
            "limit_up_count": payload.get("limit_up_count"),
            "main_net": payload.get("main_net"),
        },
        "stocks": stocks,
        "error": "" if status == "ok" else (upstream.get("reason") or status or "unavailable"),
    }
    _cache_set(cache_key, out, ok=bool(out["ok"]))
    return out


def fetch_fry_board(*, days: int = 3, date: str | None = None) -> dict[str, Any]:
    """题材列表 + 选定交易日各题材完整成分股（并行）。"""
    themes = fetch_fry_themes(days=days)
    if not themes.get("ok"):
        return {
            **themes,
            "date": date or "",
            "themes": [],
            "dates": [],
        }

    day_rows = themes.get("days") if isinstance(themes.get("days"), list) else []
    dates = [str(d.get("date") or "") for d in day_rows if isinstance(d, dict) and d.get("date")]
    want = (date or "").strip()
    if not want and dates:
        want = dates[0]
    picked = None
    for d in day_rows:
        if isinstance(d, dict) and str(d.get("date") or "") == want:
            picked = d
            break
    if picked is None and day_rows and isinstance(day_rows[0], dict):
        picked = day_rows[0]
        want = str(picked.get("date") or "")

    items = []
    if isinstance(picked, dict) and isinstance(picked.get("items"), list):
        items = [x for x in picked["items"] if isinstance(x, dict)]

    codes = [str(it.get("code") or "").strip() for it in items]
    codes = [c for c in codes if c]
    stock_map: dict[str, dict[str, Any]] = {}

    def _one(code: str) -> tuple[str, dict[str, Any]]:
        return code, fetch_fry_stocks(code=code)

    if codes:
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(codes))) as pool:
            for code, row in pool.map(_one, codes):
                stock_map[code] = row

    themes_out: list[dict[str, Any]] = []
    for it in items:
        code = str(it.get("code") or "").strip()
        stock_row = stock_map.get(code) or {}
        full_stocks = stock_row.get("stocks") if stock_row.get("ok") else None
        preview = it.get("stocks") if isinstance(it.get("stocks"), list) else []
        themes_out.append(
            {
                "code": code,
                "name": it.get("name") or "",
                "rank": it.get("rank"),
                "title": it.get("title") or "",
                "summary": it.get("summary") or "",
                "change_pct": it.get("change_pct"),
                "cumulative_change_pct": it.get("cumulative_change_pct"),
                "limit_up_count": it.get("limit_up_count"),
                "is_hot": bool(it.get("is_hot")),
                "is_new": bool(it.get("is_new")),
                "preview_stocks": preview,
                "stocks": full_stocks if isinstance(full_stocks, list) else preview,
                "stock_stats": stock_row.get("stats") if stock_row.get("ok") else None,
                "stocks_ok": bool(stock_row.get("ok")),
                "stocks_error": stock_row.get("error") or "",
            }
        )

    return {
        "ok": True,
        "source": "55188",
        "upstream": themes.get("upstream"),
        "checked_at": themes.get("checked_at"),
        "stale": bool(themes.get("stale")),
        "date": want,
        "dates": dates,
        "theme_count": len(themes_out),
        "themes": themes_out,
        "error": "",
    }
