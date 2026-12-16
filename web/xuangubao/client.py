"""选股宝 HTTP 客户端与百分数规范化。"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any

FLASH_API = "https://flash-api.xuangubao.cn"
DEFAULT_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; mootdx-xgb/0.2)",
    "Accept": "application/json",
    "Referer": "https://xuangubao.cn/",
    "Origin": "https://xuangubao.cn",
}


def pct_to_percent(raw: Any) -> float | None:
    """选股宝小数涨跌幅 → 百分数；已是百分数则原样。"""
    try:
        v = float(raw)
    except (TypeError, ValueError):
        return None
    if abs(v) < 1.5:
        return v * 100.0
    return v


def http_get_json(
    url: str,
    *,
    timeout: float = 12.0,
    headers: dict[str, str] | None = None,
) -> Any:
    from .gate import ensure_enabled

    ensure_enabled()
    req = urllib.request.Request(
        url,
        headers={**DEFAULT_HEADERS, **(headers or {})},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    if not raw.strip():
        return None
    return json.loads(raw)


def flash_get(
    path: str,
    params: dict[str, Any] | None = None,
    *,
    timeout: float = 12.0,
) -> Any:
    import urllib.parse

    from .gate import ensure_enabled

    ensure_enabled()
    q = urllib.parse.urlencode({k: v for k, v in (params or {}).items() if v is not None})
    url = f"{FLASH_API}{path}"
    if q:
        url = f"{url}?{q}"
    return http_get_json(url, timeout=timeout)
