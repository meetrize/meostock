"""上市公司资料 API：东财公司全称 + 风鸟实际控制人。"""

from __future__ import annotations

import json
import logging
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

router = APIRouter(prefix="/api/company", tags=["company"])
_log = logging.getLogger("company-api")

SPIDER_RELAY_BASE_URL = os.environ.get("SPIDER_RELAY_BASE_URL", "http://127.0.0.1:8790").rstrip("/")
SPIDER_RELAY_TIMEOUT = float(os.environ.get("SPIDER_RELAY_TIMEOUT", "20") or 20)
_BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)

# 简单进程内缓存：全称长 TTL；风鸟结果短 TTL（上游也有 cached）
_NAME_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CTRL_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_BASIC_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_BID_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_NAME_TTL = 24 * 3600
_CTRL_TTL = 6 * 3600
_BASIC_TTL = 6 * 3600
_BID_TTL = 30 * 60


def _em_code(symbol: str) -> str | None:
    """sz000158 / 000158.SZ / 000158 → SZ000158。"""
    raw = (symbol or "").strip()
    if not raw:
        return None
    up = raw.upper()
    m = re.fullmatch(r"(SH|SZ|BJ)(\d{6})", up)
    if m:
        return f"{m.group(1)}{m.group(2)}"
    m = re.fullmatch(r"(\d{6})\.(SS|SZ|BJ)", up)
    if m:
        exch = "SH" if m.group(2) == "SS" else m.group(2)
        return f"{exch}{m.group(1)}"
    low = raw.lower()
    if low.startswith(("sh", "sz", "bj")) and len(low) >= 8:
        digits = re.sub(r"\D", "", low[2:])
        if len(digits) == 6:
            return f"{low[:2].upper()}{digits}"
    digits = re.sub(r"\D", "", raw)
    if len(digits) != 6:
        return None
    # 裸码粗分：6 开头沪市，其余深市（北交所需前缀）
    if digits.startswith(("5", "6", "9")):
        return f"SH{digits}"
    return f"SZ{digits}"


def _http_json(
    url: str,
    *,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    timeout: float = 15.0,
    headers: dict[str, str] | None = None,
) -> tuple[int, Any]:
    data = None
    req_headers = {
        "User-Agent": _BROWSER_UA,
        "Accept": "application/json,text/plain,*/*",
    }
    if headers:
        req_headers.update(headers)
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            payload = json.loads(raw) if raw.strip() else {}
            return int(resp.status), payload
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace") if e.fp else ""
        try:
            payload = json.loads(raw) if raw.strip() else {"error": e.reason}
        except json.JSONDecodeError:
            payload = {"error": raw or str(e.reason)}
        return int(e.code), payload
    except Exception as e:  # noqa: BLE001
        return 502, {"error": str(e)}


def fetch_listed_company_profile(symbol: str) -> dict[str, Any]:
    """东财 F10 公司概况：全称 gsmc 等。"""
    em = _em_code(symbol)
    if not em:
        return {"ok": False, "error": "无效代码", "error_code": "bad_symbol"}

    now = time.time()
    hit = _NAME_CACHE.get(em)
    if hit and hit[0] > now:
        return {**hit[1], "cached": True}

    url = (
        "https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/"
        f"CompanySurveyAjax?code={urllib.parse.quote(em)}"
    )
    status, data = _http_json(
        url,
        timeout=12.0,
        headers={"Referer": "https://emweb.securities.eastmoney.com/"},
    )
    if status >= 400 or not isinstance(data, dict):
        return {
            "ok": False,
            "error": (data.get("error") if isinstance(data, dict) else None)
            or f"东财公司概况失败 HTTP {status}",
            "em_code": em,
        }

    jbzl = data.get("jbzl") if isinstance(data.get("jbzl"), dict) else {}
    company_name = str(jbzl.get("gsmc") or "").strip()
    short_name = str(jbzl.get("agjc") or "").strip()
    if not company_name:
        return {
            "ok": False,
            "error": "未解析到企业全称",
            "em_code": em,
            "raw_keys": list(data.keys())[:12],
        }

    out = {
        "ok": True,
        "em_code": em,
        "company_name": company_name,
        "short_name": short_name,
        "legal_person": str(jbzl.get("frdb") or "").strip() or None,
        "chairman": str(jbzl.get("dsz") or "").strip() or None,
        "industry": str(jbzl.get("sshy") or "").strip() or None,
        "website": str(jbzl.get("gswz") or "").strip() or None,
        "cached": False,
    }
    _NAME_CACHE[em] = (now + _NAME_TTL, {**out, "cached": True})
    return out


