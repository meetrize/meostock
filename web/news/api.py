"""资讯反代：feedgen 标的时间线 + 财联社专栏（盘中宝等）。"""

from __future__ import annotations

import json
import logging
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/news", tags=["news"])
_log = logging.getLogger("news-proxy")

FEEDGEN_BASE_URL = os.environ.get("FEEDGEN_BASE_URL", "http://127.0.0.1:3000").rstrip("/")
FEEDGEN_SERVICE_TOKEN = os.environ.get("FEEDGEN_SERVICE_TOKEN", "").strip()
_TIMEOUT_SEC = float(os.environ.get("FEEDGEN_NEWS_TIMEOUT", "12") or 12)

# 财联社专栏 detail 默认；token/sign 可能过期，前端可改
DEFAULT_CLS_PANZHONGBAO_URL = (
    "https://i.cls.cn/featured/v2/column/detail"
    "?province_code=3201&mb=OnePlus-PJA110&os=android&ov=36&sv=8.8.6"
    "&app=cailianpress&net=&uid=5720331"
    "&sign=10c46458fa82ab33f39a07f21a43727a&type=20015&motif=0"
    "&token=8qxDQj0hpGsvz0Xs9csG17MP4R0qCEFJ5720331&channel=19"
)
DEFAULT_CLS_FENGKOU_YANBAO_URL = (
    "https://i.cls.cn/featured/v2/column/detail"
    "?province_code=3201&mb=OnePlus-PJA110&os=android&ov=36&sv=8.8.6"
    "&app=cailianpress&net=&uid=5720331"
    "&sign=8e4e41127002b5f03a2ec3a31c9d00ec&type=20021&motif=0"
    "&token=8qxDQj0hpGsvz0Xs9csG17MP4R0qCEFJ5720331&channel=19"
)
_CLS_ALLOWED_HOSTS = frozenset({"i.cls.cn", "api3.cls.cn", "www.cls.cn", "x-quote.cls.cn"})
_CLS_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CLS_TTL = 45.0
_CLS_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Linux; Android 12; OnePlus PJA110) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
    ),
    "Accept": "application/json",
    "Referer": "https://www.cls.cn/",
}


def _proxy_get(path: str, params: dict[str, str]) -> tuple[int, dict[str, Any]]:
    qs = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None and v != ""})
    url = f"{FEEDGEN_BASE_URL}{path}"
    if qs:
        url = f"{url}?{qs}"

    headers = {"Accept": "application/json"}
    if FEEDGEN_SERVICE_TOKEN:
        headers["Authorization"] = f"Bearer {FEEDGEN_SERVICE_TOKEN}"
        headers["X-Service-Token"] = FEEDGEN_SERVICE_TOKEN

    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT_SEC) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            data = json.loads(body) if body else {}
            return int(resp.status), data if isinstance(data, dict) else {"ok": True, "raw": data}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace") if e.fp else ""
        try:
            payload = json.loads(raw) if raw else {"error": e.reason}
        except json.JSONDecodeError:
            payload = {"error": raw or str(e.reason)}
        return int(e.code), payload if isinstance(payload, dict) else {"error": str(payload)}
    except Exception as e:  # noqa: BLE001
        _log.warning("feedgen proxy failed: %s", e)
        return 502, {"error": f"feedgen 不可达: {e}", "feedgen_base": FEEDGEN_BASE_URL}


@router.get("/by-symbol")
def news_by_symbol(
    symbol: str = Query(..., description="meostock klineSymbol / feedgen chart_symbol"),
    cursor: str | None = Query(None),
    limit: int = Query(20, ge=1, le=50),
    from_: str | None = Query(None, alias="from"),
    to: str | None = Query(None),
) -> JSONResponse:
    """同源反代：dashboard 资讯时间线用。"""
    sym = (symbol or "").strip()
    if not sym:
        return JSONResponse({"error": "缺少 symbol"}, status_code=400)

    if not FEEDGEN_SERVICE_TOKEN:
        return JSONResponse(
            {
                "error": "未配置 FEEDGEN_SERVICE_TOKEN，无法拉取资讯",
                "hint": "在 meostock 与 feedgen 两端设置相同的 FEEDGEN_SERVICE_TOKEN",
            },
            status_code=503,
        )

    status, data = _proxy_get(
        "/api/finance/articles-by-instrument",
        {
            "chart_symbol": sym,
            "cursor": cursor or "",
            "limit": str(limit),
            "from": from_ or "",
            "to": to or "",
        },
    )
    if status >= 400:
        return JSONResponse(data if isinstance(data, dict) else {"error": "upstream error"}, status_code=status)
    return JSONResponse(data)


