"""盘中异动 surge_stock/plates|stocks。"""

from __future__ import annotations

import logging
import re
import time
from typing import Any

from .client import flash_get, pct_to_percent

_log = logging.getLogger("xuangubao.surge")

_CACHE: dict[str, tuple[float, Any]] = {}
_TTL = 30.0
_TIMEOUT = 10.0


def _cache_get(key: str) -> Any | None:
    hit = _CACHE.get(key)
    if hit and hit[0] > time.time():
        return hit[1]
    return None


def _cache_set(key: str, value: Any) -> None:
    _CACHE[key] = (time.time() + _TTL, value)


def fetch_surge_plates() -> dict[str, Any]:
    cached = _cache_get("plates")
    if cached is not None:
        return cached

    try:
        payload = flash_get("/api/surge_stock/plates", timeout=_TIMEOUT)
    except Exception as e:  # noqa: BLE001
        _log.warning("surge plates failed: %s", e)
        if cached is not None:
            return cached
        return {"items": [], "timestamp": None, "manual_updated_at": None}

    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        out = {"items": [], "timestamp": None, "manual_updated_at": None}
        _cache_set("plates", out)
        return out

    items_out: list[dict[str, Any]] = []
    for it in data.get("items") or []:
        if not isinstance(it, dict):
            continue
        pid = it.get("id")
        items_out.append(
            {
                "id": str(pid) if pid is not None else "",
                "name": str(it.get("name") or "").strip(),
                "description": str(it.get("description") or "").strip(),
            }
        )
    out = {
        "items": items_out,
        "timestamp": data.get("timestamp"),
        "manual_updated_at": data.get("manual_updated_at"),
    }
    _cache_set("plates", out)
    return out


def _code_of_symbol(sym: str) -> str:
    m = re.match(r"^(\d{6})\.", (sym or "").strip().upper())
    return m.group(1) if m else re.sub(r"\D", "", sym or "")[:6]


def fetch_surge_stocks(*, normal: bool = True) -> dict[str, Any]:
    cache_key = f"stocks|normal={1 if normal else 0}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    params = {"normal": "true"} if normal else None
    try:
        payload = flash_get("/api/surge_stock/stocks", params, timeout=_TIMEOUT)
    except Exception as e:  # noqa: BLE001
        _log.warning("surge stocks failed: %s", e)
        if cached is not None:
            return cached
        return {"fields": [], "items": [], "total": 0}

    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        out = {"fields": [], "items": [], "total": 0}
        _cache_set(cache_key, out)
        return out

    fields = data.get("fields") if isinstance(data.get("fields"), list) else []
    rows = data.get("items")
    items_out: list[dict[str, Any]] = []
    if isinstance(rows, list):
        for row in rows:
            if not isinstance(row, list):
                continue
            mapped: dict[str, Any] = {}
            for i, key in enumerate(fields):
                if i >= len(row):
                    break
                k = str(key or "").strip()
                if not k or k.startswith("-"):
                    continue
                mapped[k] = row[i]
            sym = str(mapped.get("code") or "").strip()
            chg = pct_to_percent(mapped.get("px_change_rate"))
            plates = mapped.get("plates")
            plate_list: list[dict[str, Any]] = []
            if isinstance(plates, list):
                for p in plates:
                    if not isinstance(p, dict):
                        continue
                    plate_list.append(
                        {
                            "id": str(p.get("id") or ""),
                            "name": str(p.get("name") or "").strip(),
                            "hot_spot": p.get("hot_spot"),
                        }
                    )
            items_out.append(
                {
                    "symbol": sym,
                    "code": _code_of_symbol(sym),
                    "name": str(mapped.get("prod_name") or "").strip() or None,
                    "price": mapped.get("cur_price"),
                    "changePercent": chg,
                    "circulationValue": mapped.get("circulation_value"),
                    "description": str(mapped.get("description") or "").strip() or None,
                    "enterTime": mapped.get("enter_time"),
                    "upLimit": bool(mapped.get("up_limit")),
                    "plates": plate_list,
                    "timeOnMarket": mapped.get("time_on_market"),
                    "turnoverRatio": mapped.get("turnover_ratio"),
                    "mDaysNBoards": mapped.get("m_days_n_boards") or None,
                    "reportId": mapped.get("report_id"),
                    "reportTitle": mapped.get("report_title") or None,
                    "reportType": mapped.get("report_type"),
                    "reportUrl": mapped.get("report_url") or None,
                }
            )

    out = {"fields": fields, "items": items_out, "total": len(items_out)}
    _cache_set(cache_key, out)
    return out
