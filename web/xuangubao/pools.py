"""股池 pool/detail 白名单与短缓存。

注意：上游对未知 `pool_name` 也会 HTTP 200 并返回与 `limit_up` 相同集合，
因此白名单只保留已用集合哈希验证过的真实池；「连板」为本站派生视图。
"""

from __future__ import annotations

import logging
import time
from typing import Any

from .client import flash_get, http_get_json

_log = logging.getLogger("xuangubao.pools")


def _fetch_pool_payload(
    upstream_key: str,
    *,
    date: str | None = None,
    timeout: float = 8.0,
) -> Any:
    """优先使用可配置 URL 模板（limit_up_sources），否则回退默认 flash-api。"""
    try:
        from limit_up_sources.config import get_source

        src = get_source("xuangubao")
        tpl = str(src.get("url_template") or "").strip()
    except Exception:  # noqa: BLE001
        tpl = ""

    if tpl and "{pool_name}" in tpl:
        url = tpl.replace("{pool_name}", upstream_key)
        if "{date}" in url:
            url = url.replace("{date}", date or "")
        elif date:
            sep = "&" if "?" in url else "?"
            url = f"{url}{sep}date={date}"
        # 去掉空 date=
        if "date=" in url and (not date):
            import urllib.parse

            parsed = urllib.parse.urlparse(url)
            qs = [
                (k, v)
                for k, v in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
                if not (k == "date" and not v)
            ]
            url = urllib.parse.urlunparse(
                parsed._replace(query=urllib.parse.urlencode(qs, doseq=True))
            )
        return http_get_json(url, timeout=timeout)

    params: dict[str, Any] = {"pool_name": upstream_key}
    if date:
        params["date"] = date
    return flash_get("/api/pool/detail", params, timeout=timeout)

# 上游真实可用（成分集合与 limit_up 可区分）
UPSTREAM_POOL_NAMES = frozenset(
    {
        "limit_up",
        "limit_down",
        "yesterday_limit_up",
        "limit_up_broken",
        "new_stock",
        # 与 limit_up 集合相同，保留兼容旧调用，产品入口已隐藏
        "stock_chance",
    }
)

# 本站派生：不直打上游同名（上游 continuous_limit_up ≡ limit_up）
DERIVED_POOL_NAMES = frozenset({"continuous_limit_up"})

POOL_NAMES = UPSTREAM_POOL_NAMES | DERIVED_POOL_NAMES

POOL_NOTES: dict[str, str] = {
    "continuous_limit_up": "本站派生：涨停池中 limit_up_days≥2（上游无独立连板池）",
    "new_stock": "选股宝 new_stock 池",
    "limit_up_broken": "选股宝炸板池",
}

_CACHE: dict[str, tuple[float, list[Any]]] = {}
_TTL_OK = 45.0
_TTL_EMPTY = 20.0
_TIMEOUT = 8.0


def _filter_continuous(items: list[Any]) -> list[Any]:
    out: list[Any] = []
    for it in items:
        if not isinstance(it, dict):
            continue
        try:
            days = int(it.get("limit_up_days") or 0)
        except (TypeError, ValueError):
            days = 0
        if days >= 2:
            out.append(it)
    out.sort(
        key=lambda x: (
            -int(x.get("limit_up_days") or 0)
            if isinstance(x, dict)
            else 0
        )
    )
    return out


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

    upstream_key = "limit_up" if key in DERIVED_POOL_NAMES else key

    try:
        payload = _fetch_pool_payload(upstream_key, date=date, timeout=_TIMEOUT)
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
        if key == "continuous_limit_up":
            out = _filter_continuous(out)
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