def fetch_actual_controllers(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
) -> dict[str, Any]:
    """按企业全称（或先由代码解析全称）查风鸟实际控制人。"""
    profile: dict[str, Any] | None = None
    name = (company_name or "").strip()
    if not name and symbol:
        profile = fetch_listed_company_profile(symbol)
        if not profile.get("ok"):
            return {
                "ok": False,
                "error": profile.get("error") or "无法解析企业全称",
                "symbol": symbol,
                "profile": profile,
            }
        name = str(profile.get("company_name") or "").strip()

    if len(name) < 2:
        return {
            "ok": False,
            "error": "缺少 company_name 或有效 symbol",
            "error_code": "bad_request",
        }

    cache_key = name
    now = time.time()
    hit = _CTRL_CACHE.get(cache_key)
    if hit and hit[0] > now:
        cached = {**hit[1], "cached": True}
        if profile:
            cached["profile"] = {
                "company_name": profile.get("company_name"),
                "short_name": profile.get("short_name"),
                "em_code": profile.get("em_code"),
            }
        return cached

    url = f"{SPIDER_RELAY_BASE_URL}/api/v1/riskbird/actual-controllers"
    status, data = _http_json(
        url,
        method="POST",
        body={"company_name": name},
        timeout=SPIDER_RELAY_TIMEOUT,
    )
    if status >= 400 or not isinstance(data, dict):
        err = (
            data.get("error")
            or data.get("detail")
            or f"风鸟实控人查询失败 HTTP {status}"
        )
        if isinstance(err, list):
            err = json.dumps(err, ensure_ascii=False)
        return {
            "ok": False,
            "error": str(err),
            "company_name": name,
            "spider_relay": SPIDER_RELAY_BASE_URL,
            "profile": (
                {
                    "company_name": profile.get("company_name"),
                    "short_name": profile.get("short_name"),
                    "em_code": profile.get("em_code"),
                }
                if profile
                else None
            ),
        }

    items = data.get("items") if isinstance(data.get("items"), list) else []
    out = {
        "ok": True,
        "company_name": str(data.get("company_name") or name),
        "order_no": str(data.get("order_no") or ""),
        "total": int(data.get("total") or len(items)),
        "items": items,
        "cached": bool(data.get("cached")),
        "source": "riskbird",
        "profile": (
            {
                "company_name": profile.get("company_name"),
                "short_name": profile.get("short_name"),
                "em_code": profile.get("em_code"),
                "legal_person": profile.get("legal_person"),
                "chairman": profile.get("chairman"),
                "industry": profile.get("industry"),
            }
            if profile
            else {"company_name": name}
        ),
    }
    _CTRL_CACHE[cache_key] = (now + _CTRL_TTL, {**out})
    return out


def _resolve_company_name(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
) -> tuple[str, dict[str, Any] | None, dict[str, Any] | None]:
    """返回 (name, profile|None, error_payload|None)。"""
    profile: dict[str, Any] | None = None
    name = (company_name or "").strip()
    if not name and symbol:
        profile = fetch_listed_company_profile(symbol)
        if not profile.get("ok"):
            return (
                "",
                profile,
                {
                    "ok": False,
                    "error": profile.get("error") or "无法解析企业全称",
                    "symbol": symbol,
                    "profile": profile,
                },
            )
        name = str(profile.get("company_name") or "").strip()
    if len(name) < 2:
        return (
            "",
            profile,
            {
                "ok": False,
                "error": "缺少 company_name 或有效 symbol",
                "error_code": "bad_request",
            },
        )
    return name, profile, None


def _profile_brief(profile: dict[str, Any] | None, name: str) -> dict[str, Any]:
    if not profile:
        return {"company_name": name}
    return {
        "company_name": profile.get("company_name") or name,
        "short_name": profile.get("short_name"),
        "em_code": profile.get("em_code"),
        "legal_person": profile.get("legal_person"),
        "chairman": profile.get("chairman"),
        "industry": profile.get("industry"),
    }


def fetch_basic_info(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
) -> dict[str, Any]:
    """按企业全称（或代码）查风鸟工商信息。"""
    name, profile, err = _resolve_company_name(company_name=company_name, symbol=symbol)
    if err:
        return err

    now = time.time()
    hit = _BASIC_CACHE.get(name)
    if hit and hit[0] > now:
        cached = {**hit[1], "cached": True}
        cached["profile"] = _profile_brief(profile, name)
        return cached

    url = f"{SPIDER_RELAY_BASE_URL}/api/v1/riskbird/basic-info"
    status, data = _http_json(
        url,
        method="POST",
        body={"company_name": name},
        timeout=SPIDER_RELAY_TIMEOUT,
    )
    if status >= 400 or not isinstance(data, dict):
        err_msg = (
            data.get("error")
            or data.get("detail")
            or f"风鸟工商信息查询失败 HTTP {status}"
        )
        if isinstance(err_msg, list):
            err_msg = json.dumps(err_msg, ensure_ascii=False)
        return {
            "ok": False,
            "error": str(err_msg),
            "company_name": name,
            "spider_relay": SPIDER_RELAY_BASE_URL,
            "profile": _profile_brief(profile, name),
        }

    # 透传上游全部工商字段，前端「先显示所有信息」
    out = {
        "ok": True,
        "source": "riskbird",
        "profile": _profile_brief(profile, name),
        **{k: v for k, v in data.items() if k != "ok"},
        "company_name": str(data.get("company_name") or name),
        "cached": bool(data.get("cached")),
    }
    _BASIC_CACHE[name] = (now + _BASIC_TTL, {**out})
    return out


