"""股池 pool/detail 白名单与短缓存。"""

from __future__ import annotations

import logging
import time
from typing import Any

from .client import flash_get

_log = logging.getLogger("xuangubao.pools")

# 产品化白名单：禁止透传任意 pool_name（上游对未知名也可能返回列表）
POOL_NAMES = frozenset(
    {
        "limit_up",
        "limit_down",
        "yesterday_limit_up",
        "stock_chance",
        "limit_up_broken",
        "continuous_limit_up",
        "almost_limit_up",
        "almost_limit_down",
        "near_amount_inflow",
        "near_amount_outflow",
        "new_stock",
    }
)

_CACHE: dict[str, tuple[float, list[Any]]] = {}
_TTL_OK = 45.0
_TTL_EMPTY = 20.0
_TIMEOUT = 8.0


def fetch_pool_items(
    pool_name: str,
    *,
    date: str | None = None,
) -> list[Any]:
    key = (pool_name or "").strip().lower()
    if key not in POOL_NAMES:
        raise ValueError(f"bad pool_name: {pool_name}")

    cache_key = f"{key}|{date or ''}"
    now = time.time()
    cached = _CACHE.get(cache_key)
    if cached and cached[0] > now:
        return list(cached[1])

    params: dict[str, Any] = {"pool_name": key}
    if date:
        params["date"] = date

    try:
        payload = flash_get("/api/pool/detail", params, timeout=_TIMEOUT)
    except Exception as e:  # noqa: BLE001
        _log.warning("pool fetch failed %s: %s", cache_key, e)
        if cached:
            return list(cached[1])
        _CACHE[cache_key] = (now + _TTL_EMPTY, [])
        return []

    if not isinstance(payload, dict):
        raise ValueError(f"unexpected upstream payload for {key}")

    items = payload.get("data")
    if isinstance(items, list):
        out = list(items)
        _CACHE[cache_key] = (now + _TTL_OK, out)
        return out

    code = payload.get("code")
    msg = str(payload.get("message") or payload.get("msg") or "").strip()
    if code in (50000, "50000") or "timed out" in msg.lower() or items in ({}, None):
        if cached:
            return list(cached[1])
        _CACHE[cache_key] = (now + _TTL_EMPTY, [])
        return []

    raise ValueError(f"unexpected upstream payload for {key}" + (f": {msg}" if msg else ""))