def _validate_cls_url(url: str) -> str:
    raw = (url or "").strip()
    if not raw:
        raise ValueError("缺少 url")
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("url 须为 http(s)")
    host = (parsed.hostname or "").lower()
    if host not in _CLS_ALLOWED_HOSTS:
        raise ValueError(f"仅允许代理域名: {', '.join(sorted(_CLS_ALLOWED_HOSTS))}")
    return raw


def _fetch_cls_column(url: str) -> dict[str, Any]:
    safe = _validate_cls_url(url)
    now = time.time()
    cached = _CLS_CACHE.get(safe)
    if cached and cached[0] > now:
        return dict(cached[1])

    req = urllib.request.Request(safe, headers=dict(_CLS_HEADERS), method="GET")
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT_SEC) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            status = getattr(resp, "status", 200) or 200
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        if cached:
            out = dict(cached[1])
            out["stale"] = True
            out["warning"] = str(e)
            return out
        return {
            "ok": False,
            "source": "cls",
            "upstream": safe,
            "error": str(e),
            "articles": [],
        }

    try:
        body = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError as e:
        return {
            "ok": False,
            "source": "cls",
            "upstream": safe,
            "error": f"invalid json: {e}",
            "http_status": status,
            "articles": [],
        }

    if not isinstance(body, dict):
        return {
            "ok": False,
            "source": "cls",
            "upstream": safe,
            "error": "unexpected payload",
            "articles": [],
        }

    data = body.get("data") if isinstance(body.get("data"), dict) else {}
    errno = body.get("errno")
    if errno not in (0, "0", None) and not data:
        return {
            "ok": False,
            "source": "cls",
            "upstream": safe,
            "error": f"upstream errno={errno}",
            "errno": errno,
            "articles": [],
        }

    articles = data.get("subscribed_list") if isinstance(data.get("subscribed_list"), list) else []
    free_top = data.get("free_top") if isinstance(data.get("free_top"), list) else []
    payload = {
        "ok": True,
        "source": "cls",
        "upstream": safe,
        "errno": errno,
        "column": {
            "id": data.get("id"),
            "title": data.get("title") or data.get("short_title") or "",
            "brief": data.get("brief") or data.get("slogan") or "",
            "share_url": data.get("share_url") or "",
            "img": data.get("img") or data.get("cover_img") or "",
        },
        "articles": articles,
        "free_top": free_top,
        "fetched_at": int(now),
    }
    _CLS_CACHE[safe] = (now + _CLS_TTL, payload)
    return payload


@router.get("/cls-column")
def news_cls_column(
    url: str | None = Query(
        None,
        description="财联社专栏 detail 完整 URL；缺省为盘中宝默认地址",
    ),
) -> JSONResponse:
    """代理财联社 featured column/detail（盘中宝等资讯面板）。"""
    target = (url or "").strip() or DEFAULT_CLS_PANZHONGBAO_URL
    try:
        payload = _fetch_cls_column(target)
    except ValueError as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)
    except Exception as e:  # noqa: BLE001
        _log.warning("cls-column failed: %s", e)
        return JSONResponse({"ok": False, "error": str(e)}, status_code=502)
    status = 200 if payload.get("ok") else 502
    return JSONResponse(payload, status_code=status)


class ClsColumnBody(BaseModel):
    url: str | None = Field(None, description="上游完整 URL；缺省盘中宝")


@router.post("/cls-column")
def news_cls_column_post(body: ClsColumnBody) -> JSONResponse:
    """POST 传 URL，避免超长 query。"""
    target = (body.url or "").strip() or DEFAULT_CLS_PANZHONGBAO_URL
    try:
        payload = _fetch_cls_column(target)
    except ValueError as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)}, status_code=502)
    status = 200 if payload.get("ok") else 502
    return JSONResponse(payload, status_code=status)


@router.get("/cls-column/defaults")
def news_cls_column_defaults() -> JSONResponse:
    """默认资讯面板源列表。"""
    return JSONResponse(
        {
            "ok": True,
            "panels": [
                {
                    "id": "panzhongbao",
                    "title": "盘中宝",
                    "url": DEFAULT_CLS_PANZHONGBAO_URL,
                    "note": "财联社专栏 type=20015；token/sign 失效时可在面板设置中替换 URL",
                },
                {
                    "id": "fengkouyanbao",
                    "title": "风口研报",
                    "url": DEFAULT_CLS_FENGKOU_YANBAO_URL,
                    "note": "财联社专栏 type=20021；token/sign 失效时可在面板设置中替换 URL",
                },
            ],
        }
    )
