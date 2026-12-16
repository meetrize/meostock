"""市场情绪 market_indicator/line。"""

from __future__ import annotations

import logging
import time
from typing import Any

from .client import flash_get

_log = logging.getLogger("xuangubao.indicator")

ALLOWED_INDICATOR_FIELDS = frozenset(
    {
        "rise_count",
        "fall_count",
        "limit_up_count",
        "limit_down_count",
        "limit_up_broken_count",
        "limit_up_broken_ratio",
        "market_temperature",
    }
)

_DEFAULT_FIELDS = (
    "rise_count,fall_count,limit_up_count,limit_down_count,"
    "limit_up_broken_count,limit_up_broken_ratio,market_temperature"
)

_CACHE: dict[str, tuple[float, Any]] = {}
_TTL = 30.0


def fetch_market_indicator(
    *,
    fields: str | None = None,
    date: str | None = None,
) -> dict[str, Any]:
    raw_fields = (fields or _DEFAULT_FIELDS).strip()
    parts = [p.strip() for p in raw_fields.split(",") if p.strip()]
    bad = [p for p in parts if p not in ALLOWED_INDICATOR_FIELDS]
    if bad:
        raise ValueError("bad fields: " + ",".join(bad))
    if not parts:
        parts = list(ALLOWED_INDICATOR_FIELDS)

    field_csv = ",".join(parts)
    cache_key = f"{field_csv}|{date or ''}"
    hit = _CACHE.get(cache_key)
    if hit and hit[0] > time.time():
        return hit[1]

    params: dict[str, Any] = {"fields": field_csv}
    if date:
        params["date"] = date

    try:
        payload = flash_get("/api/market_indicator/line", params, timeout=10.0)
    except Exception as e:  # noqa: BLE001
        from .gate import XgbDisabledError

        if isinstance(e, XgbDisabledError):
            raise
        _log.warning("market_indicator failed: %s", e)
        if hit:
            return hit[1]
        return {"fields": parts, "date": date, "points": []}

    data = payload.get("data") if isinstance(payload, dict) else None
    points: list[dict[str, Any]] = []
    if isinstance(data, list):
        for row in data:
            if isinstance(row, dict):
                points.append(row)

    out = {"fields": parts, "date": date, "points": points}
    _CACHE[cache_key] = (time.time() + _TTL, out)
    return out
