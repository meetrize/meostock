"""金十「美联储利率预测」长图数据（CME FedWatch 口径转载）。

源：https://mp-api.jin10.com/api/long-pictures/details?id=68546
"""

from __future__ import annotations

import re
import time
from datetime import datetime
from typing import Any

import httpx

_JIN10_URL = "https://mp-api.jin10.com/api/long-pictures/details"
_DEFAULT_ID = 68546
_HEADERS = {
    "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "accept": "application/json",
    "x-app-id": "fiXF2nOnDycGutVA",
    "x-version": "1.0",
    "referer": "https://www.jin10.com/",
    "origin": "https://www.jin10.com",
}

_cache: dict[str, Any] = {"ts": 0.0, "payload": None}
_CACHE_TTL = 300.0


def _parse_pct(raw: Any) -> float | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s in ("-", "—"):
        return None
    s = s.replace("%", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def _norm_date_label(label: str) -> str:
    """2026.12.9 -> 2026-12-09"""
    s = (label or "").strip().replace("/", ".").replace("-", ".")
    m = re.match(r"^(\d{4})\.(\d{1,2})\.(\d{1,3})$", s)
    if not m:
        return label
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    # 偶发写成 2026.12.09 或 9
    if d > 31:
        d = int(str(d)[:2]) if d >= 100 else d
    try:
        return datetime(y, mo, d).strftime("%Y-%m-%d")
    except ValueError:
        return label


def _parse_rows(rows: list[list[Any]]) -> list[dict[str, Any]]:
    if not rows or len(rows) < 2:
        return []
    header = rows[0]
    meetings: list[dict[str, Any]] = []
    for col in range(1, len(header)):
        date_label = str(header[col] or "").strip()
        if not date_label:
            continue
        buckets: list[dict[str, Any]] = []
        for row in rows[1:]:
            if col >= len(row):
                continue
            name = str(row[0] or "").strip()
            pct = _parse_pct(row[col] if col < len(row) else None)
            if pct is None:
                continue
            buckets.append(
                {
                    "label": name,
                    "probability": pct,
                    "probability_pct": pct,
                }
            )
        meetings.append(
            {
                "date_label": date_label,
                "date": _norm_date_label(date_label),
                "buckets": buckets,
            }
        )
    # 最近会议：按日期升序取第一个（表头通常已按时间排序）
    meetings.sort(key=lambda m: m.get("date") or m.get("date_label") or "")
    return meetings


def fetch_fed_rate_forecast(*, picture_id: int = _DEFAULT_ID, force: bool = False) -> dict[str, Any]:
    now = time.time()
    cache_key = str(picture_id)
    if (
        not force
        and _cache.get("key") == cache_key
        and _cache.get("payload")
        and now - float(_cache.get("ts") or 0) < _CACHE_TTL
    ):
        return dict(_cache["payload"])

    url = f"{_JIN10_URL}?id={int(picture_id)}"
    try:
        with httpx.Client(timeout=20.0, follow_redirects=True) as client:
            resp = client.get(url, headers=_HEADERS)
            resp.raise_for_status()
            body = resp.json()
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": False,
            "error": str(exc),
            "source": url,
            "provider": "jin10",
        }

    if not isinstance(body, dict) or body.get("status") not in (200, "200", None):
        # 有的成功响应只有 data
        if not (isinstance(body, dict) and body.get("data")):
            return {
                "ok": False,
                "error": f"unexpected status: {body.get('status') if isinstance(body, dict) else type(body)}",
                "source": url,
                "provider": "jin10",
                "raw_keys": list(body.keys()) if isinstance(body, dict) else [],
            }

    root = body.get("data") if isinstance(body, dict) else None
    if not isinstance(root, dict):
        return {"ok": False, "error": "missing data", "source": url, "provider": "jin10"}

    payload_data = root.get("data") if isinstance(root.get("data"), dict) else {}
    json_block = payload_data.get("json") if isinstance(payload_data, dict) else {}
    rows = (json_block or {}).get("rows") if isinstance(json_block, dict) else None
    meetings = _parse_rows(rows if isinstance(rows, list) else [])

    nearest = meetings[0] if meetings else None
    out = {
        "ok": True,
        "provider": "jin10",
        "category": root.get("category_name") or root.get("category") or "美联储利率预测",
        "picture_id": root.get("id") or picture_id,
        "as_of": root.get("time"),
        "source": url,
        "pic": payload_data.get("pic") if isinstance(payload_data, dict) else None,
        "meetings": meetings,
        "nearest": nearest,
        "disclaimer": "概率来自金十转载的 CME「美联储观察」口径，不构成投资建议。",
    }
    _cache["ts"] = now
    _cache["key"] = cache_key
    _cache["payload"] = out
    return dict(out)