def fetch_bid_notices(
    *,
    company_name: str | None = None,
    symbol: str | None = None,
    page: int = 1,
    size: int = 10,
) -> dict[str, Any]:
    """按企业全称（或代码）查风鸟招投标公告。"""
    name, profile, err = _resolve_company_name(company_name=company_name, symbol=symbol)
    if err:
        return err

    page_n = max(1, int(page or 1))
    size_n = max(1, min(100, int(size or 10)))
    cache_key = f"{name}|{page_n}|{size_n}"
    now = time.time()
    hit = _BID_CACHE.get(cache_key)
    if hit and hit[0] > now:
        cached = {**hit[1], "cached": True}
        cached["profile"] = _profile_brief(profile, name)
        return cached

    url = f"{SPIDER_RELAY_BASE_URL}/api/v1/riskbird/bid-notices"
    status, data = _http_json(
        url,
        method="POST",
        body={"company_name": name, "page": page_n, "size": size_n},
        timeout=SPIDER_RELAY_TIMEOUT,
    )
    if status >= 400 or not isinstance(data, dict):
        err_msg = (
            data.get("error")
            or data.get("detail")
            or f"风鸟招投标公告查询失败 HTTP {status}"
        )
        if isinstance(err_msg, list):
            err_msg = json.dumps(err_msg, ensure_ascii=False)
        return {
            "ok": False,
            "error": str(err_msg),
            "company_name": name,
            "page": page_n,
            "size": size_n,
            "total": 0,
            "items": [],
            "spider_relay": SPIDER_RELAY_BASE_URL,
            "profile": _profile_brief(profile, name),
        }

    items = data.get("items") if isinstance(data.get("items"), list) else []
    out = {
        "ok": True,
        "source": "riskbird",
        "profile": _profile_brief(profile, name),
        "company_name": str(data.get("company_name") or name),
        "order_no": str(data.get("order_no") or ""),
        "page": int(data.get("page") or page_n),
        "size": int(data.get("size") or size_n),
        "total": int(data.get("total") or len(items)),
        "items": items,
        "cached": bool(data.get("cached")),
    }
    _BID_CACHE[cache_key] = (now + _BID_TTL, {**out})
    return out


@router.get("/profile")
def company_profile(
    code: str = Query(..., description="如 sz000158 / 000158.SZ / 000158"),
) -> JSONResponse:
    """东财 F10：上市公司全称等基础资料。"""
    data = fetch_listed_company_profile(code)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_symbol" else 502)
    return JSONResponse(data, status_code=status)


@router.get("/basic-info")
def basic_info_by_code(
    code: str = Query(..., description="如 sz000158；服务端先解析全称再查风鸟工商信息"),
) -> JSONResponse:
    """按股票代码查工商信息（东财全称 + 风鸟 basic-info）。"""
    data = fetch_basic_info(symbol=code)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.post("/basic-info")
def basic_info_by_name(payload: dict[str, Any]) -> JSONResponse:
    """按企业全称直查风鸟工商信息。"""
    name = str((payload or {}).get("company_name") or "").strip()
    data = fetch_basic_info(company_name=name)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.get("/bid-notices")
def bid_notices_by_code(
    code: str = Query(..., description="如 sz000158；服务端先解析全称再查风鸟招投标"),
    page: int = Query(1, ge=1, description="页码，从 1 起"),
    size: int = Query(10, ge=1, le=100, description="每页条数，最大 100"),
) -> JSONResponse:
    """按股票代码查招投标公告（东财全称 + 风鸟 bid-notices）。"""
    data = fetch_bid_notices(symbol=code, page=page, size=size)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.post("/bid-notices")
def bid_notices_by_name(payload: dict[str, Any]) -> JSONResponse:
    """按企业全称直查风鸟招投标公告。"""
    name = str((payload or {}).get("company_name") or "").strip()
    page = int((payload or {}).get("page") or 1)
    size = int((payload or {}).get("size") or 10)
    data = fetch_bid_notices(company_name=name, page=page, size=size)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.get("/actual-controllers")
def actual_controllers_by_code(
    code: str = Query(..., description="如 sz000158；服务端先解析全称再查风鸟"),
) -> JSONResponse:
    """按股票代码查实际控制人（东财全称 + 风鸟）。"""
    data = fetch_actual_controllers(symbol=code)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)


@router.post("/actual-controllers")
def actual_controllers_by_name(payload: dict[str, Any]) -> JSONResponse:
    """按企业全称直查风鸟（与 spider-relay 同构）。"""
    name = str((payload or {}).get("company_name") or "").strip()
    data = fetch_actual_controllers(company_name=name)
    status = 200 if data.get("ok") else (400 if data.get("error_code") == "bad_request" else 502)
    return JSONResponse(data, status_code=status)
